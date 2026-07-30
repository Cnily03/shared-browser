const fields = ["webdavUrl", "username", "password", "fingerprintFile", "cookieDirectory", "allowlistFile", "domainAllowlist", "autoSyncIntervalSeconds"];
const message = document.querySelector("#message");
const testMessage = document.querySelector("#testMessage");
const testButton = document.querySelector("#test");
const allowlistFile = document.querySelector("#allowlistFile");
const allowlistButtons = [document.querySelector("#uploadAllowlist"), document.querySelector("#downloadAllowlist")];
let allowlistTransferBusy = false;
let testStateTimer;
document.querySelector("#optionsVersion").textContent = `v${chrome.runtime.getManifest().version}`;

async function load() {
  const values = await chrome.storage.sync.get(SharedBrowser.DEFAULTS);
  fields.forEach((name) => { document.querySelector(`#${name}`).value = values[name]; });
  updateAllowlistButtons();
}

function updateAllowlistButtons() {
  const disabled = allowlistTransferBusy || !allowlistFile.value.trim();
  allowlistButtons.forEach((button) => { button.disabled = disabled; });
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
  testButton.disabled = state === "testing";
  if (duration) testStateTimer = setTimeout(() => setTestButtonState(""), duration);
}

async function transferAllowlist(type) {
  if (!allowlistFile.value.trim()) return;
  allowlistTransferBusy = true;
  updateAllowlistButtons();
  message.className = "";
  message.textContent = type === "upload" ? "正在上传白名单…" : "正在下载白名单…";
  try {
    const request = { type: type === "upload" ? "uploadAllowlistFile" : "downloadAllowlistFile", config: currentAllowlistTransferConfig() };
    if (type === "upload") request.content = document.querySelector("#domainAllowlist").value;
    const result = await chrome.runtime.sendMessage(request);
    if (!result?.ok) throw new Error(result?.error || "白名单远程操作失败");
    if (type === "download") document.querySelector("#domainAllowlist").value = result.content;
    message.className = "success";
    message.textContent = result.message;
  } catch (error) {
    message.className = "error";
    message.textContent = error.message;
  } finally {
    allowlistTransferBusy = false;
    updateAllowlistButtons();
  }
}

async function save(event) {
  event?.preventDefault();
  const values = Object.fromEntries(fields.map((name) => [name, document.querySelector(`#${name}`).value.trim()]));
  const parsed = new URL(values.webdavUrl);
  if (!/^https?:$/.test(parsed.protocol)) throw new Error("WebDAV 地址必须使用 HTTP 或 HTTPS");
  values.webdavUrl = values.webdavUrl.replace(/\/+$/, "");
  values.domainAllowlist = SharedBrowser.parseDomainAllowlist(values.domainAllowlist).join("\n");
  values.autoSyncIntervalSeconds = Math.max(30, Number(values.autoSyncIntervalSeconds) || 60);
  await chrome.storage.sync.set(values);
  await chrome.runtime.sendMessage({ type: "settingsSaved" });
  message.className = "success";
  message.textContent = "设置已保存";
}

document.querySelector("#form").addEventListener("submit", (event) => {
  save(event).catch((error) => { message.className = "error"; message.textContent = error.message; });
});
testButton.addEventListener("click", async () => {
  setTestButtonState("testing");
  testMessage.className = "";
  testMessage.textContent = "";
  try {
    const result = await chrome.runtime.sendMessage({ type: "testWebdav", config: currentWebdavConfig() });
    if (!result?.ok) throw new Error(result?.error || "WebDAV 连接测试失败");
    testMessage.className = "success";
    testMessage.textContent = "连接成功";
    setTestButtonState("success", 3000);
  } catch (error) {
    testMessage.className = "error";
    testMessage.textContent = error.message;
    setTestButtonState("error", 1000);
  }
});
allowlistFile.addEventListener("input", updateAllowlistButtons);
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

document.querySelector("#refreshLogs").addEventListener("click", () => loadLogs().catch((error) => { message.textContent = error.message; }));
document.querySelector("#clearLogs").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "clearLogs" });
  await loadLogs();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.activityLogs) loadLogs().catch(() => {});
});
load().catch((error) => { message.textContent = error.message; });
loadLogs().catch((error) => { document.querySelector("#logList").textContent = error.message; });
