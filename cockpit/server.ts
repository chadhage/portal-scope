import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import { Engine, evidenceFor, OperationError, syntheticSource } from "./engine.ts";
import { sendReport } from "./report.ts";
import { capabilities, sha256, toolPath } from "./source.ts";
import { discoverSites } from "./collect.ts";
import type { DiscoveryResult } from "./collect.ts";
import { prepareWorkspace, workspaceInputSchema } from "./workspace.ts";
import { applyLocal, commitLocal, completeLocal, gitRemotes, pushLocal, reviewLocal, verifyLocal } from "./local-workflow.ts";
import { Store, defaultDataDirectory } from "./store.ts";
import {
  externalDeclarationInputSchema, handoffApprovalInputSchema, journeySchema, monitorSchema,
  missionIsActive, missionReachedReview, redact, resolutionSchema, summarize, targetInputSchema, targetUpdateInputSchema,
} from "./types.ts";
import type { Capability, Target } from "./types.ts";
import {
  administrativeInventoryInputSchema, assessmentView, computeScopeReview, latestSnapshotId, registeredAssessmentInput, revalidateSignOff,
} from "./register.ts";
import type { AdministrativeInventoryRecord } from "./register.ts";
import { ENVIRONMENTS } from "../core/types.ts";
import {
  ALLOWED_DISPOSITIONS, DIFFERENCE_KINDS, DISCOVERY_SOURCE,   DISPOSITION_KINDS, SCOPE_CONTRACT_VERSION,
  scopeSignOffSchema, siteDispositionSchema, siteKeyOf, siteKeySchema,
} from "./scope-contract.ts";
import { scopeSignOffRequestSchema, STALE_REVIEW_MESSAGE } from "./scope-signoff-request.ts";
import { resolutionProblem } from "./scope-readiness.ts";
import type { DiscoverySnapshot } from "./scope-contract.ts";

const uuid = z.string().uuid();
const SCOPE_NOTICE = "Operator-supplied evidence: the administrative list, discovery snapshot, dispositions and sign-off are not independently authenticated, the approver identity is self-declared, and PortalScope's result is never authoritative.";
const dispositionBodySchema = z.object({
  site: siteKeySchema, difference: z.enum(DIFFERENCE_KINDS), kind: z.enum(DISPOSITION_KINDS),
  reason: z.string().trim().min(10).max(1000), duplicateOf: siteKeySchema.optional(),
  recordedBy: z.string().trim().min(1).max(256),
}).strict();
const reviewQuery = z.object({ administrativeInventoryId: uuid, discoverySnapshotId: uuid.optional() }).strict();
const inventoryQuery = z.object({ administrativeInventoryId: uuid }).strict();

const lockSchema = z.object({ pid: z.number().int().positive(), nonce: uuid });
const connectionSchema = lockSchema.extend({
  origin: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
    .refine(value => Number(value.slice(value.lastIndexOf(":") + 1)) <= 65535),
  accessKey: z.string().min(24).regex(/^\S+$/),
});

export async function runningCockpit(directory: string): Promise<{ origin: string; launchUrl: string } | undefined> {
  let text: string;
  try { text = await readFile(join(directory, "server.lock"), "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(text) as unknown; }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error("The private server.lock record is damaged. Stop all PortalScope instances, preserve a copy of the record, then remove server.lock from the private data directory and restart.");
    throw error;
  }
  const identity = lockSchema.safeParse(value);
  if (!identity.success) throw new Error("The private server.lock record is invalid. Stop all PortalScope instances, preserve a copy of the record, then remove server.lock from the private data directory and restart.");
  try { process.kill(identity.data.pid, 0); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return undefined;
    throw error;
  }
  const connection = connectionSchema.safeParse(value);
  if (!connection.success) throw new Error("This instance has no valid private launch record. If it predates recovery support, stop and restart its launcher once; otherwise wait for startup and retry.");
  const response = await fetch(`${connection.data.origin}/api/instance`, {
    headers: { Authorization: `Bearer ${connection.data.accessKey}` },
    redirect: "error", signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("The recorded instance could not authenticate. Stop and restart its launcher.");
  const verified = z.object({ nonce: uuid }).safeParse(await response.json());
  if (!verified.success || verified.data.nonce !== connection.data.nonce) {
    throw new Error("The recorded instance identity does not match. Stop and restart its launcher.");
  }
  return { origin: connection.data.origin,
    launchUrl: `${connection.data.origin}/#${new URLSearchParams({ key: connection.data.accessKey })}` };
}

async function lock(directory: string) {
  const path = join(directory, "server.lock");
  const nonce = randomUUID();
  const content = JSON.stringify({ pid: process.pid, nonce });
  try { await writeFile(path, content, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    let previous: z.infer<typeof lockSchema>;
    try { previous = lockSchema.parse(JSON.parse(await readFile(path, "utf8")) as unknown); }
    catch (parseError) {
      if (!(parseError instanceof SyntaxError || parseError instanceof z.ZodError)) throw parseError;
      throw new Error("The private server.lock record is damaged. Stop all PortalScope instances, preserve a copy of the record, then remove server.lock from the private data directory and restart.");
    }
    let stale = false;
    try { process.kill(previous.pid, 0); }
    catch (probe) {
      if (!(probe instanceof Error && "code" in probe && probe.code === "ESRCH")) throw probe;
      stale = true;
    }
    if (!stale) {
      throw new Error("A cockpit already owns this data directory: a process with the recorded PID is running. Use npm run kit -- open with the same --data-dir to reopen it. If no cockpit is active, stop all PortalScope instances and verify the PID before removing the private server.lock record.");
    }
    await unlink(path);
    await writeFile(path, content, { flag: "wx", mode: 0o600 });
  }
  return {
    nonce,
    publish: async (origin: string, accessKey: string) => {
      const temporary = `${path}.${nonce}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ pid: process.pid, nonce, origin, accessKey }), { flag: "wx", mode: 0o600 });
        await rename(temporary, path);
      } finally {
        try { await unlink(temporary); }
        catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        }
      }
    },
    release: async () => {
      const current = lockSchema.parse(JSON.parse(await readFile(path, "utf8")) as unknown);
      if (current.nonce === nonce) await unlink(path);
    },
  };
}
function body(request: IncomingMessage, maxBytes = 1024 * 1024): Promise<unknown> {
  if (!request.headers["content-type"]?.startsWith("application/json")) return Promise.reject(new OperationError("Send application/json.", 415));
  const tooLarge = () => new OperationError(`Request body exceeds ${maxBytes / (1024 * 1024)} MB.`, 413);
  if (Number(request.headers["content-length"] ?? 0) > maxBytes) return Promise.reject(tooLarge());
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let overflowed = false;
    request.on("data", (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += bytes.length;
      if (overflowed) return;
      if (size > maxBytes) {
        // Keep draining without storing so the client can finish sending and read the 413.
        overflowed = true;
        chunks.length = 0;
        rejectBody(tooLarge());
        return;
      }
      chunks.push(bytes);
    });
    request.on("end", () => {
      if (overflowed) return;
      try { resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown); } catch (error) { rejectBody(error); }
    });
    request.on("error", rejectBody);
    request.on("aborted", () => rejectBody(new OperationError("Request body was interrupted.", 400)));
  });
}
async function binaryBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  if (request.headers["content-type"] !== "application/octet-stream") {
    throw new OperationError("Send source files as application/octet-stream.", 415);
  }
  if (Number(request.headers["content-length"] ?? 0) > maxBytes) {
    throw new OperationError("A source file exceeds the 5 MiB limit.", 413);
  }
  const chunks: Buffer[] = [];
  let length = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    length += bytes.length;
    if (length > maxBytes) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    if (!tooLarge) chunks.push(bytes);
  }
  if (tooLarge) throw new OperationError("A source file exceeds the 5 MiB limit.", 413);
  return Buffer.concat(chunks);
}
function sourceParts(value: string): string[] {
  const parts = value.split("/");
  const excluded = /^(?:node_modules|dist|build|coverage|tests|__tests__|test-results|playwright-report)$/i;
  if (!value || parts.length > 12 || parts.some(part => !/^[A-Za-z0-9_][A-Za-z0-9_. ()-]{0,99}$/.test(part) ||
      /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
      part.startsWith(".env") || excluded.test(part))) {
    throw new OperationError("Source contains a prohibited path. Choose dedicated site files without dependencies, tests, or hidden files.", 422);
  }
  return parts;
}

const signInConsoleScript = `
$ErrorActionPreference = 'Stop'
$loginArgs = @('login', '--allow-no-subscriptions', '--output', 'none')
if ($env:PORTALSCOPE_LOGIN_TENANT) { $loginArgs += @('--tenant', $env:PORTALSCOPE_LOGIN_TENANT) }
try {
  & $env:PORTALSCOPE_AZ_EXECUTABLE @loginArgs
  if ($null -eq $LASTEXITCODE) { exit 1 }
  exit $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine('Unable to complete Azure CLI sign-in.')
  exit 1
}
`;
const signInLauncherScript = `
$ErrorActionPreference = 'Stop'
$process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @(
  '-NoLogo', '-NoProfile', '-EncodedCommand', $env:PORTALSCOPE_LOGIN_COMMAND
) -PassThru -Wait
exit $process.ExitCode
`;
const pacSignInConsoleScript = `
$ErrorActionPreference = 'Stop'
try {
  & $env:PORTALSCOPE_PAC_EXECUTABLE auth create --environment $env:PORTALSCOPE_PAC_ENVIRONMENT
  if ($null -eq $LASTEXITCODE) { exit 1 }
  exit $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine('Unable to complete Power Platform CLI sign-in.')
  exit 1
}
`;

export async function runInteractiveAzureCli(az: string, directory?: string, tenantId?: string): Promise<void> {
  const execute = promisify(execFile);
  const env = {
    ...process.env,
    AZURE_CONFIG_DIR: directory,
    AZURE_CORE_LOGIN_EXPERIENCE_V2: "off",
    PORTALSCOPE_AZ_EXECUTABLE: az,
    PORTALSCOPE_LOGIN_TENANT: tenantId ?? "",
    PORTALSCOPE_LOGIN_COMMAND: Buffer.from(signInConsoleScript, "utf16le").toString("base64"),
  };
  if (process.platform !== "win32") {
    await execute(az, ["login", "--allow-no-subscriptions", "--output", "none", ...(tenantId ? ["--tenant", tenantId] : [])], { env });
    return;
  }
  await execute("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(signInLauncherScript, "utf16le").toString("base64")], { env, windowsHide: true });
}

export async function runInteractivePac(pac: string, environment: string): Promise<void> {
  const execute = promisify(execFile);
  const env = { ...process.env, PORTALSCOPE_PAC_EXECUTABLE: pac, PORTALSCOPE_PAC_ENVIRONMENT: environment,
    PORTALSCOPE_LOGIN_COMMAND: Buffer.from(pacSignInConsoleScript, "utf16le").toString("base64") };
  if (process.platform !== "win32") {
    await execute(pac, ["auth", "create", "--environment", environment], { env });
    return;
  }
  await execute("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(signInLauncherScript, "utf16le").toString("base64")], { env, windowsHide: true });
}
async function signInPac(environment: string): Promise<void> {
  const pac = await toolPath("pac");
  if (!pac) throw new OperationError("Install Power Platform CLI before signing in.", 422);
  try { await runInteractivePac(pac, environment); }
  catch { throw new OperationError("Power Platform CLI sign-in failed or was cancelled. Retry in a PowerShell console.", 502); }
}

async function signInAzureCli(directory?: string, tenantId?: string): Promise<void> {
  const az = await toolPath("az");
  if (!az) throw new OperationError("Install Azure CLI before signing in.", 422);
  try { await runInteractiveAzureCli(az, directory, tenantId); }
  catch {
    throw new OperationError("Azure CLI sign-in failed or was cancelled. Retry, or use an existing Azure CLI session with access to this environment.", 502);
  }
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}
export interface ServerOptions {
  root: string;
  port?: number;
  dataDirectory?: string;
  accessKey?: string;
  toolCapabilities?: Capability[];
  // Test seam: replaces the read-only Dataverse site discovery.
  discover?: (connection: Pick<Target, "orgUrl" | "credential" | "tenantId">) => Promise<DiscoveryResult>;
  // Test seam: replaces interactive Azure CLI sign-in.
  signIn?: (directory: string | undefined, tenantId?: string) => Promise<void>;
  signInPac?: (environment: string) => Promise<void>;
}
export async function startCockpit(options: ServerOptions) {
  const store = new Store(options.dataDirectory ?? process.env.COCKPIT_DATA_DIR ?? defaultDataDirectory(options.root));
  await store.initialize();
  const instance = await lock(store.directory);
  const release = instance.release;
  const azureDirectory = process.env.AZURE_CONFIG_DIR;
  const engine = new Engine(store);
  let signInAttempt: Promise<void> | undefined;
  let pacSignInAttempt: Promise<void> | undefined;
  const sourceImports = new Map<string, { bytes: number; paths: Set<string>; uploading: number; lastActivity: number }>();
  async function expireSourceImports() {
    const expiresBefore = Date.now() - 30 * 60 * 1000;
    for (const [id, pending] of sourceImports) {
      if (pending.uploading || pending.lastActivity >= expiresBefore) continue;
      await rm(store.sourcePath(id), { recursive: true, force: true });
      sourceImports.delete(id);
    }
  }
  const key = options.accessKey ?? process.env.COCKPIT_ACCESS_KEY ?? randomBytes(32).toString("hex");
  if (key.length < 24 || /\s/.test(key)) { await release(); throw new Error("The cockpit access key must have at least 24 non-whitespace characters."); }
  const tools = options.toolCapabilities ?? await capabilities();
  const uiRoot = resolve(options.root, "dist", "ui");
  let origin = "";
  const token = Buffer.from(key);
  async function target(id: string): Promise<Target> {
    const row = (await store.targets()).find(item => item.id === uuid.parse(id));
    if (!row) throw new OperationError("Target not found.", 404);
    return row;
  }
  async function mission(id: string) {
    const row = await store.mission(uuid.parse(id));
    if (!row) throw new OperationError("Mission not found.", 404);
    return row;
  }
  async function loadReview(inventoryId: string, snapshotId?: string) {
    const evidence = await store.scopeEvidence(inventoryId);
    if (!evidence) throw new OperationError("Administrative inventory snapshot not found.", 404);
    const missions = await store.missions();
    if (store.historyDiagnostics().length) {
      throw new OperationError("Mission history is incomplete: damaged or missing records must be inspected before reviewing site scope.", 409);
    }
    const snapshots = await store.discoverySnapshots();
    let snapshot: DiscoverySnapshot | undefined;
    if (snapshotId) {
      snapshot = snapshots.find(row => row.id === snapshotId);
      if (!snapshot) throw new OperationError("Discovery snapshot not found.", 404);
      const manifest = evidence.inventory.manifest;
      if (snapshot.environment !== manifest.environment || new URL(snapshot.orgUrl).origin !== new URL(manifest.orgUrl).origin) {
        throw new OperationError("The discovery snapshot belongs to a different organization or environment than the administrative inventory.", 422);
      }
    }
    const scope = { administrative: evidence.inventory, snapshot, targets: await store.targets(), missions,
      dispositions: evidence.dispositions, signOffs: evidence.signOffs,
      latestSnapshotId: latestSnapshotId(snapshots, evidence.inventory.manifest) };
    return { ...scope, review: computeScopeReview(scope) };
  }
  async function assessmentViews(records: Awaited<ReturnType<Store["environmentAssessments"]>>) {
    const administrativeInventories = await store.administrativeInventories();
    const snapshots = await store.discoverySnapshots();
    const context = {
      administrativeInventories, snapshots,
      dispositions: await store.dispositions(), signOffs: await store.scopeSignOffs(), targets: await store.targets(),
      missions: await store.missions(),
    };
    return records.map(record => {
      const administrative = administrativeInventories.find(row => row.id === record.administrativeInventoryId);
      return assessmentView(record, revalidateSignOff(record, {
        ...context, latestSnapshotId: administrative ? latestSnapshotId(snapshots, administrative.manifest) : undefined }), context.missions);
    });
  }
  // Serializes each scope critical section (load evidence, validate, compute, persist, respond) within this process.
  let exclusiveTail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(section: () => Promise<T>): Promise<T> {
    const result = exclusiveTail.then(section);
    exclusiveTail = result.catch(() => undefined);
    return result;
  }
  const server = createServer((request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Frame-Options", "DENY");
    void (async () => {
      const host = request.headers.host;
      const port = new URL(origin).port;
      if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host ?? "")) throw new OperationError("Invalid cockpit host.", 403);
      const url = new URL(request.url ?? "/", origin);
      const path = url.pathname;
      if (path === "/health" && request.method === "GET") return json(response, 200, { status: "ready", service: "power-pages-cockpit" });
      if (path === "/disclaimer" && request.method === "GET") {
        const notice = await readFile(resolve(options.root, "DISCLAIMER.md"), "utf8");
        response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" });
        return response.end(notice);
      }
      if (path.startsWith("/api/")) {
        const supplied = Buffer.from(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
        if (supplied.length !== token.length || !timingSafeEqual(supplied, token)) throw new OperationError("Unlock the cockpit with its local access key.", 401);
        const allowedOrigins = [origin, `http://localhost:${port}`];
        if (process.env.COCKPIT_DEV === "1") allowedOrigins.push("http://127.0.0.1:5173", "http://localhost:5173");
        if (request.headers.origin && !allowedOrigins.includes(request.headers.origin)) throw new OperationError("Cross-origin cockpit requests are forbidden.", 403);
        if (path === "/api/instance" && request.method === "GET") return json(response, 200, { nonce: instance.nonce });
        if (path === "/api/state" && request.method === "GET") {
          const history = z.enum(["all"]).optional().parse(url.searchParams.get("history") ?? undefined);
          const missions = await store.missions();
          return json(response, 200, {
            targets: await store.targets(), missions: (history === "all" ? missions : missions.slice(0, 50)).map(summarize),
            profiles: await store.profiles(), journeys: await store.journeys(),
            capabilities: [...tools, await engine.runtime.capability()],
            historyDiagnostics: store.historyDiagnostics(),
          });
          server.requestTimeout = 60_000;
          server.headersTimeout = 15_000;
        }
        if (path === "/api/workspaces" && request.method === "POST") {
          const input = workspaceInputSchema.parse(await body(request));
          return json(response, 201, await prepareWorkspace(input));
        }
        if (path === "/api/source-imports" && request.method === "POST") {
          z.object({}).strict().parse(await body(request));
          await expireSourceImports();
          if (sourceImports.size >= 5) throw new OperationError("Finish or cancel an existing source selection before starting another.", 429);
          const id = randomUUID();
          await mkdir(store.sourcePath(id), { mode: 0o700 });
          sourceImports.set(id, { bytes: 0, paths: new Set(), uploading: 0, lastActivity: Date.now() });
          return json(response, 201, { id });
        }
        const sourceImport = /^\/api\/source-imports\/([a-f0-9-]+)$/.exec(path);
        if (sourceImport) {
          const id = uuid.parse(sourceImport[1]!);
          const pending = sourceImports.get(id);
          if (!pending) throw new OperationError("Source selection was not found or has expired.", 404);
          if (request.method === "DELETE") {
            if (pending.uploading) throw new OperationError("Wait for source uploads to finish before cancelling.", 409);
            await rm(store.sourcePath(id), { recursive: true, force: true });
            sourceImports.delete(id);
            return json(response, 200, { deleted: true });
          }
          if (request.method === "PUT") {
            const parts = sourceParts(url.searchParams.get("path") ?? "");
            const key = parts.join("/").toLowerCase();
            if (pending.paths.has(key) || [...pending.paths].some(existing => existing.startsWith(`${key}/`)) ||
                parts.slice(0, -1).some((_, index) => pending.paths.has(parts.slice(0, index + 1).join("/").toLowerCase()))) {
              throw new OperationError("Source contains duplicate or conflicting file paths.", 422);
            }
            if (pending.paths.size >= 5000) throw new OperationError("Source exceeds 5,000 files; choose a narrower directory.", 413);
            pending.paths.add(key);
            pending.uploading++;
            let reserved = 0;
            try {
              const contents = await binaryBody(request, 5 * 1024 * 1024);
              const stagedBytes = [...sourceImports.values()].reduce((total, entry) => total + entry.bytes, 0);
              if (stagedBytes + contents.length > 100 * 1024 * 1024) {
                throw new OperationError("Total source exceeds 100 MiB; choose a narrower directory.", 413);
              }
              reserved = contents.length;
              pending.bytes += reserved;
              const directory = store.sourcePath(id);
              await mkdir(join(directory, ...parts.slice(0, -1)), { recursive: true, mode: 0o700 });
              await writeFile(join(directory, ...parts), contents, { flag: "wx", mode: 0o600 });
              pending.lastActivity = Date.now();
              return json(response, 201, { uploaded: true });
            } catch (error) {
              pending.paths.delete(key);
              pending.bytes -= reserved;
              throw error;
            } finally {
              pending.uploading--;
            }
          }
          throw new OperationError("Method not allowed.", 405);
        }
        if (path === "/api/sites" && request.method === "POST") {
          const input = z.object({ orgUrl: targetInputSchema.shape.orgUrl, credential: targetInputSchema.shape.credential,
            tenantId: targetInputSchema.shape.tenantId }).strict().parse(await body(request));
          return json(response, 200, await (options.discover ?? discoverSites)(input));
        }
        if (path === "/api/discovery-snapshots" && request.method === "POST") {
          const input = z.object({ orgUrl: targetInputSchema.shape.orgUrl, credential: targetInputSchema.shape.credential,
            tenantId: targetInputSchema.shape.tenantId, environment: z.enum(ENVIRONMENTS) }).strict().parse(await body(request));
          const { environment, ...connection } = input;
          const result = await (options.discover ?? discoverSites)(connection).catch((error: unknown) => {
            // collect.ts throws an untyped Error when neither website model's metadata is readable.
            if (error instanceof Error && /neither website model has readable metadata/.test(error.message)) {
              throw new OperationError("Neither adx_website nor mspp_website could be read; confirm the credential can read Dataverse metadata and website tables.", 422);
            }
            throw error;
          });
          const snapshot: DiscoverySnapshot = {
            contractVersion: SCOPE_CONTRACT_VERSION, id: randomUUID(), capturedAt: new Date().toISOString(),
            orgUrl: new URL(input.orgUrl).origin, environment, source: DISCOVERY_SOURCE,
            status: result.status, modelsQueried: result.modelsQueried, reasons: result.reasons,
            sites: result.sites.map(({ id, name, dataModel, siteUrl }) => ({ id, name, dataModel, ...(siteUrl !== undefined ? { siteUrl } : {}) })),
          };
          return exclusive(async () => {
            const stored = await store.saveDiscoverySnapshot(snapshot);
            return json(response, 201, stored);
          });
        }
        if (path === "/api/discovery-snapshots" && request.method === "GET") {
          const query = z.object({ orgUrl: z.string().url().optional(), environment: z.enum(ENVIRONMENTS).optional() }).strict()
            .parse(Object.fromEntries(url.searchParams));
          const wanted = query.orgUrl ? new URL(query.orgUrl).origin : undefined;
          return json(response, 200, { records: (await store.discoverySnapshots()).filter(row =>
            (!wanted || new URL(row.orgUrl).origin === wanted) && (!query.environment || row.environment === query.environment)),
          notice: SCOPE_NOTICE });
        }
        if (path === "/api/scope-review" && request.method === "GET") {
          const query = reviewQuery.parse(Object.fromEntries(url.searchParams));
          const { review, snapshot } = await loadReview(query.administrativeInventoryId, query.discoverySnapshotId);
          return json(response, 200, {
            administrativeInventoryId: query.administrativeInventoryId,
            ...(snapshot ? { discoverySnapshotId: snapshot.id } : {}),
            differences: review.differences, reconciliation: review.reconciliation,
            registeredTargets: review.registeredTargets, unresolvedTargets: review.unresolvedTargets,
            effectiveDispositions: review.effectiveDispositions, orphaned: review.orphaned, readiness: review.readiness,
            blockers: review.blockers, unassessedSiteKeys: review.unassessedSiteKeys, unassessedSites: review.unassessedSites,
            otherSnapshotDispositions: review.otherSnapshotDispositions, discovery: review.discovery,
            digest: review.digest, signOffState: review.signOffState,
            ...(review.signOff ? { latestSignOff: review.signOff } : {}),
            signOffs: (await store.scopeSignOffs()).filter(row => row.administrativeInventoryId === query.administrativeInventoryId),
            notice: SCOPE_NOTICE,
          });
        }
        if (path === "/api/scope-dispositions" && request.method === "GET") {
          const query = inventoryQuery.parse(Object.fromEntries(url.searchParams));
          return json(response, 200, { records: (await store.dispositions())
            .filter(row => row.administrativeInventoryId === query.administrativeInventoryId), notice: SCOPE_NOTICE });
        }
        if (path === "/api/scope-dispositions" && request.method === "POST") {
          const input = z.object({ administrativeInventoryId: uuid, discoverySnapshotId: uuid.optional(),
            disposition: dispositionBodySchema }).strict().parse(await body(request));
          return exclusive(async () => {
          const { review, snapshot: bound } = await loadReview(input.administrativeInventoryId, input.discoverySnapshotId);
          const wanted = input.disposition;
          const current = review.differences.find(row => row.difference === wanted.difference && siteKeyOf(row.site) === siteKeyOf(wanted.site));
          if (!current) throw new OperationError("That site and difference are not a current difference; refresh the review.", 422);
          if (!ALLOWED_DISPOSITIONS[wanted.difference].includes(wanted.kind)) {
            throw new OperationError(`The disposition "${wanted.kind}" is not valid for ${wanted.difference}.`, 422);
          }
          if (wanted.duplicateOf) {
            const known = new Set([...review.administrativeSites, ...review.discoverySites, ...review.resolved.registered.map(({ target, dataModel }) =>
              ({ id: target.siteId, dataModel }))].map(siteKeyOf));
            if (!known.has(siteKeyOf(wanted.duplicateOf))) {
              throw new OperationError("duplicateOf must name a site in the administrative list, the discovery snapshot or the registered targets.", 422);
            }
          }
          const disposition = siteDispositionSchema.parse({ ...wanted, site: current.site, recordedAt: new Date().toISOString() });
          if (disposition.kind === "duplicate") {
            const problem = resolutionProblem(current, disposition, new Set(review.differences.map(row => siteKeyOf(row.site))));
            if (problem) throw new OperationError(`This duplicate disposition would not resolve the difference: ${problem}`, 422);
          }
          return json(response, 201, await store.appendDisposition({
            id: randomUUID(), administrativeInventoryId: input.administrativeInventoryId,
            ...(bound ? { discoverySnapshotId: bound.id } : {}), disposition }));
          });
        }
        if (path === "/api/scope-signoffs" && request.method === "GET") {
          const query = inventoryQuery.parse(Object.fromEntries(url.searchParams));
          return json(response, 200, { records: (await store.scopeSignOffs())
            .filter(row => row.administrativeInventoryId === query.administrativeInventoryId), notice: SCOPE_NOTICE });
        }
        if (path === "/api/scope-signoffs" && request.method === "POST") {
          const input = scopeSignOffRequestSchema.parse(await body(request));
          return exclusive(async () => {
          const { review } = await loadReview(input.administrativeInventoryId, input.discoverySnapshotId);
          if (input.reviewedAssessmentId) {
            const reviewed = (await store.environmentAssessments()).find(row => row.id === input.reviewedAssessmentId);
            if (!reviewed || reviewed.administrativeInventoryId !== input.administrativeInventoryId) {
              throw new OperationError("The reviewed assessment does not exist for this administrative inventory.", 422);
            }
            if (input.discoverySnapshotId !== reviewed.discoverySnapshotId) {
              throw new OperationError("The reviewed assessment was not created from the discovery snapshot bound by this sign-off.", 422);
            }
          }
          if (input.expectedDigest !== review.digest) throw new OperationError(STALE_REVIEW_MESSAGE, 409);
          const problems = [...review.blockers, ...(review.readiness.ready ? [] : review.readiness.reasons)];
          if (problems.length) throw new OperationError(`The site scope is not ready for sign-off: ${problems.join(" ")}`, 409);
          const { reviewedAssessmentId, expectedDigest: _expected, ...rest } = input;
          const signOff = scopeSignOffSchema.parse({
            ...rest, ...(reviewedAssessmentId ? { reviewedAssessmentId } : {}),
            contractVersion: SCOPE_CONTRACT_VERSION, id: randomUUID(), signedAt: new Date().toISOString(), scopeDigest: review.digest,
          });
          await store.saveScopeSignOff(signOff);
          return json(response, 201, signOff);
          });
        }
        if (path === "/api/administrative-inventories" && request.method === "GET") {
          return json(response, 200, { records: await store.administrativeInventories(),
            notice: "Operator-supplied administrative snapshots are not independently authenticated and do not establish environment sign-off." });
        }
        if (path === "/api/administrative-inventories" && request.method === "POST") {
          const manifest = administrativeInventoryInputSchema.parse(await body(request, 8 * 1024 * 1024));
          const record = { id: randomUUID(), receivedAt: new Date().toISOString(),
            independentVerification: "UNVERIFIED" as const, manifest };
          return exclusive(async () => {
          await store.saveAdministrativeInventory(record);
          return json(response, 201, record);
          });
        }
        if (path === "/api/environment-assessments" && request.method === "GET") {
          await store.missions();
          const historyDiagnostics = store.historyDiagnostics();
          return json(response, 200, { records: (await assessmentViews(await store.environmentAssessments())).map(view => ({
            ...view, historyDiagnostics,
            ...(historyDiagnostics.length ? { notice: "History is incomplete: damaged or missing missions are unavailable. Historical snapshots cannot establish current evidence completeness or environment sign-off." } : {}),
          })), historyDiagnostics,
          notice: historyDiagnostics.length ? "History is incomplete; inspect original mission records before environment assessment." :
            "Historical snapshots do not establish current evidence completeness or environment sign-off." });
        }
        if (path === "/api/environment-assessments" && request.method === "POST") {
          const input = z.object({ administrativeInventoryId: uuid, discoverySnapshotId: uuid.optional() }).strict().parse(await body(request));
          return exclusive(async () => {
          const { administrative, snapshot, targets, missions, dispositions, signOffs, latestSnapshotId: latest, review } =
            await loadReview(input.administrativeInventoryId, input.discoverySnapshotId);
          const record = {
            id: randomUUID(), createdAt: new Date().toISOString(), administrativeInventoryId: administrative.id,
            ...registeredAssessmentInput(administrative, targets, missions, { snapshot, dispositions, signOffs, latestSnapshotId: latest }),
          };
          await store.saveEnvironmentAssessment(record);
          const revalidated = revalidateSignOff(record, {
            administrativeInventories: [administrative], snapshots: snapshot ? [snapshot] : [], dispositions, signOffs, targets, missions,
            latestSnapshotId: latest });
          // A sign-off exists for this scope but is no longer current: report it as stale, as the review does, not as absent.
          const { signOff: earlier } = review;
          const scopeSignOff = revalidated.state === "none" && review.signOffState === "stale" && earlier
            ? { state: "stale" as const, signOffId: earlier.id, approverName: earlier.approverName, approverRole: earlier.approverRole,
                signedAt: earlier.signedAt } : revalidated;
          return json(response, 201, assessmentView(record, scopeSignOff, missions));
          });
        }
        if (path === "/api/auth/login" && request.method === "POST") {
          const input = z.object({ confirmed: z.literal(true), tenantId: uuid.optional() }).strict().parse(await body(request));
          if (signInAttempt) throw new OperationError("Azure CLI sign-in is already in progress. Complete or close its window before retrying.", 409);
          const attempt = (options.signIn ?? signInAzureCli)(azureDirectory, input.tenantId);
          signInAttempt = attempt;
          void attempt.then(() => { signInAttempt = undefined; }, () => { signInAttempt = undefined; });
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([attempt, new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new OperationError(
                "Azure CLI sign-in is still running. Complete or close its window before retrying.", 504)), 180000);
            })]);
          } finally {
            if (timeout) clearTimeout(timeout);
          }
          return json(response, 200, { signedIn: true, notice: "Azure CLI sign-in completed. No environment changes were made." });
        }
        if (path === "/api/auth/pac-login" && request.method === "POST") {
          const input = z.object({ confirmed: z.literal(true), orgUrl: targetInputSchema.shape.orgUrl }).strict().parse(await body(request));
          if (pacSignInAttempt) throw new OperationError("Power Platform CLI sign-in is already in progress. Complete or close its window before retrying.", 409);
          const attempt = (options.signInPac ?? signInPac)(input.orgUrl);
          pacSignInAttempt = attempt;
          void attempt.then(() => { pacSignInAttempt = undefined; }, () => { pacSignInAttempt = undefined; });
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([attempt, new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new OperationError(
                "Power Platform CLI sign-in is still running. Complete or close its window before retrying.", 504)), 180000);
            })]);
          } finally {
            if (timeout) clearTimeout(timeout);
          }
          return json(response, 200, { signedIn: true, notice: "Power Platform CLI sign-in completed. Its active authentication profile may have changed." });
        }
        if (path === "/api/targets" && request.method === "POST") {
          const input = targetInputSchema.parse(await body(request));
          const { sourceImportId, ...targetInput } = input;
          let sourcePath = targetInput.sourcePath;
          if (sourceImportId) {
            const pending = sourceImports.get(sourceImportId);
            if (!pending?.paths.size || pending.uploading) throw new OperationError("Finish uploading a non-empty source directory.", 422);
            sourcePath = store.sourcePath(sourceImportId);
          }
          const row = { ...targetInput, ...(sourcePath ? { sourcePath } : {}), id: randomUUID(), createdAt: new Date().toISOString() };
          // Registered targets are part of the scope digest, so registration joins the other scope writers' queue.
          return exclusive(async () => {
            await store.saveTarget(row);
            if (sourceImportId) sourceImports.delete(sourceImportId);
            return json(response, 201, row);
          });
        }
        const managedTarget = /^\/api\/targets\/([a-f0-9-]+)$/.exec(path);
        if (managedTarget && (request.method === "PUT" || request.method === "DELETE")) {
          const id = uuid.parse(managedTarget[1]!);
          const updateBody = request.method === "PUT" ? await body(request) : undefined;
          return engine.withTargetMutation(id, () => exclusive(async () => {
            const existing = await target(id);
            const missions = await store.missions();
            if (store.historyDiagnostics().length) {
              throw new OperationError("Mission history is incomplete; inspect damaged records before editing or deleting a target.", 409);
            }
            const targetMissions = missions.filter(row => row.target.id === id);
            if (targetMissions.some(missionReachedReview)) {
              throw new OperationError("This target is locked because a mission has reached the Review step.", 409);
            }
            if (targetMissions.some(missionIsActive)) {
              throw new OperationError("Wait for the target's active mission to finish before editing or deleting it.", 409);
            }
            if (request.method === "PUT") {
              const update = targetUpdateInputSchema.parse(updateBody);
              const { sourceImportId, ...fields } = update;
              if (sourceImportId && (!sourceImports.get(sourceImportId)?.paths.size || sourceImports.get(sourceImportId)?.uploading)) {
                throw new OperationError("Select and upload a non-empty replacement source directory.", 422);
              }
              const { id: _id, createdAt: _createdAt, ...existingInput } = existing;
              const input = targetInputSchema.parse({
                ...existingInput,
                ...fields,
                tenantId: fields.tenantId ?? undefined,
                siteVersion: fields.siteVersion ?? undefined,
                siteVersionEvidence: fields.siteVersionEvidence ?? undefined,
                sourcePath: sourceImportId ? store.sourcePath(sourceImportId) : existing.sourcePath,
                monitorMinutes: existing.monitorMinutes,
              });
              const row = { ...input, id: existing.id, createdAt: existing.createdAt };
              if (!await store.updateTarget(row)) throw new OperationError("Target not found.", 404);
              if (sourceImportId) sourceImports.delete(sourceImportId);
              return json(response, 200, row);
            }
            const deleted = await store.deleteTarget(id);
            if (!deleted) throw new OperationError("Target not found.", 404);
            return json(response, 200, {
              deleted: true, targetId: id, missionsDeleted: deleted.missionsDeleted,
              profilesDeleted: deleted.profilesDeleted, journeysDeleted: deleted.journeysDeleted,
              sourceCleanup: deleted.sourceCleanup,
            });
          }));
        }
        const watchTarget = /^\/api\/targets\/([a-f0-9-]+)\/watch$/.exec(path);
        if (watchTarget && request.method === "POST") {
          const row = await target(watchTarget[1]!);
          const input = z.object({ minutes: monitorSchema }).strict().parse(await body(request));
          row.monitorMinutes = input.minutes;
          if (!await store.updateTarget(row)) throw new OperationError("Target not found.", 404);
          return json(response, 200, row);
        }
        if (path === "/api/missions" && request.method === "POST") {
          const input = z.object({ targetId: uuid.optional(), synthetic: z.boolean().default(false), blockedExample: z.boolean().default(false) }).strict().parse(await body(request));
          if (input.synthetic && input.targetId) throw new OperationError("A synthetic mission cannot use a live target.", 422);
          if (!input.synthetic && !input.targetId) throw new OperationError("Select a target or explicitly request a synthetic mission.", 422);
          return json(response, 202, await engine.create(input.synthetic ? undefined : await target(input.targetId!), input.blockedExample));
        }
        let match = /^\/api\/missions\/([a-f0-9-]+)$/.exec(path);
        if (match && request.method === "GET") return json(response, 200, await mission(match[1]!));
        match = /^\/api\/missions\/([a-f0-9-]+)\/snippet$/.exec(path);
        if (match && request.method === "GET") {
          const row = await mission(match[1]!);
          const file = url.searchParams.get("file");
          const line = z.coerce.number().int().min(1).max(1000000).parse(url.searchParams.get("line"));
          const entry = row.scan?.files.find(item => item.path === file);
          if (!entry || !row.scan) throw new OperationError("This file is not in the mission source manifest.", 404);
          let source: string;
          if (row.mode === "synthetic") source = row.scan.sourceHash === sha256(syntheticSource) ? syntheticSource :
            `${syntheticSource}\nfetch("/_api/" + runtimeTable);`;
          else {
            const filename = resolve(row.scan.sourceRoot, entry.path);
            if (!filename.startsWith(resolve(row.scan.sourceRoot) + sep)) throw new OperationError("Invalid source path.", 403);
            source = await readFile(filename, "utf8");
          }
          if (sha256(source) !== entry.sha256) throw new OperationError("The source file changed. Recollect before reviewing.");
          const firstLine = Math.max(1, line - 5);
          return json(response, 200, { file: entry.path, hash: entry.sha256, firstLine, text: source.split("\n").slice(firstLine - 1, line + 8).join("\n") });
        }
        const handoff = /^\/api\/missions\/([a-f0-9-]+)\/handoff\/(draft|approve|revoke|prepare|declare)$/.exec(path);
        if (handoff && request.method === "POST") {
          const id = uuid.parse(handoff[1]);
          if (handoff[2] === "draft") {
            z.object({ confirmed: z.literal(true) }).strict().parse(await body(request));
            return json(response, 200, await engine.draftHandoff(id));
          }
          if (handoff[2] === "approve") {
            return json(response, 200, await engine.approveHandoff(id, handoffApprovalInputSchema.parse(await body(request))));
          }
          if (handoff[2] === "declare") {
            return json(response, 200, await engine.declareExternal(id, externalDeclarationInputSchema.parse(await body(request))));
          }
          const input = z.object({ approvalId: uuid, confirmed: z.literal(true) }).strict().parse(await body(request));
          return json(response, 200, handoff[2] === "revoke" ?
            await engine.revokeHandoff(id, input.approvalId) : await engine.prepareHandoff(id, input.approvalId));
        }
        const local = /^\/api\/missions\/([a-f0-9-]+)\/local\/(review|apply|verify|complete|commit|remotes|push)$/.exec(path);
        if (local) {
          const id = uuid.parse(local[1]!);
          const inputBody = request.method === "POST" ? await body(request) : undefined;
          const selected = await mission(id);
          return engine.withTargetMutation(selected.target.id, () => exclusive(async () => {
            const row = structuredClone(await mission(id));
            const action = local[2];
            if (action === "remotes" && request.method === "GET") return json(response, 200, { remotes: await gitRemotes(row, store) });
            if (request.method !== "POST") throw new OperationError("Method not allowed.", 405);
            if (action === "review") {
              const input = z.object({ confirmed: z.literal(true), planHash: z.string().regex(/^[a-f0-9]{64}$/),
                settingId: z.string().min(1), columns: z.array(z.string().regex(/^[_a-zA-Z][_a-zA-Z0-9]*$/)).min(1).max(1000) }).strict().parse(inputBody);
              return json(response, 200, await reviewLocal(row, store, input));
            }
            if (action === "apply") {
              const input = z.object({ confirmed: z.literal(true), planHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(inputBody);
              return json(response, 200, await applyLocal(row, store, input.planHash));
            }
            if (action === "commit") {
              const input = z.object({ confirmed: z.literal(true), message: z.string().trim().min(1).max(200).refine(value => !/[\r\n]/.test(value)) }).strict().parse(inputBody);
              return json(response, 200, await commitLocal(row, store, input.message));
            }
            if (action === "push") {
              const input = z.object({ confirmed: z.literal(true), remote: z.string().min(1).max(256) }).strict().parse(inputBody);
              return json(response, 200, await pushLocal(row, store, input.remote));
            }
            z.object({ confirmed: z.literal(true) }).strict().parse(inputBody);
            return json(response, 200, action === "verify" ? await verifyLocal(row, store) : await completeLocal(row, store));
          }));
        }
        match = /^\/api\/missions\/([a-f0-9-]+)\/(approve|resolve|verify|external-verify|evidence|report|cancel)$/.exec(path);
        if (match) {
          const id = uuid.parse(match[1]);
          if (match[2] === "evidence" && request.method === "GET") return json(response, 200, evidenceFor(await mission(id)));
          if (match[2] === "report" && request.method === "GET") return sendReport(response, await mission(id));
          if (match[2] === "cancel" && request.method === "POST") {
            z.object({ confirmed: z.literal(true) }).strict().parse(await body(request));
            engine.cancel(id);
            return json(response, 202, { requested: true });
          }
          if (match[2] === "resolve" && request.method === "POST") {
            const selected = await mission(id);
            const input = resolutionSchema.parse(await body(request));
            return engine.withTargetMutation(selected.target.id, () => exclusive(async () => json(response, 200, await engine.resolve(id, input))));
          }
          if (match[2] === "verify" && request.method === "POST") { await body(request); return json(response, 202, await engine.verify(id)); }
          if (match[2] === "external-verify" && request.method === "POST") {
            const input = z.object({ planHash: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true),
              note: z.string().trim().min(12).max(2000), productionConfirmation: z.string().max(120).optional() }).strict().parse(await body(request));
            return json(response, 202, await engine.verifyExternal(id, input.planHash, input.confirmed, input.note, input.productionConfirmation));
          }
          if (match[2] === "approve" && request.method === "POST") {
            const input = z.object({ planHash: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true),
              productionConfirmation: z.string().max(120).optional() }).strict().parse(await body(request));
            return json(response, 202, await engine.approve(id, input.planHash, input.confirmed, input.productionConfirmation));
          }
        }
        match = /^\/api\/targets\/([a-f0-9-]+)\/profiles$/.exec(path);
        if (match && request.method === "POST") {
          const targetId = uuid.parse(match[1]!);
          const input = z.object({ name: z.string().trim().min(1).max(80), roleIds: z.array(uuid).default([]),
            anonymous: z.boolean().default(false), storageState: z.unknown().optional() }).strict().parse(await body(request));
          return engine.withTargetMutation(targetId, async () => {
            const row = await target(targetId);
            const profile = input.storageState !== undefined ? await engine.runtime.importState(row, input.name, input.roleIds, input.storageState) :
              await engine.runtime.capture(row, input.name, input.roleIds, input.anonymous);
            return json(response, 201, profile);
          });
        }
        match = /^\/api\/profiles\/([a-f0-9-]+)\/finish$/.exec(path);
        if (match && request.method === "POST") {
          const profileId = uuid.parse(match[1]!);
          const input = z.object({ confirmed: z.literal(true), cancel: z.boolean().default(false) }).strict().parse(await body(request));
          const profile = (await store.profiles()).find(row => row.id === profileId);
          if (!profile) throw new OperationError("Profile not found.", 404);
          return engine.withTargetMutation(profile.targetId, async () => {
            return json(response, 200, await engine.runtime.finish(profileId, input.cancel));
          });
        }
        match = /^\/api\/targets\/([a-f0-9-]+)\/journeys$/.exec(path);
        if (match && request.method === "POST") {
          const targetId = uuid.parse(match[1]!);
          const input = journeySchema.parse(await body(request));
          return engine.withTargetMutation(targetId, async () => {
            const row = await target(targetId);
            if (!(await store.profiles()).some(profile => profile.id === input.profileId && profile.targetId === row.id)) throw new OperationError("Select a profile belonging to this target.", 422);
            if (row.environment === "prod" && input.steps.some(step => ["click", "fill"].includes(step.action))) throw new OperationError("Production journeys allow navigation/assertions only.", 422);
            if (input.steps.some(step => step.action === "fill" && /password|secret|token/i.test(step.selector))) throw new OperationError("Do not store login credentials in journeys; use private browser sessions.", 422);
            if (!input.steps.some(step => ["visible", "text"].includes(step.action))) throw new OperationError("A journey needs a visible/text assertion.", 422);
            const journey = { ...input, id: input.id ?? randomUUID(), targetId: row.id };
            await store.saveJourney(journey);
            return json(response, 201, journey);
          });
        }
        throw new OperationError("API operation not found.", 404);
      }
      if (request.method !== "GET") throw new OperationError("Method not allowed.", 405);
      let decodedPath: string;
      try { decodedPath = decodeURIComponent(path); }
      catch { throw new OperationError("Invalid asset path encoding.", 400); }
      const filename = resolve(uiRoot, decodedPath === "/" ? "index.html" : `.${decodedPath}`);
      if (!filename.startsWith(uiRoot + sep)) throw new OperationError("Invalid asset path.", 403);
      let info;
      try { info = await stat(filename); }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
          throw new OperationError(filename === resolve(uiRoot, "index.html") ?
            "Build the cockpit first with npm run build." : "Asset not found.", 404);
        }
        throw error;
      }
      if (!info.isFile()) throw new OperationError("Asset not found.", 404);
      const html = filename.endsWith(".html") ? await readFile(filename, "utf8") : undefined;
      const inline = html?.match(/<script>([\s\S]*?)<\/script>/)?.[1];
      response.setHeader("Content-Security-Policy", `default-src 'self'; script-src 'self'${inline ? ` 'sha256-${Buffer.from(sha256(inline.replace(/\r\n?/g, "\n")), "hex").toString("base64")}'` : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`);
      response.writeHead(200, { "Content-Type": filename.endsWith(".html") ? "text/html; charset=utf-8" :
        filename.endsWith(".js") ? "text/javascript; charset=utf-8" : filename.endsWith(".css") ? "text/css; charset=utf-8" :
          filename.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream", "Cache-Control": filename.endsWith(".html") ? "no-store" : "private, max-age=3600" });
      if (html !== undefined) response.end(html);
      else createReadStream(filename).on("error", error => response.destroy(error)).pipe(response);
    })().catch((error: unknown) => {
      const status = error instanceof OperationError ? error.status : error instanceof z.ZodError ? 422 : error instanceof SyntaxError ? 400 : 500;
      const message = error instanceof z.ZodError ? error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ") :
        redact(error instanceof Error ? error.message : String(error));
      console.error(JSON.stringify({ status, path: request.url, error: message }));
      if (!response.headersSent) json(response, status, { error: message });
      else response.destroy();
    });
  });
  try {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? Number(process.env.PORT ?? 4173), "127.0.0.1", resolveListen);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Cockpit could not establish its loopback listener.");
    origin = `http://127.0.0.1:${address.port}`;
    await engine.recover();
    await instance.publish(origin, key);
  } catch (error) {
    server.close();
    await release();
    throw error;
  }
  const watcher = setInterval(() => {
    void (async () => {
      await expireSourceImports();
      const missions = await store.missions();
      for (const row of await store.targets()) {
        if (!row.monitorMinutes) continue;
        const latest = missions.find(mission => mission.mode === "live" && mission.target.id === row.id);
        if (latest && (["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING", "BLOCKED", "FAILED", "CANCELLED"].includes(latest.status) ||
            (latest.status === "READY" && (latest.plan?.changes.length ?? 0) > 0))) continue;
        if (latest && Date.now() - Date.parse(latest.createdAt) < row.monitorMinutes * 60000) continue;
        await engine.create(row);
      }
    })().catch((error: unknown) => console.error(JSON.stringify({ operation: "read-only-watch", error: redact(String(error)) })));
  }, 60000);
  return {
    server, store, engine, origin, accessKey: key,
    close: async () => {
      clearInterval(watcher);
      await engine.shutdown();
      const closed = new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
      server.closeAllConnections();
      await closed;
      await Promise.all([...sourceImports.keys()].map(id => rm(store.sourcePath(id), { recursive: true, force: true })));
      sourceImports.clear();
      await release();
    },
  };
}
