const fields = ["webdavUrl", "username", "password", "fingerprintFile", "cookieDirectory", "domainAllowlist", "autoSyncIntervalSeconds"];
const message = document.querySelector("#message");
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
  message.className = "success";
  message.textContent = "设置已保存";
}

document.querySelector("#form").addEventListener("submit", (event) => {
  save(event).catch((error) => { message.className = "error"; message.textContent = error.message; });
});
document.querySelector("#test").addEventListener("click", async () => {
  try {
    await save();
    message.textContent = "正在连接…";
    const result = await chrome.runtime.sendMessage({ type: "testWebdav" });
    if (!result.ok) throw new Error(result.error);
    message.className = "success";
    message.textContent = result.message;
  } catch (error) { message.className = "error"; message.textContent = error.message; }
});
load().catch((error) => { message.textContent = error.message; });
