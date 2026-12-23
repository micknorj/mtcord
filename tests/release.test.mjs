import test from "node:test";
import assert from "node:assert/strict";
import { designHashes, verifyExtensionFiles, version } from "../scripts/release-utils.mjs";

function fixture(target = "chromium") {
  const manifest = {
    manifest_version: 3, name: "MTcord", version, permissions: ["activeTab"],
    host_permissions: ["https://discord.com/*", "https://cdn.discordapp.com/*", "https://media.discordapp.net/*"],
    background: target === "firefox" ? { scripts: ["assets/background.js"] } : { service_worker: "assets/background.js" },
    content_scripts: [{ js: ["assets/content.js"] }],
    ...(target === "firefox" ? { browser_specific_settings: { gecko: { id: "@micknorj.tools-mtcord" } } } : {}),
  };
  const encode = (text) => new TextEncoder().encode(text);
  const files = {
    "manifest.json": encode(JSON.stringify(manifest)), "index.html": encode('<link rel="stylesheet" href="./assets/base.css"><link rel="stylesheet" href="./assets/tools.css"><script src="/assets/app.js"></script>'),
    "assets/app.js": encode(""), "assets/background.js": encode(""), "assets/content.js": encode(""),
  };
  for (const name of ["LICENSE", "third-party-notices.md", "licenses/react.txt", "licenses/react-dom.txt", "licenses/scheduler.txt", "licenses/fflate.txt"]) files[name] = encode("License");
  files["assets/base.css"] = encode("body { margin: 0 }");
  files["assets/tools.css"] = encode(".tools { color: white }");
  files["licenses/design.txt"] = encode("License");
  files["design-sha256.txt"] = encode(designHashes(files));
  return files;
}

test("validates both native browser manifests", () => {
  for (const target of ["chromium", "firefox"]) assert.equal(verifyExtensionFiles(fixture(target), target).version, version);
});
test("rejects packages missing runtime assets or license terms", () => {
  for (const missing of ["assets/app.js", "assets/content.js", "LICENSE", "licenses/react.txt", "licenses/scheduler.txt"]) {
    const files = fixture(); delete files[missing];
    assert.throws(() => verifyExtensionFiles(files, "chromium"), /Missing or invalid release file/);
  }
});
test("rejects stale manifest versions and expanded permissions", () => {
  for (const override of [{ version: "0.0.0" }, { permissions: ["activeTab", "tabs"] }]) {
    const files = fixture();
    files["manifest.json"] = new TextEncoder().encode(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(files["manifest.json"])), ...override }));
    assert.throws(() => verifyExtensionFiles(files, "chromium"));
  }
});
test("rejects development files, path traversal, and missing imported chunks", () => {
  for (const name of ["assets/app.js.map", "../private.json", ".env", "node_modules/secret.js", "credentials.json"]) {
    const files = fixture(); files[name] = new Uint8Array();
    assert.throws(() => verifyExtensionFiles(files, "chromium"), /Development or private file/);
  }
  const files = fixture(); files["assets/background.js"] = new TextEncoder().encode('import "./missing.js";');
  assert.throws(() => verifyExtensionFiles(files, "chromium"), /missing.js/);
});

test("rejects missing, changed or network-dependent design files", () => {
  const files = fixture();
  files["assets/base.css"] = new TextEncoder().encode('@import "https://example.invalid/";');
  assert.throws(() => verifyExtensionFiles(files, "chromium"), /checksum mismatch/);
  files["design-sha256.txt"] = new TextEncoder().encode(designHashes(files));
  assert.throws(() => verifyExtensionFiles(files, "chromium"), /Unexpected design request/);
  delete files["assets/tools.css"];
  assert.throws(() => verifyExtensionFiles(files, "chromium"), /Missing/);
});
