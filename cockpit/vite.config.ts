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
    if (/\.(?:ts|tsx|js|mjs|json|html|css|svg|md|cmd|ps1)$/i.test(path)) {
      content = Buffer.from(content.toString("utf8").replace(/\r\n/g, "\n"));
    }
    hash.update(JSON.stringify([path, content.length])).update(content);
  }
  return hash.digest("hex").slice(0, 12);
}

export default defineConfig(({ command, mode }) => {
  const hosted = mode === "hosted";
  const tenant = process.env.PORTALSCOPE_SIGNIN_TENANT ?? "";
  if (hosted && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenant)) {
    throw new Error("Set PORTALSCOPE_SIGNIN_TENANT to the Entra tenant ID that manages PortalScope invitations.");
  }
  return {
    root: resolve(root, "cockpit", "ui"),
    define: {
      __PORTALSCOPE_BUILD__: JSON.stringify(command === "build" ? calculateBuildId(root) : "development"),
      __PORTALSCOPE_HOSTED__: JSON.stringify(hosted),
    },
    build: { outDir: resolve(root, "dist", hosted ? "swa" : "ui"), emptyOutDir: true },
    plugins: hosted ? [{
      name: "portalscope-invite-only",
      generateBundle: { order: "post", handler(_, bundle) {
        const index = bundle["index.html"];
        if (index?.type !== "asset" || typeof index.source !== "string") throw new Error("Hosted HTML output is missing.");
        const inline = index.source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
        if (!inline) throw new Error("Hosted theme script is missing.");
        const hash = createHash("sha256").update(inline.replace(/\r\n?/g, "\n")).digest("base64");
        const roles = ["portalscope_invited"];
        this.emitFile({ type: "asset", fileName: "staticwebapp.config.json", source: JSON.stringify({
          auth: { identityProviders: { azureActiveDirectory: { registration: {
            openIdIssuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
            clientIdSettingName: "PORTALSCOPE_SIGNIN_CLIENT_ID",
            clientSecretSettingName: "PORTALSCOPE_SIGNIN_CLIENT_SECRET",
          } } } },
          routes: [
            { route: "/.auth/*" },
            { route: "/api/*", allowedRoles: roles },
            { route: "/*", allowedRoles: roles },
          ],
          responseOverrides: { "401": { statusCode: 302, redirect: "/.auth/login/aad" } },
          globalHeaders: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": `default-src 'self'; script-src 'self' 'sha256-${hash}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` },
        }, null, 2) });
        this.emitFile({ type: "asset", fileName: "disclaimer.txt", source: readFileSync(resolve(root, "DISCLAIMER.md"), "utf8") });
      } },
    }] : [],
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": { target: "http://127.0.0.1:4173", changeOrigin: true },
        "/disclaimer": { target: "http://127.0.0.1:4173", changeOrigin: true },
      },
    },
  };
});
