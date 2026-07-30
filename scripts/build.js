const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const output = path.join(root, "dist");
const staging = path.join(output, "extension");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const optBuildCrx = process.argv.includes("--crx");
const optBuildZip = process.argv.includes("--zip");

function cleanInsideOutput(target) {
  const resolved = path.resolve(target);
  if (resolved !== output && !resolved.startsWith(`${output}${path.sep}`)) {
    throw new Error(`Refusing to clean a path outside ${output}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function collectFiles(directory, prefix = "") {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    const relative = path.posix.join(prefix, entry.name);
    return entry.isDirectory() ? collectFiles(absolute, relative) : [{ absolute, relative }];
  });
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

function createZip(files, destination) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of files) {
    const data = fs.readFileSync(file.absolute);
    const name = Buffer.from(file.relative.replaceAll("\\", "/"));
    const stat = fs.statSync(file.absolute);
    const stamp = dosTime(stat.mtime);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt16LE(stamp.time, 10); local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8); central.writeUInt16LE(0, 10); central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14); central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(destination, Buffer.concat([...localParts, centralDirectory, end]));
}

function extensionFiles() {
  return [
    { absolute: path.join(root, "manifest.json"), relative: "manifest.json" },
    ...collectFiles(path.join(root, "src"), "src")
  ];
}

function resetOutput() {
  cleanInsideOutput(output);
  fs.mkdirSync(output, { recursive: true });
}

function buildDist() {
  cleanInsideOutput(staging);
  fs.mkdirSync(staging, { recursive: true });
  fs.copyFileSync(path.join(root, "manifest.json"), path.join(staging, "manifest.json"));
  fs.cpSync(path.join(root, "src"), path.join(staging, "src"), { recursive: true });
  console.log(`Created ${staging}`);
}

function findChrome() {
  const explicit = process.env.CHROME_PATH;
  const candidates = [
    explicit,
    process.platform === "win32" && path.join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
    process.platform === "win32" && path.join(process.env["ProgramFiles(x86)"] || "", "Google/Chrome/Application/chrome.exe"),
    process.platform === "win32" && path.join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
    process.platform === "darwin" && "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    process.platform === "linux" && "google-chrome",
    process.platform === "linux" && "chromium"
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && fs.existsSync(candidate)) return candidate;
    if (!path.isAbsolute(candidate) && spawnSync(candidate, ["--version"], { stdio: "ignore" }).status === 0) return candidate;
  }
  throw new Error("Chrome was not found. Set CHROME_PATH to the Chrome executable.");
}

function buildZip() {
  const destination = path.join(output, `shared-browser-${manifest.version}.zip`);
  createZip(extensionFiles(), destination);
  console.log(`Created ${destination}`);
}

function buildCrx() {
  const generatedCrx = `${staging}.crx`;
  const generatedPem = `${staging}.pem`;
  const key = path.join(root, "shared-browser.pem");
  fs.rmSync(generatedCrx, { force: true });
  fs.rmSync(generatedPem, { force: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shared-browser-chrome-"));
  const args = ["--headless", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, `--pack-extension=${staging}`];
  if (fs.existsSync(key)) args.push(`--pack-extension-key=${key}`);
  const result = spawnSync(findChrome(), args, { stdio: "inherit" });
  fs.rmSync(profile, { recursive: true, force: true });
  if (result.status !== 0) throw new Error(`Chrome packaging failed with exit code ${result.status}.`);
  if (!fs.existsSync(generatedCrx)) throw new Error("Chrome did not create a CRX file.");
  if (fs.existsSync(generatedPem)) fs.renameSync(generatedPem, key);
  const destination = path.join(output, `shared-browser-${manifest.version}.crx`);
  fs.rmSync(destination, { force: true });
  fs.renameSync(generatedCrx, destination);
  console.log(`Created ${destination}`);
  console.log(`Signing key: ${key}. Back it up; later versions must use the same key.`);
}

resetOutput();
if (!optBuildZip && !optBuildCrx) {
  buildDist();
} else {
  if (optBuildZip) buildZip();
  if (optBuildCrx) {
    buildDist();
    buildCrx();
    cleanInsideOutput(staging);
  }
}
