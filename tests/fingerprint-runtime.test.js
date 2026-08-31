const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../src/fingerprint-runtime.js"), "utf8");

function createRuntime() {
  const listeners = {};
  function Navigator() {}
  function Screen() {}
  function ScreenOrientation() {}
  function Node() {}
  Node.prototype.appendChild = function (child) { return child; };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    TextEncoder,
    Navigator,
    Screen,
    ScreenOrientation,
    Node,
    navigator: new Navigator(),
    screen: Object.assign(new Screen(), { orientation: Object.assign(new ScreenOrientation(), { type: "landscape-primary", angle: 0 }) }),
    document: { createElement() { throw new Error("not used"); }, createEvent() { throw new Error("not used"); }, querySelectorAll() { return []; } },
    addEventListener(type, listener) { listeners[type] = listener; },
    postMessage() {},
    matchMedia(query) { return { media: query, matches: false, addEventListener() {}, removeEventListener() {} }; }
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(source, context, { filename: "fingerprint-runtime.js" });
  return { context, dispatch: (data) => listeners.message({ source: sandbox, data }) };
}

test("the page-global FingerprintJS returns the remote visitorId and complete components", async () => {
  const { context, dispatch } = createRuntime();
  context.FingerprintJS = {
    async load() {
      return { async get() { return { visitorId: "actual-id", components: { canvas: { value: "actual" } } }; } };
    }
  };
  dispatch({ source: "shared-browser-extension", type: "APPLY_FINGERPRINT", fingerprint: {
    schemaVersion: 2,
    navigator: { userAgent: "remote-agent" },
    fingerprintJS: { available: true, result: { visitorId: "remote-id", components: { canvas: { value: "remote" }, audio: { value: 123 } } } }
  } });

  const result = await context.FingerprintJS.load().then((agent) => agent.get());
  assert.equal(result.visitorId, "remote-id");
  assert.deepEqual(JSON.parse(JSON.stringify(result.components)), {
    canvas: { value: "remote" },
    audio: { value: 123 }
  });
  assert.equal(context.navigator.userAgent, "remote-agent");

  dispatch({ source: "shared-browser-extension", type: "CLEAR_FINGERPRINT" });
  const restored = await context.FingerprintJS.load().then((agent) => agent.get());
  assert.equal(restored.visitorId, "actual-id");
});

test("FingerprintJS no longer returns a font removed from either remote font list", async () => {
  const { context, dispatch } = createRuntime();
  context.FingerprintJS = {
    async load() {
      return { async get() { return { visitorId: "actual-id" }; } };
    }
  };
  dispatch({ source: "shared-browser-extension", type: "APPLY_FINGERPRINT", fingerprint: {
    schemaVersion: 3,
    navigator: {},
    fonts: ["Calibri"],
    fontMeasurements: {
      base: { monospace: { width: 100, height: 20 } },
      candidates: { SimHei: { monospace: { width: 120, height: 20 } } }
    },
    fingerprintJS: {
      available: true,
      result: {
        visitorId: "old-id",
        components: {
          fonts: { value: ["Calibri", "Segoe UI Light", "SimHei"], duration: 1 },
          canvas: { value: { geometry: "remote" }, duration: 1 }
        }
      }
    }
  } });

  const result = await context.FingerprintJS.load().then((agent) => agent.get());
  assert.deepEqual(JSON.parse(JSON.stringify(result.components.fonts.value)), ["Calibri"]);
  assert.notEqual(result.visitorId, "old-id");
  assert.match(result.visitorId, /^[0-9a-f]{32}$/);

  dispatch({ source: "shared-browser-extension", type: "APPLY_FINGERPRINT", fingerprint: {
    schemaVersion: 3,
    navigator: {},
    fonts: ["Calibri", "SimHei"],
    fingerprintJS: {
      available: true,
      result: {
        visitorId: "another-old-id",
        components: { fonts: { value: ["Calibri"], duration: 1 } }
      }
    }
  } });
  const reverse = await context.FingerprintJS.load().then((agent) => agent.get());
  assert.deepEqual(JSON.parse(JSON.stringify(reverse.components.fonts.value)), ["Calibri"]);
  assert.equal(reverse.visitorId, "another-old-id");
});

test("the initial FingerprintJS load waits for the cache to be applied", async () => {
  const { context, dispatch } = createRuntime();
  let loadCalled = false;
  context.FingerprintJS = {
    async load() {
      loadCalled = true;
      return { async get() { return { visitorId: "actual-id" }; } };
    }
  };
  const loading = context.FingerprintJS.load();
  await Promise.resolve();
  assert.equal(loadCalled, false);
  dispatch({ source: "shared-browser-extension", type: "FINGERPRINT_READY" });
  await loading;
  assert.equal(loadCalled, true);
});

test("the font-detection iframe onload waits for remote fonts to be applied", async () => {
  const { context, dispatch } = createRuntime();
  let loaded = false;
  const iframe = {
    tagName: "IFRAME",
    contentWindow: {},
    onload() { loaded = true; },
    addEventListener(_type, listener) { this.captureListener = listener; }
  };
  context.Node.prototype.appendChild.call({}, iframe);
  iframe.onload({ type: "load" });
  await Promise.resolve();
  assert.equal(loaded, false);

  dispatch({ source: "shared-browser-extension", type: "APPLY_FINGERPRINT", fingerprint: {
    schemaVersion: 2,
    navigator: {},
    fonts: ["Calibri"]
  } });
  await Promise.resolve();
  assert.equal(loaded, true);
});

test("the fingerprint snapshot covers the primary FingerprintJS-visible signals", () => {
  for (const token of [
    "userAgentData", "plugins", "devicePixelRatio", "captureCanvas", "captureWebgl", "captureAudio", "captureFontPreferences", "captureFonts", "patchFontPreferences", "patchFontDetectionWindow", "installFingerprintIframeHook",
    "getShaderPrecisionFormat", "matchMedia", "getTimezoneOffset", "OfflineAudioContext", "fingerprintJS"
  ]) assert.match(source, new RegExp(token));
});
