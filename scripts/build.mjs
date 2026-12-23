import { lstatSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vite = resolve(root, "node_modules", "vite", "bin", "vite.js");

function verifyDirectory(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error("Invalid build output directory: " + path);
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
}
