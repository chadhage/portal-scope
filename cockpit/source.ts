import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, parse, relative, resolve } from "node:path";
import { parseDocument, visit, isScalar } from "yaml";
import { scanText } from "../scanner/index.ts";
import type { Scan, Table } from "../core/types.ts";
import type { Capability, Target } from "./types.ts";

const execute = promisify(execFile);
const extensions = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".html", ".liquid", ".yaml", ".yml"]);
const unsupportedExtensions = new Set([".vue", ".svelte", ".astro", ".mdx"]);
const passiveAssets = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".eot", ".pdf"]);
const passiveText = new Set([".css", ".md", ".json"]);
const excluded = new Set(["node_modules", ".git", "dist", "build", "coverage", ".auth", ".cockpit", "tests", "__tests__", "test-results", "playwright-report"]);
export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export interface SourceManifestEntry {
  path: string;
  disposition: "analyzed" | "unsupported" | "excluded-file" | "excluded-tree" | "oversized" | "symlink";
  fingerprint: string;
}
export interface SourceScan extends Scan { manifest: SourceManifestEntry[] }

export async function toolPath(name: "pac" | "az"): Promise<string | undefined> {
  if (name === "pac" && process.env.PAC_PATH) {
    const path = resolve(process.env.PAC_PATH);
    if (extname(path).toLowerCase() !== ".exe" || !(await stat(path)).isFile()) {
      throw new Error("PAC_PATH must point to the official pac.exe executable.");
    }
    return path;
  }
  try {
    const result = await execute("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
      `$ErrorActionPreference='Stop'; (Get-Command ${name} -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source`],
    { timeout: 10000, windowsHide: true });
    return result.stdout.trim() || undefined;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === 1 || error.code === "ENOENT")) return undefined;
    throw error;
  }
}

export async function capabilities(): Promise<Capability[]> {
  const paths = await Promise.all([toolPath("az"), toolPath("pac")]);
  return [
    { name: "Azure CLI", available: !!paths[0], detail: paths[0] ?? "Install Azure CLI and sign in once with az login." },
    { name: "Power Platform CLI", available: !!paths[1], detail: paths[1] ?? "Install Power Platform CLI and sign in separately to download a website into a new workspace." },
  ];
}

export async function downloadSource(_target: Target, _model: "standard" | "enhanced", _directory: string, _signal?: AbortSignal): Promise<void> {
  throw new Error("Automatic source download is disabled: traditional and SPA acquisition require different workflows. Select independently acquired local source.");
}

export async function readSource(directory: string, tables: Table[], checkStop: () => void = () => {}): Promise<SourceScan> {
  const root = await realpath(resolve(directory));
  if (root === parse(root).root || root === resolve(homedir()) || !(await stat(root)).isDirectory()) {
    throw new Error("Select a dedicated website source directory, not a drive or home directory.");
  }
  const scan: SourceScan = { sourceRoot: root, sourceHash: "", files: [], calls: [], errors: [], manifest: [] };
  let totalBytes = 0;
  function record(path: string, disposition: SourceManifestEntry["disposition"], fingerprint: string): void {
    if (scan.manifest.length >= 10000) throw new Error("Source exceeds 10,000 manifest entries; select a narrower website directory.");
    scan.manifest.push({ path, disposition, fingerprint });
  }
  async function walk(folder: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      checkStop();
      const filename = join(folder, entry.name);
      const path = relative(root, filename);
      // Declared boundaries include dependency junctions and secret directories.
      if ((entry.isDirectory() || entry.isSymbolicLink()) &&
          (excluded.has(entry.name) || entry.name.startsWith(".env"))) {
        record(path, "excluded-tree", sha256("outside-source-boundary"));
        continue;
      }
      if (entry.isSymbolicLink()) {
        record(path, "symlink", sha256("not-followed"));
        scan.errors.push(`Symlink not followed: ${path}`);
        continue;
      }
      if (entry.isDirectory()) { await walk(filename); continue; }
      if (!entry.isFile()) continue;
      const info = await stat(filename);
      if (/^\.portalscope-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i.test(entry.name)) {
        continue;
      }
      if (entry.name.startsWith(".env") || /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
        record(path, "excluded-file", sha256(JSON.stringify([info.size, info.mtimeMs, info.ctimeMs])));
        continue;
      }
      const extension = extname(filename).toLowerCase();
      if (scan.files.length >= 5000) throw new Error("Source exceeds 5,000 files; select a narrower website directory.");
      const size = info.size;
      if (size > 5 * 1024 * 1024) {
        record(path, "oversized", sha256(JSON.stringify([size, info.mtimeMs, info.ctimeMs])));
        scan.errors.push(`Source file exceeds 5 MB: ${path}`);
        continue;
      }
      totalBytes += size;
      if (totalBytes > 100 * 1024 * 1024) throw new Error("Source exceeds 100 MB; select a narrower website directory.");
      const bytes = await readFile(filename);
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (passiveAssets.has(extension) || passiveText.has(extension) || entry.name.toLowerCase() === ".gitignore") {
        record(path, "excluded-file", hash);
        if ((passiveText.has(extension) || entry.name.toLowerCase() === ".gitignore") &&
            /(?:\/_api\/|(?:fetch|safeAjax|retrieveRecord|retrieveMultipleRecords|createRecord|updateRecord|deleteRecord|ajax|axios|XMLHttpRequest)\b|\$pages\s*[.[]|{[%{])/i.test(bytes.toString("utf8"))) {
          scan.errors.push(`Non-script file contains possible executable or API content and requires review: ${path}`);
        }
        continue;
      }
      if (!extensions.has(extension) || unsupportedExtensions.has(extension)) {
        record(path, "unsupported", hash);
        scan.errors.push(`Unsupported source file requires review: ${path}`);
        continue;
      }
      record(path, "analyzed", hash);
      const source = bytes.toString("utf8");
      scan.files.push({ path, sha256: hash });
      if ([".yaml", ".yml"].includes(extname(filename).toLowerCase())) {
        if (bytes.length > 256 * 1024) {
          scan.errors.push(`YAML source exceeds the 256 KiB safe per-file analysis limit: ${path}`);
          continue;
        }
        const document = parseDocument(source);
        if (document.errors.length) {
          scan.errors.push(`Invalid YAML in ${path}: ${document.errors.map(error => error.message).join("; ")}`);
          continue;
        }
        let ordinal = 0;
        visit(document, (_key, node) => {
          if (!isScalar(node) || typeof node.value !== "string" ||
              !/(\/_api\/|(?:fetch|safeAjax|retrieveRecord|retrieveMultipleRecords|createRecord|updateRecord|deleteRecord|ajax|axios|XMLHttpRequest)\b|\$pages\s*[.[])/i.test(node.value)) return;
          const offset = node.range?.[0] ?? 0;
          const lineOffset = source.slice(0, offset).split("\n").length - 1 +
            (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED" ? 1 : 0);
          for (const call of scanText(path, node.value, tables)) {
            call.line += lineOffset;
            call.sourceHash = hash;
            call.id = `${path}:${call.line}:yaml-${ordinal++}`;
            scan.calls.push(call);
          }
        });
      } else {
        scan.calls.push(...scanText(path, source, tables));
      }
    }
  }
  await walk(root);
  scan.files.sort((a, b) => a.path.localeCompare(b.path));
  scan.manifest.sort((a, b) => a.path.localeCompare(b.path));
  scan.sourceHash = sha256(JSON.stringify(scan.manifest));
  return scan;
}

export async function sourceUnchanged(scan: Scan): Promise<boolean> {
  const current = await readSource(scan.sourceRoot, []);
  return current.sourceHash === scan.sourceHash && current.errors.length === 0;
}

export async function gitCommit(directory: string): Promise<string | null> {
  try {
    const result = await execute("git", ["--no-pager", "rev-parse", "HEAD"], { cwd: directory, timeout: 10000, windowsHide: true });
    return result.stdout.trim();
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === 128 || error.code === "ENOENT")) return null;
    throw error;
  }
}
