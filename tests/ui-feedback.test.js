const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("进行中状态不使用 Toast", () => {
  assert.doesNotMatch(read("src/popup.js"), /toast\.info\(/);
  assert.doesNotMatch(read("src/options.js"), /toast\.info\(/);
});

test("远程操作按钮提供加载图标", () => {
  assert.match(read("src/popup.html"), /class="button-spinner"/);
  assert.match(read("src/options.html"), /class="button-spinner"/);
  assert.match(read("src/popup.js"), /setRemoteButtonLoading/);
  assert.match(read("src/options.js"), /setRemoteButtonLoading/);
});

test("保存设置期间禁用本地按钮", () => {
  const options = read("src/options.js");
  assert.match(options, /saveButton\.disabled = true/);
  assert.match(options, /saveButton\.disabled = false/);
});
