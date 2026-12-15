import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { Engine, evidenceFor } from "./engine.ts";
import { sendReport } from "./report.ts";
import { HostedAuthorization, invitedPrincipal } from "./hosted-auth.ts";
import type { HostedConfig, HostedTarget } from "./hosted-config.ts";
import { HostedRuntime } from "./hosted-runtime.ts";
import { Store } from "./store.ts";
import { journeySchema, OperationError, resolutionSchema, summarize } from "./types.ts";
import type { Mission, Target } from "./types.ts";

const uuid = z.string().uuid();
const active = new Set(["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"]);
const maxBodyBytes = 4 * 1024 * 1024;
const maxSourceBytes = 2 * 1024 * 1024;
const sourceFile = z.object({ path: z.string().min(1).max(240), text: z.string().max(512 * 1024) }).strict();
const createInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("synthetic") }).strict(),
  z.object({ mode: z.literal("live"), targetId: uuid, files: z.array(sourceFile).min(1).max(250) }).strict(),
]);
const verifyInput = z.object({
  action: z.literal("verify"), storageState: z.unknown().optional(),
  roleIds: z.array(uuid).max(40).default([]), journey: z.record(z.string(), z.unknown()).optional(),
  declaration: z.object({ planHash: z.string().regex(/^[a-f0-9]{64}$/), note: z.string().trim().min(12).max(2000),
    confirmed: z.literal(true), productionConfirmation: z.string().max(120).optional() }).strict().optional(),
}).strict();
const missionAction = z.discriminatedUnion("action", [
  verifyInput,
  z.object({ action: z.literal("resolve"), resolution: resolutionSchema }).strict(),
  z.object({ action: z.literal("simulate"), planHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);
const missing = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === "ENOENT";

function visibleTarget(target: Target): Target {
  const { sourcePath: _path, ...result } = target;
  return result;
}

function visibleMission(mission: Mission): Mission {
  const { sourceDirectory: _directory, ...result } = mission;
  return { ...result, target: visibleTarget(result.target),
    ...(result.scan ? { scan: { ...result.scan, sourceRoot: result.mode === "synthetic" ? "SYNTHETIC" : "UPLOADED" } } : {}) };
}

function sourcePaths(files: { path: string; text: string }[]) {
  const seen = new Set<string>();
  let bytes = 0;
  return files.map(file => {
    const parts = file.path.split("/");
    if (parts.length > 12 || parts.some(part => !/^[A-Za-z0-9_][A-Za-z0-9_. -]{0,99}$/.test(part) ||
      /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
      /^(?:node_modules|dist|build|coverage|tests|__tests__|test-results|playwright-report)$/i.test(part))) {
      throw new OperationError("Source contains a prohibited path. Upload dedicated site files without dependencies, tests, or hidden files.", 422);
    }
    const key = file.path.toLowerCase();
    if (seen.has(key)) throw new OperationError("Source contains duplicate file paths.", 422);
    seen.add(key);
    bytes += Buffer.byteLength(file.text);
    if (bytes > maxSourceBytes) throw new OperationError("Total uploaded source must not exceed 2 MiB.", 413);
    return { parts, text: file.text };
  }).map(file => {
    if (file.parts.some((_, index) => index > 0 && seen.has(file.parts.slice(0, index).join("/").toLowerCase()))) {
      throw new OperationError("A source file and directory share the same path.", 422);
    }
    return file;
  });
}

async function body(request: IncomingMessage): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) throw new OperationError("Send application/json.", 415);
  if (Number(request.headers["content-length"]) > maxBodyBytes) throw new OperationError("Request exceeds 4 MiB.", 413);
  const chunks: Buffer[] = [];
  let length = 0;
  // Do not destroy the HTTP socket before sending the rejection when a streamed body exceeds the limit.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    length += bytes.length;
    if (length > maxBodyBytes) throw new OperationError("Request exceeds 4 MiB.", 413);
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  response.end(JSON.stringify(value));
}

function binding(target: Target | HostedTarget) {
  return JSON.stringify([target.id, target.tenantId, target.orgUrl, target.siteUrl, target.siteId, target.dataModel, target.environment,
    target.siteVersion, target.siteVersionEvidence]);
}

export class HostedApi {
  private readonly authorization: HostedAuthorization;
  private readonly running = new Map<string, Promise<void>>();
  private readonly owners = new Set<string>();
  private readonly config: HostedConfig;
  private readonly fetcher: typeof fetch;
  private stopping = false;
  constructor(config: HostedConfig, fetcher: typeof fetch = fetch) {
    this.config = config;
    this.fetcher = fetcher;
    this.authorization = new HostedAuthorization(config, fetcher);
  }

  async sweep(now = Date.now()) {
    this.authorization.sweep(now);
    for (const entry of await readdir(this.config.directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name) || this.owners.has(entry.name) || this.running.has(entry.name)) continue;
      this.owners.add(entry.name);
      try {
        const path = join(this.config.directory, entry.name);
        if (await this.expired(path, now)) await rm(path, { recursive: true });
      } finally { this.owners.delete(entry.name); }
    }
  }

  private async expired(path: string, now = Date.now()) {
    try {
      const started = Number(await readFile(join(path, "created"), "utf8"));
      if (!Number.isSafeInteger(started) || started <= 0 || started > now) throw new Error("Hosted workspace retention metadata is invalid.");
      return now - started >= this.config.retentionMs;
    } catch (error) {
      if (!missing(error)) throw error;
      return now - (await stat(path)).mtimeMs >= this.config.retentionMs;
    }
  }

  private async store(owner: string): Promise<Store> {
    const path = join(this.config.directory, owner);
    try {
      if (await this.expired(path)) {
        if (this.running.has(owner)) throw new OperationError("This workspace expired while a mission is active.", 409);
        await rm(path, { recursive: true });
      }
    } catch (error) { if (!missing(error)) throw error; }
    await mkdir(path, { mode: 0o700, recursive: true });
    try { await writeFile(join(path, "created"), String(Date.now()), { mode: 0o600, flag: "wx" }); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    const store = new Store(path);
    await store.initialize();
    if (!this.running.has(owner)) await new Engine(store).recover();
    return store;
  }

  private async run(owner: string, store: Store, target: HostedTarget | undefined, operation: (engine: Engine, runtime: HostedRuntime) => Promise<Mission>) {
    if (this.stopping || this.running.has(owner)) throw new OperationError("An operation is already active or the service is stopping.", 409);
    if (this.running.size >= 10) throw new OperationError("The hosted pilot is at capacity. Try again shortly.", 429);
    const runtime = new HostedRuntime(store, this.config.profile === "browser-verification" ? this.config.proxy : undefined, target?.siteUrl ?? "");
    const credential = target ? this.authorization.credential(owner, target) : undefined;
    const engine = new Engine(store, runtime, {
      fetcher: this.fetcher, ...(credential ? { credential } : {}),
      reportFailure: (id, phase) => console.error(JSON.stringify({ mission: id, phase, error: "Hosted mission failed." })),
    });
    let finish!: () => void;
    const running = new Promise<void>(resolve => { finish = resolve; });
    this.running.set(owner, running);
    const release = () => { this.running.delete(owner); finish(); };
    let mission: Mission;
    try { mission = await operation(engine, runtime); }
    catch (error) {
      try { await engine.shutdown(); } finally { release(); }
      throw error;
    }
    const timeout = setTimeout(() => {
      try { engine.cancel(mission.id); }
      catch (error) { if (!(error instanceof OperationError)) console.error("Hosted mission cancellation failed."); }
      void runtime.close().catch(() => console.error("Hosted browser shutdown failed."));
    }, 20 * 60_000);
    void engine.wait(mission.id).catch(() => console.error("Hosted mission persistence failed. The next request will attempt recovery."))
      .finally(async () => {
        clearTimeout(timeout);
        try { await engine.shutdown(); }
        catch { console.error("Hosted mission cleanup failed."); }
        finally { release(); }
      });
    return mission;
  }

  async listen(request: IncomingMessage, response: ServerResponse) {
    try {
      if (this.stopping) throw new OperationError("Hosted service is stopping.", 503);
      const header = request.headers["x-ms-client-principal"];
      const { owner, roles } = invitedPrincipal(typeof header === "string" ? header : undefined);
      const url = new URL(request.url ?? "/", this.config.origin);
      if (url.origin !== this.config.origin) throw new OperationError("Invalid request URL.", 400);
      const write = request.method === "POST";
      if (write && request.headers.origin !== this.config.origin) throw new OperationError("Only same-origin requests are allowed.", 403);
      const visibleTargets = this.config.targets.filter(target => roles.has(target.role));
      const allowedTarget = (id: string) => {
        const target = visibleTargets.find(item => item.id === id);
        if (!target) throw new OperationError("Approved target not found.", 404);
        return target;
      };
      if (this.owners.has(owner)) throw new OperationError("Another request is active for this workspace. Try again shortly.", 409);
      this.owners.add(owner);
      try {
        const path = url.pathname;
        if (path === "/api/hosted/authorization/callback" && request.method === "GET") {
          await this.authorization.complete(owner, url.searchParams.get("state") ?? "", url.searchParams.get("code"), visibleTargets);
          response.writeHead(303, { Location: "/", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
          response.end();
          return;
        }
        if (path === "/api/hosted/authorization" && write) {
          const { targetId } = z.object({ targetId: uuid }).strict().parse(await body(request));
          return json(response, 200, { url: this.authorization.begin(owner, allowedTarget(targetId)) });
        }
        if (path === "/api/hosted/logout" && write) {
          this.authorization.revoke(owner);
          return json(response, 200, { signedOut: true });
        }
        if (!/^\/api\/hosted\/(?:state|missions(?:\/[a-f0-9-]+(?:\/(?:evidence|report))?)?)$/.test(path)) throw new OperationError("Hosted operation not found.", 404);
        const store = await this.store(owner);
        const permitted = (mission: Mission) => mission.mode === "synthetic" ||
          visibleTargets.some(target => binding(target) === binding(mission.target));
        if (path === "/api/hosted/state" && request.method === "GET") {
          const missions = (await store.missions()).filter(permitted).slice(0, 50);
          return json(response, 200, { profile: this.config.profile, authorization: this.config.authorization,
            targets: visibleTargets.map(({ role: _role, tenantId: _tenant, ...target }) =>
              ({ ...target, connected: this.authorization.available(owner, allowedTarget(target.id)) })),
            missions: missions.map(mission => ({ ...summarize(mission), target: visibleTarget(mission.target) })),
            incompleteHistory: store.historyDiagnostics().length > 0 });
        }
        if (path === "/api/hosted/missions" && write) {
          if (this.running.has(owner)) throw new OperationError("An operation is already active for this workspace.", 409);
          if ((await readdir(join(store.directory, "missions"))).filter(name => name.endsWith(".json")).length >= 30) {
            throw new OperationError("This pilot workspace reached its 30-mission cap. Contact your deployment administrator.", 429);
          }
          const input = createInput.parse(await body(request));
          if (input.mode === "synthetic") return json(response, 202, await this.run(owner, store, undefined, engine => engine.create()));
          const approved = allowedTarget(input.targetId);
          if (!this.authorization.available(owner, approved)) throw new OperationError("Connect to this Dataverse environment first.", 403);
          const files = sourcePaths(input.files);
          const directory = store.sourcePath(randomUUID());
          await mkdir(directory, { mode: 0o700 });
          try {
            for (const file of files) {
              await mkdir(join(directory, ...file.parts.slice(0, -1)), { recursive: true, mode: 0o700 });
              await writeFile(join(directory, ...file.parts), file.text, { flag: "wx", mode: 0o600 });
            }
            const { role: _role, ...bound } = approved;
            const target: Target = { ...bound, sourceMode: "local", sourcePath: directory, credential: "default",
              monitorMinutes: 0, createdAt: new Date().toISOString() };
            const mission = await this.run(owner, store, approved, async engine => {
              await store.saveTarget(target);
              return engine.create(target);
            });
            return json(response, 202, visibleMission(mission));
          } catch (error) {
            await rm(directory, { recursive: true });
            throw error;
          }
        }
        const match = /^\/api\/hosted\/missions\/([a-f0-9-]+)(\/(?:evidence|report))?$/.exec(path);
        if (!match) throw new OperationError("Hosted operation not found.", 404);
        const mission = await store.mission(uuid.parse(match[1]));
        if (!mission || !permitted(mission)) throw new OperationError("Mission not found.", 404);
        if (request.method === "GET") {
          if (match[2] === "/report") return sendReport(response, mission);
          return json(response, 200, match[2] ? evidenceFor(mission) : visibleMission(mission));
        }
        if (!write || match[2]) throw new OperationError("Hosted operation not found.", 404);
        if (this.running.has(owner) || active.has(mission.status)) throw new OperationError("A mission is still active.", 409);
        const input = missionAction.parse(await body(request));
        if (input.action === "simulate") {
          if (mission.mode !== "synthetic") throw new OperationError("Hosted live settings writes are disabled.", 422);
          return json(response, 202, await this.run(owner, store, undefined, engine => engine.approve(mission.id, input.planHash, true)));
        }
        const approved = mission.mode === "live" ? allowedTarget(mission.target.id) : undefined;
        if (approved) await store.saveTarget(mission.target);
        const updated = await this.run(owner, store, approved, async (engine, runtime) => {
          if (input.action === "resolve") return engine.resolve(mission.id, input.resolution);
          if (input.storageState !== undefined || input.roleIds.length || input.journey) {
            if (!approved || this.config.profile !== "browser-verification") throw new OperationError("Browser input is disabled for this operation.", 422);
            const journey = input.journey && journeySchema.parse({ ...input.journey, id: undefined, profileId: randomUUID() });
            runtime.attach(approved.id, input.roleIds, input.storageState, journey);
          }
          return input.declaration ? engine.verifyExternal(mission.id, input.declaration.planHash, input.declaration.confirmed,
            input.declaration.note, input.declaration.productionConfirmation) : engine.verify(mission.id);
        });
        return json(response, 202, visibleMission(updated));
      } finally { this.owners.delete(owner); }
    } catch (error) {
      const status = error instanceof OperationError ? error.status : error instanceof z.ZodError ? 422 : error instanceof SyntaxError ? 400 : 500;
      if (status === 500) console.error(JSON.stringify({ operation: "hosted-request", kind: error instanceof Error ? error.name : "unknown" }));
      if (!response.headersSent) json(response, status, { error: error instanceof OperationError ? error.message :
        error instanceof z.ZodError ? error.issues.map(issue => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") :
          status === 400 ? "Invalid JSON request." : "The hosted operation failed. Check the service logs." });
      else response.destroy();
    }
  }

  async stop() {
    this.stopping = true;
    await Promise.all(this.running.values());
  }
}

export async function hostedStorageReady(directory: string) {
  await access(directory);
  if (!(await stat(directory)).isDirectory()) throw new Error("Hosted storage must be a pre-provisioned directory.");
}
