importScripts("common.js");

const { DEFAULTS, STATE_DEFAULTS, MESSAGE_TYPES, joinUrl, cookieKey, cookieSetDetails, basicAuth, parseDomainAllowlist, domainAllowed } = SharedBrowser;
const SNAPSHOT_MAGIC = new TextEncoder().encode("SBENV001");
let internalCookieWrites = 0;
let suppressCookieEventsUntil = 0;
let cookieUploadTimer;
const pendingCookieDomains = new Set();
const pendingCookieCauses = new Set();
let logQueue = Promise.resolve();
const ActivityLogger = {
  log(level, entry) {
    logQueue = logQueue.then(async () => {
      const { activityLogs = [] } = await chrome.storage.local.get("activityLogs");
      activityLogs.push({ id: crypto.randomUUID(), time: new Date().toISOString(), level, ok: level !== "ERROR" && entry.ok !== false,
        mode: entry.mode || "SYSTEM", action: entry.action || "Operation", reason: entry.reason || "—",
        domains: [...new Set(entry.domains || [])], detail: entry.detail || "" });
      await chrome.storage.local.set({ activityLogs: activityLogs.slice(-300) });
    }).catch(() => {});
    return logQueue;
  },
  info(entry) { return this.log("INFO", entry); },
  warn(entry) { return this.log("WARN", entry); },
  error(entry) { return this.log("ERROR", { ...entry, ok: false }); }
};

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.sync.set(await chrome.storage.sync.get(DEFAULTS));
  await chrome.storage.local.set(await chrome.storage.local.get(STATE_DEFAULTS));
  await configureAutomaticAlarm();
  await chrome.storage.local.remove("activityLogs");
  await ActivityLogger.log("INFO", { mode: "SYSTEM", action: "Extension startup", reason: "Browser lifecycle", detail: "Install or update completed" });
});
chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.local.remove("activityLogs");
  await ActivityLogger.info({ mode: "SYSTEM", action: "Browser startup", reason: "Browser lifecycle" });
  await configureAutomaticAlarm();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse).catch(async (error) => {
    await ActivityLogger.error({ mode: "MANUAL", action: messageOperation(message?.type), reason: "Runtime message", detail: errorLogDetail(error) });
    sendResponse({ ok: false, error: error.message || String(error) });
  });
  return true;
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === "sync" && changes.webdavUrl) {
    if (!String(changes.webdavUrl.newValue || "").trim()) {
      await chrome.storage.local.set({ fingerprintAuto: false, cookieAuto: false });
    }
    await configureAutomaticAlarm();
  }
  if (area === "sync" && changes.domainAllowlist) {
    await updateBackupForAllowlist(changes.domainAllowlist.oldValue || "", changes.domainAllowlist.newValue || "");
    await reconcileFingerprintAllowlist(changes.domainAllowlist.oldValue || "", changes.domainAllowlist.newValue || "");
    await ActivityLogger.info({ mode: "MANUAL", action: "Update global allowlist", reason: "Options storage change", domains: parseDomainAllowlist(changes.domainAllowlist.newValue || "") });
  }
  if (area === "sync" && changes.autoSyncIntervalSeconds) {
    await configureAutomaticAlarm();
    await ActivityLogger.info({ mode: "MANUAL", action: "Update polling interval", reason: "Options storage change", detail: `${changes.autoSyncIntervalSeconds.newValue} seconds` });
  }
});

chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId, url }) => {
  if (frameId !== 0 || !/^https?:/i.test(url)) return;
  const [config, state] = await Promise.all([chrome.storage.sync.get(DEFAULTS), chrome.storage.local.get(STATE_DEFAULTS)]);
  if (!domainAllowed(new URL(url).hostname, config.domainAllowlist)) return;
  if (state.fingerprintEnabled && state.fingerprintAuto) await runAutomatic("Fingerprint Fetch & Apply", "Navigation committed", () => downloadFingerprint(false, "Navigation committed"));
  else if (state.fingerprintEnabled && await applyCachedFingerprint(tabId).catch(() => false)) {
    await ActivityLogger.info({ mode: "AUTO", action: "Fingerprint Apply", reason: "Navigation committed; cached fingerprint", domains: [new URL(url).hostname], detail: "Local cache -> page" });
  }
  if (state.cookieEnabled && state.cookieAuto) await runAutomatic("Cookie Fetch / Upload check", "Navigation committed", () => syncCookiesBidirectional("Navigation committed"));
});

chrome.cookies.onChanged.addListener(({ cookie, cause, removed }) => {
  if (internalCookieWrites || Date.now() < suppressCookieEventsUntil) return;
  Promise.all([chrome.storage.sync.get(DEFAULTS), chrome.storage.local.get(STATE_DEFAULTS)]).then(([config, state]) => {
    if (!state.cookieEnabled || !state.cookieAuto || !domainAllowed(cookie.domain, config.domainAllowlist)) return;
    pendingCookieDomains.add(cookie.domain);
    pendingCookieCauses.add(`${removed ? "Cookie removed" : "Cookie changed"}: ${cookie.domain} (${cause})`);
    clearTimeout(cookieUploadTimer);
    cookieUploadTimer = setTimeout(() => {
      const domains = [...pendingCookieDomains];
      const reason = [...pendingCookieCauses].join("; ");
      pendingCookieDomains.clear();
      pendingCookieCauses.clear();
      runAutomatic("Cookie Upload", reason, () => uploadCookies(false, domains, reason), domains);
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
  const reason = `Scheduled poll (${Math.max(30, Number(config.autoSyncIntervalSeconds) || 60)}s)`;
  if (state.fingerprintEnabled && state.fingerprintAuto) await runAutomatic("Fingerprint Fetch & Apply", reason, () => downloadFingerprint(false, reason));
  if (state.cookieEnabled && state.cookieAuto) await runAutomatic("Cookie Fetch / Upload check", reason, () => syncCookiesBidirectional(reason));
});

async function handleMessage(message) {
  switch (message?.type) {
    case "getStatus": return getStatus();
    case "captureActualFingerprintDetails": {
      const fingerprint = await captureActualFingerprint();
      await ActivityLogger.info({ mode: "MANUAL", action: "Fingerprint Capture", reason: "Popup copy button",
        detail: `Actual local fingerprint; FingerprintJS components: ${fingerprintComponentCount(fingerprint)}` });
      return { ok: true, fingerprint };
    }
    case "getSnapshotExportPreview": return getSnapshotExportPreview();
    case "createSnapshotExport": return createSnapshotExport(message.collected);
    case "inspectSnapshotImport": return inspectSnapshotImport(message.contentBase64);
    case "importSnapshot": return importSnapshot(message.contentBase64);
    case "setMasterState": return setFeatureState(message.feature, "enabled", Boolean(message.value));
    case "setAutomaticState": return setFeatureState(message.feature, "auto", Boolean(message.value));
    case "setFeatureState": return setFeatureState(message.feature, message.key, Boolean(message.value));
    case "uploadFingerprint": return uploadFingerprint(true);
    case "downloadFingerprint": return downloadFingerprint(true);
    case "uploadCookies": return uploadCookies(true);
    case "downloadCookies": return downloadCookies(true);
    case "uploadAllowlist":
    case MESSAGE_TYPES.uploadAllowlist: return uploadAllowlistFile(message.config, message.content);
    case "downloadAllowlist":
    case MESSAGE_TYPES.downloadAllowlist: return downloadAllowlistFile(message.config);
    case "clearCache": return clearCache(message.feature);
    case "getLogs": return getLogs();
    case "clearLogs": return clearLogs();
    case "settingsSaved": await ActivityLogger.info({ mode: "MANUAL", action: "Save settings", reason: "Options save button" }); return { ok: true };
    case "testWebdav": return testWebdav(message.config);
    default: throw new Error("Unknown operation");
  }
}

async function settings() {
  const value = await chrome.storage.sync.get(DEFAULTS);
  if (!value.webdavUrl) throw new Error("Configure a WebDAV URL first");
  return value;
}

async function webdavRequest(method, url, body, allowMissing = false, extraHeaders = {}, configOverride = null) {
  const config = configOverride || await settings();
  const headers = { ...extraHeaders };
  const auth = basicAuth(config.username, config.password);
  if (auth) headers.Authorization = auth;
  if (body !== undefined && !headers["Content-Type"]) headers["Content-Type"] = "application/json; charset=utf-8";
  const response = await fetch(url, { method, headers, body, cache: "no-store" });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`WebDAV ${method} failed: HTTP ${response.status}`);
  return response;
}

async function putJson(url, value) { await webdavRequest("PUT", url, JSON.stringify(value, null, 2)); }
async function getJson(url, allowMissing = false) {
  const response = await webdavRequest("GET", url, undefined, allowMissing);
  if (!response) return null;
  try { return await response.json(); } catch { throw new Error("The remote file is not valid JSON"); }
}

function webdavFormConfig(value) {
  const config = {
    webdavUrl: String(value?.webdavUrl || "").trim().replace(/\/+$/, ""),
    username: String(value?.username || ""),
    password: String(value?.password || "")
  };
  if (!config.webdavUrl) throw new Error("Enter a WebDAV URL first");
  const parsed = new URL(config.webdavUrl);
  if (!/^https?:$/.test(parsed.protocol)) throw new Error("The WebDAV URL must use HTTP or HTTPS");
  return config;
}

function allowlistTransferConfig(value) {
  const config = { ...webdavFormConfig(value), allowlistFile: String(value?.allowlistFile || "").trim() };
  if (!config.allowlistFile) throw new Error("Enter an allowlist file path first");
  return config;
}

async function uploadAllowlistFile(configValue, content) {
  const config = allowlistTransferConfig(configValue);
  const text = String(content ?? "");
  await webdavRequest("PUT", joinUrl(config.webdavUrl, config.allowlistFile), text, false,
    { "Content-Type": "text/plain; charset=utf-8" }, config);
  const domains = parseDomainAllowlist(text);
  await ActivityLogger.info({ mode: "MANUAL", action: "Allowlist Upload", reason: "Options upload button", domains,
    detail: `${domains.length} rules uploaded to ${config.allowlistFile}` });
  return { ok: true, message: "Allowlist uploaded" };
}

async function downloadAllowlistFile(configValue) {
  const config = allowlistTransferConfig(configValue);
  const response = await webdavRequest("GET", joinUrl(config.webdavUrl, config.allowlistFile), undefined, false, {}, config);
  const content = (await response.text()).replace(/^\uFEFF/, "");
  const domains = parseDomainAllowlist(content);
  await ActivityLogger.info({ mode: "MANUAL", action: "Allowlist Fetch", reason: "Options download button", domains,
    detail: `${domains.length} rules fetched from ${config.allowlistFile}` });
  return { ok: true, message: "Allowlist downloaded. Review it, then save the settings.", content };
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
  const groups = Object.create(null);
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
  const results = await Promise.allSettled(candidates.map((tab) => chrome.tabs.sendMessage(tab.id, { type: "captureActualFingerprint" })));
  const fingerprints = results.filter((result) => result.status === "fulfilled" && result.value).map((result) => result.value);
  const complete = fingerprints.find((fingerprint) => fingerprint.fingerprintJS?.result?.components);
  if (complete || fingerprints[0]) return complete || fingerprints[0];
  throw new Error("Open a regular HTTP/HTTPS page first to read the actual browser fingerprint");
}

async function captureEffectiveFingerprint() {
  const { fingerprintEnabled, cachedFingerprint } = await chrome.storage.local.get(["fingerprintEnabled", "cachedFingerprint"]);
  if (fingerprintEnabled && cachedFingerprint?.fingerprint) return cachedFingerprint.fingerprint;
  return captureActualFingerprint();
}

async function sha256Bytes(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function uint64Bytes(value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), false);
  return bytes;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(String(value || ""));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function joinBytes(...parts) {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

function xorBytes(bytes, key) {
  return Uint8Array.from(bytes, (byte, index) => byte ^ key[index % key.length]);
}

function equalBytes(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

function signatureFailure() {
  return new Error("Snapshot signature verification failed");
}

async function getSnapshotExportPreview() {
  const config = await chrome.storage.sync.get(DEFAULTS);
  const [cookies, fingerprint, device] = await Promise.all([
    allAllowedCookies(config.domainAllowlist), captureEffectiveFingerprint(), chrome.runtime.getPlatformInfo()
  ]);
  const timestamp = Date.now();
  const createdAt = new Date(timestamp).toISOString();
  const domains = Object.fromEntries(Object.entries(groupCookiesByDomain(cookies)).map(([domain, domainCookies]) => [domain, {
    schemaVersion: 3, domain, updatedAt: createdAt, cookies: domainCookies
  }]));
  const unsigned = {
    schemaVersion: 1,
    extensionVersion: chrome.runtime.getManifest().version,
    device,
    timestamp,
    data: {
      cookies: { schemaVersion: 3, domains },
      fingerprint: fingerprint ? { schemaVersion: 3, updatedAt: createdAt, fingerprint } : null
    }
  };
  return { ok: true, cookieCount: cookies.length, collected: unsigned };
}

function validateCollectedExport(unsigned) {
  if (!unsigned || unsigned.schemaVersion !== 1 || typeof unsigned.extensionVersion !== "string"
    || !Number.isSafeInteger(unsigned.timestamp) || typeof unsigned.device?.os !== "string" || typeof unsigned.device?.arch !== "string"
    || unsigned.data?.cookies?.schemaVersion !== 3 || !unsigned.data.cookies.domains
    || typeof unsigned.data.cookies.domains !== "object" || Array.isArray(unsigned.data.cookies.domains)
    || !unsigned.data.fingerprint?.fingerprint || typeof unsigned.data.fingerprint.fingerprint !== "object") {
    throw new Error("Invalid export snapshot. Export it again.");
  }
  const cookies = [];
  for (const [domain, domainPayload] of Object.entries(unsigned.data.cookies.domains)) {
    if (domainPayload?.domain !== domain || !Array.isArray(domainPayload.cookies)
      || domainPayload.cookies.some((cookie) => !cookie || cookie.domain !== domain || typeof cookie.name !== "string" || typeof cookie.value !== "string")) {
      throw new Error("Invalid export snapshot. Export it again.");
    }
    cookies.push(...domainPayload.cookies);
  }
  return cookies;
}

async function createSnapshotExport(unsigned) {
  const cookies = validateCollectedExport(unsigned);
  const timestampBytes = uint64Bytes(unsigned.timestamp);
  const unsignedBytes = new TextEncoder().encode(JSON.stringify(unsigned));
  const [signature, xorKey] = await Promise.all([sha256Bytes(unsignedBytes), sha256Bytes(timestampBytes)]);
  const contentBase64 = bytesToBase64(joinBytes(SNAPSHOT_MAGIC, timestampBytes, signature, xorBytes(unsignedBytes, xorKey)));
  await ActivityLogger.info({ mode: "MANUAL", action: "Snapshot Export", reason: "Popup export button",
    domains: Object.keys(unsigned.data.cookies.domains), detail: `${cookies.length} cookies and fingerprint exported` });
  return { ok: true, contentBase64, filename: `shared-browser.snapshot.${unsigned.timestamp}.sbn`, cookieCount: cookies.length };
}

async function decodeSnapshot(contentBase64) {
  try {
    const bytes = base64ToBytes(contentBase64);
    const prefixLength = SNAPSHOT_MAGIC.length + 8 + 32;
    if (bytes.length <= prefixLength || !equalBytes(bytes.subarray(0, SNAPSHOT_MAGIC.length), SNAPSHOT_MAGIC)) throw signatureFailure();
    const timestampOffset = SNAPSHOT_MAGIC.length;
    const timestampBytes = bytes.slice(timestampOffset, timestampOffset + 8);
    const signature = bytes.slice(timestampOffset + 8, prefixLength);
    const encrypted = bytes.subarray(prefixLength);
    const headerTimestampBigInt = new DataView(timestampBytes.buffer).getBigUint64(0, false);
    if (headerTimestampBigInt > BigInt(Number.MAX_SAFE_INTEGER)) throw signatureFailure();
    const headerTimestamp = Number(headerTimestampBigInt);
    const xorKey = await sha256Bytes(timestampBytes);
    const unsignedBytes = xorBytes(encrypted, xorKey);
    if (!equalBytes(signature, await sha256Bytes(unsignedBytes))) throw signatureFailure();
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(unsignedBytes));
    if (payload?.timestamp !== headerTimestamp) throw signatureFailure();
    return payload;
  } catch {
    throw signatureFailure();
  }
}

async function parseSnapshotImport(contentBase64) {
  const payload = await decodeSnapshot(contentBase64);
  const currentSource = typeof payload?.device?.os === "string" && payload.device.os.trim()
    && typeof payload.device.arch === "string" && payload.device.arch.trim();
  if (payload?.schemaVersion !== 1 || !currentSource || !Number.isSafeInteger(payload.timestamp)
    || !payload.data || typeof payload.data !== "object") throw signatureFailure();
  const config = await chrome.storage.sync.get(DEFAULTS);
  if (payload.data.cookies != null) {
    if (payload.data.cookies?.schemaVersion !== 3 || !payload.data.cookies.domains || typeof payload.data.cookies.domains !== "object" || Array.isArray(payload.data.cookies.domains)) {
      throw signatureFailure();
    }
    for (const [domain, domainPayload] of Object.entries(payload.data.cookies.domains)) {
      if (domainPayload?.domain !== domain || !Array.isArray(domainPayload.cookies)
        || domainPayload.cookies.some((cookie) => !cookie || cookie.domain !== domain || typeof cookie.name !== "string" || typeof cookie.value !== "string")) {
        throw signatureFailure();
      }
    }
  }
  const cookies = cachedCookieList(payload.data.cookies, config.domainAllowlist);
  let fingerprint;
  try { fingerprint = payload.data.fingerprint == null ? null : normalizeFingerprintPayload(payload.data.fingerprint); }
  catch { throw signatureFailure(); }
  if (!cookies.length && !fingerprint) throw new Error("The file contains no cookies matching the current allowlist and no fingerprint");
  return { payload, cookies, fingerprint, config };
}

async function inspectSnapshotImport(contentBase64) {
  const { payload, cookies, fingerprint } = await parseSnapshotImport(contentBase64);
  const source = `${payload.device.os}-${payload.device.arch}`;
  return { ok: true, source, timestamp: payload.timestamp, extensionVersion: payload.extensionVersion || "Unknown",
    cookieCount: cookies.length, hasFingerprint: Boolean(fingerprint) };
}

async function importSnapshot(contentBase64) {
  const { payload, cookies, fingerprint, config } = await parseSnapshotImport(contentBase64);
  const importedAt = new Date().toISOString();
  const sourceUpdatedAt = new Date(payload.timestamp).toISOString();
  const values = {};
  if (payload.data.cookies) {
    values.cachedCookies = { schemaVersion: 3, domains: Object.fromEntries(Object.entries(groupCookiesByDomain(cookies)).map(([domain, domainCookies]) => [domain, {
      schemaVersion: 3, domain, updatedAt: sourceUpdatedAt, cookies: domainCookies
    }])) };
    values.cookieLastSyncAt = importedAt;
  }
  if (fingerprint) {
    values.cachedFingerprint = fingerprint;
    values.fingerprintLastSyncAt = importedAt;
  }
  await chrome.storage.local.set(values);
  const state = await chrome.storage.local.get(STATE_DEFAULTS);
  let appliedCookies = 0;
  if (payload.data.cookies && state.cookieEnabled) appliedCookies = await replaceAllowedCookies(cookies, config.domainAllowlist);
  if (fingerprint && state.fingerprintEnabled) await applyFingerprintToAllowedTabs(fingerprint.fingerprint);
  const appliedEnvironment = Boolean((payload.data.cookies && state.cookieEnabled) || (fingerprint && state.fingerprintEnabled));
  const importedItems = `${cookies.length} cookies${fingerprint ? " and a fingerprint" : ""}`;
  await ActivityLogger.info({ mode: "MANUAL", action: appliedEnvironment ? "Snapshot Import & Apply" : "Snapshot Import",
    reason: "Popup import button", domains: [...new Set(cookies.map((cookie) => cookie.domain))],
    detail: `${cookies.length} cookies and ${fingerprint ? "fingerprint" : "no fingerprint"} imported${state.cookieEnabled ? `; ${appliedCookies} cookies applied` : ""}` });
  return { ok: true, message: payload.data.cookies && state.cookieEnabled
    ? `Imported ${importedItems} and applied ${appliedCookies} cookies`
    : `Imported ${importedItems} into the local cache` };
}

function normalizeFingerprintPayload(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Unsupported fingerprint file format");
  if (payload.schemaVersion >= 2 && payload.fingerprint) return { ...payload, schemaVersion: 3 };
  if (payload.schemaVersion === 1 || payload.userAgent || payload.navigator) {
    return { schemaVersion: 3, updatedAt: payload.capturedAt || new Date(0).toISOString(), fingerprint: payload };
  }
  throw new Error("Unsupported fingerprint file format");
}

function fingerprintComponentCount(fingerprint) {
  const components = fingerprint?.fingerprintJS?.result?.components;
  return components && typeof components === "object" ? Object.keys(components).length : 0;
}

async function uploadFingerprint(manual, reason = manual ? "Popup upload button" : "Automatic trigger") {
  const config = await settings();
  const fingerprint = await captureActualFingerprint();
  const payload = { schemaVersion: 3, updatedAt: new Date().toISOString(), fingerprint };
  await putJson(joinUrl(config.webdavUrl, config.fingerprintFile), payload);
  await chrome.storage.local.set({ cachedFingerprint: payload, fingerprintLastUploadAt: new Date().toISOString() });
  const { fingerprintEnabled } = await chrome.storage.local.get(STATE_DEFAULTS);
  if (fingerprintEnabled) await applyFingerprintToAllowedTabs(fingerprint);
  const componentCount = fingerprintComponentCount(fingerprint);
  const componentDetail = componentCount ? `; FingerprintJS components: ${componentCount}` : "; FingerprintJS global API not detected";
  await ActivityLogger.info({ mode: manual ? "MANUAL" : "AUTO", action: fingerprintEnabled ? "Fingerprint Upload & Apply" : "Fingerprint Upload", reason, detail: `${fingerprintEnabled ? "Actual fingerprint -> remote, cache, and allowed pages" : "Actual fingerprint -> remote and local cache"}${componentDetail}` });
  return { ok: true, message: manual
    ? componentCount ? `Actual fingerprint uploaded with ${componentCount} FingerprintJS components` : "Actual fingerprint uploaded; no global FingerprintJS components were detected on the current page"
    : "Actual fingerprint uploaded automatically" };
}

async function downloadFingerprint(manual, reason = manual ? "Popup Fetch button" : "Automatic trigger") {
  const config = await settings();
  const payload = await getJson(joinUrl(config.webdavUrl, config.fingerprintFile), !manual);
  if (!payload) {
    await ActivityLogger.warn({ mode: manual ? "MANUAL" : "AUTO", action: "Fingerprint Fetch", reason, detail: "No remote cache" });
    return { ok: true, message: "No remote fingerprint cache is available" };
  }
  const normalized = normalizeFingerprintPayload(payload);
  await chrome.storage.local.set({ cachedFingerprint: normalized });
  await chrome.storage.local.set({ fingerprintLastSyncAt: new Date().toISOString() });
  const { fingerprintEnabled } = await chrome.storage.local.get(STATE_DEFAULTS);
  if (fingerprintEnabled) await applyFingerprintToAllowedTabs(normalized.fingerprint);
  await ActivityLogger.info({ mode: manual ? "MANUAL" : "AUTO", action: fingerprintEnabled ? "Fingerprint Fetch & Apply" : "Fingerprint Fetch", reason, detail: fingerprintEnabled ? "Remote -> cache -> allowed pages" : "Remote -> local cache" });
  return { ok: true, message: fingerprintEnabled ? "Remote fingerprint loaded and applied" : "Remote fingerprint loaded into the local cache" };
}

async function applyCachedFingerprint(tabId) {
  const { cachedFingerprint } = await chrome.storage.local.get("cachedFingerprint");
  if (!cachedFingerprint?.fingerprint) return false;
  await applyFingerprint(tabId, cachedFingerprint.fingerprint);
  return true;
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
  const includedRules = rules.filter((rule) => !rule.startsWith("!"));
  const queryAll = includedRules.includes(".");
  const queries = queryAll ? [chrome.cookies.getAll(localStoreId ? { storeId: localStoreId } : {})] : includedRules.flatMap((rule) => {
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

function diffCookies(before, after) {
  const beforeMap = new Map(before.map((cookie) => [cookieKey(cookie), cookie]));
  const afterMap = new Map(after.map((cookie) => [cookieKey(cookie), cookie]));
  let added = 0;
  let removed = 0;
  let updated = 0;
  for (const [key, cookie] of afterMap) {
    if (!beforeMap.has(key)) added += 1;
    else if (comparableCookies([beforeMap.get(key)]) !== comparableCookies([cookie])) updated += 1;
  }
  for (const key of beforeMap.keys()) if (!afterMap.has(key)) removed += 1;
  return { added, removed, updated };
}

function changedCookieDomains(before, after) {
  const beforeGroups = groupCookiesByDomain(before);
  const afterGroups = groupCookiesByDomain(after);
  return [...new Set([...Object.keys(beforeGroups), ...Object.keys(afterGroups)])]
    .filter((domain) => comparableCookies(beforeGroups[domain] || []) !== comparableCookies(afterGroups[domain] || []));
}

function cookieDiffDetail(diff, suffix = "") {
  return `Added: ${diff.added}, Removed: ${diff.removed}, Updated: ${diff.updated}${suffix ? `; ${suffix}` : ""}`;
}

async function uploadCookies(manual, changedDomains = null, reason = manual ? "Popup upload button" : "Automatic trigger") {
  const config = await settings();
  const cookies = await allAllowedCookies(config.domainAllowlist);
  await ensureCookieDirectory(config);
  const localGroups = groupCookiesByDomain(cookies);
  const remoteDomains = manual ? await listRemoteCookieDomains(config) : [];
  const domains = new Set(changedDomains || [...Object.keys(localGroups), ...remoteDomains]);
  const timestamp = new Date().toISOString();
  const { cachedCookies } = await chrome.storage.local.get("cachedCookies");
  const cache = normalizeCookieCache(cachedCookies);
  const remoteDomainSet = new Set(remoteDomains);
  const changedDomainsForLog = [...domains].filter((domain) => !remoteDomainSet.has(domain) || !cache.domains[domain]
    || comparableCookies(localGroups[domain] || []) !== comparableCookies(cache.domains[domain].cookies || []));
  const uploadDiff = changedDomainsForLog.reduce((total, domain) => {
    const diff = diffCookies(cache.domains[domain]?.cookies || [], localGroups[domain] || []);
    total.added += diff.added; total.removed += diff.removed; total.updated += diff.updated;
    return total;
  }, { added: 0, removed: 0, updated: 0 });
  for (const domain of domains) {
    if (!domainAllowed(domain, config.domainAllowlist)) continue;
    const payload = { schemaVersion: 3, domain, updatedAt: timestamp, cookies: localGroups[domain] || [] };
    await putJson(joinUrl(config.webdavUrl, config.cookieDirectory, `${domain}.json`), payload);
    cache.domains[domain] = payload;
  }
  await chrome.storage.local.set({ cachedCookies: cache, cookieLastUploadAt: timestamp });
  await ActivityLogger.info({ mode: manual ? "MANUAL" : "AUTO", action: "Cookie Upload", reason, domains: changedDomainsForLog,
    detail: cookieDiffDetail(uploadDiff, `${cookies.length} cookies inspected`) });
  return { ok: true, message: `${manual ? "Uploaded" : "Automatically uploaded"} ${cookies.length} cookies across ${Object.keys(localGroups).length} domains` };
}

async function downloadCookies(manual, reason = manual ? "Popup Fetch button" : "Automatic trigger") {
  const config = await settings();
  const { cachedCookies, cookieEnabled } = await chrome.storage.local.get(["cachedCookies", "cookieEnabled"]);
  const cache = normalizeCookieCache(cachedCookies);
  const remoteDomains = await listRemoteCookieDomains(config);
  if (!remoteDomains.length) {
    await ActivityLogger.warn({ mode: manual ? "MANUAL" : "AUTO", action: "Cookie Fetch", reason,
      detail: cookieDiffDetail({ added: 0, removed: 0, updated: 0 }, "No remote files matching allowlist") });
    return { ok: true, message: "No remote cookie cache matches the allowlist" };
  }
  let adopted = 0;
  const adoptedDomains = [];
  const fetchDiff = { added: 0, removed: 0, updated: 0 };
  for (const domain of remoteDomains) {
    const remote = await getJson(joinUrl(config.webdavUrl, config.cookieDirectory, `${domain}.json`), true);
    if (!remote) continue;
    if (!Array.isArray(remote.cookies) || remote.domain !== domain) throw new Error(`Remote cookie file ${domain}.json has an invalid format`);
    const payload = { ...remote, cookies: remote.cookies.filter((cookie) => cookie.domain === domain && domainAllowed(cookie.domain, config.domainAllowlist)) };
    const local = cache.domains[domain];
    if (!manual && local?.updatedAt && Date.parse(payload.updatedAt || 0) <= Date.parse(local.updatedAt || 0)) continue;
    const diff = diffCookies(local?.cookies || [], payload.cookies);
    fetchDiff.added += diff.added; fetchDiff.removed += diff.removed; fetchDiff.updated += diff.updated;
    cache.domains[domain] = payload;
    adopted += 1;
    if (diff.added || diff.removed || diff.updated) adoptedDomains.push(domain);
  }
  if (!adopted) {
    await ActivityLogger.info({ mode: manual ? "MANUAL" : "AUTO", action: "Cookie Fetch", reason,
      detail: cookieDiffDetail({ added: 0, removed: 0, updated: 0 }, "Local cache is up to date") });
    return { ok: true, message: "Local cookies are already up to date" };
  }
  await chrome.storage.local.set({ cookieLastSyncAt: new Date().toISOString() });
  await chrome.storage.local.set({ cachedCookies: cache });
  const cookieList = cachedCookieList(cache, config.domainAllowlist);
  if (cookieEnabled) {
    const applied = await replaceAllowedCookies(cookieList, config.domainAllowlist);
    await ActivityLogger.info({ mode: manual ? "MANUAL" : "AUTO", action: "Cookie Fetch & Apply", reason, domains: adoptedDomains,
      detail: cookieDiffDetail(fetchDiff, `${applied} cookies applied`) });
    return { ok: true, message: `Loaded ${adopted} domains and applied ${applied} cookies` };
  }
  await ActivityLogger.info({ mode: manual ? "MANUAL" : "AUTO", action: "Cookie Fetch", reason, domains: adoptedDomains,
    detail: cookieDiffDetail(fetchDiff, "Fetched to cache; master switch off") });
  return { ok: true, message: `Loaded ${adopted} domains into the local cache; browser cookies were not changed` };
}

async function replaceAllowedCookies(cookies, allowlist) {
  internalCookieWrites += 1;
  suppressCookieEventsUntil = Date.now() + 2000;
  let applied = 0;
  const failures = [];
  const validCookies = [...new Map(cookies
    .filter((cookie) => !cookie.expirationDate || cookie.expirationDate > Date.now() / 1000)
    .map((cookie) => [cookieKey(cookie), cookie])).values()];
  let targetStoreId;
  try {
    targetStoreId = await activeCookieStoreId();
    const current = await allAllowedCookies(allowlist, targetStoreId);
    for (const cookie of current) {
      try {
        const result = await removeCookie(cookie);
        if (!result) failures.push(`${cookie.domain} ${cookie.name}: remove failed`);
      } catch (error) {
        failures.push(`${cookie.domain} ${cookie.name}: remove failed: ${error.message}`);
      }
    }
    for (const cookie of validCookies) {
      try {
        const result = await chrome.cookies.set(cookieSetDetails(cookie, targetStoreId));
        if (!result) failures.push(`${cookie.domain} ${cookie.name}`);
        else applied += 1;
      } catch (error) {
        failures.push(`${cookie.domain} ${cookie.name}: ${error.message}`);
      }
    }
  } finally {
    suppressCookieEventsUntil = Date.now() + 2000;
    internalCookieWrites -= 1;
  }
  if (failures.length) throw new Error(`Failed to replace ${failures.length} cookies: ${failures.slice(0, 3).join("; ")}`);
  const written = await allAllowedCookies(allowlist, targetStoreId);
  const writtenMap = new Map(written.map((cookie) => [cookieKey(cookie), cookie.value]));
  const targetKeys = new Set(validCookies.map(cookieKey));
  const missing = validCookies.filter((cookie) => writtenMap.get(cookieKey(cookie)) !== cookie.value);
  const unexpected = written.filter((cookie) => !targetKeys.has(cookieKey(cookie)));
  if (missing.length || unexpected.length) {
    const examples = [...missing, ...unexpected].slice(0, 3).map((cookie) => `${cookie.domain} ${cookie.name}`).join("；");
    throw new Error(`Cookie replacement verification failed: ${missing.length} missing, ${unexpected.length} unexpected${examples ? `: ${examples}` : ""}`);
  }
  return applied;
}

async function removeCookie(cookie) {
  const domain = cookie.domain.replace(/^\./, "");
  const url = `${cookie.secure ? "https" : "http"}://${domain}${cookie.path || "/"}`;
  return chrome.cookies.remove({ url, name: cookie.name, storeId: cookie.storeId });
}

async function syncCookiesBidirectional(reason = "Automatic trigger") {
  const config = await settings();
  await downloadCookies(false, reason);
  const current = await allAllowedCookies(config.domainAllowlist);
  const { cachedCookies } = await chrome.storage.local.get("cachedCookies");
  const cached = cachedCookieList(cachedCookies, config.domainAllowlist);
  if (comparableCookies(current) !== comparableCookies(cached)) {
    return uploadCookies(false, changedCookieDomains(cached, current), reason);
  }
  return { ok: true, message: "Cookies are already up to date" };
}

async function setFeatureState(feature, key, value) {
  if (!['fingerprint', 'cookie'].includes(feature) || !['enabled', 'auto'].includes(key)) throw new Error("Invalid switch");
  const storageKey = `${feature}${key[0].toUpperCase()}${key.slice(1)}`;
  const previous = await chrome.storage.local.get({ [storageKey]: false });
  if (previous[storageKey] === value) return { ok: true, message: "Setting unchanged" };
  const webdavConfigured = Boolean((await chrome.storage.sync.get("webdavUrl")).webdavUrl);
  if (key === "auto" && value && !webdavConfigured) throw new Error("Configure WebDAV first");

  let cookieBackup;
  if (key === "enabled" && value) {
    if (feature === "cookie") {
      const config = await chrome.storage.sync.get(DEFAULTS);
      cookieBackup = await allAllowedCookies(config.domainAllowlist);
    }
    if (webdavConfigured) {
      const reason = "Master switch enabled; WebDAV configured";
      if (feature === "fingerprint") await downloadFingerprint(true, reason);
      else await downloadCookies(true, reason);
    }
  }

  await chrome.storage.local.set({ [storageKey]: value });
  await configureAutomaticAlarm();
  if (feature === "fingerprint" && key === "enabled") {
    if (!value) {
      await clearFingerprintFromTabs();
      await ActivityLogger.info({ mode: "MANUAL", action: "Fingerprint Restore", reason: "Master switch disabled", detail: "Original page-visible fingerprint restored" });
    }
    else {
      const { cachedFingerprint } = await chrome.storage.local.get("cachedFingerprint");
      if (cachedFingerprint?.fingerprint) {
        await applyFingerprintToAllowedTabs(cachedFingerprint.fingerprint);
        await ActivityLogger.info({ mode: "MANUAL", action: "Fingerprint Apply",
          reason: webdavConfigured ? "Master switch enabled; fetched cache" : "Master switch enabled; local cache",
          detail: "Local cache -> all allowed pages" });
      }
    }
  }
  if (feature === "fingerprint" && key === "auto" && value) {
    const { fingerprintEnabled } = await chrome.storage.local.get("fingerprintEnabled");
    if (fingerprintEnabled && webdavConfigured) {
      await runAutomatic("Fingerprint Fetch & Apply", "Automatic option enabled while master switch active",
        () => downloadFingerprint(false, "Automatic option enabled while master switch active"));
    }
  }
  if (feature === "cookie" && key === "enabled") {
    const config = await chrome.storage.sync.get(DEFAULTS);
    if (value) {
      const backup = cookieBackup || [];
      await chrome.storage.local.set({ cookieBackup: backup });
      await ActivityLogger.info({ mode: "MANUAL", action: "Cookie Backup", reason: "Master switch enabled", domains: [...new Set(backup.map((cookie) => cookie.domain))], detail: `${backup.length} cookies backed up` });
      const { cachedCookies } = await chrome.storage.local.get("cachedCookies");
      const cachedList = cachedCookies ? cachedCookieList(cachedCookies, config.domainAllowlist) : [];
      const applyDiff = diffCookies(backup, cachedList);
      const applied = cachedCookies ? await replaceAllowedCookies(cachedList, config.domainAllowlist) : 0;
      if (cachedCookies) {
        await ActivityLogger.info({ mode: "MANUAL", action: "Cookie Apply",
          reason: webdavConfigured ? "Master switch enabled; fetched cache" : "Master switch enabled; local cache",
          domains: changedCookieDomains(backup, cachedList), detail: cookieDiffDetail(applyDiff, `${applied} cookies applied`) });
      }
    } else {
      const { cookieBackup } = await chrome.storage.local.get("cookieBackup");
      const backup = cookieBackup || [];
      const shared = await allAllowedCookies(config.domainAllowlist);
      const restoreDiff = diffCookies(shared, backup);
      const applied = await replaceAllowedCookies(backup, config.domainAllowlist);
      await ActivityLogger.info({ mode: "MANUAL", action: "Cookie Restore", reason: "Master switch disabled",
        domains: changedCookieDomains(shared, backup), detail: cookieDiffDetail(restoreDiff, `${applied} backup cookies restored`) });
    }
  }
  if (feature === "cookie" && key === "auto" && value) {
    const { cookieEnabled } = await chrome.storage.local.get("cookieEnabled");
    if (cookieEnabled && webdavConfigured) {
      await runAutomatic("Cookie Fetch / Upload check", "Automatic option enabled while master switch active",
        () => syncCookiesBidirectional("Automatic option enabled while master switch active"));
    }
  }
  return { ok: true, message: "Setting updated" };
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
  if (removedBackup.length) {
    await ActivityLogger.info({ mode: "MANUAL", action: "Cookie Restore", reason: "Global allowlist removed domains",
      domains: [...new Set(removedBackup.map((cookie) => cookie.domain))], detail: `${removedBackup.length} cookies restored before backup removal` });
  }
  const retained = cookieBackup.filter((cookie) => domainAllowed(cookie.domain, newList));
  const current = await allAllowedCookies(newList);
  const additions = current.filter((cookie) => !domainAllowed(cookie.domain, oldList));
  const map = new Map(retained.map((cookie) => [cookieKey(cookie), cookie]));
  additions.forEach((cookie) => map.set(cookieKey(cookie), cookie));
  await chrome.storage.local.set({ cookieBackup: [...map.values()] });
  if (additions.length) {
    await ActivityLogger.info({ mode: "MANUAL", action: "Cookie Backup", reason: "Global allowlist added domains",
      domains: [...new Set(additions.map((cookie) => cookie.domain))], detail: `${additions.length} cookies added to backup` });
  }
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
  if (!config.webdavUrl) return;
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
    await ActivityLogger.info({ mode: "MANUAL", action: "Clear fingerprint cache", reason: "Popup cache link" });
    return { ok: true, message: "Fingerprint cache cleared; currently open pages will not change immediately" };
  }
  if (feature === "cookie") {
    await chrome.storage.local.remove(["cachedCookies", "cookieLastSyncAt", "cookieLastUploadAt"]);
    await ActivityLogger.info({ mode: "MANUAL", action: "Clear Cookie cache", reason: "Popup cache link" });
    return { ok: true, message: "Shared cookie cache cleared; current browser cookies were not changed" };
  }
  throw new Error("Unknown cache type");
}

async function testWebdav(configValue) {
  const config = configValue ? webdavFormConfig(configValue) : await settings();
  await webdavRequest("PROPFIND", config.webdavUrl, undefined, false, {}, config);
  await ActivityLogger.info({ mode: "MANUAL", action: "WebDAV test", reason: "Options test button", detail: "Connection successful" });
  return { ok: true, message: "WebDAV connection successful" };
}

async function runAutomatic(action, reason, operation, domains = []) {
  try { return await operation(); }
  catch (error) {
    await ActivityLogger.error({ mode: "AUTO", action, reason, domains, detail: errorLogDetail(error) });
    return null;
  }
}

function errorLogDetail(error) {
  const value = error?.message || String(error);
  if (!/[\u3400-\u9fff]/.test(value)) return value;
  const http = value.match(/HTTP\s+\d+/i)?.[0];
  return `Operation failed${http ? ` (${http.toUpperCase()})` : ""}`;
}

function messageOperation(type) {
  const operation = ({ uploadFingerprint: "Fingerprint Upload", downloadFingerprint: "Fingerprint Fetch", uploadCookies: "Cookie Upload",
    captureActualFingerprintDetails: "Fingerprint Capture",
    downloadCookies: "Cookie Fetch", uploadAllowlist: "Allowlist Upload", uploadAllowlistFile: "Allowlist Upload",
    downloadAllowlist: "Allowlist Fetch", downloadAllowlistFile: "Allowlist Fetch",
    setMasterState: "Update master state", setAutomaticState: "Update automatic state",
    setFeatureState: "Update feature state", clearCache: "Clear cache",
    testWebdav: "WebDAV test", settingsSaved: "Save settings", clearLogs: "Clear logs", getLogs: "Read logs" })[type];
  if (operation) return operation;
  const phrase = String(type || "Unknown operation").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
  return phrase ? phrase[0].toUpperCase() + phrase.slice(1) : "Unknown operation";
}

async function getLogs() {
  const { activityLogs = [] } = await chrome.storage.local.get("activityLogs");
  return { ok: true, logs: [...activityLogs].reverse() };
}

async function clearLogs() {
  await chrome.storage.local.set({ activityLogs: [] });
  return { ok: true, message: "Activity log cleared" };
}
