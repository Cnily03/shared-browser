const fields = ["webdavUrl", "username", "password", "fingerprintFile", "cookieDirectory", "domainAllowlist", "autoSyncIntervalSeconds"];
const message = document.querySelector("#message");
const testMessage = document.querySelector("#testMessage");
document.querySelector("#optionsVersion").textContent = `v${chrome.runtime.getManifest().version}`;

async function load() {
  const values = await chrome.storage.sync.get(SharedBrowser.DEFAULTS);
  fields.forEach((name) => { document.querySelector(`#${name}`).value = values[name]; });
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
document.querySelector("#test").addEventListener("click", async () => {
  try {
    await save();
    testMessage.className = "";
    testMessage.textContent = "Connecting…";
    const result = await chrome.runtime.sendMessage({ type: "testWebdav" });
    if (!result.ok) throw new Error(result.error);
    testMessage.className = "success";
    testMessage.textContent = "Connection successful";
  } catch (error) { testMessage.className = "error"; testMessage.textContent = error.message; }
});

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
    const course = document.createElement("span");
    course.textContent = entry.course || "—";
    const domains = document.createElement("span");
    domains.textContent = entry.domains?.length ? entry.domains.join(", ") : "—";
    const result = document.createElement("span");
    result.textContent = entry.detail || "—";
    row.append(time, level, mode, operation, course, domains, result);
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
