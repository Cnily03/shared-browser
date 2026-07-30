(function () {
  "use strict";

  const navigatorKeys = ["userAgent", "platform", "language", "languages", "hardwareConcurrency", "deviceMemory"];
  const screenKeys = ["width", "height", "availWidth", "availHeight", "colorDepth", "pixelDepth"];
  const originalDescriptors = new Map();
  const original = {
    dateTimeFormat: Intl.DateTimeFormat,
    webglGetParameter: WebGLRenderingContext.prototype.getParameter
  };

  function remember(target, key) {
    const token = `${target === Navigator.prototype ? "navigator" : "screen"}:${key}`;
    if (!originalDescriptors.has(token)) originalDescriptors.set(token, Object.getOwnPropertyDescriptor(target, key));
  }

  function define(target, key, value) {
    if (value === undefined || value === null) return;
    remember(target, key);
    try { Object.defineProperty(target, key, { configurable: true, get: () => value }); } catch {}
  }

  function captureActual() {
    const read = (target, key, fallback) => originalDescriptors.get(`${target}:${key}`)?.get?.call(target === "navigator" ? navigator : screen) ?? fallback;
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    const originalParameter = original.webglGetParameter;
    return {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      userAgent: read("navigator", "userAgent", navigator.userAgent),
      platform: read("navigator", "platform", navigator.platform),
      languages: Array.from(read("navigator", "languages", navigator.languages || [navigator.language])),
      hardwareConcurrency: read("navigator", "hardwareConcurrency", navigator.hardwareConcurrency),
      deviceMemory: read("navigator", "deviceMemory", navigator.deviceMemory),
      timezone: original.dateTimeFormat().resolvedOptions().timeZone,
      screen: Object.fromEntries(screenKeys.map((key) => [key, read("screen", key, screen[key])])),
      webgl: debug ? { vendor: originalParameter.call(gl, debug.UNMASKED_VENDOR_WEBGL), renderer: originalParameter.call(gl, debug.UNMASKED_RENDERER_WEBGL) } : null
    };
  }

  function clear() {
    for (const key of navigatorKeys) restore(Navigator.prototype, "navigator", key);
    for (const key of screenKeys) restore(Screen.prototype, "screen", key);
    Intl.DateTimeFormat = original.dateTimeFormat;
    WebGLRenderingContext.prototype.getParameter = original.webglGetParameter;
  }

  function restore(target, type, key) {
    const descriptor = originalDescriptors.get(`${type}:${key}`);
    try {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else delete target[key];
    } catch {}
  }

  function apply(fp) {
    if (!fp || typeof fp !== "object") return;
    define(Navigator.prototype, "userAgent", fp.userAgent);
    define(Navigator.prototype, "platform", fp.platform);
    define(Navigator.prototype, "language", fp.languages?.[0]);
    define(Navigator.prototype, "languages", Object.freeze([...(fp.languages || [])]));
    define(Navigator.prototype, "hardwareConcurrency", fp.hardwareConcurrency);
    define(Navigator.prototype, "deviceMemory", fp.deviceMemory);
    for (const [key, value] of Object.entries(fp.screen || {})) define(Screen.prototype, key, value);
    if (fp.timezone) {
      Intl.DateTimeFormat = function (locales, options) {
        return new original.dateTimeFormat(locales, { ...options, timeZone: options?.timeZone || fp.timezone });
      };
      Intl.DateTimeFormat.prototype = original.dateTimeFormat.prototype;
      Object.setPrototypeOf(Intl.DateTimeFormat, original.dateTimeFormat);
    }
    if (fp.webgl) {
      WebGLRenderingContext.prototype.getParameter = function (parameter) {
        const extension = this.getExtension("WEBGL_debug_renderer_info");
        if (extension && parameter === extension.UNMASKED_VENDOR_WEBGL) return fp.webgl.vendor;
        if (extension && parameter === extension.UNMASKED_RENDERER_WEBGL) return fp.webgl.renderer;
        return original.webglGetParameter.call(this, parameter);
      };
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "shared-browser-extension") return;
    if (event.data.type === "APPLY_FINGERPRINT") apply(event.data.fingerprint);
    if (event.data.type === "CLEAR_FINGERPRINT") clear();
    if (event.data.type === "CAPTURE_ACTUAL") window.postMessage({ source: "shared-browser-extension", type: "ACTUAL_FINGERPRINT", requestId: event.data.requestId, fingerprint: captureActual() }, "*");
  });
})();
