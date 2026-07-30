chrome.storage.local.get("activeFingerprint").then(({ activeFingerprint }) => {
  if (!activeFingerprint) return;
  window.postMessage({
    source: "shared-browser-extension",
    type: "APPLY_FINGERPRINT",
    fingerprint: activeFingerprint
  }, "*");
});
