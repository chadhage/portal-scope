import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
export default defineConfig({
  root: resolve(root, "cockpit", "ui"),
  build: { outDir: resolve(root, "dist", "ui"), emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:4173", changeOrigin: true } },
  },
});
