import { crx, type ManifestV3Export } from "@crxjs/vite-plugin";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import manifest from "./src/manifest";

const styles = ["base.css", "tools.css"];
const design = (name: string) => fileURLToPath(new URL("../design/src/" + name, import.meta.url));

const sharedStyles: Plugin = {
  name: "mtcord-design",
  configureServer(server) {
    for (const name of styles) {
      server.watcher.add(design(name));
      server.middlewares.use("/assets/" + name, (_req, res) => {
        res.setHeader("Content-Type", "text/css");
        res.end(readFileSync(design(name)));
      });
    }
    server.watcher.on("change", path => {
      if (styles.some(name => design(name) === path)) server.ws.send({ type: "full-reload" });
    });
  },
  generateBundle() {
    for (const name of styles) {
      this.emitFile({ type: "asset", fileName: "assets/" + name, source: readFileSync(design(name)) });
    }
  },
  transformIndexHtml() {
    return styles.map(name => ({
      tag: "link",
      attrs: { rel: "stylesheet", href: "./assets/" + name },
      injectTo: "head-prepend" as const,
    }));
  },
};

export default defineConfig({
  server: {
    host: "127.0.0.1",
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.private/**", "**/.local/**", "**/.npmrc"] },
  },
  build: {
    target: "es2022",
    rollupOptions: { input: { app: "index.html" } },
  },
  plugins: [
    react(),
    crx({ manifest: manifest(process.env.MTCORD_TARGET) as ManifestV3Export }),
    sharedStyles,
  ],
});
