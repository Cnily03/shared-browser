const test = require("node:test");
const assert = require("node:assert/strict");

require("../src/toast.js");

test("Toast 提示由统一管理类提供", () => {
  assert.equal(typeof global.ToastManager, "function");
  assert.equal(typeof global.ToastManager.prototype.info, "function");
  assert.equal(typeof global.ToastManager.prototype.success, "function");
  assert.equal(typeof global.ToastManager.prototype.error, "function");
  assert.equal(typeof global.ToastManager.prototype.clear, "function");
});

test("Toast 管理类创建并平滑关闭顶部提示", async () => {
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = [];
      this.attributes = {};
      this.listeners = {};
      this.style = {};
      this.layoutReads = 0;
      this.addedClasses = [];
      this.classList = { add: (...names) => { this.addedClasses.push(...names); } };
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    append(...children) { children.forEach((child) => { child.parent = this; this.children.push(child); }); }
    getBoundingClientRect() { this.layoutReads += 1; return { height: 42 }; }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    }
  }
  const document = { body: new FakeElement("body"), createElement: (tagName) => new FakeElement(tagName) };
  const manager = new global.ToastManager({ document, exitDuration: 2 });
  const handle = manager.success("保存成功", { duration: 0 });

  assert.equal(document.body.children[0], manager.container);
  assert.equal(manager.items.length, 1);
  assert.equal(handle.element.attributes.role, "status");
  assert.equal(handle.element.children[1].textContent, "保存成功");
  handle.close();
  assert.equal(manager.items.length, 0);
  assert.equal(handle.element.style.height, "42px");
  assert.equal(handle.element.layoutReads, 2);
  assert.equal(manager.container.children.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(handle.element.addedClasses, ["toast-leaving", "toast-collapsing"]);
  assert.equal(manager.container.children.length, 0);
});
