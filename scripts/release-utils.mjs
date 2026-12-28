import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid release version: ${version}`);
export const targets = ["chromium", "firefox"];

const EXPECTED_PERMISSIONS = ["activeTab", "scripting"];
const EXPECTED_HOSTS = [
  "https://discord.com/*",
  "https://cdn.discordapp.com/*",
  "https://media.discordapp.net/*",
];
const EXPECTED_ICONS = {
  "16": "icons/icon-16.png",
  "32": "icons/icon-32.png",
  "48": "icons/icon-48.png",
  "128": "icons/icon-128.png",
};

export function designHashes(files) {
  return ["base.css", "tools.css"].map(name => {
    const bytes = files["assets/" + name];
    if (!bytes?.length) throw new Error("Missing design stylesheet: " + name);
    return createHash("sha256").update(bytes).digest("hex") + "  assets/" + name + "\n";
  }).join("");
}

export function collectFiles(directory) {
  const files = Object.create(null);
  function walk(current) {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = resolve(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Unexpected symbolic link in release: ${path}`);
      if (entry.isDirectory()) walk(path);
      else files[relative(directory, path).replaceAll("\\", "/")] = new Uint8Array(readFileSync(path));
    }
  }
  walk(directory);
  return files;
}

export function verifyExtensionFiles(files, target) {
  if (!targets.includes(target)) throw new Error(`Unknown browser target: ${target}`);
  const decoder = new TextDecoder();
  const requireEntry = (name) => {
    if (typeof name !== "string" || name.startsWith("/") || name.split("/").some((part) => !part || part === "." || part === "..") || !Object.hasOwn(files, name)) {
      throw new Error(`Missing or invalid release file: ${name}`);
    }
    return files[name];
  };
  const requireFile = (name) => decoder.decode(requireEntry(name));
  const manifestText = requireFile("manifest.json");
  const manifest = JSON.parse(manifestText);
  if (manifest.version !== version || manifest.manifest_version !== 3 || manifest.name !== "MTcord") {
    throw new Error("Release manifest version or identity does not match package.json");
  }
  if (JSON.stringify(manifest.permissions) !== JSON.stringify(EXPECTED_PERMISSIONS)) {
    throw new Error("Unexpected extension permissions");
  }
  if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(EXPECTED_HOSTS)) {
    throw new Error("Unexpected host permissions");
  }
  if (JSON.stringify(manifest.icons) !== JSON.stringify(EXPECTED_ICONS)) {
    throw new Error("Unexpected manifest icons");
  }
  if (JSON.stringify(manifest.action?.default_icon) !== JSON.stringify(EXPECTED_ICONS)) {
    throw new Error("Unexpected manifest action default_icon");
  }
  for (const iconPath of Object.values(EXPECTED_ICONS)) {
    const bytes = requireEntry(iconPath);
    if (!bytes?.length) throw new Error(`Missing or invalid release file: ${iconPath}`);
  }
  if (manifest.web_accessible_resources !== undefined) {
    throw new Error("Unexpected web_accessible_resources in release manifest");
  }
  if (/"use_dynamic_url"\s*:/.test(manifestText)) {
    throw new Error("Unexpected use_dynamic_url in release manifest");
  }
  if (target === "chromium") {
    if (!manifest.background?.service_worker || manifest.background.scripts || manifest.browser_specific_settings) {
      throw new Error("Invalid Chromium background manifest");
    }
    requireFile(manifest.background.service_worker);
  } else {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (
      !manifest.background?.scripts?.length ||
      manifest.background.service_worker ||
      gecko?.id !== "@micknorj.tools-mtcord" ||
      gecko?.strict_min_version !== "140.0" ||
      JSON.stringify(gecko?.data_collection_permissions?.required) !== JSON.stringify(["none"]) ||
      manifest.browser_specific_settings?.gecko_android !== undefined
    ) {
      throw new Error("Invalid Firefox background manifest");
    }
    for (const name of manifest.background.scripts) requireFile(name);
  }
  for (const script of manifest.content_scripts ?? []) for (const name of script.js ?? []) requireFile(name);
  for (const match of requireFile("index.html").matchAll(/(?:src|href)="([^"]+)"/g)) requireFile(match[1].replace(/^\.?\//, ""));
  for (const name of ["LICENSE", "third-party-notices.md", "licenses/react.txt", "licenses/react-dom.txt", "licenses/scheduler.txt", "licenses/fflate.txt"]) requireFile(name);
  const hashes = requireFile("design-sha256.txt");
  if (hashes !== designHashes(files)) throw new Error("Shared design checksum mismatch");
  for (const name of ["base.css", "tools.css"]) {
    if (!requireFile("index.html").includes('href="./assets/' + name + '"')) throw new Error("Missing design link: " + name);
    if (/url\s*\(|@import/i.test(requireFile("assets/" + name))) throw new Error("Unexpected design request");
  }
  requireFile("licenses/design.txt");
  const packageFiles = new Set([
    "design-sha256.txt", "licenses/design.txt",
    "index.html", "manifest.json", "LICENSE", "third-party-notices.md",
    "licenses/react.txt", "licenses/react-dom.txt", "licenses/scheduler.txt", "licenses/fflate.txt",
  ]);
  if (target === "chromium") packageFiles.add("service-worker-loader.js");
  for (const [name, bytes] of Object.entries(files)) {
    if (
      !packageFiles.has(name) &&
      !/^assets\/[\w.-]+\.(?:js|css)$/.test(name) &&
      !/^icons\/icon-(?:16|32|48|128)\.png$/.test(name)
    ) {
      throw new Error(`Development or private file in release: ${name}`);
    }
    if (name.endsWith(".js")) {
      const code = decoder.decode(bytes);
      for (const match of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']+)["']/g)) {
        requireFile(posix.normalize(posix.join(posix.dirname(name), match[1])));
      }
    }
  }
  return manifest;
}
