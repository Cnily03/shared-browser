importScripts("common.js");

const { DEFAULTS, joinUrl, cookieFileName, cookieSetDetails, basicAuth, domainAllowed } = SharedBrowser;

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(DEFAULTS).then((values) => chrome.storage.sync.set(values));
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse).catch((error) => {
    sendResponse({ ok: false, error: error.message || String(error) });
  });
  return true;
});

chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId, url }) => {
  if (frameId !== 0 || !/^https?:/i.test(url)) return;
  const { activeFingerprint } = await chrome.storage.local.get("activeFingerprint");
  if (!activeFingerprint) return;
  await applyFingerprint(tabId, activeFingerprint).catch(() => {});
});

async function handleMessage(message) {
  switch (message?.type) {
    case "getStatus": return getStatus();
    case "uploadFingerprint": return uploadFingerprint(message.tabId);
    case "downloadFingerprint": return downloadFingerprint(message.tabId);
    case "uploadCookies": return uploadCookies(message.tabId);
    case "downloadCookies": return downloadCookies(message.tabId);
    case "clearFingerprint": return clearFingerprint(message.tabId);
    case "testWebdav": return testWebdav();
    default: throw new Error("未知操作");
  }
}

async function settings() {
  const value = await chrome.storage.sync.get(DEFAULTS);
  if (!value.webdavUrl) throw new Error("请先配置 WebDAV 地址");
  return value;
}

async function webdavRequest(method, url, body) {
  const config = await settings();
  const headers = {};
  const auth = basicAuth(config.username, config.password);
  if (auth) headers.Authorization = auth;
  if (body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";
  const response = await fetch(url, { method, headers, body, cache: "no-store" });
  if (!response.ok) throw new Error(`WebDAV ${method} 失败：HTTP ${response.status}`);
  return response;
}

async function putJson(url, value) {
  await webdavRequest("PUT", url, JSON.stringify(value, null, 2));
}

async function getJson(url) {
  const response = await webdavRequest("GET", url);
  try { return await response.json(); } catch { throw new Error("远程文件不是有效 JSON"); }
}

async function activeTab(tabId) {
  const tab = tabId ? await chrome.tabs.get(tabId) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !/^https?:/i.test(tab.url || "")) throw new Error("请在普通 HTTP/HTTPS 页面上操作");
  return tab;
}

async function captureFingerprint(tabId) {
  const tab = await activeTab(tabId);
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: "MAIN",
    func: () => {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      const debug = gl?.getExtension("WEBGL_debug_renderer_info");
      return {
        schemaVersion: 1,
        capturedAt: new Date().toISOString(),
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        languages: Array.from(navigator.languages || [navigator.language]),
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth },
        webgl: debug ? { vendor: gl.getParameter(debug.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) } : null
      };
    }
  });
  return { tab, fingerprint: result };
}

async function uploadFingerprint(tabId) {
  const config = await settings();
  const { fingerprint } = await captureFingerprint(tabId);
  await putJson(joinUrl(config.webdavUrl, config.fingerprintFile), fingerprint);
  return { ok: true, message: "当前指纹已上传" };
}

async function downloadFingerprint(tabId) {
  const config = await settings();
  const fingerprint = await getJson(joinUrl(config.webdavUrl, config.fingerprintFile));
  if (!fingerprint || fingerprint.schemaVersion !== 1) throw new Error("不支持的指纹文件格式");
  await chrome.storage.local.set({ activeFingerprint: fingerprint });
  const tab = await activeTab(tabId);
  await applyFingerprint(tab.id, fingerprint);
  return { ok: true, message: "远程指纹已启用；刷新页面可获得更完整效果" };
}

async function clearFingerprint(tabId) {
  await chrome.storage.local.remove("activeFingerprint");
  const tab = await activeTab(tabId);
  await chrome.tabs.reload(tab.id);
  return { ok: true, message: "指纹覆盖已关闭，页面正在刷新" };
}

async function applyFingerprint(tabId, fingerprint) {
  await chrome.scripting.executeScript({
    target: { tabId }, world: "MAIN", injectImmediately: true,
    func: (fp) => window.postMessage({ source: "shared-browser-extension", type: "APPLY_FINGERPRINT", fingerprint: fp }, "*"),
    args: [fingerprint]
  });
}

async function uploadCookies(tabId) {
  const config = await settings();
  const tab = await activeTab(tabId);
  assertAllowedPage(tab.url, config.domainAllowlist);
  const allCookies = await chrome.cookies.getAll({ url: tab.url });
  const cookies = allCookies.filter((cookie) => domainAllowed(cookie.domain, config.domainAllowlist));
  const directoryUrl = joinUrl(config.webdavUrl, config.cookieDirectory);
  await webdavRequest("MKCOL", directoryUrl).catch((error) => {
    if (!/HTTP 405/.test(error.message)) throw error;
  });
  await putJson(joinUrl(directoryUrl, cookieFileName(tab.url)), { schemaVersion: 1, sourceUrl: tab.url, exportedAt: new Date().toISOString(), cookies });
  return { ok: true, message: `已上传 ${cookies.length} 个 Cookie` };
}

async function downloadCookies(tabId) {
  const config = await settings();
  const tab = await activeTab(tabId);
  assertAllowedPage(tab.url, config.domainAllowlist);
  const payload = await getJson(joinUrl(config.webdavUrl, config.cookieDirectory, cookieFileName(tab.url)));
  if (!Array.isArray(payload.cookies)) throw new Error("远程 Cookie 文件格式无效");
  let count = 0;
  let skipped = 0;
  for (const cookie of payload.cookies) {
    if (!domainAllowed(cookie.domain, config.domainAllowlist)) {
      skipped += 1;
      continue;
    }
    await chrome.cookies.set(cookieSetDetails(cookie));
    count += 1;
  }
  return { ok: true, message: `已设置 ${count} 个 Cookie${skipped ? `，跳过 ${skipped} 个非白名单 Cookie` : ""}；建议刷新页面` };
}

function assertAllowedPage(urlString, allowlist) {
  if (!allowlist?.trim()) throw new Error("Cookie 域名白名单为空，请先在设置中添加域名");
  const hostname = new URL(urlString).hostname;
  if (!domainAllowed(hostname, allowlist)) throw new Error(`域名 ${hostname} 不在 Cookie 白名单中`);
}

async function getStatus() {
  const config = await chrome.storage.sync.get(DEFAULTS);
  const { activeFingerprint } = await chrome.storage.local.get("activeFingerprint");
  return { ok: true, configured: Boolean(config.webdavUrl), fingerprintActive: Boolean(activeFingerprint) };
}

async function testWebdav() {
  const config = await settings();
  await webdavRequest("PROPFIND", config.webdavUrl);
  return { ok: true, message: "WebDAV 连接成功" };
}
