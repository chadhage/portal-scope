import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import { Engine, evidenceFor, OperationError, syntheticSource } from "./engine.ts";
import { sendReport } from "./report.ts";
import { capabilities, sha256, toolPath } from "./source.ts";
import { discoverSites } from "./collect.ts";
import { Store, defaultDataDirectory } from "./store.ts";
import {
  externalDeclarationInputSchema, handoffApprovalInputSchema, journeySchema, monitorSchema,
  redact, resolutionSchema, summarize, targetInputSchema,
} from "./types.ts";
import type { Capability, Target } from "./types.ts";
import { administrativeInventoryInputSchema, assessmentView, registeredAssessmentInput } from "./register.ts";

const uuid = z.string().uuid();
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
    if (error instanceof SyntaxError) throw new Error("The private launch record is invalid. Stop and restart the instance from its launcher.");
    throw error;
  }
  const identity = lockSchema.safeParse(value);
  if (!identity.success) throw new Error("The private launch record is invalid. Stop and restart the instance from its launcher.");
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
    const previous = lockSchema.parse(JSON.parse(await readFile(path, "utf8")) as unknown);
    let stale = false;
    try { process.kill(previous.pid, 0); }
    catch (probe) {
      if (!(probe instanceof Error && "code" in probe && probe.code === "ESRCH")) throw probe;
      stale = true;
    }
    if (!stale) {
      throw new Error("A cockpit already owns this data directory. Use npm run kit -- open with the same --data-dir to reopen it.");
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
async function body(request: IncomingMessage): Promise<unknown> {
  if (!request.headers["content-type"]?.startsWith("application/json")) throw new OperationError("Send application/json.", 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > 1024 * 1024) throw new OperationError("Request body exceeds 1 MB.", 413);
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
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
}
export async function startCockpit(options: ServerOptions) {
  const store = new Store(options.dataDirectory ?? process.env.COCKPIT_DATA_DIR ?? defaultDataDirectory(options.root));
  await store.initialize();
  const instance = await lock(store.directory);
  const release = instance.release;
  const previousAzureDirectory = process.env.AZURE_CONFIG_DIR;
  const azureDirectory = previousAzureDirectory ?? join(store.directory, "azure-cli");
  await mkdir(azureDirectory, { recursive: true, mode: 0o700 });
  if (!previousAzureDirectory) process.env.AZURE_CONFIG_DIR = azureDirectory;
  const engine = new Engine(store);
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
        }
        if (path === "/api/sites" && request.method === "POST") {
          const input = z.object({ orgUrl: targetInputSchema.shape.orgUrl, credential: targetInputSchema.shape.credential,
            tenantId: targetInputSchema.shape.tenantId }).strict().parse(await body(request));
          return json(response, 200, await discoverSites(input));
        }
        if (path === "/api/administrative-inventories" && request.method === "GET") {
          return json(response, 200, { records: await store.administrativeInventories(),
            notice: "Operator-supplied administrative snapshots are not independently authenticated and do not establish environment sign-off." });
        }
        if (path === "/api/administrative-inventories" && request.method === "POST") {
          const manifest = administrativeInventoryInputSchema.parse(await body(request));
          const record = { id: randomUUID(), receivedAt: new Date().toISOString(),
            independentVerification: "UNVERIFIED" as const, manifest };
          await store.saveAdministrativeInventory(record);
          return json(response, 201, record);
        }
        if (path === "/api/environment-assessments" && request.method === "GET") {
          await store.missions();
          const historyDiagnostics = store.historyDiagnostics();
          return json(response, 200, { records: (await store.environmentAssessments()).map(record => ({
            ...assessmentView(record), historyDiagnostics,
            ...(historyDiagnostics.length ? { notice: "History is incomplete: damaged or missing missions are unavailable. Historical snapshots cannot establish current evidence completeness or environment sign-off." } : {}),
          })), historyDiagnostics,
          notice: historyDiagnostics.length ? "History is incomplete; inspect original mission records before environment assessment." :
            "Historical snapshots do not establish current evidence completeness or environment sign-off." });
        }
        if (path === "/api/environment-assessments" && request.method === "POST") {
          const input = z.object({ administrativeInventoryId: uuid }).strict().parse(await body(request));
          const administrative = (await store.administrativeInventories()).find(record => record.id === input.administrativeInventoryId);
          if (!administrative) throw new OperationError("Administrative inventory snapshot not found.", 404);
          const missions = await store.missions();
          if (store.historyDiagnostics().length) {
            throw new OperationError("Mission history is incomplete: damaged or missing records must be inspected before creating a registered environment assessment.", 409);
          }
          const record = {
            id: randomUUID(), createdAt: new Date().toISOString(), administrativeInventoryId: administrative.id,
            ...registeredAssessmentInput(administrative, await store.targets(), missions),
          };
          await store.saveEnvironmentAssessment(record);
          return json(response, 201, assessmentView(record));
        }
        if (path === "/api/auth/login" && request.method === "POST") {
          const input = z.object({ confirmed: z.literal(true), tenantId: uuid.optional() }).strict().parse(await body(request));
          const az = await toolPath("az");
          if (!az) throw new OperationError("Install Azure CLI before signing in.", 422);
          const args = ["login", "--allow-no-subscriptions", "--output", "none", ...(input.tenantId ? ["--tenant", input.tenantId] : [])];
          const execute = promisify(execFile);
          const options = { timeout: 180000, windowsHide: true, maxBuffer: 1024 * 1024,
            env: { ...process.env, AZURE_CONFIG_DIR: azureDirectory, AZURE_CORE_LOGIN_EXPERIENCE_V2: "off" } };
          if (az.toLowerCase().endsWith(".cmd")) {
            await execute(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${az}" ${args.join(" ")}"`], { ...options, windowsVerbatimArguments: true });
          } else await execute(az, args, options);
          return json(response, 200, { signedIn: true, notice: "Azure CLI sign-in completed. No environment changes were made." });
        }
        if (path === "/api/targets" && request.method === "POST") {
          const input = targetInputSchema.parse(await body(request));
          const row = { ...input, id: randomUUID(), createdAt: new Date().toISOString() };
          await store.saveTarget(row);
          return json(response, 201, row);
        }
        const watchTarget = /^\/api\/targets\/([a-f0-9-]+)\/watch$/.exec(path);
        if (watchTarget && request.method === "POST") {
          const row = await target(watchTarget[1]!);
          const input = z.object({ minutes: monitorSchema }).strict().parse(await body(request));
          row.monitorMinutes = input.minutes;
          await store.saveTarget(row);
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
          if (match[2] === "resolve" && request.method === "POST") return json(response, 200, await engine.resolve(id, resolutionSchema.parse(await body(request))));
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
          const row = await target(match[1]!);
          const input = z.object({ name: z.string().trim().min(1).max(80), roleIds: z.array(uuid).default([]),
            anonymous: z.boolean().default(false), storageState: z.unknown().optional() }).strict().parse(await body(request));
          const profile = input.storageState !== undefined ? await engine.runtime.importState(row, input.name, input.roleIds, input.storageState) :
            await engine.runtime.capture(row, input.name, input.roleIds, input.anonymous);
          return json(response, 201, profile);
        }
        match = /^\/api\/profiles\/([a-f0-9-]+)\/finish$/.exec(path);
        if (match && request.method === "POST") {
          const input = z.object({ confirmed: z.literal(true), cancel: z.boolean().default(false) }).strict().parse(await body(request));
          return json(response, 200, await engine.runtime.finish(uuid.parse(match[1]), input.cancel));
        }
        match = /^\/api\/targets\/([a-f0-9-]+)\/journeys$/.exec(path);
        if (match && request.method === "POST") {
          const row = await target(match[1]!);
          const input = journeySchema.parse(await body(request));
          if (!(await store.profiles()).some(profile => profile.id === input.profileId && profile.targetId === row.id)) throw new OperationError("Select a profile belonging to this target.", 422);
          if (row.environment === "prod" && input.steps.some(step => ["click", "fill"].includes(step.action))) throw new OperationError("Production journeys allow navigation/assertions only.", 422);
          if (input.steps.some(step => step.action === "fill" && /password|secret|token/i.test(step.selector))) throw new OperationError("Do not store login credentials in journeys; use private browser sessions.", 422);
          if (!input.steps.some(step => ["visible", "text"].includes(step.action))) throw new OperationError("A journey needs a visible/text assertion.", 422);
          const journey = { ...input, id: input.id ?? randomUUID(), targetId: row.id };
          await store.saveJourney(journey);
          return json(response, 201, journey);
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
    if (!previousAzureDirectory) delete process.env.AZURE_CONFIG_DIR;
    throw error;
  }
  const watcher = setInterval(() => {
    void (async () => {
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
      await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
      await release();
    },
  };
}
