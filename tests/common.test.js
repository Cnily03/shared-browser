const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/common.js");

const { joinUrl, cookieFileName, cookieKey, domainAllowed, parseDomainAllowlist, cookieSetDetails } = global.SharedBrowser;

test("白名单远程文件具有默认路径", () => {
  assert.equal(global.SharedBrowser.DEFAULTS.allowlistFile, "allowlist.txt");
  assert.equal(global.SharedBrowser.MESSAGE_TYPES.uploadAllowlist, "uploadAllowlistFile");
  assert.equal(global.SharedBrowser.MESSAGE_TYPES.downloadAllowlist, "downloadAllowlistFile");
});

test("拼接并编码 WebDAV 路径", () => {
  assert.equal(joinUrl("https://dav.test/base/", "cookies", "a b.json"), "https://dav.test/base/cookies/a%20b.json");
});

test("Cookie 文件按当前主机区分", () => {
  assert.equal(cookieFileName("https://chat.openai.com/path"), "chat.openai.com.json");
  assert.equal(cookieFileName("http://localhost:8080"), "localhost_8080.json");
});

test("域名白名单区分精确和子域规则", () => {
  const rules = ".openai.com\nchatgpt.com";
  assert.equal(domainAllowed("api.openai.com", rules), true);
  assert.equal(domainAllowed("openai.com", rules), true);
  assert.equal(domainAllowed("chatgpt.com", rules), true);
  assert.equal(domainAllowed("www.chatgpt.com", rules), false);
  assert.equal(domainAllowed("evilchatgpt.com", rules), false);
  assert.equal(domainAllowed("openai.com.evil.test", rules), false);
  assert.deepEqual(parseDomainAllowlist("a.com, b.com\n# note"), ["a.com", "b.com"]);
});

test("白名单支持全局匹配、顺序排除和后续重新包含", () => {
  const rules = ".\n!.openai.com\nchat.openai.com";
  assert.equal(domainAllowed("example.com", rules), true);
  assert.equal(domainAllowed("127.0.0.1", rules), true);
  assert.equal(domainAllowed("api.openai.com", rules), false);
  assert.equal(domainAllowed("chat.openai.com", rules), true);
  assert.equal(domainAllowed("openai.com", "!.openai.com\n.openai.com"), true);
  assert.deepEqual(parseDomainAllowlist(".\n! .openai.com\n!\nchat.openai.com"), [".", "!.openai.com", "chat.openai.com"]);
});

test("下载 Cookie 时只保留可设置字段", () => {
  const value = cookieSetDetails({ name: "sid", value: "x", domain: ".example.com", path: "/", secure: true, httpOnly: true, sameSite: "lax", session: false, expirationDate: 123 });
  assert.equal(value.url, "https://example.com/");
  assert.equal(value.domain, ".example.com");
  assert.equal(value.sameSite, "lax");
  assert.equal(value.storeId, undefined);
});

test("可明确指定下载设备的 Cookie Store", () => {
  const value = cookieSetDetails({ name: "sid", value: "x", domain: ".example.com", path: "/", secure: true }, "local-store");
  assert.equal(value.storeId, "local-store");
});

test("Cookie 标识由域名、路径和名称组成", () => {
  assert.equal(cookieKey({ storeId: "1", domain: ".example.com", path: "/app", name: "sid" }), ".example.com\t/app\tsid");
});
