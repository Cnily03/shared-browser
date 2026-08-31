const state = document.querySelector("#state");
const toast = new ToastManager();
const copyActualFingerprintButton = document.querySelector("#copyActualFingerprint");
const exportEnvironmentButton = document.querySelector("#exportEnvironment");
const importEnvironmentButton = document.querySelector("#importEnvironment");
const controls = [...document.querySelectorAll("button, input[data-feature]")];
let webdavConfigured = false;
let operationBusy = false;
let copiedFingerprintTimer;
document.querySelector("#popupVersion").textContent = `v${chrome.runtime.getManifest().version}`;

function updateControlAvailability() {
  controls.forEach((control) => {
    const remoteAction = control.matches("button[data-action]");
    control.disabled = operationBusy || (!webdavConfigured && remoteAction);
  });
}

function busy(value) { operationBusy = value; updateControlAvailability(); }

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
    if (!result?.ok) throw new Error(result?.error || "Operation failed");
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
  document.querySelector("#fingerprintCache").textContent = result.fingerprintCached ? "ready" : "empty";
  document.querySelector("#cookieCache").textContent = result.cookieCached ? "ready" : "empty";
  document.querySelectorAll("[data-time]").forEach((element) => {
    const verb = element.dataset.time.includes("Upload") ? "Last upload" : "Last fetch";
    element.textContent = `${verb}: ${formatTime(result[element.dataset.time])}`;
  });
  webdavConfigured = Boolean(result.configured);
  state.textContent = result.configured ? "WebDAV configured" : "WebDAV not configured";
  updateControlAvailability();
}

function formatTime(value) {
  if (!value) return "Never";
  const date = new Date(value);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat("en-US", sameDay
    ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }
    : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

document.querySelectorAll("button[data-action]").forEach((button) => button.addEventListener("click", () => call(button.dataset.action, button)));
async function persistFeatureState(input, type) {
  busy(true);
  try {
    const result = await chrome.runtime.sendMessage({ type, feature: input.dataset.feature, value: input.checked });
    if (!result?.ok) throw new Error(result?.error || "Update failed");
    toast.success(result.message);
    await refresh();
  } catch (error) {
    try { await refresh(); }
    catch { input.checked = !input.checked; }
    toast.error(error.message);
  }
  finally { busy(false); }
}

for (const input of document.querySelectorAll('input[data-feature][data-key="enabled"]')) {
  input.addEventListener("change", (event) => {
    toast.clear();
    persistFeatureState(event.currentTarget, "setMasterState");
  });
}

for (const input of document.querySelectorAll('input[data-feature][data-key="auto"]')) {
  input.addEventListener("change", (event) => {
    const target = event.currentTarget;
    if (target.checked && !webdavConfigured) {
      target.checked = false;
      toast.error("Configure WebDAV first");
      return;
    }
    persistFeatureState(target, "setAutomaticState");
  });
}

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
    if (!result?.ok) throw new Error(result?.error || "Clear failed");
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
    if (!result?.ok || !result.fingerprint) throw new Error(result?.error || "Failed to capture the actual browser fingerprint");
    await navigator.clipboard.writeText(JSON.stringify(result.fingerprint, null, 2));
    copyActualFingerprintButton.classList.add("is-copied");
    copiedFingerprintTimer = setTimeout(() => copyActualFingerprintButton.classList.remove("is-copied"), 1500);
  } catch (error) {
    toast.error(error.message);
  } finally {
    updateControlAvailability();
  }
});
function openSnapshotAction(action) {
  const url = new URL(chrome.runtime.getURL("src/options.html"));
  url.searchParams.set("action", action);
  chrome.tabs.create({ url: url.href });
}
exportEnvironmentButton.addEventListener("click", () => openSnapshotAction("snapshot.export"));
importEnvironmentButton.addEventListener("click", () => openSnapshotAction("snapshot.import"));
document.querySelector("#options").addEventListener("click", () => chrome.runtime.openOptionsPage());
updateControlAvailability();
refresh().catch((error) => { state.textContent = "Status unavailable"; toast.error(error.message); });
