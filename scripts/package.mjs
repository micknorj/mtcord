import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { zipSync } from "fflate";
import { collectFiles, designHashes, root, targets, verifyExtensionFiles, version } from "./release-utils.mjs";

function writePackage(name, data) {
  const path = resolve(root, name);
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error("Invalid package output path: " + name);
  writeFileSync(path, data);
}
const hashes = [];
for (const target of targets) {
  const files = collectFiles(resolve(root, "dist", target));
  for (const name of ["LICENSE", "third-party-notices.md"]) {
    files[name] = new Uint8Array(readFileSync(resolve(root, name)));
  }
  for (const dependency of ["react", "react-dom", "scheduler", "fflate"]) {
    files[`licenses/${dependency}.txt`] = new Uint8Array(readFileSync(resolve(root, "node_modules", dependency, "LICENSE")));
  }
  for (const name of ["base.css", "tools.css"]) {
    const source = readFileSync(resolve(root, "../design/src", name));
    if (!source.equals(files["assets/" + name])) throw new Error("Rebuild after editing " + name);
  }
  files["licenses/design.txt"] = readFileSync(resolve(root, "../design/LICENSE"));
  files["design-sha256.txt"] = new TextEncoder().encode(designHashes(files));
  verifyExtensionFiles(files, target);
  const filename = `mtcord-v${version}-${target}.zip`;
  const zip = zipSync(files, { level: 9, mtime: new Date(Date.UTC(2000, 0, 1)) });
  writePackage(filename, zip);
  hashes.push(`${createHash("sha256").update(zip).digest("hex")}  ${filename}`);
  console.log(`Packaged ${filename} (${zip.length} bytes)`);
}
writePackage("sha256sums.txt", `${hashes.join("\n")}\n`);
