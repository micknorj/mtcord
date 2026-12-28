import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vite = resolve(root, "node_modules", "vite", "bin", "vite.js");

function verifyDirectory(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error("Invalid build output directory: " + path);
}

function postProcessManifest(output) {
  const manifestPath = resolve(output, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  for (const script of manifest.content_scripts ?? []) {
    for (const file of script.js ?? []) {
      const code = readFileSync(resolve(output, file), "utf8");
      if (/\b(?:chrome|browser)\.runtime\.getURL\b/.test(code)) {
        throw new Error(`Content script ${file} unexpectedly calls runtime.getURL`);
      }
    }
  }

  delete manifest.web_accessible_resources;
  if (manifest.browser_specific_settings && typeof manifest.browser_specific_settings === "object") {
    delete manifest.browser_specific_settings.gecko_android;
  }

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const dist = resolve(root, "dist");
verifyDirectory(dist);

for (const target of ["chromium", "firefox"]) {
  const output = resolve(dist, target);
  verifyDirectory(output);
  if (lstatSync(output, { throwIfNoEntry: false })) {
    for (const entry of readdirSync(output, { withFileTypes: true, recursive: true })) {
      if (entry.isSymbolicLink()) throw new Error("Build output contains a symbolic link: " + entry.name);
    }
  }
  const result = spawnSync(process.execPath, [vite, "build", "--outDir", `dist/${target}`], {
    cwd: root,
    env: { ...process.env, MTCORD_TARGET: target },
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
  postProcessManifest(output);
}
