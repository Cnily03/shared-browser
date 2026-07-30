const state = document.querySelector("#state");
const message = document.querySelector("#message");
const controls = [...document.querySelectorAll("button[data-action], input[data-feature]")];

function busy(value) { controls.forEach((control) => { control.disabled = value; }); }
function show(text, type = "success") { message.className = type; message.textContent = text; }

async function call(type) {
  busy(true); show("处理中…", "");
  try {
    const result = await chrome.runtime.sendMessage({ type });
    if (!result?.ok) throw new Error(result?.error || "操作失败");
    show(result.message);
    await refresh();
  } catch (error) { show(error.message, "error"); }
  finally { busy(false); }
}

async function refresh() {
  const result = await chrome.runtime.sendMessage({ type: "getStatus" });
  for (const input of document.querySelectorAll("input[data-feature]")) {
    const key = `${input.dataset.feature}${input.dataset.key[0].toUpperCase()}${input.dataset.key.slice(1)}`;
    input.checked = Boolean(result[key]);
  }
  state.textContent = result.configured
    ? `本地缓存：指纹${result.fingerprintCached ? "已就绪" : "为空"} · Cookie ${result.cookieCached ? "已就绪" : "为空"}`
    : "WebDAV 尚未配置";
}

document.querySelectorAll("button[data-action]").forEach((button) => button.addEventListener("click", () => call(button.dataset.action)));
document.querySelectorAll("input[data-feature]").forEach((input) => input.addEventListener("change", async () => {
  busy(true); show("正在更新…", "");
  try {
    const result = await chrome.runtime.sendMessage({ type: "setFeatureState", feature: input.dataset.feature, key: input.dataset.key, value: input.checked });
    if (!result?.ok) throw new Error(result?.error || "更新失败");
    show(result.message);
    await refresh();
  } catch (error) { input.checked = !input.checked; show(error.message, "error"); }
  finally { busy(false); }
}));
document.querySelector("#options").addEventListener("click", () => chrome.runtime.openOptionsPage());
refresh().catch((error) => { state.textContent = error.message; });
