const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const optFirefox = process.argv.includes("--firefox");
const manifestFilename = optFirefox ? "manifest.firefox.json" : "manifest.json";
const manifest = JSON.parse(fs.readFileSync(path.join(root, manifestFilename), "utf8"));
const backgroundFiles = manifest.background.scripts || [manifest.background.service_worker];
const files = [...backgroundFiles, manifest.action.default_popup, manifest.options_page];
for (const file of files) {
  if (!fs.existsSync(path.join(root, file))) throw new Error(`File referenced by the manifest does not exist: ${file}`);
}
for (const file of fs.readdirSync(path.join(root, "src")).filter((name) => name.endsWith(".js"))) {
  new vm.Script(fs.readFileSync(path.join(root, "src", file), "utf8"), { filename: file });
}
console.log(`Check passed: ${manifestFilename}, Manifest ${manifest.manifest_version}, version ${manifest.version}`);
