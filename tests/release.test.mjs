import test from "node:test";
import assert from "node:assert/strict";
import { designHashes, verifyExtensionFiles, version } from "../scripts/release-utils.mjs";

const ICONS = {
  "16": "icons/icon-16.png",
  "32": "icons/icon-32.png",
  "48": "icons/icon-48.png",
  "128": "icons/icon-128.png",
};

function fixture(target = "chromium") {
  const manifest = {
    manifest_version: 3,
    name: "MTcord",
    version,
    permissions: ["activeTab", "scripting"],
    host_permissions: [
      "https://discord.com/*",
      "https://cdn.discordapp.com/*",
      "https://media.discordapp.net/*",
    ],
    icons: ICONS,
    action: {
      default_title: "Open MTcord",
      default_icon: ICONS,
    },
    background: target === "firefox"
      ? { scripts: ["assets/background.js"], type: "module" }
      : { service_worker: "assets/background.js", type: "module" },
    content_scripts: [{ js: ["assets/content.js"] }],
    ...(target === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "@micknorj.tools-mtcord",
              data_collection_permissions: { required: ["none"] },
              strict_min_version: "140.0",
            },
          },
        }
      : {}),
  };
  const encode = (text) => new TextEncoder().encode(text);
  const files = {
    "manifest.json": encode(JSON.stringify(manifest)),
    "index.html": encode(
      '<link rel="icon" href="./icons/icon-32.png"><link rel="stylesheet" href="./assets/base.css"><link rel="stylesheet" href="./assets/tools.css"><script src="/assets/app.js"></script>',
    ),
    "assets/app.js": encode(""),
    "assets/background.js": encode(""),
    "assets/content.js": encode(""),
  };
  for (const iconPath of Object.values(ICONS)) {
    files[iconPath] = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  }
  for (const name of [
    "LICENSE",
    "third-party-notices.md",
    "licenses/react.txt",
    "licenses/react-dom.txt",
    "licenses/scheduler.txt",
    "licenses/fflate.txt",
  ]) {
    files[name] = encode("License");
  }
  files["assets/base.css"] = encode("body { margin: 0 }");
  files["assets/tools.css"] = encode(".tools { color: white }");
  files["licenses/design.txt"] = encode("License");
  files["design-sha256.txt"] = encode(designHashes(files));
  return files;
}

function patchManifest(files, patch) {
  const current = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  const next = typeof patch === "function" ? patch(current) : { ...current, ...patch };
  files["manifest.json"] = new TextEncoder().encode(JSON.stringify(next));
}

test("validates both native browser manifests", () => {
  for (const target of ["chromium", "firefox"]) {
    assert.equal(verifyExtensionFiles(fixture(target), target).version, version);
  }
});

test("rejects packages missing runtime assets, icons, or license terms", () => {
  for (const missing of [
    "assets/app.js",
    "assets/content.js",
    "icons/icon-16.png",
    "icons/icon-128.png",
    "LICENSE",
    "licenses/react.txt",
    "licenses/scheduler.txt",
  ]) {
    const files = fixture();
    delete files[missing];
    assert.throws(() => verifyExtensionFiles(files, "chromium"), /Missing or invalid release file/);
  }
});

test("rejects stale manifest versions and expanded permissions", () => {
  for (const override of [
    { version: "0.0.0" },
    { permissions: ["activeTab"] },
    { permissions: ["activeTab", "scripting", "tabs"] },
    { permissions: ["activeTab", "scripting", "storage"] },
  ]) {
    const files = fixture();
    patchManifest(files, override);
    assert.throws(() => verifyExtensionFiles(files, "chromium"));
  }
});

test("rejects web_accessible_resources, use_dynamic_url, and gecko_android", () => {
  const withWar = fixture("firefox");
  patchManifest(withWar, {
    web_accessible_resources: [{ matches: ["https://discord.com/*"], resources: ["assets/content.js"], use_dynamic_url: false }],
  });
  assert.throws(() => verifyExtensionFiles(withWar, "firefox"), /web_accessible_resources/);

  const withAndroid = fixture("firefox");
  patchManifest(withAndroid, (m) => ({
    ...m,
    browser_specific_settings: {
      ...m.browser_specific_settings,
      gecko_android: { strict_min_version: "142.0" },
    },
  }));
  assert.throws(() => verifyExtensionFiles(withAndroid, "firefox"), /Invalid Firefox background manifest/);

  const withoutDataCollection = fixture("firefox");
  patchManifest(withoutDataCollection, (m) => ({
    ...m,
    browser_specific_settings: {
      gecko: { id: "@micknorj.tools-mtcord", strict_min_version: "140.0" },
    },
  }));
  assert.throws(() => verifyExtensionFiles(withoutDataCollection, "firefox"), /Invalid Firefox background manifest/);
});

test("rejects development files, path traversal, and missing imported chunks", () => {
  for (const name of ["assets/app.js.map", "../private.json", ".env", "node_modules/secret.js", "credentials.json"]) {
    const files = fixture();
    files[name] = new Uint8Array();
    assert.throws(() => verifyExtensionFiles(files, "chromium"), /Development or private file/);
  }
  const files = fixture();
  files["assets/background.js"] = new TextEncoder().encode('import "./missing.js";');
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
