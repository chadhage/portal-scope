import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const sourceDirectories = ["assets", "audit", "cockpit", "core", "fixtures", "inventory", "scanner", "tools"];
const sourceFiles = ["cli.ts", "package.json", "package-lock.json", "tsconfig.json", "DISCLAIMER.md", "Start PortalScope.cmd"];

export function calculateBuildId(projectRoot: string): string {
  const files = [...sourceFiles];
  function collect(directory: string): void {
    for (const entry of readdirSync(join(projectRoot, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile()) files.push(path);
      else throw new Error(`Unsupported build input: ${path}`);
    }
  }
  for (const directory of sourceDirectories) collect(directory);
  const hash = createHash("sha256");
  for (const path of files.sort()) {
    let content = readFileSync(join(projectRoot, path));
    if (/\.(?:ts|tsx|js|mjs|json|html|css|svg|md|cmd)$/i.test(path)) {
      content = Buffer.from(content.toString("utf8").replace(/\r\n/g, "\n"));
    }
    hash.update(JSON.stringify([path, content.length])).update(content);
  }
  return hash.digest("hex").slice(0, 12);
}

export default defineConfig(({ command }) => ({
  root: resolve(root, "cockpit", "ui"),
  define: { __PORTALSCOPE_BUILD__: JSON.stringify(command === "build" ? calculateBuildId(root) : "development") },
  build: { outDir: resolve(root, "dist", "ui"), emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:4173", changeOrigin: true },
      "/disclaimer": { target: "http://127.0.0.1:4173", changeOrigin: true },
    },
  },
}));
