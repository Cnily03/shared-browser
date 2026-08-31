const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/common.js");

const { joinUrl, cookieFileName, cookieKey, domainAllowed, parseDomainAllowlist, cookieSetDetails } = global.SharedBrowser;

test("the remote allowlist file has a default path", () => {
  assert.equal(global.SharedBrowser.DEFAULTS.allowlistFile, "allowlist.txt");
  assert.equal(global.SharedBrowser.MESSAGE_TYPES.uploadAllowlist, "uploadAllowlistFile");
  assert.equal(global.SharedBrowser.MESSAGE_TYPES.downloadAllowlist, "downloadAllowlistFile");
});

test("joins and encodes WebDAV paths", () => {
  assert.equal(joinUrl("https://dav.test/base/", "cookies", "a b.json"), "https://dav.test/base/cookies/a%20b.json");
});

test("cookie files are separated by current host", () => {
  assert.equal(cookieFileName("https://chat.openai.com/path"), "chat.openai.com.json");
  assert.equal(cookieFileName("http://localhost:8080"), "localhost_8080.json");
});

test("the domain allowlist distinguishes exact and subdomain rules", () => {
  const rules = ".openai.com\nchatgpt.com";
  assert.equal(domainAllowed("api.openai.com", rules), true);
  assert.equal(domainAllowed("openai.com", rules), true);
  assert.equal(domainAllowed("chatgpt.com", rules), true);
  assert.equal(domainAllowed("www.chatgpt.com", rules), false);
  assert.equal(domainAllowed("evilchatgpt.com", rules), false);
  assert.equal(domainAllowed("openai.com.evil.test", rules), false);
  assert.deepEqual(parseDomainAllowlist("a.com, b.com\n# note"), ["a.com", "b.com"]);
});

test("the allowlist supports global matching, ordered exclusions, and later re-inclusion", () => {
  const rules = ".\n!.openai.com\nchat.openai.com";
  assert.equal(domainAllowed("example.com", rules), true);
  assert.equal(domainAllowed("127.0.0.1", rules), true);
  assert.equal(domainAllowed("api.openai.com", rules), false);
  assert.equal(domainAllowed("chat.openai.com", rules), true);
  assert.equal(domainAllowed("openai.com", "!.openai.com\n.openai.com"), true);
  assert.deepEqual(parseDomainAllowlist(".\n! .openai.com\n!\nchat.openai.com"), [".", "!.openai.com", "chat.openai.com"]);
});

test("downloaded cookies retain only writable fields", () => {
  const value = cookieSetDetails({ name: "sid", value: "x", domain: ".example.com", path: "/", secure: true, httpOnly: true, sameSite: "lax", session: false, expirationDate: 123 });
  assert.equal(value.url, "https://example.com/");
  assert.equal(value.domain, ".example.com");
  assert.equal(value.sameSite, "lax");
  assert.equal(value.storeId, undefined);
});

test("the destination cookie store can be specified explicitly", () => {
  const value = cookieSetDetails({ name: "sid", value: "x", domain: ".example.com", path: "/", secure: true }, "local-store");
  assert.equal(value.storeId, "local-store");
});

test("cookie identity consists of domain, path, and name", () => {
  assert.equal(cookieKey({ storeId: "1", domain: ".example.com", path: "/app", name: "sid" }), ".example.com\t/app\tsid");
});
