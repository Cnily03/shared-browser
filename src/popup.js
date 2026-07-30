const state = document.querySelector("#state");
const toast = new ToastManager();
const copyActualFingerprintButton = document.querySelector("#copyActualFingerprint");
const controls = [...document.querySelectorAll("button[data-action], button[data-clear-cache], input[data-feature]")];
let copiedFingerprintTimer;
document.querySelector("#popupVersion").textContent = `v${chrome.runtime.getManifest().version}`;

function busy(value) { controls.forEach((control) => { control.disabled = value; }); }

function setRemoteButtonLoading(button, loading) {
  button.classList.toggle("is-loading", loading);
  if (loading) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
}

async function call(type, button) {
  busy(true);
  setRemoteButtonLoading(button, true);
  try {
    const result = await chrome.runtime.sendMessage({ type });
    if (!result?.ok) throw new Error(result?.error || "操作失败");
    toast.success(result.message);
    await refresh();
  } catch (error) {
    toast.error(error.message);
  }
  finally {
    setRemoteButtonLoading(button, false);
    busy(false);
  }
}

async function refresh() {
  const result = await chrome.runtime.sendMessage({ type: "getStatus" });
  for (const input of document.querySelectorAll("input[data-feature]")) {
    const key = `${input.dataset.feature}${input.dataset.key[0].toUpperCase()}${input.dataset.key.slice(1)}`;
    input.checked = Boolean(result[key]);
  }
  for (const feature of ["fingerprint", "cookie"]) {
    const active = Boolean(result[`${feature}Enabled`] && result[`${feature}Auto`]);
    document.querySelector(`[data-section="${feature}"]`).classList.toggle("auto-active", active);
  }
  document.querySelector("#cookieShareWarning").hidden = !(result.cookieEnabled && result.cookieAuto);
  document.querySelector("#fingerprintCache").textContent = result.fingerprintCached ? "已就绪" : "为空";
  document.querySelector("#cookieCache").textContent = result.cookieCached ? "已就绪" : "为空";
  document.querySelectorAll("[data-time]").forEach((element) => {
    const verb = element.dataset.time.includes("Upload") ? "上次上载" : "上次同步";
    element.textContent = `${verb}: ${formatTime(result[element.dataset.time])}`;
  });
  state.textContent = result.configured ? "WebDAV 已配置" : "WebDAV 尚未配置";
}

function formatTime(value) {
  if (!value) return "从未";
  const date = new Date(value);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat("zh-CN", sameDay
    ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }
    : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

document.querySelectorAll("button[data-action]").forEach((button) => button.addEventListener("click", () => call(button.dataset.action, button)));
document.querySelectorAll("input[data-feature]").forEach((input) => input.addEventListener("change", async () => {
  busy(true);
  try {
    const result = await chrome.runtime.sendMessage({ type: "setFeatureState", feature: input.dataset.feature, key: input.dataset.key, value: input.checked });
    if (!result?.ok) throw new Error(result?.error || "更新失败");
    toast.success(result.message);
    await refresh();
  } catch (error) {
    input.checked = !input.checked;
    toast.error(error.message);
  }
  finally { busy(false); }
}));
document.querySelectorAll("button[data-clear-cache]").forEach((button) => button.addEventListener("click", async () => {
  const now = Date.now();
  if (Number(button.dataset.armedUntil || 0) <= now) {
    document.querySelectorAll("button[data-clear-cache]").forEach(disarmCacheButton);
    button.dataset.armedUntil = String(now + 3000);
    button.classList.add("cache-armed");
    setTimeout(() => {
      if (Number(button.dataset.armedUntil || 0) <= Date.now()) disarmCacheButton(button);
    }, 3050);
    return;
  }
  busy(true);
  try {
    const result = await chrome.runtime.sendMessage({ type: "clearCache", feature: button.dataset.clearCache });
    if (!result?.ok) throw new Error(result?.error || "清空失败");
    toast.success(result.message);
    disarmCacheButton(button);
    await refresh();
  } catch (error) {
    toast.error(error.message);
  }
  finally { busy(false); }
}));

function disarmCacheButton(button) {
  button.classList.remove("cache-armed");
  delete button.dataset.armedUntil;
}
copyActualFingerprintButton.addEventListener("click", async () => {
  copyActualFingerprintButton.disabled = true;
  copyActualFingerprintButton.classList.remove("is-copied");
  clearTimeout(copiedFingerprintTimer);
  try {
    const result = await chrome.runtime.sendMessage({ type: "captureActualFingerprintDetails" });
    if (!result?.ok || !result.fingerprint) throw new Error(result?.error || "实际浏览器指纹采集失败");
    await navigator.clipboard.writeText(JSON.stringify(result.fingerprint, null, 2));
    copyActualFingerprintButton.classList.add("is-copied");
    copiedFingerprintTimer = setTimeout(() => copyActualFingerprintButton.classList.remove("is-copied"), 1500);
  } catch (error) {
    toast.error(error.message);
  } finally {
    copyActualFingerprintButton.disabled = false;
  }
});
document.querySelector("#options").addEventListener("click", () => chrome.runtime.openOptionsPage());
refresh().catch((error) => { state.textContent = "状态不可用"; toast.error(error.message); });
