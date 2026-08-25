(function () {
  "use strict";

  const navigatorKeys = [
    "appCodeName", "appName", "appVersion", "cookieEnabled", "deviceMemory", "doNotTrack",
    "hardwareConcurrency", "language", "languages", "maxTouchPoints", "oscpu", "pdfViewerEnabled",
    "platform", "product", "productSub", "userAgent", "vendor", "vendorSub"
  ];
  const screenKeys = [
    "availHeight", "availLeft", "availTop", "availWidth", "colorDepth", "height", "pixelDepth", "width"
  ];
  const mediaQueries = [
    "(color-gamut: rec2020)", "(color-gamut: p3)", "(color-gamut: srgb)",
    "(dynamic-range: high)", "(forced-colors: active)", "(inverted-colors: inverted)",
    "(prefers-contrast: more)", "(prefers-contrast: less)", "(prefers-contrast: no-preference)",
    "(prefers-reduced-motion: reduce)", "(min-monochrome: 0)", "(min-monochrome: 1)"
  ];
  const uaHighEntropyHints = [
    "architecture", "bitness", "formFactors", "fullVersionList", "model", "platformVersion", "uaFullVersion", "wow64"
  ];
  const vendorFlavorKeys = ["chrome", "safari", "__crWeb", "__gCrWeb", "yandex", "__yb", "__ybro", "__firefox__", "__edgeTrackingPreventionStatistics"];
  const fontPreferenceText = "mmMwWLliI0fiflO&1";
  const fontPreferencePresets = {
    default: {},
    apple: { font: "-apple-system-body" },
    serif: { fontFamily: "serif" },
    sans: { fontFamily: "sans-serif" },
    mono: { fontFamily: "monospace" },
    min: { fontSize: "1px" },
    system: { fontFamily: "system-ui" }
  };
  const fontTestText = "mmMwWLliI0O&1";
  const fontBaseFamilies = ["monospace", "sans-serif", "serif"];
  const fontCandidates = [
    "sans-serif-thin", "ARNO PRO", "Agency FB", "Arabic Typesetting", "Arial Unicode MS", "AvantGarde Bk BT",
    "BankGothic Md BT", "Batang", "Bitstream Vera Sans Mono", "Calibri", "Century", "Century Gothic", "Clarendon",
    "EUROSTILE", "Franklin Gothic", "Futura Bk BT", "Futura Md BT", "GOTHAM", "Gill Sans", "HELV",
    "Haettenschweiler", "Helvetica Neue", "Humanst521 BT", "Leelawadee", "Letter Gothic", "Levenim MT",
    "Lucida Bright", "Lucida Sans", "Menlo", "MS Mincho", "MS Outlook", "MS Reference Specialty", "MS UI Gothic",
    "MT Extra", "MYRIAD PRO", "Marlett", "Meiryo UI", "Microsoft Uighur", "Minion Pro", "Monotype Corsiva",
    "PMingLiU", "Pristina", "SCRIPTINA", "Segoe UI Light", "Serifa", "SimHei", "Small Fonts", "Staccato222 BT",
    "TRAJAN PRO", "Univers CE 55 Medium", "Vrinda", "ZWAdobeF"
  ];
  const descriptorRecords = new Map();
  const fontPreferenceRecords = [];
  const fontDetectionRecords = [];
  const wrappedFingerprintApis = new WeakMap();
  const wrappedFingerprintAgents = new WeakMap();
  let appliedFingerprint = null;
  let actualFingerprintJS;
  let fingerprintReadyResolved = false;
  let fingerprintReadyTimer;
  let resolveFingerprintReady;
  const fingerprintReady = new Promise((resolve) => { resolveFingerprintReady = resolve; });

  const original = {
    dateTimeFormat: Intl.DateTimeFormat,
    dateTimezoneOffset: Date.prototype.getTimezoneOffset,
    matchMedia: window.matchMedia,
    nodeAppendChild: globalThis.Node?.prototype.appendChild,
    canvasToDataURL: globalThis.HTMLCanvasElement?.prototype.toDataURL,
    webglGetParameter: globalThis.WebGLRenderingContext?.prototype.getParameter,
    webglGetSupportedExtensions: globalThis.WebGLRenderingContext?.prototype.getSupportedExtensions,
    webglGetShaderPrecisionFormat: globalThis.WebGLRenderingContext?.prototype.getShaderPrecisionFormat,
    webglGetContextAttributes: globalThis.WebGLRenderingContext?.prototype.getContextAttributes,
    webgl2GetParameter: globalThis.WebGL2RenderingContext?.prototype.getParameter,
    webgl2GetSupportedExtensions: globalThis.WebGL2RenderingContext?.prototype.getSupportedExtensions,
    webgl2GetShaderPrecisionFormat: globalThis.WebGL2RenderingContext?.prototype.getShaderPrecisionFormat,
    webgl2GetContextAttributes: globalThis.WebGL2RenderingContext?.prototype.getContextAttributes,
    offlineStartRendering: globalThis.OfflineAudioContext?.prototype.startRendering
  };

  function serializable(value) {
    if (value === undefined) return null;
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
    if (ArrayBuffer.isView(value)) return Array.from(value);
    if (Array.isArray(value)) return value.map(serializable);
    if (value instanceof Error) return { name: value.name, message: value.message };
    if (typeof value === "object") {
      const result = {};
      for (const [key, nested] of Object.entries(value)) {
        if (typeof nested !== "function") result[key] = serializable(nested);
      }
      return result;
    }
    return String(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(serializable(value)));
  }

  function effectiveFonts(fp) {
    const topLevel = Array.isArray(fp?.fonts) ? fp.fonts : null;
    const component = fp?.fingerprintJS?.result?.components?.fonts?.value;
    const nested = Array.isArray(component) ? component : null;
    if (topLevel && nested) {
      const nestedSet = new Set(nested);
      return topLevel.filter((font) => nestedSet.has(font));
    }
    return [...(topLevel || nested || [])];
  }

  function effectiveFontPreferences(fp) {
    return fp?.fontPreferences || fp?.fingerprintJS?.result?.components?.fontPreferences?.value || null;
  }

  function x64Hash128(input) {
    const bytes = new TextEncoder().encode(input);
    const mask = 0xffffffffffffffffn;
    const c1 = 0x87c37b91114253d5n;
    const c2 = 0x4cf5ad432745937fn;
    const rotate = (value, bits) => ((value << BigInt(bits)) | (value >> BigInt(64 - bits))) & mask;
    const read = (offset, length = 8) => {
      let value = 0n;
      for (let index = 0; index < length; index += 1) value |= BigInt(bytes[offset + index]) << BigInt(index * 8);
      return value;
    };
    const mix = (value) => {
      value ^= value >> 33n;
      value = (value * 0xff51afd7ed558ccdn) & mask;
      value ^= value >> 33n;
      value = (value * 0xc4ceb9fe1a85ec53n) & mask;
      return value ^ (value >> 33n);
    };
    let h1 = 0n;
    let h2 = 0n;
    const blocks = Math.floor(bytes.length / 16);
    for (let block = 0; block < blocks; block += 1) {
      let k1 = read(block * 16);
      let k2 = read(block * 16 + 8);
      k1 = (rotate((k1 * c1) & mask, 31) * c2) & mask;
      h1 ^= k1;
      h1 = (rotate(h1, 27) + h2) & mask;
      h1 = (h1 * 5n + 0x52dce729n) & mask;
      k2 = (rotate((k2 * c2) & mask, 33) * c1) & mask;
      h2 ^= k2;
      h2 = (rotate(h2, 31) + h1) & mask;
      h2 = (h2 * 5n + 0x38495ab5n) & mask;
    }
    const tailOffset = blocks * 16;
    const remainder = bytes.length - tailOffset;
    if (remainder > 8) {
      let k2 = read(tailOffset + 8, remainder - 8);
      k2 = (rotate((k2 * c2) & mask, 33) * c1) & mask;
      h2 ^= k2;
    }
    if (remainder > 0) {
      let k1 = read(tailOffset, Math.min(8, remainder));
      k1 = (rotate((k1 * c1) & mask, 31) * c2) & mask;
      h1 ^= k1;
    }
    const length = BigInt(bytes.length);
    h1 ^= length;
    h2 ^= length;
    h1 = (h1 + h2) & mask;
    h2 = (h2 + h1) & mask;
    h1 = mix(h1);
    h2 = mix(h2);
    h1 = (h1 + h2) & mask;
    h2 = (h2 + h1) & mask;
    return h1.toString(16).padStart(16, "0") + h2.toString(16).padStart(16, "0");
  }

  function hashFingerprintComponents(components) {
    const canonical = Object.keys(components || {}).sort().map((key) => {
      const component = components[key];
      const value = component && Object.hasOwn(component, "error") ? "error" : JSON.stringify(component?.value);
      return `${key.replace(/([:|\\])/g, "\\$1")}:${value}`;
    }).join("|");
    return x64Hash128(canonical);
  }

  function effectiveFingerprintJSResult(fp) {
    const result = clone(fp?.fingerprintJS?.result);
    if (!result?.components) return result;
    let componentsChanged = false;
    const nestedFonts = fp?.fingerprintJS?.result?.components?.fonts?.value;
    if (Array.isArray(fp?.fonts) || Array.isArray(nestedFonts)) {
      const fonts = effectiveFonts(fp);
      componentsChanged ||= JSON.stringify(fonts) !== JSON.stringify(nestedFonts);
      result.components.fonts = { ...(result.components.fonts || {}), value: fonts };
    }
    const preferences = effectiveFontPreferences(fp);
    if (preferences) {
      const nestedPreferences = fp?.fingerprintJS?.result?.components?.fontPreferences?.value;
      componentsChanged ||= JSON.stringify(preferences) !== JSON.stringify(nestedPreferences);
      result.components.fontPreferences = { ...(result.components.fontPreferences || {}), value: clone(preferences) };
    }
    if (componentsChanged) result.visitorId = hashFingerprintComponents(result.components);
    return result;
  }

  function remember(target, namespace, key) {
    const token = `${namespace}:${key}`;
    if (!descriptorRecords.has(token)) descriptorRecords.set(token, { target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) });
  }

  function define(target, namespace, key, value) {
    if (!target || value === undefined || value === null) return;
    remember(target, namespace, key);
    try { Object.defineProperty(target, key, { configurable: true, get: () => value }); } catch {}
  }

  function readOriginal(namespace, key, receiver, fallback) {
    const descriptor = descriptorRecords.get(`${namespace}:${key}`)?.descriptor;
    try { return descriptor?.get ? descriptor.get.call(receiver) : fallback; } catch { return fallback; }
  }

  function restoreDescriptors() {
    for (const { target, key, descriptor } of descriptorRecords.values()) {
      try {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else delete target[key];
      } catch {}
    }
  }

  function restoreFunctions() {
    Intl.DateTimeFormat = original.dateTimeFormat;
    Date.prototype.getTimezoneOffset = original.dateTimezoneOffset;
    if (original.matchMedia) window.matchMedia = original.matchMedia;
    if (original.canvasToDataURL && globalThis.HTMLCanvasElement) HTMLCanvasElement.prototype.toDataURL = original.canvasToDataURL;
    if (original.webglGetParameter && globalThis.WebGLRenderingContext) WebGLRenderingContext.prototype.getParameter = original.webglGetParameter;
    if (original.webglGetSupportedExtensions && globalThis.WebGLRenderingContext) WebGLRenderingContext.prototype.getSupportedExtensions = original.webglGetSupportedExtensions;
    if (original.webglGetShaderPrecisionFormat && globalThis.WebGLRenderingContext) WebGLRenderingContext.prototype.getShaderPrecisionFormat = original.webglGetShaderPrecisionFormat;
    if (original.webglGetContextAttributes && globalThis.WebGLRenderingContext) WebGLRenderingContext.prototype.getContextAttributes = original.webglGetContextAttributes;
    if (original.webgl2GetParameter && globalThis.WebGL2RenderingContext) WebGL2RenderingContext.prototype.getParameter = original.webgl2GetParameter;
    if (original.webgl2GetSupportedExtensions && globalThis.WebGL2RenderingContext) WebGL2RenderingContext.prototype.getSupportedExtensions = original.webgl2GetSupportedExtensions;
    if (original.webgl2GetShaderPrecisionFormat && globalThis.WebGL2RenderingContext) WebGL2RenderingContext.prototype.getShaderPrecisionFormat = original.webgl2GetShaderPrecisionFormat;
    if (original.webgl2GetContextAttributes && globalThis.WebGL2RenderingContext) WebGL2RenderingContext.prototype.getContextAttributes = original.webgl2GetContextAttributes;
    if (original.offlineStartRendering && globalThis.OfflineAudioContext) OfflineAudioContext.prototype.startRendering = original.offlineStartRendering;
    for (const { prototype, getBoundingClientRect } of fontPreferenceRecords.splice(0)) {
      try {
        prototype.getBoundingClientRect = getBoundingClientRect;
        delete prototype.__sharedBrowserFontPreferencesPatched;
      } catch {}
    }
    for (const { prototype, widthDescriptor, heightDescriptor } of fontDetectionRecords.splice(0)) {
      try {
        Object.defineProperty(prototype, "offsetWidth", widthDescriptor);
        Object.defineProperty(prototype, "offsetHeight", heightDescriptor);
        delete prototype.__sharedBrowserFontsPatched;
      } catch {}
    }
  }

  function capturePlugins(plugins) {
    try {
      return Array.from(plugins || [], (plugin) => ({
        name: plugin.name,
        description: plugin.description,
        filename: plugin.filename,
        mimeTypes: Array.from(plugin || [], (mime) => ({ type: mime.type, suffixes: mime.suffixes, description: mime.description }))
      }));
    } catch { return []; }
  }

  function createPluginArray(entries) {
    const plugins = entries.map((entry) => {
      const plugin = (entry.mimeTypes || []).map((mime) => ({ ...mime }));
      Object.assign(plugin, { name: entry.name, description: entry.description, filename: entry.filename });
      plugin.item = (index) => plugin[index] || null;
      plugin.namedItem = (name) => plugin.find((mime) => mime.type === name) || null;
      return plugin;
    });
    plugins.item = (index) => plugins[index] || null;
    plugins.namedItem = (name) => plugins.find((plugin) => plugin.name === name) || null;
    plugins.refresh = () => undefined;
    return plugins;
  }

  function storageAvailable(name) {
    try { return Boolean(window[name]); } catch { return false; }
  }

  function captureCanvas() {
    try {
      const windingCanvas = document.createElement("canvas");
      const windingContext = windingCanvas.getContext("2d");
      windingContext.rect(0, 0, 10, 10);
      windingContext.rect(2, 2, 6, 6);

      const textCanvas = document.createElement("canvas");
      textCanvas.width = 240;
      textCanvas.height = 60;
      const textContext = textCanvas.getContext("2d");
      const text = "Cwm fjordbank glyphs vext quiz, 😃";
      textContext.textBaseline = "alphabetic";
      textContext.fillStyle = "#f60";
      textContext.fillRect(100, 1, 62, 20);
      textContext.fillStyle = "#069";
      textContext.font = '11pt "Times New Roman"';
      textContext.fillText(text, 2, 15);
      textContext.fillStyle = "rgba(102, 204, 0, 0.2)";
      textContext.font = "18pt Arial";
      textContext.fillText(text, 4, 45);

      const geometryCanvas = document.createElement("canvas");
      geometryCanvas.width = 122;
      geometryCanvas.height = 110;
      const geometryContext = geometryCanvas.getContext("2d");
      geometryContext.globalCompositeOperation = "multiply";
      for (const [color, x, y] of [["#f2f", 40, 40], ["#2ff", 80, 40], ["#ff2", 60, 80]]) {
        geometryContext.fillStyle = color;
        geometryContext.beginPath();
        geometryContext.arc(x, y, 40, 0, Math.PI * 2, true);
        geometryContext.closePath();
        geometryContext.fill();
      }
      geometryContext.fillStyle = "#f9c";
      geometryContext.arc(60, 60, 60, 0, Math.PI * 2, true);
      geometryContext.arc(60, 60, 20, 0, Math.PI * 2, true);
      geometryContext.fill("evenodd");
      return {
        winding: !windingContext.isPointInPath(5, 5, "evenodd"),
        text: original.canvasToDataURL.call(textCanvas),
        geometry: original.canvasToDataURL.call(geometryCanvas)
      };
    } catch (error) { return { error: error.message }; }
  }

  function captureWebgl() {
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (!gl || !original.webglGetParameter) return null;
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      const parameterNames = [
        "ALIASED_LINE_WIDTH_RANGE", "ALIASED_POINT_SIZE_RANGE", "ALPHA_BITS", "BLUE_BITS", "DEPTH_BITS", "GREEN_BITS",
        "MAX_COMBINED_TEXTURE_IMAGE_UNITS", "MAX_CUBE_MAP_TEXTURE_SIZE", "MAX_FRAGMENT_UNIFORM_VECTORS", "MAX_RENDERBUFFER_SIZE",
        "MAX_TEXTURE_IMAGE_UNITS", "MAX_TEXTURE_SIZE", "MAX_VARYING_VECTORS", "MAX_VERTEX_ATTRIBS", "MAX_VERTEX_TEXTURE_IMAGE_UNITS",
        "MAX_VERTEX_UNIFORM_VECTORS", "MAX_VIEWPORT_DIMS", "RED_BITS", "RENDERER", "SHADING_LANGUAGE_VERSION", "STENCIL_BITS", "VENDOR", "VERSION"
      ];
      const parameters = {};
      for (const name of parameterNames) {
        try { parameters[String(gl[name])] = serializable(original.webglGetParameter.call(gl, gl[name])); } catch {}
      }
      if (debug) {
        parameters[String(debug.UNMASKED_VENDOR_WEBGL)] = original.webglGetParameter.call(gl, debug.UNMASKED_VENDOR_WEBGL);
        parameters[String(debug.UNMASKED_RENDERER_WEBGL)] = original.webglGetParameter.call(gl, debug.UNMASKED_RENDERER_WEBGL);
      }
      const precision = {};
      for (const shader of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]) {
        for (const type of [gl.LOW_FLOAT, gl.MEDIUM_FLOAT, gl.HIGH_FLOAT, gl.LOW_INT, gl.MEDIUM_INT, gl.HIGH_INT]) {
          try {
            const value = gl.getShaderPrecisionFormat(shader, type);
            precision[`${shader}:${type}`] = { rangeMin: value.rangeMin, rangeMax: value.rangeMax, precision: value.precision };
          } catch {}
        }
      }
      return {
        vendor: debug ? original.webglGetParameter.call(gl, debug.UNMASKED_VENDOR_WEBGL) : null,
        renderer: debug ? original.webglGetParameter.call(gl, debug.UNMASKED_RENDERER_WEBGL) : null,
        parameters,
        supportedExtensions: gl.getSupportedExtensions?.() || [],
        contextAttributes: serializable(gl.getContextAttributes?.()),
        precision
      };
    } catch (error) { return { error: error.message }; }
  }

  async function captureAudio() {
    const Audio = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!Audio || !original.offlineStartRendering) return null;
    try {
      const context = new Audio(1, 5000, 44100);
      const oscillator = context.createOscillator();
      oscillator.type = "triangle";
      oscillator.frequency.value = 10000;
      const compressor = context.createDynamicsCompressor();
      for (const [key, value] of Object.entries({ threshold: -50, knee: 40, ratio: 12, attack: 0, release: .25 })) {
        if (compressor[key]) compressor[key].value = value;
      }
      oscillator.connect(compressor);
      compressor.connect(context.destination);
      oscillator.start(0);
      const buffer = await original.offlineStartRendering.call(context);
      const values = buffer.getChannelData(0);
      let fingerprint = 0;
      for (let index = 4500; index < values.length; index += 1) fingerprint += Math.abs(values[index]);
      const regularContext = globalThis.AudioContext ? new AudioContext() : null;
      const result = {
        fingerprint,
        baseLatency: regularContext?.baseLatency ?? null,
        outputLatency: regularContext?.outputLatency ?? null,
        sampleRate: regularContext?.sampleRate ?? 44100,
        maxChannelCount: regularContext?.destination?.maxChannelCount ?? null
      };
      await regularContext?.close?.();
      return result;
    } catch (error) { return { error: error.message }; }
  }

  async function captureFontPreferences() {
    if (!document.body) return null;
    const iframe = document.createElement("iframe");
    iframe.style.setProperty("display", "block", "important");
    iframe.style.position = "absolute";
    iframe.style.top = "0";
    iframe.style.left = "0";
    iframe.style.visibility = "hidden";
    iframe.srcdoc = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">';
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Font preference iframe timeout")), 2000);
        iframe.onload = () => { clearTimeout(timer); resolve(); };
        iframe.onerror = () => { clearTimeout(timer); reject(new Error("Font preference iframe failed")); };
        document.body.appendChild(iframe);
      });
      const iframeWindow = iframe.contentWindow;
      const iframeDocument = iframeWindow?.document;
      if (!iframeWindow || !iframeDocument?.body) return null;
      const body = iframeDocument.body;
      body.style.width = "4000px";
      body.style.webkitTextSizeAdjust = body.style.textSizeAdjust = "none";
      body.style.zoom = String(1 / iframeWindow.devicePixelRatio);
      const lines = iframeDocument.createElement("div");
      lines.textContent = Array.from({ length: 200 }, () => "word").join(" ");
      body.appendChild(lines);
      const elements = {};
      for (const [key, style] of Object.entries(fontPreferencePresets)) {
        const element = iframeDocument.createElement("span");
        element.textContent = fontPreferenceText;
        element.style.whiteSpace = "nowrap";
        Object.assign(element.style, style);
        elements[key] = element;
        body.append(iframeDocument.createElement("br"), element);
      }
      return Object.fromEntries(Object.entries(elements).map(([key, element]) => [key, element.getBoundingClientRect().width]));
    } catch (error) {
      return { error: error.message };
    } finally {
      iframe.remove();
    }
  }

  async function captureFonts() {
    if (!document.body) return null;
    const iframe = document.createElement("iframe");
    iframe.style.setProperty("display", "block", "important");
    iframe.style.position = "absolute";
    iframe.style.top = "0";
    iframe.style.left = "0";
    iframe.style.visibility = "hidden";
    iframe.src = "about:blank";
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Font detection iframe timeout")), 2000);
        iframe.onload = () => { clearTimeout(timer); resolve(); };
        iframe.onerror = () => { clearTimeout(timer); reject(new Error("Font detection iframe failed")); };
        document.body.appendChild(iframe);
      });
      const iframeDocument = iframe.contentWindow?.document;
      if (!iframeDocument?.body) return null;
      iframeDocument.body.style.fontSize = "48px";
      const container = iframeDocument.createElement("div");
      container.style.setProperty("visibility", "hidden", "important");
      const createSpan = (fontFamily) => {
        const span = iframeDocument.createElement("span");
        span.style.position = "absolute";
        span.style.top = "0";
        span.style.left = "0";
        span.style.fontFamily = fontFamily;
        span.textContent = fontTestText;
        container.appendChild(span);
        return span;
      };
      const baseSpans = Object.fromEntries(fontBaseFamilies.map((base) => [base, createSpan(base)]));
      const candidateSpans = Object.fromEntries(fontCandidates.map((font) => [font,
        Object.fromEntries(fontBaseFamilies.map((base) => [base, createSpan(`'${font}',${base}`)]))]));
      iframeDocument.body.appendChild(container);
      const readSize = (element) => ({ width: element.offsetWidth, height: element.offsetHeight });
      const base = Object.fromEntries(fontBaseFamilies.map((family) => [family, readSize(baseSpans[family])]));
      const candidates = Object.fromEntries(fontCandidates.map((font) => [font,
        Object.fromEntries(fontBaseFamilies.map((family) => [family, readSize(candidateSpans[font][family])]))]));
      const fonts = fontCandidates.filter((font) => fontBaseFamilies.some((family) =>
        candidates[font][family].width !== base[family].width || candidates[font][family].height !== base[family].height));
      return { fonts, measurements: { base, candidates } };
    } catch (error) {
      return { error: error.message, fonts: [], measurements: null };
    } finally {
      iframe.remove();
    }
  }

  function wrapFingerprintAgent(agent) {
    if (!agent || typeof agent !== "object" || typeof agent.get !== "function") return agent;
    if (wrappedFingerprintAgents.has(agent)) return wrappedFingerprintAgents.get(agent);
    const wrapped = new Proxy(agent, {
      get(target, property, receiver) {
        if (property !== "get") return Reflect.get(target, property, receiver);
        return async (...args) => {
          const actual = await Reflect.apply(target.get, target, args);
          const remote = effectiveFingerprintJSResult(appliedFingerprint);
          return remote || actual;
        };
      }
    });
    wrappedFingerprintAgents.set(agent, wrapped);
    return wrapped;
  }

  function wrapFingerprintApi(api) {
    if (!api || (typeof api !== "object" && typeof api !== "function") || typeof api.load !== "function") return api;
    if (wrappedFingerprintApis.has(api)) return wrappedFingerprintApis.get(api);
    const wrapped = new Proxy(api, {
      get(target, property, receiver) {
        if (property !== "load") return Reflect.get(target, property, receiver);
        return async (...args) => {
          await fingerprintReady;
          return wrapFingerprintAgent(await Reflect.apply(target.load, target, args));
        };
      }
    });
    wrappedFingerprintApis.set(api, wrapped);
    return wrapped;
  }

  function markFingerprintReady() {
    if (fingerprintReadyResolved) return;
    fingerprintReadyResolved = true;
    clearTimeout(fingerprintReadyTimer);
    resolveFingerprintReady();
  }

  function installFingerprintJSHook() {
    const descriptor = Object.getOwnPropertyDescriptor(window, "FingerprintJS");
    actualFingerprintJS = descriptor?.value;
    if (descriptor && !descriptor.configurable) return;
    try {
      Object.defineProperty(window, "FingerprintJS", {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get: () => wrapFingerprintApi(actualFingerprintJS),
        set: (value) => { actualFingerprintJS = value; }
      });
    } catch {}
  }

  async function captureFingerprintJS() {
    const api = actualFingerprintJS;
    if (!api || typeof api.load !== "function") return { available: false, result: null };
    try {
      const agent = await Reflect.apply(api.load, api, []);
      const result = await Reflect.apply(agent.get, agent, [{ extendedResult: true }]);
      return { available: true, result: clone(result) };
    } catch (error) {
      return { available: true, result: null, error: error.message };
    }
  }

  async function captureActual() {
    const previous = appliedFingerprint;
    if (previous) {
      appliedFingerprint = null;
      restoreDescriptors();
      restoreFunctions();
    }
    try {
      const navigatorSnapshot = {};
      for (const key of navigatorKeys) navigatorSnapshot[key] = serializable(readOriginal("navigator", key, navigator, navigator[key]));
      const actualPlugins = readOriginal("navigator", "plugins", navigator, navigator.plugins);
      const uaData = readOriginal("navigator", "userAgentData", navigator, navigator.userAgentData);
      let highEntropyValues = null;
      try { highEntropyValues = uaData?.getHighEntropyValues ? await uaData.getHighEntropyValues(uaHighEntropyHints) : null; } catch {}
      const dateOptions = original.dateTimeFormat().resolvedOptions();
      const orientation = screen.orientation ? { type: screen.orientation.type, angle: screen.orientation.angle } : null;
      const [audio, measuredFontPreferences, measuredFonts, fingerprintJS] = await Promise.all([
        captureAudio(), captureFontPreferences(), captureFonts(), captureFingerprintJS()
      ]);
      const fingerprintJSFontPreferences = fingerprintJS?.result?.components?.fontPreferences?.value;
      const fingerprintJSFonts = fingerprintJS?.result?.components?.fonts?.value;
      return {
        schemaVersion: 2,
        capturedAt: new Date().toISOString(),
        navigator: {
        ...navigatorSnapshot,
        plugins: capturePlugins(actualPlugins),
        userAgentData: uaData ? { brands: clone(uaData.brands), mobile: uaData.mobile, platform: uaData.platform, highEntropyValues: clone(highEntropyValues) } : null
        },
        screen: {
        ...Object.fromEntries(screenKeys.map((key) => [key, serializable(readOriginal("screen", key, screen, screen[key]))])),
        orientation,
        devicePixelRatio: readOriginal("window", "devicePixelRatio", window, window.devicePixelRatio)
        },
        timezone: { timeZone: dateOptions.timeZone, locale: dateOptions.locale, offset: original.dateTimezoneOffset.call(new Date()) },
        media: Object.fromEntries(mediaQueries.map((query) => [query, Boolean(original.matchMedia?.call(window, query).matches)])),
        storage: {
        sessionStorage: storageAvailable("sessionStorage"),
        localStorage: storageAvailable("localStorage"),
        indexedDB: Boolean(window.indexedDB),
          openDatabase: typeof window.openDatabase === "function"
        },
        touch: {
          maxTouchPoints: navigatorSnapshot.maxTouchPoints || 0,
          touchStart: "ontouchstart" in window,
          touchEvent: (() => { try { document.createEvent("TouchEvent"); return true; } catch { return false; } })()
        },
        vendorFlavors: Object.fromEntries(vendorFlavorKeys.map((key) => [key, key in window])),
        fontPreferences: fingerprintJSFontPreferences || measuredFontPreferences,
        fonts: fingerprintJSFonts || measuredFonts?.fonts || [],
        fontMeasurements: measuredFonts?.measurements || null,
        canvas: captureCanvas(),
        webgl: captureWebgl(),
        audio,
        fingerprintJS
      };
    } finally {
      if (previous) apply(previous);
    }
  }

  function createUserAgentData(snapshot) {
    if (!snapshot) return null;
    const values = clone(snapshot.highEntropyValues || {});
    return {
      brands: clone(snapshot.brands || []),
      mobile: Boolean(snapshot.mobile),
      platform: snapshot.platform || "",
      getHighEntropyValues: async (hints = []) => Object.fromEntries(hints.filter((hint) => Object.hasOwn(values, hint)).map((hint) => [hint, clone(values[hint])])),
      toJSON() { return { brands: clone(this.brands), mobile: this.mobile, platform: this.platform }; }
    };
  }

  function fontPreferencePreset(element) {
    if (element?.tagName !== "SPAN" || element.textContent !== fontPreferenceText || element.style?.whiteSpace !== "nowrap") return null;
    const { font, fontFamily, fontSize } = element.style;
    if (fontSize === "1px") return "min";
    if (font === "-apple-system-body" || fontFamily.includes("-apple-system")) return "apple";
    if (fontFamily === "serif") return "serif";
    if (fontFamily === "sans-serif") return "sans";
    if (fontFamily === "monospace") return "mono";
    if (fontFamily === "system-ui") return "system";
    return !font && !fontFamily && !fontSize ? "default" : null;
  }

  function framePrototype(targetWindow, constructorName) {
    try { return targetWindow?.[constructorName]?.prototype || null; }
    catch { return null; }
  }

  function patchFontPreferenceWindow(targetWindow, snapshot) {
    if (!snapshot || snapshot.error) return;
    const prototype = framePrototype(targetWindow, "Element");
    if (!prototype || prototype.__sharedBrowserFontPreferencesPatched) return;
    const originalRect = prototype.getBoundingClientRect;
    try { Object.defineProperty(prototype, "__sharedBrowserFontPreferencesPatched", { configurable: true, value: true }); } catch {}
    fontPreferenceRecords.push({ prototype, getBoundingClientRect: originalRect });
    prototype.getBoundingClientRect = function () {
      const rect = originalRect.call(this);
      const preset = fontPreferencePreset(this);
      const width = preset ? snapshot[preset] : undefined;
      if (!Number.isFinite(width)) return rect;
      return new Proxy(rect, {
        get(target, property) {
          if (property === "width") return width;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
      });
    };
  }

  function fontProbe(element) {
    if (element?.tagName !== "SPAN" || element.textContent !== fontTestText) return null;
    const family = element.style?.fontFamily?.trim();
    if (!family) return null;
    if (fontBaseFamilies.includes(family)) return { base: family, font: null };
    const parts = family.split(",");
    const base = parts.pop()?.trim();
    if (!fontBaseFamilies.includes(base)) return null;
    const font = parts.join(",").trim().replace(/^['"]|['"]$/g, "");
    return font ? { base, font } : null;
  }

  function patchFontDetectionWindow(targetWindow, fonts, measurements) {
    const prototype = framePrototype(targetWindow, "HTMLElement");
    if (!prototype || prototype.__sharedBrowserFontsPatched) return;
    const widthDescriptor = Object.getOwnPropertyDescriptor(prototype, "offsetWidth");
    const heightDescriptor = Object.getOwnPropertyDescriptor(prototype, "offsetHeight");
    if (!widthDescriptor?.get || !heightDescriptor?.get) return;
    const available = new Set(fonts || []);
    const baseCache = { width: {}, height: {} };
    const metric = (element, dimension, originalGetter) => {
      const probe = fontProbe(element);
      if (!probe) return originalGetter.call(element);
      if (!probe.font) {
        const value = measurements?.base?.[probe.base]?.[dimension] ?? originalGetter.call(element);
        baseCache[dimension][probe.base] = value;
        return value;
      }
      const base = measurements?.base?.[probe.base]?.[dimension] ?? baseCache[dimension][probe.base] ?? originalGetter.call(element);
      if (!available.has(probe.font)) return base;
      const measured = measurements?.candidates?.[probe.font]?.[probe.base]?.[dimension];
      return Number.isFinite(measured) ? measured : base + 1;
    };
    try { Object.defineProperty(prototype, "__sharedBrowserFontsPatched", { configurable: true, value: true }); } catch {}
    fontDetectionRecords.push({ prototype, widthDescriptor, heightDescriptor });
    Object.defineProperty(prototype, "offsetWidth", { ...widthDescriptor, get() { return metric(this, "width", widthDescriptor.get); } });
    Object.defineProperty(prototype, "offsetHeight", { ...heightDescriptor, get() { return metric(this, "height", heightDescriptor.get); } });
  }

  function patchFontPreferences(snapshot, fonts, measurements) {
    if ((!snapshot || snapshot.error) && !Array.isArray(fonts)) return;
    for (const iframe of document.querySelectorAll?.("iframe") || []) {
      try {
        patchFontPreferenceWindow(iframe.contentWindow, snapshot);
        patchFontDetectionWindow(iframe.contentWindow, fonts, measurements);
      } catch {}
    }
  }

  function patchAppliedFingerprintWindow(targetWindow) {
    const fp = appliedFingerprint;
    if (!fp) return;
    patchFontPreferenceWindow(targetWindow, effectiveFontPreferences(fp));
    patchFontDetectionWindow(targetWindow, effectiveFonts(fp), fp.fontMeasurements);
  }

  function installFingerprintIframeHook() {
    if (!original.nodeAppendChild || !globalThis.Node) return;
    Node.prototype.appendChild = function (child) {
      const isIframe = child?.tagName === "IFRAME";
      if (isIframe) {
        const assignedOnload = child.onload;
        if (typeof assignedOnload === "function") {
          child.onload = function (event) {
            const invoke = () => {
              patchAppliedFingerprintWindow(child.contentWindow);
              return assignedOnload.call(this, event);
            };
            if (fingerprintReadyResolved) return invoke();
            fingerprintReady.then(invoke);
          };
        }
        child.addEventListener("load", () => patchAppliedFingerprintWindow(child.contentWindow), { capture: true, once: true });
      }
      const result = original.nodeAppendChild.call(this, child);
      if (isIframe && fingerprintReadyResolved) patchAppliedFingerprintWindow(child.contentWindow);
      return result;
    };
  }

  function patchWebgl(prototype, originals, snapshot) {
    if (!prototype || !originals.getParameter || !snapshot) return;
    prototype.getParameter = function (parameter) {
      const key = String(parameter);
      return Object.hasOwn(snapshot.parameters || {}, key) ? clone(snapshot.parameters[key]) : originals.getParameter.call(this, parameter);
    };
    if (originals.getSupportedExtensions && snapshot.supportedExtensions) prototype.getSupportedExtensions = () => [...snapshot.supportedExtensions];
    if (originals.getContextAttributes && snapshot.contextAttributes) prototype.getContextAttributes = () => clone(snapshot.contextAttributes);
    if (originals.getShaderPrecisionFormat && snapshot.precision) {
      prototype.getShaderPrecisionFormat = function (shader, type) {
        const value = snapshot.precision[`${shader}:${type}`];
        return value ? clone(value) : originals.getShaderPrecisionFormat.call(this, shader, type);
      };
    }
  }

  function patchCanvas(snapshot) {
    if (!snapshot || !original.canvasToDataURL || !globalThis.HTMLCanvasElement) return;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      if (this.width === 240 && this.height === 60 && snapshot.text) return snapshot.text;
      if (this.width === 122 && this.height === 110 && snapshot.geometry) return snapshot.geometry;
      return original.canvasToDataURL.apply(this, args);
    };
  }

  function patchOfflineAudio(target) {
    if (!original.offlineStartRendering || !globalThis.OfflineAudioContext || !Number.isFinite(target)) return;
    OfflineAudioContext.prototype.startRendering = function () {
      return Promise.resolve(original.offlineStartRendering.call(this)).then((buffer) => {
        if (this.length !== 5000 || this.sampleRate !== 44100 || buffer.numberOfChannels < 1) return buffer;
        return new Proxy(buffer, {
          get(source, property, receiver) {
            if (property !== "getChannelData") return Reflect.get(source, property, receiver);
            return (channel) => {
              const values = new Float32Array(source.getChannelData(channel));
              if (channel !== 0) return values;
              let current = 0;
              for (let index = 4500; index < values.length; index += 1) current += Math.abs(values[index]);
              const scale = current ? target / current : 1;
              for (let index = 4500; index < values.length; index += 1) values[index] *= scale;
              return values;
            };
          }
        });
      });
    };
  }

  function normalizeLegacy(fp) {
    if (fp?.navigator) return fp;
    return {
      ...fp,
      navigator: {
        userAgent: fp?.userAgent,
        platform: fp?.platform,
        language: fp?.languages?.[0],
        languages: fp?.languages,
        hardwareConcurrency: fp?.hardwareConcurrency,
        deviceMemory: fp?.deviceMemory
      },
      timezone: typeof fp?.timezone === "string" ? { timeZone: fp.timezone } : fp?.timezone
    };
  }

  function apply(value) {
    if (!value || typeof value !== "object") return;
    restoreDescriptors();
    restoreFunctions();
    const fp = normalizeLegacy(value);
    appliedFingerprint = fp;
    for (const key of navigatorKeys) define(Navigator.prototype, "navigator", key, fp.navigator?.[key]);
    if (fp.navigator?.plugins) {
      const plugins = createPluginArray(fp.navigator.plugins);
      define(Navigator.prototype, "navigator", "plugins", plugins);
      define(Navigator.prototype, "navigator", "mimeTypes", plugins.flatMap((plugin) => [...plugin]));
    }
    if (fp.navigator?.userAgentData) define(Navigator.prototype, "navigator", "userAgentData", createUserAgentData(fp.navigator.userAgentData));
    for (const key of screenKeys) define(Screen.prototype, "screen", key, fp.screen?.[key]);
    define(window, "window", "devicePixelRatio", fp.screen?.devicePixelRatio);
    if (fp.screen?.orientation && globalThis.ScreenOrientation) {
      define(ScreenOrientation.prototype, "orientation", "type", fp.screen.orientation.type);
      define(ScreenOrientation.prototype, "orientation", "angle", fp.screen.orientation.angle);
    }
    if (fp.timezone?.timeZone || fp.timezone?.locale) {
      Intl.DateTimeFormat = function (locales, options) {
        return new original.dateTimeFormat(locales || fp.timezone.locale, { ...options, timeZone: options?.timeZone || fp.timezone.timeZone });
      };
      Intl.DateTimeFormat.prototype = original.dateTimeFormat.prototype;
      Object.setPrototypeOf(Intl.DateTimeFormat, original.dateTimeFormat);
    }
    if (Number.isFinite(fp.timezone?.offset)) Date.prototype.getTimezoneOffset = () => fp.timezone.offset;
    if (original.matchMedia && fp.media) {
      window.matchMedia = function (query) {
        const result = original.matchMedia.call(window, query);
        if (!Object.hasOwn(fp.media, query)) return result;
        return new Proxy(result, { get: (target, property) => {
          if (property === "matches") return Boolean(fp.media[query]);
          const nested = Reflect.get(target, property, target);
          return typeof nested === "function" ? nested.bind(target) : nested;
        } });
      };
    }
    for (const storageName of ["sessionStorage", "localStorage", "indexedDB"]) {
      if (fp.storage?.[storageName] === false) define(window, "window", storageName, null);
    }
    if (fp.touch?.touchStart && !("ontouchstart" in window)) define(window, "window", "ontouchstart", null);
    patchFontPreferences(
      effectiveFontPreferences(fp),
      effectiveFonts(fp),
      fp.fontMeasurements
    );
    patchCanvas(fp.canvas);
    patchWebgl(globalThis.WebGLRenderingContext?.prototype, {
      getParameter: original.webglGetParameter,
      getSupportedExtensions: original.webglGetSupportedExtensions,
      getShaderPrecisionFormat: original.webglGetShaderPrecisionFormat,
      getContextAttributes: original.webglGetContextAttributes
    }, fp.webgl);
    patchWebgl(globalThis.WebGL2RenderingContext?.prototype, {
      getParameter: original.webgl2GetParameter,
      getSupportedExtensions: original.webgl2GetSupportedExtensions,
      getShaderPrecisionFormat: original.webgl2GetShaderPrecisionFormat,
      getContextAttributes: original.webgl2GetContextAttributes
    }, fp.webgl);
    if (fp.audio) {
      define(globalThis.AudioContext?.prototype, "audio", "baseLatency", fp.audio.baseLatency);
      define(globalThis.AudioContext?.prototype, "audio", "outputLatency", fp.audio.outputLatency);
      define(globalThis.BaseAudioContext?.prototype, "audio", "sampleRate", fp.audio.sampleRate);
      define(globalThis.AudioDestinationNode?.prototype, "audio", "maxChannelCount", fp.audio.maxChannelCount);
    }
    patchOfflineAudio(fp.audio?.fingerprint);
  }

  function clear() {
    appliedFingerprint = null;
    restoreDescriptors();
    restoreFunctions();
  }

  installFingerprintIframeHook();
  installFingerprintJSHook();
  fingerprintReadyTimer = setTimeout(markFingerprintReady, 2000);

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "shared-browser-extension") return;
    if (event.data.type === "APPLY_FINGERPRINT") { apply(event.data.fingerprint); markFingerprintReady(); }
    if (event.data.type === "CLEAR_FINGERPRINT") { clear(); markFingerprintReady(); }
    if (event.data.type === "FINGERPRINT_READY") markFingerprintReady();
    if (event.data.type === "CAPTURE_ACTUAL") {
      captureActual().then((fingerprint) => window.postMessage({
        source: "shared-browser-extension", type: "ACTUAL_FINGERPRINT", requestId: event.data.requestId, fingerprint
      }, "*")).catch((error) => window.postMessage({
        source: "shared-browser-extension", type: "ACTUAL_FINGERPRINT", requestId: event.data.requestId, fingerprint: null, error: error.message
      }, "*"));
    }
  });
})();
