chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "captureActualFingerprint") return undefined;
  const requestId = crypto.randomUUID();
  let timeout;
  const listener = (event) => {
    if (event.source !== window || event.data?.source !== "shared-browser-extension" || event.data.type !== "ACTUAL_FINGERPRINT" || event.data.requestId !== requestId) return;
    window.removeEventListener("message", listener);
    clearTimeout(timeout);
    sendResponse(event.data.fingerprint);
  };
  window.addEventListener("message", listener);
  window.postMessage({ source: "shared-browser-extension", type: "CAPTURE_ACTUAL", requestId }, "*");
  timeout = setTimeout(() => { window.removeEventListener("message", listener); sendResponse(null); }, 8000);
  return true;
});

Promise.all([
  chrome.storage.sync.get(SharedBrowser.DEFAULTS),
  chrome.storage.local.get([...Object.keys(SharedBrowser.STATE_DEFAULTS), "cachedFingerprint"])
]).then(([config, state]) => {
  const fingerprint = state.fingerprintEnabled && state.cachedFingerprint?.fingerprint && SharedBrowser.domainAllowed(location.hostname, config.domainAllowlist)
    ? state.cachedFingerprint.fingerprint : null;
  window.postMessage({
    source: "shared-browser-extension",
    type: fingerprint ? "APPLY_FINGERPRINT" : "FINGERPRINT_READY",
    ...(fingerprint ? { fingerprint } : {})
  }, "*");
}).catch(() => window.postMessage({ source: "shared-browser-extension", type: "FINGERPRINT_READY" }, "*"));
