const state = document.querySelector("#state");
const message = document.querySelector("#message");
const buttons = [...document.querySelectorAll("[data-action]")];

async function call(type) {
  buttons.forEach((button) => { button.disabled = true; });
  message.className = "";
  message.textContent = "处理中…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const result = await chrome.runtime.sendMessage({ type, tabId: tab?.id });
    if (!result?.ok) throw new Error(result?.error || "操作失败");
    message.className = "success";
    message.textContent = result.message;
    await refresh();
  } catch (error) {
    message.className = "error";
    message.textContent = error.message;
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

async function refresh() {
  const result = await chrome.runtime.sendMessage({ type: "getStatus" });
  state.textContent = result.configured
    ? `WebDAV 已配置 · 指纹覆盖${result.fingerprintActive ? "已启用" : "未启用"}`
    : "尚未配置 WebDAV";
}

buttons.forEach((button) => button.addEventListener("click", () => call(button.dataset.action)));
document.querySelector("#options").addEventListener("click", () => chrome.runtime.openOptionsPage());
refresh().catch((error) => { state.textContent = error.message; });

