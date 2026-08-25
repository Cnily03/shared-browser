const fields = ["webdavUrl", "username", "password", "fingerprintFile", "cookieDirectory", "allowlistFile", "domainAllowlist", "autoSyncIntervalSeconds"];
const toast = new ToastManager();
const testButton = document.querySelector("#test");
const saveButton = document.querySelector('#form button[type="submit"]');
const refreshLogsButton = document.querySelector("#refreshLogs");
const clearLogsButton = document.querySelector("#clearLogs");
const webdavUrl = document.querySelector("#webdavUrl");
const allowlistFile = document.querySelector("#allowlistFile");
const allowlistButtons = [document.querySelector("#uploadAllowlist"), document.querySelector("#downloadAllowlist")];
let allowlistTransferBusy = false;
let testStateTimer;
document.querySelector("#optionsVersion").textContent = `v${chrome.runtime.getManifest().version}`;

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function formatFullTime(value) {
  const date = new Date(value);
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function closeSnapshotActionTab() {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id) {
      await chrome.tabs.remove(tab.id);
      return;
    }
  } catch {}
  window.close();
}

function selectSnapshotFile() {
  return new Promise((resolve) => {
    const prompt = document.createElement("label");
    prompt.className = "snapshot-import-prompt";
    prompt.hidden = true;
    const text = document.createElement("span");
    text.textContent = "选择快照文件";
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".sbn,application/octet-stream";
    let settled = false;
    const fallbackTimer = setTimeout(() => { prompt.hidden = false; }, 500);
    const finish = (file) => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      prompt.remove();
      resolve(file || null);
    };
    input.addEventListener("change", () => finish(input.files?.[0]), { once: true });
    input.addEventListener("cancel", () => finish(null), { once: true });
    window.addEventListener("focus", () => setTimeout(() => finish(input.files?.[0]), 250), { once: true });
    prompt.append(text, input);
    document.body.append(prompt);
    input.click();
  });
}

async function exportSnapshotFromAction() {
  const preview = await chrome.runtime.sendMessage({ type: "getSnapshotExportPreview" });
  if (!preview?.ok) throw new Error(preview?.error || "无法读取导出数量");
  if (!confirm(`将导出当前浏览器生效中的 ${preview.cookieCount} 个 Cookie 和指纹`)) return;
  const result = await chrome.runtime.sendMessage({ type: "createSnapshotExport", collected: preview.collected });
  if (!result?.ok) throw new Error(result?.error || "导出失败");
  const url = URL.createObjectURL(new Blob([base64ToBytes(result.contentBase64)], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = result.filename;
  link.click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  URL.revokeObjectURL(url);
}

async function importSnapshotFromAction() {
  const file = await selectSnapshotFile();
  if (!file) return;
  const contentBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  const preview = await chrome.runtime.sendMessage({ type: "inspectSnapshotImport", contentBase64 });
  if (!preview?.ok) throw new Error(preview?.error || "导入文件无效");
  const fingerprintLabel = preview.hasFingerprint ? "和指纹" : "（不含指纹）";
  if (!confirm(`将导入来自 ${preview.source}（创建于 ${formatFullTime(preview.timestamp)}，扩展版本 ${preview.extensionVersion}）的 ${preview.cookieCount} 个 Cookie ${fingerprintLabel}`)) return;
  const result = await chrome.runtime.sendMessage({ type: "importSnapshot", contentBase64 });
  if (!result?.ok) throw new Error(result?.error || "导入失败");
}

async function runSnapshotAction() {
  const action = new URL(location.href).searchParams.get("action");
  if (!["snapshot.import", "snapshot.export"].includes(action)) return;
  try {
    if (action === "snapshot.import") await importSnapshotFromAction();
    else await exportSnapshotFromAction();
  } catch (error) {
    alert(error.message || String(error));
  } finally {
    await closeSnapshotActionTab();
  }
}

async function load() {
  const values = await chrome.storage.sync.get(SharedBrowser.DEFAULTS);
  fields.forEach((name) => { document.querySelector(`#${name}`).value = values[name]; });
  updateAllowlistButtons();
}

function updateAllowlistButtons() {
  const webdavConfigured = Boolean(webdavUrl.value.trim());
  const disabled = allowlistTransferBusy || !webdavConfigured || !allowlistFile.value.trim();
  allowlistButtons.forEach((button) => { button.disabled = disabled; });
  if (!testButton.classList.contains("is-testing")) testButton.disabled = !webdavConfigured;
}

function currentWebdavConfig() {
  return Object.fromEntries(["webdavUrl", "username", "password"]
    .map((name) => [name, document.querySelector(`#${name}`).value.trim()]));
}

function currentAllowlistTransferConfig() {
  return { ...currentWebdavConfig(), allowlistFile: allowlistFile.value.trim() };
}

function setTestButtonState(state, duration = 0) {
  clearTimeout(testStateTimer);
  testButton.classList.remove("is-testing", "is-success", "is-error");
  if (state) testButton.classList.add(`is-${state}`);
  testButton.disabled = state === "testing" || !webdavUrl.value.trim();
  if (duration) testStateTimer = setTimeout(() => setTestButtonState(""), duration);
}

function setRemoteButtonLoading(button, loading) {
  button.classList.toggle("is-loading", loading);
  if (loading) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
}

async function transferAllowlist(type) {
  if (!allowlistFile.value.trim()) return;
  const button = document.querySelector(type === "upload" ? "#uploadAllowlist" : "#downloadAllowlist");
  allowlistTransferBusy = true;
  setRemoteButtonLoading(button, true);
  updateAllowlistButtons();
  try {
    const request = { type: type === "upload" ? SharedBrowser.MESSAGE_TYPES.uploadAllowlist : SharedBrowser.MESSAGE_TYPES.downloadAllowlist,
      config: currentAllowlistTransferConfig() };
    if (type === "upload") request.content = document.querySelector("#domainAllowlist").value;
    const result = await chrome.runtime.sendMessage(request);
    if (!result?.ok && result?.error === "未知操作") throw new Error("扩展后台版本尚未更新，请重新加载扩展后再试");
    if (!result?.ok) throw new Error(result?.error || "白名单远程操作失败");
    if (type === "download") document.querySelector("#domainAllowlist").value = result.content;
    toast.success(result.message);
  } catch (error) {
    toast.error(error.message);
  } finally {
    allowlistTransferBusy = false;
    setRemoteButtonLoading(button, false);
    updateAllowlistButtons();
  }
}

async function save(event) {
  event?.preventDefault();
  saveButton.disabled = true;
  try {
    const values = Object.fromEntries(fields.map((name) => [name, document.querySelector(`#${name}`).value.trim()]));
    if (values.webdavUrl) {
      const parsed = new URL(values.webdavUrl);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error("WebDAV 地址必须使用 HTTP 或 HTTPS");
      values.webdavUrl = values.webdavUrl.replace(/\/+$/, "");
    }
    values.domainAllowlist = SharedBrowser.parseDomainAllowlist(values.domainAllowlist).join("\n");
    values.autoSyncIntervalSeconds = Math.max(30, Number(values.autoSyncIntervalSeconds) || 60);
    await chrome.storage.sync.set(values);
    await chrome.runtime.sendMessage({ type: "settingsSaved" });
    toast.success("设置已保存");
  } catch (error) {
    throw error;
  } finally {
    saveButton.disabled = false;
  }
}

document.querySelector("#form").addEventListener("submit", (event) => {
  save(event).catch((error) => toast.error(error.message));
});
testButton.addEventListener("click", async () => {
  setTestButtonState("testing");
  try {
    const result = await chrome.runtime.sendMessage({ type: "testWebdav", config: currentWebdavConfig() });
    if (!result?.ok) throw new Error(result?.error || "WebDAV 连接测试失败");
    toast.success("连接成功");
    setTestButtonState("success", 3000);
  } catch (error) {
    toast.error(error.message);
    setTestButtonState("error", 1000);
  }
});
allowlistFile.addEventListener("input", updateAllowlistButtons);
webdavUrl.addEventListener("input", updateAllowlistButtons);
document.querySelector("#uploadAllowlist").addEventListener("click", () => transferAllowlist("upload"));
document.querySelector("#downloadAllowlist").addEventListener("click", () => transferAllowlist("download"));

async function loadLogs() {
  const result = await chrome.runtime.sendMessage({ type: "getLogs" });
  if (!result?.ok) throw new Error(result?.error || "日志读取失败");
  const list = document.querySelector("#logList");
  list.replaceChildren();
  if (!result.logs.length) {
    const empty = document.createElement("p");
    empty.className = "log-empty";
    empty.textContent = "本次启动暂无日志";
    list.append(empty);
    return;
  }
  for (const entry of result.logs) {
    const row = document.createElement("div");
    row.className = `log-row${entry.ok ? "" : " log-error"}`;
    const time = document.createElement("time");
    time.dateTime = entry.time;
    time.textContent = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(entry.time));
    const mode = document.createElement("span");
    mode.textContent = entry.mode || "SYSTEM";
    const operation = document.createElement("span");
    operation.textContent = entry.action || "Operation";
    const level = document.createElement("span");
    level.className = `log-level level-${String(entry.level || "INFO").toLowerCase()}`;
    level.textContent = entry.level || "INFO";
    const domains = document.createElement("span");
    domains.textContent = entry.domains?.length ? entry.domains.join(", ") : "—";
    const reason = document.createElement("span");
    reason.textContent = entry.reason || "—";
    const details = document.createElement("span");
    details.textContent = entry.detail || "—";
    row.append(time, level, mode, operation, domains, reason, details);
    list.append(row);
  }
}

refreshLogsButton.addEventListener("click", async () => {
  refreshLogsButton.disabled = true;
  try { await loadLogs(); }
  catch (error) { toast.error(error.message); }
  finally { refreshLogsButton.disabled = false; }
});
clearLogsButton.addEventListener("click", async () => {
  clearLogsButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "clearLogs" });
    if (!result?.ok) throw new Error(result?.error || "活动日志清空失败");
    await loadLogs();
    toast.success("活动日志已清空");
  } catch (error) { toast.error(error.message); }
  finally { clearLogsButton.disabled = false; }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.activityLogs) loadLogs().catch((error) => toast.error(error.message));
});
load().catch((error) => toast.error(error.message));
loadLogs().catch((error) => {
  const empty = document.createElement("p");
  empty.className = "log-empty";
  empty.textContent = "日志暂不可用";
  document.querySelector("#logList").replaceChildren(empty);
  toast.error(error.message);
});
runSnapshotAction();
