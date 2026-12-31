import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { journeyDtoSchema, missionSchema, profileSchema, targetInputSchema, targetSchema } from "./types.ts";
import type { Journey, Mission, RoleProfile, Target } from "./types.ts";
import { administrativeInventoryRecordSchema, environmentAssessmentRecordSchema } from "./register.ts";
import type { AdministrativeInventoryRecord, EnvironmentAssessmentRecord } from "./register.ts";
import { SCOPE_CONTRACT_VERSION, compareInstants, discoverySnapshotSchema, dispositionRecordSchema, scopeSignOffSchema } from "./scope-contract.ts";
import type { DiscoverySnapshot, DispositionRecord, ScopeSignOff } from "./scope-contract.ts";

const dispositionInputSchema = dispositionRecordSchema.omit({ contractVersion: true, sequence: true });

export interface ScopeEvidence {
  inventory: AdministrativeInventoryRecord;
  discoverySnapshots: DiscoverySnapshot[];
  dispositions: DispositionRecord[];
  signOffs: ScopeSignOff[];
}

export interface HistoryDiagnostic {
  missionId: string;
  filename: string;
  code: "INVALID_JSON" | "INVALID_SCHEMA" | "ID_MISMATCH" | "MISSING_RECORD";
  message: string;
}

export interface TargetDeletionResult {
  target: Target;
  missionsDeleted: number;
  profilesDeleted: number;
  journeysDeleted: number;
  sourceCleanup: "deleted" | "retained" | "failed" | "none";
}

class HistoryRecordError extends Error {
  readonly diagnostic: HistoryDiagnostic;
  constructor(diagnostic: HistoryDiagnostic) {
    super(diagnostic.message);
    this.diagnostic = diagnostic;
  }
}

function historyDiagnostic(id: string, code: HistoryDiagnostic["code"]): HistoryDiagnostic {
  return { missionId: id, filename: `${id}.json`, code,
    message: `Historical mission ${id} is unavailable (${code}). History is incomplete; original evidence must be inspected before environment assessment.` };
}

export function defaultDataDirectory(root: string): string {
  const workspace = createHash("sha256").update(resolve(root)).digest("hex").slice(0, 16);
  return join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share"), "PowerPagesCockpit", workspace);
}

export class Store {
  readonly directory: string;
  private cache = new Map<string, { modified: number; mission: Mission }>();
  private administrativeWrite: Promise<void> = Promise.resolve();
  private targetWrite: Promise<void> = Promise.resolve();
  private damagedHistory: HistoryDiagnostic[] = [];
  constructor(directory: string) {
    this.directory = resolve(directory);
    if (this.directory === parse(this.directory).root || this.directory === resolve(homedir())) {
      throw new Error("Cockpit storage must use a dedicated private subdirectory.");
    }
  }
  async initialize(): Promise<void> {
    await mkdir(join(this.directory, "missions"), { recursive: true, mode: 0o700 });
    await mkdir(join(this.directory, "sessions"), { recursive: true, mode: 0o700 });
    await mkdir(join(this.directory, "sources"), { recursive: true, mode: 0o700 });
  }
  private async read(name: string): Promise<unknown | undefined> {
    let text: string;
    try { text = await readFile(join(this.directory, name), "utf8"); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
    try { return JSON.parse(text) as unknown; }
    catch (error) {
      if (error instanceof SyntaxError && !name.startsWith(`missions${sep}`)) {
        throw new Error(`The local ${name} record is damaged or incomplete. Stop PortalScope and restore the record from a trusted backup; do not delete it without preserving a copy.`);
      }
      throw error;
    }
  }
  private async write(name: string, value: unknown): Promise<void> {
    const filename = join(this.directory, name);
    await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
    const temporary = `${filename}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, filename);
          return;
        } catch (error) {
          if (process.platform !== "win32" || attempt === 4 || !(error instanceof Error && "code" in error &&
              (error.code === "EPERM" || error.code === "EBUSY"))) throw error;
          await delay(10 * (attempt + 1));
        }
      }
    } catch (error) {
      try { await unlink(temporary); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], "Could not save the record or remove its temporary file."); }
      throw error;
    }
  }
  async targets(): Promise<Target[]> {
    const value = await this.read("targets.json");
    if (value === undefined) return [];
    return z.array(targetSchema).parse(value).map(row => {
      const { id, createdAt, ...input } = row;
      return { ...targetInputSchema.parse(input), id, createdAt };
    });
  }
  async saveTarget(target: Target): Promise<void> {
    const operation = this.targetWrite.then(async () => {
      const targets = await this.targets();
      const index = targets.findIndex(row => row.id === target.id);
      if (index < 0) targets.push(target); else targets[index] = target;
      await this.write("targets.json", targets);
    });
    // A failed save must reject its caller without poisoning the next queued save.
    this.targetWrite = operation.catch(() => {});
    await operation;
  }
  async updateTarget(target: Target): Promise<boolean> {
    const operation = this.targetWrite.then(async () => {
      const targets = await this.targets();
      const index = targets.findIndex(row => row.id === target.id);
      if (index < 0) return false;
      targets[index] = target;
      await this.write("targets.json", targets);
      return true;
    });
    this.targetWrite = operation.then(() => undefined, () => undefined);
    return operation;
  }
  async deleteTarget(targetId: string): Promise<TargetDeletionResult | undefined> {
    const operation = this.targetWrite.then(async () => {
      const targets = await this.targets();
      const target = targets.find(row => row.id === targetId);
      if (!target) return undefined;
      const missions = await this.missions();
      if (this.damagedHistory.length) throw new Error("Mission history is incomplete; inspect damaged records before deleting this target.");
      const associatedMissions = missions.filter(row => row.target.id === targetId);
      const remainingMissions = missions.filter(row => row.target.id !== targetId);
      const profiles = await this.profiles();
      const associatedProfiles = profiles.filter(row => row.targetId === targetId);
      const journeys = await this.journeys();
      const remainingTargets = targets.filter(row => row.id !== targetId);
      const remainingProfiles = profiles.filter(row => row.targetId !== targetId);
      const remainingJourneys = journeys.filter(row => row.targetId !== targetId);
      const dataFiles = [
        ...associatedMissions.map(row => join(this.directory, "missions", `${row.id}.json`)),
        ...associatedProfiles.map(row => this.sessionPath(row.id)),
      ];
      const dataSnapshots = await Promise.all(dataFiles.map(async path => ({ path, contents: await this.readOptionalBytes(path) })));
      const stateFiles = ["targets.json", "profiles.json", "journeys.json"].map(name => join(this.directory, name));
      const stateSnapshots = await Promise.all(stateFiles.map(async path => ({ path, contents: await this.readOptionalBytes(path) })));
      const removedFiles: typeof dataSnapshots = [];
      const writtenState: typeof stateSnapshots = [];
      try {
        for (const snapshot of dataSnapshots) {
          if (snapshot.contents === undefined) continue;
          removedFiles.push(snapshot);
          await rm(snapshot.path, { force: true });
        }
        await this.write("targets.json", remainingTargets);
        writtenState.push(stateSnapshots[0]!);
        await this.write("profiles.json", remainingProfiles);
        writtenState.push(stateSnapshots[1]!);
        await this.write("journeys.json", remainingJourneys);
        writtenState.push(stateSnapshots[2]!);
      } catch (error) {
        const rollbackFailures: unknown[] = [];
        for (const snapshot of removedFiles.reverse()) {
          try { await this.restoreBytes(snapshot.path, snapshot.contents); }
          catch (rollbackError) { rollbackFailures.push(rollbackError); }
        }
        for (const snapshot of writtenState.reverse()) {
          try { await this.restoreBytes(snapshot.path, snapshot.contents); }
          catch (rollbackError) { rollbackFailures.push(rollbackError); }
        }
        if (rollbackFailures.length) {
          throw new AggregateError([error, ...rollbackFailures], "Target deletion failed and rollback was incomplete.");
        }
        throw error;
      }
      for (const row of associatedMissions) this.cache.delete(row.id);

      const sourcePaths = new Set([target.sourcePath, ...associatedMissions.map(row => row.sourceDirectory)].filter(
        (path): path is string => !!path,
      ));
      const references = [
        ...remainingTargets.map(row => row.sourcePath),
        ...remainingMissions.flatMap(row => [row.sourceDirectory, row.target.sourcePath]),
      ].filter((path): path is string => !!path);
      const pathKey = (path: string) => {
        const normalized = resolve(path);
        return process.platform === "win32" ? normalized.toLowerCase() : normalized;
      };
      let sourceCleanup: TargetDeletionResult["sourceCleanup"] = sourcePaths.size ? "retained" : "none";
      let cleanupFailed = false;
      let sourceRetained = false;
      for (const path of sourcePaths) {
        const ownedPath = this.managedSourcePath(path);
        if (!ownedPath || references.some(reference => pathKey(reference) === pathKey(ownedPath))) {
          sourceRetained = true;
          continue;
        }
        try {
          await rm(ownedPath, { recursive: true, force: true });
        } catch (error) {
          cleanupFailed = true;
          const errorCode = error instanceof Error && "code" in error ? String(error.code) : "unknown";
          console.error(JSON.stringify({ operation: "target-delete-source-cleanup", targetId, errorCode }));
        }
      }
      if (cleanupFailed) sourceCleanup = "failed";
      else if (sourceRetained) sourceCleanup = "retained";
      else if (sourcePaths.size) sourceCleanup = "deleted";
      return { target, missionsDeleted: associatedMissions.length, profilesDeleted: associatedProfiles.length,
        journeysDeleted: journeys.length - remainingJourneys.length, sourceCleanup };
    });
    this.targetWrite = operation.then(() => undefined, () => undefined);
    return operation;
  }
  private managedSourcePath(path: string): string | undefined {
    const sourceRoot = resolve(this.directory, "sources");
    const absolute = resolve(path);
    const child = relative(sourceRoot, absolute);
    if (!child || child === ".." || child.startsWith(`..${sep}`) || child.includes(sep) ||
        !z.string().uuid().safeParse(child).success) return undefined;
    return absolute;
  }
  private async readOptionalBytes(path: string): Promise<Buffer | undefined> {
    try { return await readFile(path); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }
  private async restoreBytes(path: string, contents: Buffer | undefined): Promise<void> {
    if (contents === undefined) {
      await rm(path, { force: true });
      return;
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, contents, { mode: 0o600 });
  }
  async administrativeInventories(): Promise<AdministrativeInventoryRecord[]> {
    const value = await this.read("administrative-inventories.json");
    return value === undefined ? [] : z.array(administrativeInventoryRecordSchema).parse(value);
  }
  async saveAdministrativeInventory(record: AdministrativeInventoryRecord): Promise<void> {
    const parsed = administrativeInventoryRecordSchema.parse(record);
    await this.serializeRegisterWrite(async () => {
      const records = await this.administrativeInventories();
      if (records.some(row => row.id === parsed.id)) throw new Error("An administrative inventory snapshot cannot be overwritten.");
      await this.write("administrative-inventories.json", [...records, parsed]);
    });
  }
  async discoverySnapshots(): Promise<DiscoverySnapshot[]> {
    return this.appendOnlyRecords("discovery-snapshots.json", discoverySnapshotSchema);
  }
  // Returns the stored record: capturedAt is made strictly increasing per organization origin and environment
  // (new = max existing + 1 ms when it would not be later), so "newest snapshot" by capturedAt is never a tie. No stored
  // hash covers capturedAt; the snapshot digest is computed from the stored record at review time.
  async saveDiscoverySnapshot(record: DiscoverySnapshot): Promise<DiscoverySnapshot> {
    const parsed = discoverySnapshotSchema.parse(record);
    return this.serializeRegisterWrite(async () => {
      const records = await this.discoverySnapshots();
      if (records.some(row => row.id === parsed.id)) throw new Error("A discovery snapshot cannot be overwritten.");
      const origin = new URL(parsed.orgUrl).origin;
      const newest = records.filter(row => row.environment === parsed.environment && new URL(row.orgUrl).origin === origin)
        .reduce((max, row) => Math.max(max, Date.parse(row.capturedAt)), Number.NEGATIVE_INFINITY);
      const stored = Date.parse(parsed.capturedAt) > newest ? parsed
        : discoverySnapshotSchema.parse({ ...parsed, capturedAt: new Date(newest + 1).toISOString() });
      await this.write("discovery-snapshots.json", [...records, stored]);
      return stored;
    });
  }
  async dispositions(): Promise<DispositionRecord[]> {
    return this.appendOnlyRecords("scope-dispositions.json", dispositionRecordSchema);
  }
  // The store, not the caller, assigns `sequence` and `contractVersion`; both happen inside the serialized write
  // so concurrent appends receive unique, contiguous sequence numbers.
  async appendDisposition(input: Omit<DispositionRecord, "sequence" | "contractVersion">): Promise<DispositionRecord> {
    const parsed = dispositionInputSchema.parse(input);
    return this.serializeRegisterWrite(async () => {
      await this.requireAdministrativeInventory(parsed.administrativeInventoryId);
      if (parsed.discoverySnapshotId !== undefined &&
          !(await this.discoverySnapshots()).some(row => row.id === parsed.discoverySnapshotId)) {
        throw new Error("The referenced discovery snapshot does not exist.");
      }
      const records = await this.dispositions();
      if (records.some(row => row.id === parsed.id)) throw new Error("A scope disposition cannot be overwritten.");
      const sequence = records.reduce((highest, row) => Math.max(highest, row.sequence), 0) + 1;
      const stored = dispositionRecordSchema.parse({ ...parsed, contractVersion: SCOPE_CONTRACT_VERSION, sequence });
      await this.write("scope-dispositions.json", [...records, stored]);
      return stored;
    });
  }
  async scopeSignOffs(): Promise<ScopeSignOff[]> {
    return this.appendOnlyRecords("scope-signoffs.json", scopeSignOffSchema);
  }
  async saveScopeSignOff(record: ScopeSignOff): Promise<void> {
    await this.appendOnly("scope-signoffs.json", scopeSignOffSchema, record, "A scope sign-off", async parsed => {
      await this.requireAdministrativeInventory(parsed.administrativeInventoryId);
      if (parsed.discoverySnapshotId !== undefined &&
          !(await this.discoverySnapshots()).some(row => row.id === parsed.discoverySnapshotId)) {
        throw new Error("The referenced discovery snapshot does not exist.");
      }
    });
  }
  // Undefined when the administrative inventory is unknown. Discovery snapshots are limited to the same
  // organization and environment; one consistent read of every register file runs behind the write queue.
  async scopeEvidence(administrativeInventoryId: string): Promise<ScopeEvidence | undefined> {
    return this.serializeRegisterWrite(async () => {
      const inventory = (await this.administrativeInventories()).find(row => row.id === administrativeInventoryId);
      if (!inventory) return undefined;
      const { orgUrl, environment } = inventory.manifest;
      return {
        inventory,
        discoverySnapshots: (await this.discoverySnapshots())
          .filter(row => row.environment === environment && new URL(row.orgUrl).origin === new URL(orgUrl).origin),
        dispositions: (await this.dispositions()).filter(row => row.administrativeInventoryId === administrativeInventoryId),
        signOffs: (await this.scopeSignOffs()).filter(row => row.administrativeInventoryId === administrativeInventoryId),
      };
    });
  }
  private async requireAdministrativeInventory(id: string): Promise<void> {
    if (!(await this.administrativeInventories()).some(row => row.id === id)) {
      throw new Error("The referenced administrative inventory does not exist.");
    }
  }
  private async appendOnlyRecords<T>(name: string, schema: z.ZodType<T>): Promise<T[]> {
    const value = await this.read(name);
    return value === undefined ? [] : z.array(schema).parse(value);
  }
  private async appendOnly<T extends { id: string }>(
    name: string, schema: z.ZodType<T>, record: T, label: string, check?: (record: T) => Promise<void>,
  ): Promise<void> {
    const parsed = schema.parse(record);
    await this.serializeRegisterWrite(async () => {
      const records = await this.appendOnlyRecords(name, schema);
      if (records.some(row => row.id === parsed.id)) throw new Error(`${label} cannot be overwritten.`);
      await check?.(parsed);
      await this.write(name, [...records, parsed]);
    });
  }
  private async serializeRegisterWrite<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.administrativeWrite;
    let release!: () => void;
    this.administrativeWrite = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await operation(); } finally { release(); }
  }
  async environmentAssessments(): Promise<EnvironmentAssessmentRecord[]> {
    const value = await this.read("environment-assessments.json");
    return value === undefined ? [] : z.array(environmentAssessmentRecordSchema).parse(value);
  }
  async saveEnvironmentAssessment(record: EnvironmentAssessmentRecord): Promise<void> {
    const parsed = environmentAssessmentRecordSchema.parse(record);
    await this.serializeRegisterWrite(async () => {
      const records = await this.environmentAssessments();
      if (records.some(row => row.id === parsed.id)) throw new Error("An environment assessment snapshot cannot be overwritten.");
      await this.write("environment-assessments.json", [...records, parsed]);
    });
  }
  async missions(): Promise<Mission[]> {
    const names = await readdir(join(this.directory, "missions"));
    const diagnostics: HistoryDiagnostic[] = [];
    const missions = await Promise.all(names.filter(name => name.endsWith(".json"))
      .map(async name => {
        const id = name.slice(0, -5);
        if (!z.string().uuid().safeParse(id).success) {
          // Read first so permissions and I/O failures remain explicit even for invalid filenames.
          await readFile(join(this.directory, "missions", name), "utf8");
          diagnostics.push(historyDiagnostic(id, "INVALID_SCHEMA"));
          return undefined;
        }
        try {
          const mission = await this.mission(id);
          if (!mission) diagnostics.push(historyDiagnostic(id, "MISSING_RECORD"));
          return mission;
        } catch (error) {
          if (!(error instanceof HistoryRecordError)) throw error;
          diagnostics.push(error.diagnostic);
          return undefined;
        }
      }));
    this.damagedHistory = diagnostics.sort((a, b) => a.filename.localeCompare(b.filename));
    return missions.filter((row): row is Mission => row !== undefined)
      .sort((a, b) => compareInstants(b.createdAt, a.createdAt) || b.id.localeCompare(a.id));
  }
  historyDiagnostics(): HistoryDiagnostic[] {
    return this.damagedHistory.map(row => ({ ...row }));
  }
  async mission(id: string): Promise<Mission | undefined> {
    z.string().uuid().parse(id);
    const filename = join(this.directory, "missions", `${id}.json`);
    let modified: number;
    try { modified = (await stat(filename)).mtimeMs; }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
    const cached = this.cache.get(id);
    if (cached?.modified === modified) return cached.mission;
    let value: unknown;
    try { value = await this.read(join("missions", `${id}.json`)); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new HistoryRecordError(historyDiagnostic(id, "INVALID_JSON"));
    }
    if (value === undefined) return undefined;
    const parsed = missionSchema.safeParse(value);
    if (!parsed.success) throw new HistoryRecordError(historyDiagnostic(id, "INVALID_SCHEMA"));
    const mission = parsed.data;
    if (mission.id !== id) throw new HistoryRecordError(historyDiagnostic(id, "ID_MISMATCH"));
    this.cache.set(id, { modified, mission });
    return mission;
  }
  async saveMission(mission: Mission): Promise<void> {
    z.string().uuid().parse(mission.id);
    await this.write(join("missions", `${mission.id}.json`), mission);
    const modified = (await stat(join(this.directory, "missions", `${mission.id}.json`))).mtimeMs;
    this.cache.set(mission.id, { modified, mission: missionSchema.parse(mission) });
  }
  async profiles(): Promise<RoleProfile[]> {
    const value = await this.read("profiles.json");
    if (value === undefined) return [];
    return z.array(profileSchema).parse(value);
  }
  async saveProfile(profile: RoleProfile): Promise<void> {
    const profiles = await this.profiles();
    const index = profiles.findIndex(row => row.id === profile.id);
    if (index < 0) profiles.push(profile); else profiles[index] = profile;
    await this.write("profiles.json", profiles);
  }
  async journeys(): Promise<Journey[]> {
    const value = await this.read("journeys.json");
    if (value === undefined) return [];
    return z.array(journeyDtoSchema).parse(value);
  }
  async saveJourney(journey: Journey): Promise<void> {
    const journeys = await this.journeys();
    const index = journeys.findIndex(row => row.id === journey.id);
    if (index < 0) journeys.push(journey); else journeys[index] = journey;
    await this.write("journeys.json", journeys);
  }
  sessionPath(profileId: string): string {
    z.string().uuid().parse(profileId);
    return join(this.directory, "sessions", `${profileId}.json`);
  }
  sourcePath(missionId: string): string {
    z.string().uuid().parse(missionId);
    return join(this.directory, "sources", missionId);
  }
}
