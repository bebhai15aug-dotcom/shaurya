#!/usr/bin/env node
// Build a signed Shaurya release and write the update files.
//
//   node tools/release/build.mjs --notes "What changed in this version"
//   node tools/release/build.mjs --notes "..." --base-url https://example.com/shaurya
//
// The build signs the update package with tools/release/updater.key.
// Keep that file secret. Without it, users cannot get updates.
//
// Output folder: src-tauri/target/release/bundle/update/
//   Shaurya.app.tar.gz       the update package (macOS, Apple Silicon)
//   Shaurya.app.tar.gz.sig   its signature
//   latest.json              the file the app reads to find the update
//   Shaurya_<version>_aarch64.dmg  the installer for new users
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const keyPath = path.join(here, "updater.key");

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

const notes = arg("notes", "");
const baseUrl = arg("base-url", process.env.SHAURYA_DOWNLOAD_BASE || "").replace(/\/+$/, "");

if (!fs.existsSync(keyPath)) {
  console.error(`Missing ${keyPath}. Run: npx tauri signer generate -w tools/release/updater.key`);
  process.exit(1);
}

const conf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
const version = conf.version;
const bundleDir = path.join(root, "src-tauri/target/release/bundle");
const macosDir = path.join(bundleDir, "macos");
const dmgDir = path.join(bundleDir, "dmg");
const outDir = path.join(bundleDir, "update");

console.log(`Building Shaurya ${version} with update signing...`);
const result = spawnSync("npm", ["run", "tauri", "build"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: keyPath,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
  },
});
if (result.status !== 0) {
  console.error("Build failed. Nothing was published.");
  process.exit(result.status ?? 1);
}

const tarName = "Shaurya.app.tar.gz";
const tarPath = path.join(macosDir, tarName);
const sigPath = `${tarPath}.sig`;
if (!fs.existsSync(tarPath) || !fs.existsSync(sigPath)) {
  console.error("The build did not make the update package. Check createUpdaterArtifacts in tauri.conf.json.");
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
const tarOut = path.join(outDir, tarName);
const sigOut = path.join(outDir, `${tarName}.sig`);
fs.copyFileSync(tarPath, tarOut);
fs.copyFileSync(sigPath, sigOut);

const dmgName = `Shaurya_${version}_aarch64.dmg`;
const dmgPath = path.join(dmgDir, dmgName);
if (fs.existsSync(dmgPath)) {
  fs.copyFileSync(dmgPath, path.join(outDir, dmgName));
  // A copy with a fixed name keeps the download link the same for every version.
  fs.copyFileSync(dmgPath, path.join(outDir, "Shaurya.dmg"));
}

const urlFor = (name) => (baseUrl ? `${baseUrl}/${encodeURIComponent(name)}` : name);
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    "darwin-aarch64": {
      signature: fs.readFileSync(sigPath, "utf8").trim(),
      url: urlFor(tarName),
    },
  },
};
fs.writeFileSync(path.join(outDir, "latest.json"), JSON.stringify(manifest, null, 2));
fs.writeFileSync(
  path.join(outDir, "upload.txt"),
  [
    "Upload these files to the same public folder (for example a GitHub release):",
    `  ${tarName}`,
    `  ${dmgName}`,
    "  Shaurya.dmg",
    "  latest.json",
    "",
    "The update link (Settings > Updates):",
    urlFor("latest.json"),
    "",
    "The download link for new users (Settings > License > Share):",
    urlFor("Shaurya.dmg"),
    "",
  ].join("\n"),
);

console.log("\nRelease files are ready:");
console.log(`  ${outDir}`);
console.log(`  version: ${version}`);
console.log(`  update link: ${urlFor("latest.json")}`);
console.log(`  download link: ${urlFor("Shaurya.dmg")}`);
