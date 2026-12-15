import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { journeyDtoSchema, missionSchema, profileSchema, targetInputSchema, targetSchema } from "./types.ts";
import type { Journey, Mission, RoleProfile, Target } from "./types.ts";
import { administrativeInventoryRecordSchema, environmentAssessmentRecordSchema } from "./register.ts";
import type { AdministrativeInventoryRecord, EnvironmentAssessmentRecord } from "./register.ts";

export interface HistoryDiagnostic {
  missionId: string;
  filename: string;
  code: "INVALID_JSON" | "INVALID_SCHEMA" | "ID_MISMATCH" | "MISSING_RECORD";
  message: string;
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
    return JSON.parse(text) as unknown;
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
  private async serializeRegisterWrite(operation: () => Promise<void>): Promise<void> {
    const previous = this.administrativeWrite;
    let release!: () => void;
    this.administrativeWrite = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { await operation(); } finally { release(); }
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
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
