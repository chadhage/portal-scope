import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { canonical } from "../core/types.ts";
import { inventory, setFields, FIXTURE_NOTICE } from "../fixtures/factory.ts";
import { scanText } from "../scanner/index.ts";
import type { Inventory, Scan } from "../core/types.ts";
import type { TokenSource } from "../inventory/client.ts";
import { collect, credentialFor } from "./collect.ts";
import { audit, makePlan, relevantSnapshotHash, reviewCalls, securityHash } from "./plan.ts";
import { downloadSource, gitCommit, readSource, sha256, sourceUnchanged } from "./source.ts";
import { validateLocalCoverage } from "./local-workflow.ts";
import { Store } from "./store.ts";
import { Runtime } from "./runtime.ts";
import { mergeCacheRetry, redactEvidence, releaseSecurityWarning, scopedDimensions } from "./verification.ts";
import { assertHandoffApproval, assertHandoffSnapshot, createExternalManifest, createHandoffApproval,
  externalDeclarationInputSchema, reconcileExternal } from "./delivery.ts";
import type { ExternalDeclarationInput, HandoffApprovalInput } from "./delivery.ts";
import { MissionCancelled, OperationError, missionSchema, redact, resolutionSchema } from "./types.ts";
import type { Mission, Phase, ResolutionInput, RuntimeCheck, Target } from "./types.ts";

export { OperationError } from "./types.ts";
const active = new Set(["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"]);
export const syntheticSource = `webapi.safeAjax({
  type: "GET",
  url: "/_api/fixture_orders?$select=fixture_name&$filter=fixture_status eq 1&$expand=fixture_owner($select=fixture_label)",
  success: function(data) { data.value.forEach(row => console.log(row.fixture_name, row.fixture_owner.fixture_label)); }
});`;

export class Engine {
  readonly store: Store;
  readonly runtime: Runtime;
  private jobs = new Map<string, Promise<void>>();
  private targets = new Set<string>();
  private targetMutations = new Set<string>();
  private controllers = new Map<string, AbortController>();
  private fetcher: typeof fetch;
  private credential: TokenSource | undefined;
  private cacheRetryDelay: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  private reportFailure: (id: string, phase: Phase, message: string) => void;
  constructor(store: Store, runtime = new Runtime(store), transport?: {
    fetcher?: typeof fetch; credential?: TokenSource;
    cacheRetryDelay?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    reportFailure?: (id: string, phase: Phase, message: string) => void;
  }) {
    this.store = store; this.runtime = runtime; this.fetcher = transport?.fetcher ?? fetch; this.credential = transport?.credential;
    this.cacheRetryDelay = transport?.cacheRetryDelay ?? ((milliseconds, signal) => delay(milliseconds, undefined, { signal }));
    this.reportFailure = transport?.reportFailure ?? ((id, phase, message) => console.error(JSON.stringify({ mission: id, phase, error: message })));
  }
  private checkStop(mission: Mission): void {
    if (this.controllers.get(mission.id)?.signal.aborted) throw new MissionCancelled();
  }
  private credentialForMission(mission: Mission): TokenSource {
    const credential = this.credential ?? credentialFor(mission.target);
    return { getToken: async scope => {
      this.checkStop(mission);
      const token = await credential.getToken(scope);
      this.checkStop(mission);
      return token;
    } };
  }
  private async collectTarget(mission: Mission) {
    try { return await collect(mission.target, this.credentialForMission(mission), this.fetcher); }
    catch (error) {
      if (this.controllers.get(mission.id)?.signal.aborted) throw new MissionCancelled();
      throw error;
    }
  }
  async recover(): Promise<void> {
    for (const mission of await this.store.missions()) {
      if (mission.local?.state === "APPLIED" && (mission.local.verifiedAt || mission.local.completedAt)) {
        try { validateLocalCoverage(mission); }
        catch (error) {
          if (!(error instanceof OperationError)) throw error;
          delete mission.local.verifiedAt;
          delete mission.local.completedAt;
          await this.event(mission, mission.phase, `Local completion was invalidated: ${error.message}`, "warning");
        }
      }
      if (mission.local?.state === "APPLYING") {
        const unchanged = mission.local.files.length === 0 && !!mission.scan && await sourceUnchanged(mission.scan);
        mission.local.state = unchanged ? "REVIEWING" : "PARTIAL";
        const message = unchanged
          ? "The previous process stopped during local application. No source changes were detected; review and retry."
          : "The previous process stopped during local application. Files may have changed without being recorded. Inspect the working directory and Git diff, then recollect before retrying.";
        delete mission.local.verifiedAt;
        delete mission.local.completedAt;
        await this.event(mission, mission.phase, message, "warning");
      }
      if (active.has(mission.status)) {
        mission.status = "FAILED";
        mission.error = "The previous process stopped during this mission. Applied changes are retained in the record. Recollect before any further writes.";
        if (mission.external && mission.plan) mission.external.outcome = reconcileExternal(mission.plan.changes);
        delete mission.verification;
        await this.event(mission, mission.phase, mission.error, "error");
      }
    }
  }
  private async event(mission: Mission, phase: Phase, message: string, level: "info" | "warning" | "error" = "info"): Promise<void> {
    mission.phase = phase;
    mission.updatedAt = new Date().toISOString();
    mission.events.push({ at: mission.updatedAt, phase, level, message: redact(message) });
    await this.store.saveMission(mission);
  }
  async withTargetMutation<T>(targetId: string, operation: () => Promise<T>): Promise<T> {
    if (this.targets.has(targetId) || this.targetMutations.has(targetId)) {
      throw new OperationError("A mission or target update is already active for this target.", 409);
    }
    this.targetMutations.add(targetId);
    try { return await operation(); } finally { this.targetMutations.delete(targetId); }
  }
  private schedule(mission: Mission, operation: () => Promise<void>, reservedTarget = false): void {
    if (this.targetMutations.has(mission.target.id) || (this.targets.has(mission.target.id) && !reservedTarget)) {
      throw new OperationError("An operation is already active for this target.");
    }
    if (!reservedTarget) this.targets.add(mission.target.id);
    this.controllers.set(mission.id, new AbortController());
    const job = operation().catch(async (error: unknown) => {
      const cancelled = error instanceof MissionCancelled || (this.controllers.get(mission.id)?.signal.aborted &&
        error instanceof Error && error.name === "AbortError" && mission.phase !== "apply");
      mission.status = cancelled ? "CANCELLED" : "FAILED";
      const message = redact(cancelled ? new MissionCancelled().message : error instanceof Error ? error.message : String(error));
      if (mission.mode === "live" && mission.phase === "verify") {
        const checkedAt = new Date().toISOString();
        if (mission.external && mission.plan) mission.external.outcome = reconcileExternal(mission.plan.changes);
        mission.verification = {
          ...mission.verification, checkedAt, scope: mission.verification?.scope ?? "read-only",
          readBackPassed: false, securityUnchanged: false, gates: [], runtime: [releaseSecurityWarning()],
          complete: false, invalidatedAt: checkedAt, invalidationReasons: [message],
        };
        mission.verification.dimensions = scopedDimensions(mission, mission.verification);
      }
      if (cancelled) { mission.warnings.push(message); delete mission.error; }
      else { mission.error = message; this.reportFailure(mission.id, mission.phase, message); }
      await this.event(mission, mission.phase, message, cancelled ? "warning" : "error");
    }).finally(() => { this.targets.delete(mission.target.id); this.jobs.delete(mission.id); this.controllers.delete(mission.id); });
    this.jobs.set(mission.id, job);
  }
  async wait(id: string): Promise<Mission> {
    await this.jobs.get(id);
    const mission = await this.store.mission(id);
    if (!mission) throw new OperationError("Mission not found.", 404);
    return mission;
  }
  async create(target?: Target, blockedExample = false): Promise<Mission> {
    const now = new Date().toISOString();
    const chosen: Target = target ?? {
      id: randomUUID(), name: "Synthetic training site", environment: "uat",
      orgUrl: "https://uat.example.invalid", siteUrl: "https://uat-site.example.invalid", siteId: "synthetic-site-id",
      dataModel: "standard", sourceMode: "local", credential: "azure-cli", monitorMinutes: 0, createdAt: now,
    };
    if (this.targets.has(chosen.id) || this.targetMutations.has(chosen.id)) {
      throw new OperationError("An operation is already active for this target.", 409);
    }
    const mission: Mission = {
      id: randomUUID(), mode: target ? "live" : "synthetic", target: chosen, createdAt: now, updatedAt: now,
      status: "QUEUED", phase: "collect", events: [], resolutions: [], applied: [], warnings: [], gitCommit: null,
    };
    this.targets.add(chosen.id);
    try {
      await this.store.saveMission(mission);
      this.schedule(mission, async () => {
      mission.status = "COLLECTING";
      await this.event(mission, "collect", mission.mode === "synthetic" ? FIXTURE_NOTICE : "Reading the selected website, settings, metadata, web roles, and table permissions.");
      if (mission.mode === "synthetic") {
        mission.inventory = inventory();
        setFields(mission.inventory, "fixture_order", "*");
      } else {
        const result = await this.collectTarget(mission);
        mission.inventory = result.inventory;
        mission.model = result.model;
      }
      mission.status = "SCANNING";
      this.checkStop(mission);
      await this.event(mission, "scan", "Building source hashes and source-bound API call sites.");
      if (mission.mode === "synthetic") {
        const source = blockedExample ? `${syntheticSource}\nfetch("/_api/" + runtimeTable);` : syntheticSource;
        mission.scan = {
          sourceRoot: "SYNTHETIC", sourceHash: sha256(source), files: [{ path: "synthetic.js", sha256: sha256(source) }],
          calls: scanText("synthetic.js", source, mission.inventory.tables), errors: [],
        };
      } else {
        const directory = chosen.sourceMode === "download" ? this.store.sourcePath(mission.id) : chosen.sourcePath;
        if (!directory) throw new OperationError("A website source directory is required.", 422);
        if (chosen.sourceMode === "download") await downloadSource(chosen, mission.inventory.dataModel, directory, this.controllers.get(mission.id)?.signal);
        mission.sourceDirectory = directory;
        mission.scan = await readSource(directory, mission.inventory.tables, () => this.checkStop(mission));
        mission.gitCommit = await gitCommit(directory);
        if (!mission.gitCommit) mission.warnings.push("No Git commit is available. Source SHA-256 hashes are recorded; this is not source-control release approval.");
        mission.warnings.push("Static scanning excludes dependencies, generated build output, and tests. Unsupported or dynamic calls require source-bound review.");
      }
      await this.replan(mission);
      this.checkStop(mission);
      if (mission.plan && mission.plan.exceptions.length === 0 && mission.plan.changes.length === 0) {
        await this.verifyMission(mission, true);
      }
      }, true);
    } catch (error) {
      this.targets.delete(chosen.id);
      throw error;
    }
    return mission;
  }
  cancel(id: string): void {
    const controller = this.controllers.get(id);
    if (!controller) throw new OperationError("This mission has no active step to stop.");
    controller.abort();
  }
  async shutdown(): Promise<void> {
    for (const controller of this.controllers.values()) controller.abort();
    await this.runtime.close();
    await Promise.all(this.jobs.values());
  }
  private async replan(mission: Mission): Promise<void> {
    if (!mission.inventory || !mission.scan) throw new OperationError("Inventory and source scan are required.", 422);
    const plan = makePlan(mission.target, mission.inventory, mission.scan, mission.resolutions, mission.mode === "synthetic");
    mission.status = "PLANNING";
    await this.event(mission, "plan", "Evaluating logical names, required columns, and a minimal settings-only change plan.");
    mission.plan = plan;
    mission.status = mission.plan.exceptions.length ? "BLOCKED" : "READY";
    await this.event(mission, "approve", mission.status === "BLOCKED" ?
      `${mission.plan.exceptions.length} exception(s) require review. No environment changes have been made.` :
      `${mission.plan.changes.length} setting change(s) are ready for batch review. Production needs a separate typed confirmation.`);
  }
  async resolve(id: string, input: ResolutionInput): Promise<Mission> {
    const stored = await this.wait(id);
    const mission = structuredClone(stored);
    if (!["BLOCKED", "READY"].includes(mission.status)) throw new OperationError("Only an unapplied mission can be reviewed.");
    const resolution = resolutionSchema.parse(input);
    const call = mission.scan?.calls.find(row => row.id === resolution.callId);
    if (!call || call.sourceHash !== resolution.sourceHash) throw new OperationError("The source-bound review is stale or references an unknown caller.");
    if (mission.mode === "live" && mission.scan && !await sourceUnchanged(mission.scan)) throw new OperationError("Source has changed. Recollect instead of approving a stale review.");
    const old = mission.resolutions.findIndex(row => row.callId === resolution.callId);
    if (old < 0) mission.resolutions.push(resolution); else mission.resolutions[old] = resolution;
    await this.replan(mission);
    return mission;
  }
  async approve(id: string, hash: string, confirmed: boolean, productionConfirmation?: string): Promise<Mission> {
    const mission = await this.wait(id);
    if (mission.status !== "READY" || !mission.plan || mission.plan.exceptions.length) throw new OperationError("The mission is not ready for modification.");
    if (!confirmed || hash !== mission.plan.hash) throw new OperationError("Approval must match the current reviewed plan.");
    if (this.targets.has(mission.target.id)) throw new OperationError("Another operation is active for this target.");
    if (mission.mode === "live" && mission.target.environment === "prod" &&
        productionConfirmation !== `APPLY PROD ${mission.target.siteId}`) {
      throw new OperationError(`Production requires the exact confirmation: APPLY PROD ${mission.target.siteId}`, 422);
    }
    if (mission.mode === "live") {
      throw new OperationError("Direct live updates are disabled pending platform qualification. Apply the reviewed plan through an approved external process and recollect.", 422);
    }
    mission.status = "APPLYING";
    await this.store.saveMission(mission);
    this.schedule(mission, async () => {
      await this.event(mission, "apply", "Simulating this approved batch; no live environment is contacted.");
      if (!mission.inventory || !mission.scan || !mission.plan) throw new OperationError("Mission evidence is incomplete.");
      for (const change of mission.plan.changes) {
        mission.inventory.settings.find(row => row.id === change.settingId)!.value = change.after;
        mission.applied.push({ settingId: change.settingId, name: change.name, value: change.after, at: new Date().toISOString() });
      }
      this.checkStop(mission);
      await this.verifyMission(mission);
    });
    return mission;
  }
  async verify(id: string): Promise<Mission> {
    const mission = await this.wait(id);
    if (!mission.inventory || !mission.scan || !mission.plan || mission.plan.exceptions.length ||
        !["READY", "VERIFIED", "CONFIG_VERIFIED", "FAILED"].includes(mission.status)) throw new OperationError("A complete, unblocked mission is required.");
    if (mission.plan.changes.length && !mission.applied.length && mission.external?.planHash !== mission.plan.hash) {
      throw new OperationError("Confirm the reviewed plan was applied externally before verifying its application.");
    }
    if (this.targets.has(mission.target.id)) throw new OperationError("Another operation is active for this target.");
    if (mission.mode === "live") await this.assertCurrentTarget(mission);
    mission.status = "VERIFYING";
    delete mission.error;
    delete mission.verification;
    await this.store.saveMission(mission);
    this.schedule(mission, () => this.verifyMission(mission));
    return mission;
  }
  async verifyExternal(id: string, hash: string, confirmed: boolean, note: string, productionConfirmation?: string): Promise<Mission> {
    const mission = await this.wait(id);
    if (mission.external?.declaration) throw new OperationError("A versioned declaration already exists; use read-only verification.");
    if (mission.mode !== "live" || mission.status !== "READY" || !mission.plan ||
        mission.plan.exceptions.length || !mission.plan.changes.length) {
      throw new OperationError("An unblocked live plan with changes is required for external verification.");
    }
    const safeNote = redact(note.trim());
    if (!confirmed || hash !== mission.plan.hash || safeNote.length < 12 || note.length > 2000) {
      throw new OperationError("Confirm the exact reviewed plan and provide a description of the external application.", 422);
    }
    if (mission.target.environment === "prod" && productionConfirmation !== `APPLY PROD ${mission.target.siteId}`) {
      throw new OperationError(`Production requires the exact confirmation: APPLY PROD ${mission.target.siteId}`, 422);
    }
    if (this.targets.has(mission.target.id)) throw new OperationError("Another operation is active for this target.");
    const target = (await this.store.targets()).find(row => row.id === mission.target.id);
    const bound = (row: Target) => {
      const { monitorMinutes: _watch, name: _name, createdAt: _created, ...connection } = row;
      return canonical(connection);
    };
    if (!target || bound(target) !== bound(mission.target)) throw new OperationError("Target configuration changed. Recollect.");
    mission.external = { planHash: hash, confirmedAt: new Date().toISOString(), note: safeNote,
      outcome: reconcileExternal(mission.plan.changes) };
    mission.status = "VERIFYING";
    delete mission.verification;
    await this.store.saveMission(mission);
    this.schedule(mission, () => this.verifyMission(mission, true));
    return mission;
  }
  async declareExternal(id: string, input: ExternalDeclarationInput): Promise<Mission> {
    return this.withHandoffLock(id, async mission => {
      const declaration = externalDeclarationInputSchema.parse(input);
      declaration.note = redact(declaration.note);
      if (mission.external?.declaration) {
        if (canonical(mission.external.declaration) === canonical(declaration)) return;
        throw new OperationError("An external declaration already exists; reconcile it read-only instead of replacing or retrying application.");
      }
      if (mission.external) throw new OperationError("A legacy external declaration exists; reconcile it read-only instead of replacing it.");
      await this.assertCurrentTarget(mission);
      if (mission.mode !== "live" || !mission.plan || !mission.handoff?.preparedAt || !mission.handoff.approval ||
          mission.plan.hash !== declaration.planHash || mission.handoff.manifest.artifactDigest !== declaration.artifactDigest) {
        throw new OperationError("A prepared exact-target handoff is required for this declaration.");
      }
      assertHandoffApproval(mission.handoff.manifest, mission.handoff.approval);
      if (createExternalManifest(mission).artifactDigest !== declaration.artifactDigest) throw new OperationError("The prepared handoff is stale. Recollect.");
      mission.external = {
        planHash: declaration.planHash, confirmedAt: new Date().toISOString(), note: declaration.note,
        declaration, outcome: reconcileExternal(mission.plan.changes),
      };
      delete mission.verification;
      mission.status = "READY";
      await this.event(mission, "verify", "Recorded an operator declaration, not actual application. Run read-only reconciliation; no automatic application retry occurs.", "warning");
    });
  }
  private async withHandoffLock(id: string, operation: (mission: Mission) => Promise<void>): Promise<Mission> {
    const mission = await this.wait(id);
    if (this.targets.has(mission.target.id)) throw new OperationError("Another operation is active for this target.");
    this.targets.add(mission.target.id);
    try { await operation(mission); return mission; }
    finally { this.targets.delete(mission.target.id); }
  }
  private async assertCurrentTarget(mission: Mission): Promise<void> {
    const current = (await this.store.targets()).find(row => row.id === mission.target.id);
    const binding = (target: Target) => {
      const { name: _name, createdAt: _created, monitorMinutes: _watch, ...bound } = target;
      return canonical(bound);
    };
    if (!current || binding(current) !== binding(mission.target)) {
      if (mission.verification) {
        mission.verification.complete = false;
        mission.verification.invalidatedAt = new Date().toISOString();
        mission.verification.invalidationReasons = ["Registered target configuration changed. Recollect."];
        mission.verification.runtime = [releaseSecurityWarning()];
        mission.verification.dimensions = scopedDimensions(mission, mission.verification);
        mission.status = "FAILED";
        await this.store.saveMission(mission);
      }
      throw new OperationError("Target configuration changed. Recollect.");
    }
  }
  async draftHandoff(id: string): Promise<Mission> {
    return this.withHandoffLock(id, async mission => {
      await this.assertCurrentTarget(mission);
      const manifest = createExternalManifest(mission);
      if (mission.handoff) {
        if (mission.handoff.manifest.artifactDigest !== manifest.artifactDigest) throw new OperationError("Existing handoff changed. Recollect.");
        return;
      }
      mission.handoff = { manifest };
      await this.event(mission, "approve", "Drafted a settings-only external manifest. No external authority or application is implied.");
    });
  }
  async approveHandoff(id: string, input: HandoffApprovalInput): Promise<Mission> {
    return this.withHandoffLock(id, async mission => {
      await this.assertCurrentTarget(mission);
      const manifest = createExternalManifest(mission);
      if (!mission.handoff || mission.handoff.manifest.artifactDigest !== manifest.artifactDigest) {
        throw new OperationError("Draft the exact current external manifest first.");
      }
      mission.handoff.approval = createHandoffApproval(manifest, input);
      delete mission.handoff.preparedAt;
      await this.event(mission, "approve", "Recorded expiring local handoff approval only; an external system requires its own authorization.");
    });
  }
  async revokeHandoff(id: string, approvalId: string): Promise<Mission> {
    return this.withHandoffLock(id, async mission => {
      if (!mission.handoff?.approval || mission.handoff.approval.id !== approvalId) throw new OperationError("Handoff approval not found.");
      mission.handoff.approval.revokedAt ??= new Date().toISOString();
      delete mission.handoff.preparedAt;
      await this.event(mission, "approve", "Local handoff approval revoked; external systems are not controlled or rolled back by this action.", "warning");
    });
  }
  async prepareHandoff(id: string, approvalId: string): Promise<Mission> {
    return this.withHandoffLock(id, async mission => {
      if (mission.handoff?.preparedAt) {
        delete mission.handoff.preparedAt;
        await this.store.saveMission(mission);
      }
      await this.assertCurrentTarget(mission);
      const manifest = createExternalManifest(mission);
      const approval = mission.handoff?.approval;
      if (!mission.handoff || !approval || approval.id !== approvalId ||
          mission.handoff.manifest.artifactDigest !== manifest.artifactDigest) throw new OperationError("Exact current handoff approval is required.");
      assertHandoffApproval(manifest, approval);
      if (!mission.scan || !await sourceUnchanged(mission.scan)) throw new OperationError("Source changed before handoff. Recollect.");
      const fresh = await this.collectTarget(mission);
      const freshScan = await readSource(mission.scan.sourceRoot, fresh.inventory.tables);
      if (mission.scan.provenance) freshScan.provenance = mission.scan.provenance;
      assertHandoffSnapshot(manifest, fresh.inventory, freshScan);
      assertHandoffApproval(manifest, approval);
      mission.handoff.preparedAt = new Date().toISOString();
      await this.event(mission, "approve", "Read-only handoff preflight matched the relevant snapshot. External application remains manual, non-atomic, and subject to a residual race.");
    });
  }
  private async verifyMission(mission: Mission, readOnly = true): Promise<void> {
    this.checkStop(mission);
    if (!mission.inventory || !mission.scan || !mission.plan) throw new OperationError("Verification evidence is incomplete.");
    const baseline = mission.inventory, originalScan = mission.scan, plan = mission.plan;
    mission.status = "VERIFYING";
    await this.event(mission, "verify", "Reading back configuration and checking static gates, permission drift, and the configured runtime scope.");
    if (mission.mode === "live" && !await sourceUnchanged(mission.scan)) throw new OperationError("Source changed before verification. Recollect.");
    if (mission.external) {
      mission.external.outcome = reconcileExternal(mission.plan.changes);
      await this.store.saveMission(mission);
    }
    let inv: Inventory = mission.mode === "synthetic" ? mission.inventory : (await this.collectTarget(mission)).inventory;
    let scan: Scan = reviewCalls(mission.scan, mission.resolutions, mission.target);
    let observedScan = mission.mode === "synthetic" ? mission.scan : await readSource(mission.scan.sourceRoot, inv.tables);
    if (mission.scan.provenance) observedScan.provenance = mission.scan.provenance;
    const matchesExpectedSnapshot = () => {
      const expected = structuredClone(baseline);
      for (const change of plan.changes) {
        const row = expected.settings.find(setting => setting.id === change.settingId);
        const observed = inv.settings.find(setting => setting.id === change.settingId);
        if (row) {
          row.value = change.after;
          if (observed?.etag) row.etag = observed.etag; else delete row.etag;
        }
      }
      const provenance = observedScan.provenance;
      return (!provenance || provenance.sourceHash === observedScan.sourceHash &&
        provenance.orgUrl === mission.target.orgUrl && provenance.siteId === mission.target.siteId) &&
        relevantSnapshotHash(expected, originalScan) === relevantSnapshotHash(inv, observedScan);
    };
    const baselineBound = mission.mode === "synthetic" ||
      mission.plan.snapshotHash === relevantSnapshotHash(mission.inventory, mission.scan);
    let outcome = reconcileExternal(mission.plan.changes, inv);
    if (mission.external) mission.external.outcome = outcome;
    let snapshotMatches = baselineBound && matchesExpectedSnapshot();
    let readBackPassed = inv.errors.length === 0 && (!mission.plan.changes.length || outcome.state === "CORROBORATED");
    let securityUnchanged = securityHash(inv) === mission.plan.securityHash;
    let gates = audit(inv, scan);
    const profiles = await this.store.profiles();
    const journeys = await this.store.journeys();
    let runtime: RuntimeCheck[] = !snapshotMatches ? [{
      name: "Relevant snapshot drift", profile: "All profiles", status: "UNVERIFIED",
      message: "Recorded runtime claims were invalidated by fresh settings, metadata/view, security, source or provenance drift. Recollect.",
    }] : mission.mode === "synthetic" ? [{
      name: "Synthetic simulation", profile: "Fixture", status: "PASS",
      message: "Fixture configuration and source were checked. This is not live-site or deployment evidence.",
    }] : await this.runtime.verify(mission.target, inv, scan, profiles, journeys, readOnly, () => this.checkStop(mission));
    if (mission.mode === "live") runtime.push(releaseSecurityWarning());
    this.checkStop(mission);
    const cacheDeadline = Date.now() + 15 * 60 * 1000;
    let attempt = 0, retryWaited = 0;
    while (mission.mode === "live" && snapshotMatches && readBackPassed && gates.every(gate => gate.passed) &&
      runtime.some(check => check.status === "FAIL" && check.httpStatus === 400 && /not.*enabled|column.*not|attribute.*not/i.test(check.message)) &&
      Date.now() < cacheDeadline && retryWaited < 15 * 60 * 1000) {
      await this.event(mission, "verify", "Portal configuration may still be cached. Retrying live probes within a bounded 15-minute window.", "warning");
      const wait = Math.min(30000, 5000 * 2 ** attempt++, cacheDeadline - Date.now(), 15 * 60 * 1000 - retryWaited);
      if (wait <= 0) break;
      await this.cacheRetryDelay(wait, this.controllers.get(mission.id)?.signal);
      retryWaited += wait;
      if (Date.now() >= cacheDeadline) break;
      const probes = await this.runtime.verify(mission.target, inv, scan, profiles, journeys, true, () => this.checkStop(mission));
      runtime = mergeCacheRetry(runtime, probes);
    }
    if (mission.mode === "live") {
      await this.assertCurrentTarget(mission);
      inv = (await this.collectTarget(mission)).inventory;
      observedScan = await readSource(mission.scan.sourceRoot, inv.tables, () => this.checkStop(mission));
      if (mission.scan.provenance) observedScan.provenance = mission.scan.provenance;
      snapshotMatches = snapshotMatches && baselineBound && matchesExpectedSnapshot() && observedScan.errors.length === 0;
      outcome = reconcileExternal(mission.plan.changes, inv);
      if (mission.external) mission.external.outcome = outcome;
      readBackPassed = inv.errors.length === 0 && (!mission.plan.changes.length || outcome.state === "CORROBORATED");
      securityUnchanged = securityHash(inv) === mission.plan.securityHash;
      scan = reviewCalls(observedScan, mission.resolutions, mission.target);
      gates = audit(inv, scan);
      if (!snapshotMatches || !readBackPassed || !securityUnchanged) {
        snapshotMatches = false;
        runtime = [{ name: "Relevant snapshot drift", profile: "All profiles", status: "UNVERIFIED",
          message: "Final read-back invalidated runtime claims. Settings, metadata/view, security, source or provenance changed; recollect." },
          releaseSecurityWarning()];
      }
    }
    this.checkStop(mission);
    const failed = !snapshotMatches || !readBackPassed || !securityUnchanged || gates.some(gate => !gate.passed) || runtime.some(check => check.status === "FAIL");
    const complete = mission.mode === "synthetic" && !failed && runtime.some(check => check.status === "PASS") &&
      runtime.every(check => ["PASS", "SKIPPED"].includes(check.status));
    const checkedAt = new Date().toISOString();
    mission.verification = {
      checkedAt, scope: mission.mode === "synthetic" ? "synthetic" :
        readOnly ? "read-only" : "configured-journeys",
      readBackPassed, securityUnchanged, gates, runtime, complete,
      dimensions: scopedDimensions(mission, { readBackPassed, securityUnchanged, gates, runtime,
        ...(!snapshotMatches ? { invalidatedAt: checkedAt } : {}) }),
      binding: { schemaVersion: 1, snapshotHash: relevantSnapshotHash(inv, observedScan), sourceHash: observedScan.sourceHash, planHash: mission.plan.hash },
      ...(!snapshotMatches ? { invalidatedAt: checkedAt,
        invalidationReasons: ["Fresh relevant snapshot differs from the reviewed baseline plus the exact planned settings changes. Recollect and reapprove."] } : {}),
    };
    mission.status = failed ? "FAILED" : complete ? "VERIFIED" : "CONFIG_VERIFIED";
    await this.event(mission, "verify", failed ? "Verification found a failure. Review the checks; applied changes are recorded, and no wildcard rollback is attempted." :
      complete ? `Verification completed for the ${mission.verification.scope} scope. Unvisited application branches are not proven.` :
        "Configuration is verified, but live role/journey coverage is incomplete. Configure sessions/journeys and verify again.",
    failed ? "error" : complete ? "info" : "warning");
  }
}

export function evidenceFor(mission: Mission) {
  const exported = redactEvidence(missionSchema.parse(mission));
  const dimensions = exported.verification?.dimensions;
  exported.exportEvidence = {
    schemaVersion: 1, redacted: true, freshness: "RECORDED_ONLY",
    integrityScope: "Outer SHA-256 covers this redacted export only. Nested source/plan/artifact digests reference original private inputs; redacted manifests are not deployable. No signature, platform attestation or current-state freshness is established.",
    missingDimensions: dimensions ? Object.entries(dimensions).filter(([key, value]) => key !== "schemaVersion" &&
      typeof value === "object" && !["PASS", "NOT_APPLICABLE"].includes(value.status)).map(([key]) => key) :
      ["configuration", "provenance", "columnSecurity", "runtime", "signOff"],
  };
  const report = {
    format: "power-pages-cockpit/v1",
    mission: exported,
    limitations: [
      mission.mode === "synthetic" ? "Synthetic evidence is not a live-environment verdict." : "Verification covers recorded inputs and configured journeys, not every possible application branch.",
      "Role-profile labels are operator-declared; effective behavior is tested.",
      "Production mutations are not replayed by runtime verification.",
      "Evidence integrity is a content hash, not an independently signed deployment attestation.",
      "Historical live verification statuses reflect the checks available at the time and are not environment-wide sign-off.",
      "Redacted export is a recorded snapshot only; material drift requires fresh read-only reconciliation. Local approvals do not enforce external authority or atomicity.",
    ],
  };
  return { ...report, integrity: { algorithm: "SHA-256", sha256: sha256(JSON.stringify(report)) } };
}
