const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

function eventTarget() { return { addListener() {} }; }

function readStorage(store, keys) {
  if (keys == null) return { ...store };
  if (typeof keys === "string") return Object.hasOwn(store, keys) ? { [keys]: store[keys] } : {};
  if (Array.isArray(keys)) return Object.fromEntries(keys.filter((key) => Object.hasOwn(store, key)).map((key) => [key, store[key]]));
  return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, Object.hasOwn(store, key) ? store[key] : fallback]));
}

function loadBackground(initialLocal = {}, fetchImpl = fetch) {
  const local = { ...initialLocal };
  const sync = { domainAllowlist: ".example.com", autoSyncIntervalSeconds: 60 };
  const jar = [{ name: "session", value: "local", domain: ".example.com", path: "/", secure: true, httpOnly: true, storeId: "0" }];
  const cookieWrites = [];
  const cookieQueries = [];
  const storageArea = (store) => ({
    async get(keys) { return readStorage(store, keys); },
    async set(values) { Object.assign(store, values); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]; }
  });
  const chrome = {
    runtime: { onInstalled: eventTarget(), onStartup: eventTarget(), onMessage: eventTarget() },
    storage: { local: storageArea(local), sync: storageArea(sync), onChanged: eventTarget() },
    webNavigation: { onCommitted: eventTarget() },
    cookies: {
      onChanged: eventTarget(),
      async getAll(details = {}) {
        cookieQueries.push({ ...details });
        const queryDomain = String(details.domain || "").replace(/^\./, "");
        return jar.filter((cookie) => !queryDomain || String(cookie.domain).replace(/^\./, "") === queryDomain)
          .map((cookie) => ({ ...cookie }));
      },
      async getAllCookieStores() { return [{ id: "0", tabIds: [1] }]; },
      async remove(details) {
        const index = jar.findIndex((cookie) => cookie.name === details.name && cookie.storeId === details.storeId);
        if (index < 0) return null;
        const [removed] = jar.splice(index, 1);
        cookieWrites.push(`remove:${removed.value}`);
        return details;
      },
      async set(details) {
        const cookie = { ...details, domain: details.domain || new URL(details.url).hostname, storeId: details.storeId || "0" };
        jar.push(cookie);
        cookieWrites.push(`set:${cookie.value}`);
        return cookie;
      }
    },
    tabs: { async query() { return [{ id: 1, url: "https://www.example.com/" }]; } },
    scripting: { async executeScript() {} },
    alarms: { onAlarm: eventTarget(), async clear() {}, async create() {} }
  };
  const context = vm.createContext({
    chrome, console, URL, TextEncoder, btoa, crypto, fetch: fetchImpl, setTimeout, clearTimeout
  });
  context.importScripts = (...files) => {
    for (const file of files) vm.runInContext(fs.readFileSync(path.join(root, "src", file), "utf8"), context, { filename: file });
  };
  vm.runInContext(fs.readFileSync(path.join(root, "src", "background.js"), "utf8"), context, { filename: "background.js" });
  return { context, local, sync, jar, cookieWrites, cookieQueries };
}

function remoteCache(value = "remote") {
  return {
    schemaVersion: 3,
    domains: {
      ".example.com": {
        schemaVersion: 3,
        domain: ".example.com",
        updatedAt: "2026-01-01T00:00:00.000Z",
        cookies: [{ name: "session", value, domain: ".example.com", path: "/", secure: true, httpOnly: true }]
      }
    }
  };
}

test("Cookie 总开关在本地态与共享态之间先清空再完整切换", async () => {
  const { context, local, jar, cookieWrites } = loadBackground({
    cookieEnabled: false,
    cookieAuto: false,
    cachedCookies: remoteCache()
  });

  await context.setFeatureState("cookie", "enabled", true);
  assert.equal(local.cookieBackup[0].value, "local");
  assert.deepEqual(jar.map((cookie) => cookie.value), ["remote"]);
  assert.deepEqual(cookieWrites, ["remove:local", "set:remote"]);

  await context.setFeatureState("cookie", "enabled", false);
  assert.deepEqual(jar.map((cookie) => cookie.value), ["local"]);
  assert.deepEqual(cookieWrites, ["remove:local", "set:remote", "remove:remote", "set:local"]);
});

test("自动选项已开启时，打开总开关会立即执行一次远程操作", async () => {
  const cookie = loadBackground({ cookieEnabled: false, cookieAuto: true, cachedCookies: remoteCache() });
  const cookieReasons = [];
  cookie.context.recordCookieReason = (reason) => cookieReasons.push(reason);
  vm.runInContext("syncCookiesBidirectional = async (reason) => { recordCookieReason(reason); return { ok: true }; }", cookie.context);
  await cookie.context.setFeatureState("cookie", "enabled", true);
  assert.deepEqual(cookieReasons, ["Master switch enabled; automatic option enabled"]);

  const fingerprint = loadBackground({ fingerprintEnabled: false, fingerprintAuto: true });
  const fingerprintReasons = [];
  fingerprint.context.recordFingerprintReason = (reason) => fingerprintReasons.push(reason);
  vm.runInContext("downloadFingerprint = async (_manual, reason) => { recordFingerprintReason(reason); return { ok: true }; }", fingerprint.context);
  await fingerprint.context.setFeatureState("fingerprint", "enabled", true);
  assert.deepEqual(fingerprintReasons, ["Master switch enabled; automatic option enabled"]);
});

test("指纹远程格式升级为 schema 3 并兼容旧缓存", () => {
  const { context } = loadBackground();
  const legacy = context.normalizeFingerprintPayload({ schemaVersion: 1, capturedAt: "2026-01-01T00:00:00.000Z", userAgent: "legacy" });
  assert.equal(legacy.schemaVersion, 3);
  assert.equal(legacy.fingerprint.userAgent, "legacy");

  const current = context.normalizeFingerprintPayload({ schemaVersion: 2, updatedAt: "2026-01-01T00:00:00.000Z", fingerprint: {
    schemaVersion: 2,
    fingerprintJS: { result: { components: { canvas: {}, audio: {} } } }
  } });
  assert.equal(current.schemaVersion, 3);
  assert.equal(context.fingerprintComponentCount(current.fingerprint), 2);
});

test("上传实际指纹时优先选择包含完整 FingerprintJS components 的页面", async () => {
  const { context } = loadBackground();
  context.chrome.tabs.query = async (query = {}) => query.active
    ? [{ id: 1, url: "https://plain.example.com/" }]
    : [{ id: 1, url: "https://plain.example.com/" }, { id: 2, url: "https://fingerprint.example.com/" }];
  context.chrome.tabs.sendMessage = async (tabId) => tabId === 1
    ? { navigator: { userAgent: "fallback" }, fingerprintJS: { available: false, result: null } }
    : { navigator: { userAgent: "complete" }, fingerprintJS: { result: { components: { canvas: {} } } } };

  const fingerprint = await context.captureActualFingerprint();
  assert.equal(fingerprint.navigator.userAgent, "complete");
});

test("白名单文件可通过当前 WebDAV 表单配置上传和下载", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      async text() { return ".remote.example.com\nremote.example.org\n"; }
    };
  };
  const { context } = loadBackground({}, fetchImpl);
  const config = {
    webdavUrl: "https://dav.example.com/shared-browser/",
    username: "user",
    password: "pass",
    allowlistFile: "config/allowlist.txt"
  };

  const upload = await context.uploadAllowlistFile(config, ".local.example.com\n");
  assert.equal(upload.ok, true);
  assert.equal(requests[0].url, "https://dav.example.com/shared-browser/config/allowlist.txt");
  assert.equal(requests[0].options.method, "PUT");
  assert.equal(requests[0].options.body, ".local.example.com\n");
  assert.equal(requests[0].options.headers["Content-Type"], "text/plain; charset=utf-8");

  const download = await context.downloadAllowlistFile(config);
  assert.equal(requests[1].options.method, "GET");
  assert.equal(download.content, ".remote.example.com\nremote.example.org\n");
});

test("WebDAV 测试使用当前表单配置且不会保存设置", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, status: 207 };
  };
  const { context, sync } = loadBackground({}, fetchImpl);

  const result = await context.testWebdav({ webdavUrl: "https://dav.example.com/current/", username: "form-user", password: "form-pass" });
  assert.equal(result.ok, true);
  assert.equal(requests[0].url, "https://dav.example.com/current");
  assert.equal(requests[0].options.method, "PROPFIND");
  assert.match(requests[0].options.headers.Authorization, /^Basic /);
  assert.equal(sync.webdavUrl, undefined);
  assert.equal(sync.username, undefined);
});

test("全局白名单规则会枚举全部 Cookie 后按顺序排除", async () => {
  const { context, jar, cookieQueries } = loadBackground();
  jar.push(
    { name: "blocked", value: "x", domain: ".blocked.example", path: "/", secure: true, storeId: "0" },
    { name: "ip", value: "y", domain: "127.0.0.1", path: "/", secure: false, storeId: "0" }
  );

  const cookies = await context.allAllowedCookies(".\n!.blocked.example", "0");
  assert.deepEqual(cookies.map((cookie) => cookie.name).sort(), ["ip", "session"]);
  assert.deepEqual(cookieQueries, [{ storeId: "0" }]);
});

test("白名单 WebDAV 消息兼容新旧类型并使用英文 Operation 短语", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, async text() { return ".example.com\n"; } });
  const { context } = loadBackground({}, fetchImpl);
  const config = { webdavUrl: "https://dav.example.com/root", allowlistFile: "allowlist.txt" };

  for (const type of ["uploadAllowlist", "uploadAllowlistFile"]) {
    const result = await context.handleMessage({ type, config, content: ".example.com\n" });
    assert.equal(result.ok, true);
  }
  for (const type of ["downloadAllowlist", "downloadAllowlistFile"]) {
    const result = await context.handleMessage({ type, config });
    assert.equal(result.ok, true);
    assert.equal(result.content, ".example.com\n");
  }
  assert.equal(context.messageOperation("uploadAllowlist"), "Allowlist Upload");
  assert.equal(context.messageOperation("downloadAllowlist"), "Allowlist Fetch");
  assert.equal(context.messageOperation("unexpectedCookieAction"), "Unexpected Cookie Action");
});
