const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const files = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_page];
for (const file of files) {
  if (!fs.existsSync(path.join(root, file))) throw new Error(`File referenced by the manifest does not exist: ${file}`);
}
for (const file of fs.readdirSync(path.join(root, "src")).filter((name) => name.endsWith(".js"))) {
  new vm.Script(fs.readFileSync(path.join(root, "src", file), "utf8"), { filename: file });
}
console.log(`Check passed: Manifest ${manifest.manifest_version}, version ${manifest.version}`);
