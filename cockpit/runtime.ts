import { chromium } from "@playwright/test";
import type { Browser, BrowserContext } from "@playwright/test";
import type { BrowserContextOptions } from "@playwright/test";
import { lookup } from "node:dns/promises";
import { access, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { allowedColumns } from "../audit/index.ts";
import type { Inventory, Scan } from "../core/types.ts";
import { Store } from "./store.ts";
import { MissionCancelled, redact } from "./types.ts";
import type { Capability, Journey, RoleProfile, RuntimeCheck, Target } from "./types.ts";

interface PortalDeferred {
  done(callback: (token: string) => void): PortalDeferred;
  fail(callback: (error: unknown) => void): PortalDeferred;
}
declare global { interface Window { shell?: { getTokenDeferred(): PortalDeferred } } }

export async function assertPublicSite(siteUrl: string): Promise<void> {
  const url = new URL(siteUrl);
  if (url.protocol !== "https:") throw new Error("Live browser operations require HTTPS.");
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) =>
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80:|::ffff:(127\.|10\.|192\.168\.))/i.test(address))) {
    throw new Error("The configured site resolves to a nonpublic address; browser operations are blocked.");
  }
}
export const storageSchema = z.object({
  cookies: z.array(z.object({
    name: z.string(), value: z.string(), domain: z.string(), path: z.string(), expires: z.number(),
    httpOnly: z.boolean(), secure: z.boolean(), sameSite: z.enum(["Strict", "Lax", "None"]),
  })),
  origins: z.array(z.object({ origin: z.string().url(), localStorage: z.array(z.object({ name: z.string(), value: z.string() })) })),
});
export function columnDenialStatus(status: number, message: string, column: string): RuntimeCheck["status"] {
  if (status >= 200 && status < 300) return "FAIL";
  if (![400, 403].includes(status) || /expired|csrf|token|sign.?in|log.?in|authentication|session/i.test(message)) return "UNVERIFIED";
  const field = /column|attribute|field/i.test(message);
  const policy = /not (?:enabled|allowed|permitted)|access (?:is )?denied|permission.{0,30}denied/i.test(message);
  const bound = /web\s*api/i.test(message) || message.toLowerCase().includes(column.toLowerCase());
  return field && policy && bound ? "PASS" : "UNVERIFIED";
}
export class Runtime {
  readonly store: Store;
  private captures = new Map<string, { browser: Browser; context: BrowserContext; target: Target }>();
  private browsers = new Set<Browser>();
  constructor(store: Store) { this.store = store; }
  protected async checkSite(siteUrl: string): Promise<void> { await assertPublicSite(siteUrl); }
  protected async launch(headless: boolean): Promise<Browser> { return chromium.launch({ headless }); }
  protected async context(browser: Browser, options: BrowserContextOptions): Promise<BrowserContext> { return browser.newContext(options); }
  protected async sessionState(profile: RoleProfile): Promise<ReturnType<typeof storageSchema.parse> | undefined> {
    return profile.anonymous ? undefined : storageSchema.parse(JSON.parse(await readFile(this.store.sessionPath(profile.id), "utf8")) as unknown);
  }
  async capability(): Promise<Capability> {
    try {
      await access(chromium.executablePath());
      return { name: "Browser verification", available: true, detail: "Chromium is available for private role sessions and verification." };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { name: "Browser verification", available: false, detail: "Run npm run browsers:install once to enable live role verification." };
      }
      throw error;
    }
  }
  async capture(target: Target, name: string, roleIds: string[], anonymous: boolean): Promise<RoleProfile> {
    const profile: RoleProfile = {
      id: randomUUID(), targetId: target.id, name, roleIds, anonymous,
      status: anonymous ? "ANONYMOUS" : "CAPTURING",
    };
    if (anonymous) { await this.store.saveProfile(profile); return profile; }
    await this.checkSite(target.siteUrl);
    const browser = await this.launch(false);
    this.browsers.add(browser);
    try {
      const context = await this.context(browser, {});
      const page = await context.newPage();
      await page.goto(target.siteUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      this.captures.set(profile.id, { browser, context, target });
      await this.store.saveProfile(profile);
      return profile;
    } catch (error) {
      this.browsers.delete(browser);
      await browser.close();
      throw error;
    }
  }
  async finish(profileId: string, cancel = false): Promise<RoleProfile> {
    const capture = this.captures.get(profileId);
    const profile = (await this.store.profiles()).find(row => row.id === profileId);
    if (!capture || !profile) throw new Error("This sign-in capture is no longer active. Start a new session.");
    try {
      if (!cancel) {
        await this.saveState(capture.target, profile, await capture.context.storageState());
        profile.status = "READY";
        profile.capturedAt = new Date().toISOString();
      } else profile.status = "CANCELLED";
      await this.store.saveProfile(profile);
      return profile;
    } finally {
      this.captures.delete(profileId);
      this.browsers.delete(capture.browser);
      await capture.browser.close();
    }
  }
  async importState(target: Target, name: string, roleIds: string[], value: unknown): Promise<RoleProfile> {
    const profile: RoleProfile = { id: randomUUID(), targetId: target.id, name, roleIds, anonymous: false, status: "READY", capturedAt: new Date().toISOString() };
    await this.saveState(target, profile, value);
    await this.store.saveProfile(profile);
    return profile;
  }
  private async saveState(target: Target, profile: RoleProfile, value: unknown): Promise<void> {
    const state = storageSchema.parse(value);
    const host = new URL(target.siteUrl).hostname;
    state.cookies = state.cookies.filter(cookie => host === cookie.domain.replace(/^\./, "") ||
      host.endsWith(`.${cookie.domain.replace(/^\./, "")}`));
    state.origins = state.origins.filter(origin => origin.origin === target.siteUrl);
    if (!state.cookies.length && !state.origins.length) throw new Error("No session state belongs to the configured site. Complete sign-in first.");
    await writeFile(this.store.sessionPath(profile.id), JSON.stringify(state), { mode: 0o600 });
  }
  async close(): Promise<void> {
    await Promise.all([...this.browsers].map(browser => browser.close()));
    this.browsers.clear();
    this.captures.clear();
  }
  async verify(target: Target, inv: Inventory, scan: Scan, profiles: RoleProfile[], journeys: Journey[],
    readOnly = target.environment === "prod", checkStop: () => void = () => {}, approveMutations = false): Promise<RuntimeCheck[]> {
    readOnly ||= target.environment === "prod";
    const checks: RuntimeCheck[] = [];
    const relevantTables = new Set(scan.calls.flatMap(call => Object.keys(call.columns)));
    const inheritedRoles = (permission: Inventory["permissions"][number], seen = new Set<string>()): string[] => {
      if (seen.has(permission.id)) throw new Error("Cyclic table-permission inheritance requires review.");
      const parentId = Object.entries(permission.attributes).find(([key, value]) => key.includes("parententitypermission") && typeof value === "string")?.[1];
      if (typeof parentId !== "string") return permission.roleIds;
      const parent = inv.permissions.find(row => row.id === parentId);
      if (!parent) throw new Error("A parent table permission is missing from this website snapshot.");
      return [...permission.roleIds, ...inheritedRoles(parent, new Set([...seen, permission.id]))];
    };
    const requiredRoles = new Set(inv.permissions.filter(permission => relevantTables.has(permission.table)).flatMap(permission => inheritedRoles(permission)));
    const selected = profiles.filter(profile => profile.targetId === target.id && ["READY", "ANONYMOUS"].includes(profile.status));
    const anonymousRoles = inv.roles.filter(role => Object.entries(role.attributes)
      .some(([key, value]) => key.endsWith("anonymoususersrole") && value === true)).map(role => role.id);
    const authenticatedRoles = inv.roles.filter(role => Object.entries(role.attributes)
      .some(([key, value]) => key.endsWith("authenticatedusersrole") && value === true)).map(role => role.id);
    const covered = new Set([...selected.flatMap(profile => profile.roleIds), ...anonymousRoles,
      ...(selected.some(profile => !profile.anonymous) ? authenticatedRoles : [])]);
    for (const roleId of requiredRoles) if (!covered.has(roleId)) checks.push({
      name: "Role coverage", profile: inv.roles.find(role => role.id === roleId)?.name ?? roleId,
      status: "UNVERIFIED", message: "Capture a session for this relevant web role. Role assignments are operator-declared and checked through behavior.",
    });
    if (!selected.some(profile => profile.anonymous)) selected.push({
      id: "automatic-anonymous", targetId: target.id, name: "Anonymous (automatic)", roleIds: [], anonymous: true, status: "ANONYMOUS",
    });
    if (!(await this.capability()).available) {
      checks.push({ name: "Browser setup", profile: "All profiles", status: "UNVERIFIED", message: "Chromium is not installed. Run npm run browsers:install." });
      return checks;
    }
    await this.checkSite(target.siteUrl);
    for (const profile of selected) {
      checkStop();
      const configured = journeys.filter(journey => journey.targetId === target.id && journey.profileId === profile.id);
      const profileRoles = profile.anonymous ? anonymousRoles : [...profile.roleIds, ...authenticatedRoles];
      const hasApplicationAccess = inv.permissions.some(permission => relevantTables.has(permission.table) &&
        inheritedRoles(permission).some(id => profileRoles.includes(id)));
      if (hasApplicationAccess && !configured.some(journey => !readOnly || journey.steps.every(step => !["click", "fill"].includes(step.action)))) {
        checks.push({ name: `Application journeys [coverage:${profile.id}]`, profile: profile.name, status: "UNVERIFIED",
          message: "No applicable feature journey exercises this profile in the selected scope. Configure it once and verify again." });
      }
      const browser = await this.launch(true);
      this.browsers.add(browser);
      try {
        const state = await this.sessionState(profile);
        const context = await this.context(browser, { ...(state ? { storageState: state } : {}), serviceWorkers: "block" });
        let writesAllowed = false;
        await context.route("**/*", async route => {
          if (!["GET", "HEAD", "OPTIONS"].includes(route.request().method()) &&
              (!writesAllowed || new URL(route.request().url()).origin !== new URL(target.siteUrl).origin)) {
            await route.abort("blockedbyclient");
          } else await route.fallback();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        await page.goto(target.siteUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
        for (const journey of configured) {
          checkStop();
          const name = `${journey.name} [journey:${profile.id}:${journey.id}]`;
          if (readOnly && journey.steps.some(step => ["click", "fill"].includes(step.action))) {
            checks.push({ name, profile: profile.name, status: "SKIPPED", message: "Interactive steps are excluded from this read-only scope." });
            continue;
          }
          if (!approveMutations && journey.steps.some(step => ["click", "fill"].includes(step.action))) {
            checks.push({ name, profile: profile.name, status: "SKIPPED", message: "Interactive journeys require explicit approval for mutations in this verification." });
            continue;
          }
          try {
            if (journey.steps.some(step => ["click", "fill"].includes(step.action)) &&
                (!journey.isolatedNonproductionData || target.environment === "prod")) {
              throw new Error("Interactive write-capable journeys require confirmed isolated nonproduction data. Production stays read-only.");
            }
            if (!journey.steps.some(step => ["visible", "text"].includes(step.action))) throw new Error("A journey needs an observable assertion.");
            writesAllowed = !readOnly && approveMutations && journey.isolatedNonproductionData;
            for (const step of journey.steps) {
              checkStop();
              if (step.action === "goto") {
                const url = new URL(step.path, target.siteUrl);
                if (url.origin !== target.siteUrl) throw new Error("Journey navigation must stay on the configured website.");
                await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 45000 });
              } else if (step.action === "visible") await page.locator(step.selector).waitFor({ state: "visible" });
              else if (step.action === "text") {
                await page.locator(step.selector).filter({ hasText: step.text }).waitFor({ state: "visible" });
              } else if (step.action === "click") await page.locator(step.selector).click();
              else await page.locator(step.selector).fill(step.value);
            }
            checks.push({ name, profile: profile.name, status: "PASS", message: "Configured UI journey and assertions passed." });
          } catch (error) {
            if (error instanceof MissionCancelled) throw error;
            checks.push({ name, profile: profile.name, status: "FAIL", message: redact(error instanceof Error ? error.message : String(error)) });
          } finally {
            writesAllowed = false;
          }
        }
        for (const call of scan.calls) {
          checkStop();
          if (!call.url || !call.method) continue;
          if (call.method !== "GET") {
            const table = inv.tables.find(row => row.entitySetName === call.entitySet);
            const privilege = call.method === "POST" ? "create" : call.method === "PATCH" ? "write" : "delete";
            const permittedRoles = inv.permissions.filter(permission => permission.table === table?.logicalName &&
              Object.entries(permission.attributes).some(([key, value]) => (key === privilege || key.endsWith(`_${privilege}`)) && value === true))
              .flatMap(permission => inheritedRoles(permission));
            const profileRoles = profile.anonymous ? anonymousRoles : [...profile.roleIds, ...authenticatedRoles];
            const name = `${call.method} ${call.entitySet ?? "request"} [mutation:${profile.id}:${call.id}]`;
            if (readOnly || !profileRoles.some(id => permittedRoles.includes(id))) {
              checks.push({ name, profile: profile.name, status: "SKIPPED",
                message: readOnly ? "Mutations are excluded from this read-only verification scope." :
                  "No mutation was executed for a profile without the declared operation privilege." });
              continue;
            }
            checks.push({
              name, profile: profile.name, status: "UNVERIFIED",
              message: "A matching route cannot identify the source call site or prove unvisited behavior. Source requests are never blindly replayed.",
            });
            continue;
          }
          const url = new URL(call.url, target.siteUrl);
          if (url.origin !== target.siteUrl || !url.pathname.startsWith("/_api/")) throw new Error("Runtime API probe origin is invalid.");
          if (!url.pathname.includes("(")) url.searchParams.set("$top", "1");
          const probe = await page.evaluate(async requestUrl => {
            if (!window.shell?.getTokenDeferred) throw new Error("Power Pages CSRF-token helper is unavailable on this page.");
            const token = await Promise.race([new Promise<string>((resolve, reject) => window.shell!.getTokenDeferred().done(resolve).fail(reject)),
              new Promise<string>((_resolve, reject) => setTimeout(() => reject(new Error("CSRF token acquisition timed out.")), 15000))]);
            const response = await fetch(requestUrl, { method: "GET", credentials: "same-origin", headers: { __RequestVerificationToken: token }, signal: AbortSignal.timeout(30000) });
            const body: unknown = await response.json();
            const record = body !== null && typeof body === "object" ? body : undefined;
            const collection = !new URL(requestUrl).pathname.includes("(");
            const valid = !!record && (collection ? "value" in record && Array.isArray(record.value) : !("error" in record));
            const values = record && "value" in record && Array.isArray(record.value) ? record.value :
              record && !("error" in record) ? [record] : [];
            const first: unknown = values[0];
            const fields = first !== null && typeof first === "object" ? Object.keys(first).filter(key => !key.startsWith("@")) : [];
            const paths: string[] = [];
            const nullPaths: string[] = [];
            const inspect = (value: unknown, prefix: string, depth: number): void => {
              if (depth > 8) return;
              if (value === null) { nullPaths.push(prefix); return; }
              if (Array.isArray(value)) {
                if (!value.length) nullPaths.push(prefix);
                inspect(value[0], `${prefix}[]`, depth + 1);
              } else if (typeof value === "object") for (const [key, child] of Object.entries(value)) {
                if (key.startsWith("@")) continue;
                const path = prefix ? `${prefix}.${key}` : key;
                paths.push(path); inspect(child, path, depth + 1);
              }
            };
            inspect(first, "", 0);
            const error = record && "error" in record ? record.error : undefined;
            const message = error !== null && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "";
            return { status: response.status, count: values.length, fields, paths, nullPaths, valid, error: message };
          }, url.href);
          const table = inv.tables.find(row => row.entitySetName === call.entitySet);
          const readRoles = inv.permissions.filter(permission => permission.table === table?.logicalName &&
            Object.entries(permission.attributes).some(([key, value]) => (key === "read" || key.endsWith("_read")) && value === true))
            .flatMap(permission => inheritedRoles(permission));
          const expectedAccess = profile.anonymous ? readRoles.some(id => anonymousRoles.includes(id)) :
            [...profile.roleIds, ...authenticatedRoles].some(id => readRoles.includes(id));
          const ok = probe.status >= 200 && probe.status < 300;
          const expectedFields = table ? call.uses.filter(use => use.table === table.logicalName && use.kind === "select")
            .map(use => table.lookupAttributes.includes(use.column) ? `_${use.column}_value` : use.column) : [];
          const missingFields = expectedFields.filter(field => !probe.fields.includes(field));
          const expectedPaths = call.responsePaths.map(path => path.replace(/^value(?:\[\])?\./, ""));
          const missingPaths = expectedPaths.filter(path => !probe.paths.includes(path));
          const absentRelated = missingPaths.filter(path => probe.nullPaths.some(parent => path.startsWith(`${parent}.`) || path.startsWith(`${parent}[]`)));
          const wrongPaths = missingPaths.filter(path => !absentRelated.includes(path));
          checks.push({
            name: `GET ${call.entitySet ?? "request"} [call:${profile.id}:${call.id}]`, profile: profile.name, httpStatus: probe.status,
            status: expectedAccess ? (!ok || !probe.valid || (probe.count > 0 && (missingFields.length > 0 || wrongPaths.length > 0)) ? "FAIL" :
              probe.count === 0 || absentRelated.length > 0 ? "UNVERIFIED" : "PASS") :
              [401, 403].includes(probe.status) ? "UNVERIFIED" : "FAIL",
            message: expectedAccess ? (!ok ? redact(probe.error || "Required request was denied.") :
              !probe.valid ? "The API returned an invalid record/collection shape." :
                probe.count === 0 ? "No records returned; response shape remains unverified." :
                missingFields.length ? `Required response properties are absent: ${[...new Set(missingFields)].join(", ")}.` :
                  wrongPaths.length ? `Required nested response paths are absent: ${wrongPaths.join(", ")}.` :
                    absentRelated.length ? "Related records are empty/null; nested projection remains unverified." :
                  `Request succeeded; ${probe.fields.length} response properties observed without storing record values.`) :
              [401, 403].includes(probe.status) ? "Denial observed, but an expired session or uncorroborated identity cannot establish the expected role policy." : "Access did not match the declared role/permission expectation.",
          });
          if (ok && table && expectedAccess) {
            const excluded = table.attributes.find(column => column !== table.primaryId && !allowedColumns(inv, table.logicalName).has(column));
            if (excluded) {
              const negative = new URL(`/_api/${table.entitySetName}`, target.siteUrl);
              negative.searchParams.set("$select", excluded);
              negative.searchParams.set("$top", "1");
              const denial = await page.evaluate(async requestUrl => {
                const token = await Promise.race([new Promise<string>((resolve, reject) => window.shell!.getTokenDeferred().done(resolve).fail(reject)),
                  new Promise<string>((_resolve, reject) => setTimeout(() => reject(new Error("CSRF token acquisition timed out.")), 15000))]);
                const response = await fetch(requestUrl, { method: "GET", credentials: "same-origin", headers: { __RequestVerificationToken: token }, signal: AbortSignal.timeout(30000) });
                const value: unknown = await response.json();
                const error = value !== null && typeof value === "object" && "error" in value ? value.error : undefined;
                return { status: response.status, message: error !== null && typeof error === "object" && "message" in error &&
                  typeof error.message === "string" ? error.message : "" };
              }, negative.href);
              checks.push({
                name: `Excluded column: ${excluded} [excluded:${profile.id}:${call.id}]`, profile: profile.name, httpStatus: denial.status,
                status: columnDenialStatus(denial.status, denial.message, excluded),
                message: denial.status < 400 ? "An excluded column request unexpectedly succeeded." :
                  columnDenialStatus(denial.status, denial.message, excluded) === "PASS" ? redact(denial.message) :
                    "Column-policy denial remains unverified: " + redact(denial.message || "No explicit column-denial evidence returned."),
              });
            }
          }
        }
      } catch (error) {
        if (error instanceof MissionCancelled) throw error;
        checks.push({ name: "Profile verification", profile: profile.name, status: "FAIL", message: redact(error instanceof Error ? error.message : String(error)) });
      } finally { this.browsers.delete(browser); await browser.close(); }
    }
    if (!journeys.some(journey => journey.targetId === target.id)) checks.push({
      name: "Application journeys", profile: "All profiles", status: "UNVERIFIED",
      message: "Configure representative UI journeys once. Read-only API probes alone do not prove the application works.",
    });
    return checks;
  }
}
