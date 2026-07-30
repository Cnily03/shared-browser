importScripts("common.js");

const { DEFAULTS, STATE_DEFAULTS, joinUrl, cookieKey, cookieSetDetails, basicAuth, parseDomainAllowlist, domainAllowed } = SharedBrowser;
let internalCookieWrites = 0;
let suppressCookieEventsUntil = 0;
let cookieUploadTimer;
const pendingCookieDomains = new Set();
let logQueue = Promise.resolve();

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.sync.set(await chrome.storage.sync.get(DEFAULTS));
  await chrome.storage.local.set(await chrome.storage.local.get(STATE_DEFAULTS));
  await configureAutomaticAlarm();
  await chrome.storage.local.remove("activityLogs");
  await appendLog({ mode: "系统", action: "扩展启动", detail: "安装或更新完成" });
});
chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.local.remove("activityLogs");
  await appendLog({ mode: "系统", action: "浏览器启动" });
  await configureAutomaticAlarm();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse).catch(async (error) => {
    await appendLog({ mode: "手动", action: message?.type || "未知操作", detail: error.message || String(error), ok: false });
    sendResponse({ ok: false, error: error.message || String(error) });
  });
  return true;
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === "sync" && changes.domainAllowlist) {
    await updateBackupForAllowlist(changes.domainAllowlist.oldValue || "", changes.domainAllowlist.newValue || "");
    await reconcileFingerprintAllowlist(changes.domainAllowlist.oldValue || "", changes.domainAllowlist.newValue || "");
    await appendLog({ mode: "手动", action: "更新全局白名单", domains: parseDomainAllowlist(changes.domainAllowlist.newValue || "") });
  }
  if (area === "sync" && changes.autoSyncIntervalSeconds) {
    await configureAutomaticAlarm();
    await appendLog({ mode: "手动", action: "更新轮询间隔", detail: `${changes.autoSyncIntervalSeconds.newValue} 秒` });
  }
});

chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId, url }) => {
  if (frameId !== 0 || !/^https?:/i.test(url)) return;
  const [config, state] = await Promise.all([chrome.storage.sync.get(DEFAULTS), chrome.storage.local.get(STATE_DEFAULTS)]);
  if (!domainAllowed(new URL(url).hostname, config.domainAllowlist)) return;
  if (state.fingerprintEnabled && state.fingerprintAuto) await runAutomatic("指纹同步", () => downloadFingerprint(false), parseDomainAllowlist(config.domainAllowlist));
  if (state.fingerprintEnabled) await applyCachedFingerprint(tabId).catch(() => {});
  if (state.cookieEnabled && state.cookieAuto) await runAutomatic("Cookie 双向检查", () => syncCookiesBidirectional(), parseDomainAllowlist(config.domainAllowlist));
});

chrome.cookies.onChanged.addListener(({ cookie }) => {
  if (internalCookieWrites || Date.now() < suppressCookieEventsUntil) return;
  Promise.all([chrome.storage.sync.get(DEFAULTS), chrome.storage.local.get(STATE_DEFAULTS)]).then(([config, state]) => {
    if (!state.cookieEnabled || !state.cookieAuto || !domainAllowed(cookie.domain, config.domainAllowlist)) return;
    pendingCookieDomains.add(cookie.domain);
    clearTimeout(cookieUploadTimer);
    cookieUploadTimer = setTimeout(() => {
      const domains = [...pendingCookieDomains];
      pendingCookieDomains.clear();
      runAutomatic("Cookie 变更上载", () => uploadCookies(false, domains), domains);
    }, 800);
  });
});

chrome.alarms.onAlarm.addListener(async ({ name }) => {
  if (name !== "automatic-sync") return;
  const state = await chrome.storage.local.get(STATE_DEFAULTS);
  const tabs = await chrome.tabs.query({});
  const config = await chrome.storage.sync.get(DEFAULTS);
  const hasAllowedTab = tabs.some((tab) => /^https?:/i.test(tab.url || "") && domainAllowed(new URL(tab.url).hostname, config.domainAllowlist));
  if (!hasAllowedTab) return;
  if (state.fingerprintEnabled && state.fingerprintAuto) await runAutomatic("指纹轮询", () => downloadFingerprint(false), parseDomainAllowlist(config.domainAllowlist));
  if (state.cookieEnabled && state.cookieAuto) await runAutomatic("Cookie 轮询", () => syncCookiesBidirectional(), parseDomainAllowlist(config.domainAllowlist));
});

async function handleMessage(message) {
  switch (message?.type) {
    case "getStatus": return getStatus();
    case "setFeatureState": return setFeatureState(message.feature, message.key, Boolean(message.value));
    case "uploadFingerprint": return uploadFingerprint(true);
    case "downloadFingerprint": return downloadFingerprint(true);
    case "uploadCookies": return uploadCookies(true);
    case "downloadCookies": return downloadCookies(true);
    case "clearCache": return clearCache(message.feature);
    case "getLogs": return getLogs();
    case "clearLogs": return clearLogs();
    case "settingsSaved": await appendLog({ mode: "手动", action: "保存设置" }); return { ok: true };
    case "testWebdav": return testWebdav();
    default: throw new Error("未知操作");
  }
}

async function settings() {
  const value = await chrome.storage.sync.get(DEFAULTS);
  if (!value.webdavUrl) throw new Error("请先配置 WebDAV 地址");
  return value;
}

async function webdavRequest(method, url, body, allowMissing = false, extraHeaders = {}) {
  const config = await settings();
  const headers = { ...extraHeaders };
  const auth = basicAuth(config.username, config.password);
  if (auth) headers.Authorization = auth;
  if (body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";
  const response = await fetch(url, { method, headers, body, cache: "no-store" });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`WebDAV ${method} 失败：HTTP ${response.status}`);
  return response;
}

async function putJson(url, value) { await webdavRequest("PUT", url, JSON.stringify(value, null, 2)); }
async function getJson(url, allowMissing = false) {
  const response = await webdavRequest("GET", url, undefined, allowMissing);
  if (!response) return null;
  try { return await response.json(); } catch { throw new Error("远程文件不是有效 JSON"); }
}

async function ensureCookieDirectory(config) {
  await webdavRequest("MKCOL", joinUrl(config.webdavUrl, config.cookieDirectory)).catch((error) => {
    if (!/HTTP 405/.test(error.message)) throw error;
  });
}

async function listRemoteCookieDomains(config) {
  const directoryUrl = joinUrl(config.webdavUrl, config.cookieDirectory);
  const response = await webdavRequest("PROPFIND", directoryUrl, undefined, true, { Depth: "1" });
  if (!response) return [];
  const xml = await response.text();
  const domains = new Set();
  for (const match of xml.matchAll(/<(?:[\w-]+:)?href[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/gi)) {
    const href = match[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    try {
      const filename = decodeURIComponent(new URL(href, `${directoryUrl}/`).pathname.split("/").filter(Boolean).pop() || "");
      if (filename.endsWith(".json") && filename !== "shared.json") domains.add(filename.slice(0, -5));
    } catch {}
  }
  return [...domains].filter((domain) => domainAllowed(domain, config.domainAllowlist));
}

function groupCookiesByDomain(cookies) {
  const groups = {};
  for (const cookie of cookies) (groups[cookie.domain] ||= []).push(cookie);
  return groups;
}

function normalizeCookieCache(cache) {
  if (cache?.schemaVersion === 3 && cache.domains) return cache;
  if (Array.isArray(cache?.cookies)) {
    const domains = {};
    for (const [domain, cookies] of Object.entries(groupCookiesByDomain(cache.cookies))) {
      domains[domain] = { schemaVersion: 3, domain, updatedAt: cache.updatedAt || new Date(0).toISOString(), cookies };
    }
    return { schemaVersion: 3, domains };
  }
  return { schemaVersion: 3, domains: {} };
}

function cachedCookieList(cache, allowlist) {
  return Object.values(normalizeCookieCache(cache).domains).flatMap((payload) => payload.cookies || [])
    .filter((cookie) => domainAllowed(cookie.domain, allowlist));
}

async function captureActualFingerprint() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const candidates = [...tabs, ...(await chrome.tabs.query({}))].filter((tab, index, all) =>
    tab.id && /^https?:/i.test(tab.url || "") && all.findIndex((item) => item.id === tab.id) === index
  );
  for (const tab of candidates) {
    try {
      const fingerprint = await chrome.tabs.sendMessage(tab.id, { type: "captureActualFingerprint" });
      if (fingerprint) return fingerprint;
    } catch {}
  }
  throw new Error("请先打开一个普通 HTTP/HTTPS 页面以读取浏览器实际指纹");
}

async function uploadFingerprint(manual) {
  const config = await settings();
  const fingerprint = await captureActualFingerprint();
  const payload = { schemaVersion: 2, updatedAt: new Date().toISOString(), fingerprint };
  await putJson(joinUrl(config.webdavUrl, config.fingerprintFile), payload);
  await chrome.storage.local.set({ cachedFingerprint: payload, fingerprintLastUploadAt: new Date().toISOString() });
  const { fingerprintEnabled } = await chrome.storage.local.get(STATE_DEFAULTS);
  if (fingerprintEnabled) await applyFingerprintToAllowedTabs(fingerprint);
  await appendLog({ mode: manual ? "手动" : "自动", action: "指纹上载", domains: parseDomainAllowlist(config.domainAllowlist), detail: "实际指纹 → 远程与缓存" });
  return { ok: true, message: manual ? "实际指纹已上载并写入本地缓存" : "实际指纹已自动上载" };
}

async function downloadFingerprint(manual) {
  const config = await settings();
  const payload = await getJson(joinUrl(config.webdavUrl, config.fingerprintFile), !manual);
  if (!payload) {
    await appendLog({ mode: manual ? "手动" : "自动", action: "指纹同步", domains: parseDomainAllowlist(config.domainAllowlist), detail: "远程无缓存" });
    return { ok: true, message: "远程暂无指纹缓存" };
  }
  const normalized = payload.schemaVersion === 1 ? { schemaVersion: 2, updatedAt: payload.capturedAt || new Date(0).toISOString(), fingerprint: payload } : payload;
  if (!normalized.fingerprint) throw new Error("不支持的指纹文件格式");
  await chrome.storage.local.set({ cachedFingerprint: normalized });
  await chrome.storage.local.set({ fingerprintLastSyncAt: new Date().toISOString() });
  const { fingerprintEnabled } = await chrome.storage.local.get(STATE_DEFAULTS);
  if (fingerprintEnabled) await applyFingerprintToAllowedTabs(normalized.fingerprint);
  await appendLog({ mode: manual ? "手动" : "自动", action: "指纹同步", domains: parseDomainAllowlist(config.domainAllowlist), detail: "远程 → 本地缓存" });
  return { ok: true, message: manual ? "远程指纹已同步到本地缓存" : "远程指纹已自动同步" };
}

async function applyCachedFingerprint(tabId) {
  const { cachedFingerprint } = await chrome.storage.local.get("cachedFingerprint");
  if (cachedFingerprint?.fingerprint) await applyFingerprint(tabId, cachedFingerprint.fingerprint);
}

async function applyFingerprint(tabId, fingerprint) {
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true,
    func: (fp) => window.postMessage({ source: "shared-browser-extension", type: "APPLY_FINGERPRINT", fingerprint: fp }, "*"), args: [fingerprint] });
}

async function applyFingerprintToAllowedTabs(fingerprint) {
  const config = await chrome.storage.sync.get(DEFAULTS);
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter((tab) => tab.id && /^https?:/i.test(tab.url || "") && domainAllowed(new URL(tab.url).hostname, config.domainAllowlist))
    .map((tab) => applyFingerprint(tab.id, fingerprint)));
}

async function clearFingerprintFromTabs() {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter((tab) => tab.id && /^https?:/i.test(tab.url || "")).map((tab) => chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: "MAIN", injectImmediately: true,
    func: () => window.postMessage({ source: "shared-browser-extension", type: "CLEAR_FINGERPRINT" }, "*")
  })));
}

async function clearFingerprint(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true,
    func: () => window.postMessage({ source: "shared-browser-extension", type: "CLEAR_FINGERPRINT" }, "*") });
}

async function activeCookieStoreId() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const stores = await chrome.cookies.getAllCookieStores();
  const activeStore = activeTab?.id ? stores.find((store) => store.tabIds.includes(activeTab.id)) : null;
  return activeStore?.id || stores.find((store) => store.id === "0")?.id || stores[0]?.id;
}

async function allAllowedCookies(allowlist, storeId) {
  const rules = parseDomainAllowlist(allowlist);
  const localStoreId = storeId || await activeCookieStoreId();
  const queries = rules.flatMap((rule) => {
    const normalized = rule.replace(/^\./, "");
    const domains = rule === normalized ? [normalized] : [rule, normalized];
    return domains.map((domain) => chrome.cookies.getAll({ domain, ...(localStoreId ? { storeId: localStoreId } : {}) }));
  });
  const results = await Promise.allSettled(queries);
  const cookies = results.filter((result) => result.status === "fulfilled").flatMap((result) => result.value)
    .filter((cookie) => domainAllowed(cookie.domain, allowlist));
  return [...new Map(cookies.map((cookie) => [cookieKey(cookie), cookie])).values()];
}

function comparableCookies(cookies) {
  return JSON.stringify([...cookies].sort((a, b) => cookieKey(a).localeCompare(cookieKey(b))).map((cookie) => ({
    domain: cookie.domain, path: cookie.path, name: cookie.name, value: cookie.value, secure: cookie.secure,
    httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, expirationDate: cookie.expirationDate
  })));
}

async function uploadCookies(manual, changedDomains = null) {
  const config = await settings();
  const cookies = await allAllowedCookies(config.domainAllowlist);
  await ensureCookieDirectory(config);
  const localGroups = groupCookiesByDomain(cookies);
  const remoteDomains = manual ? await listRemoteCookieDomains(config) : [];
  const domains = new Set(changedDomains || [...Object.keys(localGroups), ...remoteDomains]);
  const timestamp = new Date().toISOString();
  const { cachedCookies } = await chrome.storage.local.get("cachedCookies");
  const cache = normalizeCookieCache(cachedCookies);
  for (const domain of domains) {
    if (!domainAllowed(domain, config.domainAllowlist)) continue;
    const payload = { schemaVersion: 3, domain, updatedAt: timestamp, cookies: localGroups[domain] || [] };
    await putJson(joinUrl(config.webdavUrl, config.cookieDirectory, `${domain}.json`), payload);
    cache.domains[domain] = payload;
  }
  await chrome.storage.local.set({ cachedCookies: cache, cookieLastUploadAt: timestamp });
  await appendLog({ mode: manual ? "手动" : "自动", action: "Cookie 上载", domains: [...domains], detail: `${cookies.length} 个 Cookie` });
  return { ok: true, message: `${manual ? "已上载" : "已自动上载"} ${cookies.length} 个 Cookie，涉及 ${Object.keys(localGroups).length} 个域名` };
}

async function downloadCookies(manual) {
  const config = await settings();
  const { cachedCookies, cookieEnabled } = await chrome.storage.local.get(["cachedCookies", "cookieEnabled"]);
  const cache = normalizeCookieCache(cachedCookies);
  const remoteDomains = await listRemoteCookieDomains(config);
  if (!remoteDomains.length) {
    await appendLog({ mode: manual ? "手动" : "自动", action: "Cookie 同步检查", domains: parseDomainAllowlist(config.domainAllowlist), detail: "无匹配远程文件" });
    return { ok: true, message: "远程暂无匹配白名单的 Cookie 缓存" };
  }
  let adopted = 0;
  const adoptedDomains = [];
  for (const domain of remoteDomains) {
    const remote = await getJson(joinUrl(config.webdavUrl, config.cookieDirectory, `${domain}.json`), true);
    if (!remote) continue;
    if (!Array.isArray(remote.cookies) || remote.domain !== domain) throw new Error(`远程 Cookie 文件 ${domain}.json 格式无效`);
    const payload = { ...remote, cookies: remote.cookies.filter((cookie) => cookie.domain === domain && domainAllowed(cookie.domain, config.domainAllowlist)) };
    const local = cache.domains[domain];
    if (!manual && local?.updatedAt && Date.parse(payload.updatedAt || 0) <= Date.parse(local.updatedAt || 0)) continue;
    cache.domains[domain] = payload;
    adopted += 1;
    adoptedDomains.push(domain);
  }
  if (!adopted) {
    await appendLog({ mode: manual ? "手动" : "自动", action: "Cookie 同步检查", domains: remoteDomains, detail: "本地已是最新" });
    return { ok: true, message: "本地已是最新 Cookie" };
  }
  await chrome.storage.local.set({ cookieLastSyncAt: new Date().toISOString() });
  await chrome.storage.local.set({ cachedCookies: cache });
  const cookieList = cachedCookieList(cache, config.domainAllowlist);
  if (cookieEnabled) {
    const applied = await replaceAllowedCookies(cookieList, config.domainAllowlist);
    await appendLog({ mode: manual ? "手动" : "自动", action: "Cookie 同步并写入", domains: adoptedDomains, detail: `${applied} 个 Cookie` });
    return { ok: true, message: `已同步 ${adopted} 个域名，并写入 ${applied} 个 Cookie` };
  }
  await appendLog({ mode: manual ? "手动" : "自动", action: "Cookie 同步到缓存", domains: adoptedDomains, detail: "总开关关闭，未写入" });
  return { ok: true, message: `已同步 ${adopted} 个域名到本地缓存；总开关关闭，未写入浏览器` };
}

async function replaceAllowedCookies(cookies, allowlist) {
  internalCookieWrites += 1;
  suppressCookieEventsUntil = Date.now() + 2000;
  let applied = 0;
  const failures = [];
  const validCookies = cookies.filter((cookie) => !cookie.expirationDate || cookie.expirationDate > Date.now() / 1000);
  try {
    const targetStoreId = await activeCookieStoreId();
    const current = await allAllowedCookies(allowlist, targetStoreId);
    const targetKeys = new Set(validCookies.map(cookieKey));
    for (const cookie of validCookies) {
      try {
        const result = await chrome.cookies.set(cookieSetDetails(cookie, targetStoreId));
        if (!result) failures.push(`${cookie.domain} ${cookie.name}`);
        else applied += 1;
      } catch (error) {
        failures.push(`${cookie.domain} ${cookie.name}: ${error.message}`);
      }
    }
    for (const cookie of current) {
      if (!targetKeys.has(cookieKey(cookie))) await removeCookie(cookie);
    }
  } finally { internalCookieWrites -= 1; }
  if (failures.length) throw new Error(`有 ${failures.length} 个 Cookie 写入失败：${failures.slice(0, 3).join("；")}`);
  const written = await allAllowedCookies(allowlist);
  const writtenMap = new Map(written.map((cookie) => [cookieKey(cookie), cookie.value]));
  const missing = validCookies.filter((cookie) => writtenMap.get(cookieKey(cookie)) !== cookie.value);
  if (missing.length) throw new Error(`有 ${missing.length} 个 Cookie 写入后验证失败：${missing.slice(0, 3).map((cookie) => `${cookie.domain} ${cookie.name}`).join("；")}`);
  return applied;
}

async function removeCookie(cookie) {
  const domain = cookie.domain.replace(/^\./, "");
  const url = `${cookie.secure ? "https" : "http"}://${domain}${cookie.path || "/"}`;
  await chrome.cookies.remove({ url, name: cookie.name, storeId: cookie.storeId });
}

async function syncCookiesBidirectional() {
  const config = await settings();
  await downloadCookies(false);
  const current = await allAllowedCookies(config.domainAllowlist);
  const { cachedCookies } = await chrome.storage.local.get("cachedCookies");
  const cached = cachedCookieList(cachedCookies, config.domainAllowlist);
  if (comparableCookies(current) !== comparableCookies(cached)) {
    const currentGroups = groupCookiesByDomain(current);
    const cachedGroups = groupCookiesByDomain(cached);
    const changedDomains = [...new Set([...Object.keys(currentGroups), ...Object.keys(cachedGroups)])]
      .filter((domain) => comparableCookies(currentGroups[domain] || []) !== comparableCookies(cachedGroups[domain] || []));
    return uploadCookies(false, changedDomains);
  }
  return { ok: true, message: "Cookie 已是最新状态" };
}

async function setFeatureState(feature, key, value) {
  if (!['fingerprint', 'cookie'].includes(feature) || !['enabled', 'auto'].includes(key)) throw new Error("无效开关");
  const storageKey = `${feature}${key[0].toUpperCase()}${key.slice(1)}`;
  await chrome.storage.local.set({ [storageKey]: value });
  await configureAutomaticAlarm();
  if (feature === "fingerprint" && key === "enabled") {
    if (!value) await clearFingerprintFromTabs();
    else {
      const { cachedFingerprint } = await chrome.storage.local.get("cachedFingerprint");
      if (cachedFingerprint?.fingerprint) await applyFingerprintToAllowedTabs(cachedFingerprint.fingerprint);
      else await downloadFingerprint(false);
    }
  }
  if (feature === "cookie" && key === "enabled") {
    const config = await settings();
    if (value) {
      const backup = await allAllowedCookies(config.domainAllowlist);
      await chrome.storage.local.set({ cookieBackup: backup });
      const { cachedCookies } = await chrome.storage.local.get("cachedCookies");
      if (cachedCookies) await replaceAllowedCookies(cachedCookieList(cachedCookies, config.domainAllowlist), config.domainAllowlist);
      else await downloadCookies(false);
    } else {
      const { cookieBackup } = await chrome.storage.local.get("cookieBackup");
      await replaceAllowedCookies(cookieBackup || [], config.domainAllowlist);
    }
  }
  await appendLog({ mode: "手动", action: `${feature === "fingerprint" ? "指纹" : "Cookie"}${key === "enabled" ? "总开关" : "自动选项"}`, detail: value ? "开启" : "关闭" });
  return { ok: true, message: "设置已更新" };
}

async function updateBackupForAllowlist(oldList, newList) {
  const { cookieEnabled, cookieBackup = [] } = await chrome.storage.local.get(["cookieEnabled", "cookieBackup"]);
  if (!cookieEnabled) return;
  const removedBackup = cookieBackup.filter((cookie) => domainAllowed(cookie.domain, oldList) && !domainAllowed(cookie.domain, newList));
  const removedCurrent = (await allAllowedCookies(oldList)).filter((cookie) => !domainAllowed(cookie.domain, newList));
  internalCookieWrites += 1;
  suppressCookieEventsUntil = Date.now() + 2000;
  try {
    for (const cookie of removedCurrent) await removeCookie(cookie);
    for (const cookie of removedBackup) await chrome.cookies.set(cookieSetDetails(cookie));
  } finally { internalCookieWrites -= 1; }
  const retained = cookieBackup.filter((cookie) => domainAllowed(cookie.domain, newList));
  const current = await allAllowedCookies(newList);
  const additions = current.filter((cookie) => !domainAllowed(cookie.domain, oldList));
  const map = new Map(retained.map((cookie) => [cookieKey(cookie), cookie]));
  additions.forEach((cookie) => map.set(cookieKey(cookie), cookie));
  await chrome.storage.local.set({ cookieBackup: [...map.values()] });
}

async function reconcileFingerprintAllowlist(oldList, newList) {
  const { fingerprintEnabled, cachedFingerprint } = await chrome.storage.local.get(["fingerprintEnabled", "cachedFingerprint"]);
  if (!fingerprintEnabled) return;
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter((tab) => tab.id && /^https?:/i.test(tab.url || "")).map((tab) => {
    const hostname = new URL(tab.url).hostname;
    if (domainAllowed(hostname, oldList) && !domainAllowed(hostname, newList)) return clearFingerprint(tab.id);
    if (!domainAllowed(hostname, oldList) && domainAllowed(hostname, newList) && cachedFingerprint?.fingerprint) return applyFingerprint(tab.id, cachedFingerprint.fingerprint);
    return Promise.resolve();
  }));
}

async function configureAutomaticAlarm() {
  const [config, state] = await Promise.all([
    chrome.storage.sync.get(DEFAULTS),
    chrome.storage.local.get(STATE_DEFAULTS)
  ]);
  await chrome.alarms.clear("automatic-sync");
  const fingerprintAutomatic = state.fingerprintEnabled && state.fingerprintAuto;
  const cookieAutomatic = state.cookieEnabled && state.cookieAuto;
  if (!fingerprintAutomatic && !cookieAutomatic) return;
  const seconds = Math.max(30, Number(config.autoSyncIntervalSeconds) || 60);
  await chrome.alarms.create("automatic-sync", { periodInMinutes: seconds / 60 });
}

async function getStatus() {
  const [config, state, cache] = await Promise.all([
    chrome.storage.sync.get(DEFAULTS), chrome.storage.local.get(STATE_DEFAULTS),
    chrome.storage.local.get(["cachedFingerprint", "cachedCookies", "fingerprintLastSyncAt", "fingerprintLastUploadAt", "cookieLastSyncAt", "cookieLastUploadAt"])
  ]);
  return { ok: true, configured: Boolean(config.webdavUrl), ...state,
    fingerprintCached: Boolean(cache.cachedFingerprint), cookieCached: Boolean(cache.cachedCookies),
    fingerprintLastSyncAt: cache.fingerprintLastSyncAt || null,
    fingerprintLastUploadAt: cache.fingerprintLastUploadAt || null,
    cookieLastSyncAt: cache.cookieLastSyncAt || null,
    cookieLastUploadAt: cache.cookieLastUploadAt || null };
}

async function clearCache(feature) {
  if (feature === "fingerprint") {
    await chrome.storage.local.remove(["cachedFingerprint", "fingerprintLastSyncAt", "fingerprintLastUploadAt"]);
    await appendLog({ mode: "手动", action: "清空指纹缓存" });
    return { ok: true, message: "指纹缓存已清空；当前已打开页面不会立即变更" };
  }
  if (feature === "cookie") {
    await chrome.storage.local.remove(["cachedCookies", "cookieLastSyncAt", "cookieLastUploadAt"]);
    await appendLog({ mode: "手动", action: "清空 Cookie 缓存" });
    return { ok: true, message: "Cookie 共享缓存已清空；当前浏览器 Cookie 未被改动" };
  }
  throw new Error("未知缓存类型");
}

async function testWebdav() {
  const config = await settings();
  await webdavRequest("PROPFIND", config.webdavUrl);
  await appendLog({ mode: "手动", action: "WebDAV 测试", detail: "连接成功" });
  return { ok: true, message: "WebDAV 连接成功" };
}

function appendLog(entry) {
  logQueue = logQueue.then(async () => {
    const { activityLogs = [] } = await chrome.storage.local.get("activityLogs");
    activityLogs.push({ id: crypto.randomUUID(), time: new Date().toISOString(), ok: entry.ok !== false,
      mode: entry.mode || "系统", action: entry.action || "操作", domains: [...new Set(entry.domains || [])], detail: entry.detail || "" });
    await chrome.storage.local.set({ activityLogs: activityLogs.slice(-300) });
  }).catch(() => {});
  return logQueue;
}

async function runAutomatic(action, operation, domains = []) {
  try { return await operation(); }
  catch (error) {
    await appendLog({ mode: "自动", action, domains, detail: error.message || String(error), ok: false });
    return null;
  }
}

async function getLogs() {
  const { activityLogs = [] } = await chrome.storage.local.get("activityLogs");
  return { ok: true, logs: [...activityLogs].reverse() };
}

async function clearLogs() {
  await chrome.storage.local.set({ activityLogs: [] });
  return { ok: true, message: "日志已清空" };
}
