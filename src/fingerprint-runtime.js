(function () {
  "use strict";

  const original = {
    dateTimeFormat: Intl.DateTimeFormat,
    webglGetParameter: WebGLRenderingContext.prototype.getParameter
  };

  function define(target, key, value) {
    if (value === undefined || value === null) return;
    try { Object.defineProperty(target, key, { configurable: true, get: () => value }); } catch {}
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
    if (event.source === window && event.data?.source === "shared-browser-extension" && event.data.type === "APPLY_FINGERPRINT") apply(event.data.fingerprint);
  });
})();

