import { z } from "zod";
import { ENVIRONMENTS } from "../core/types.ts";
import { targetInputSchema } from "./types.ts";
import { assessEnvironment, parseEnvironmentAssessmentInput } from "./environment.ts";
import type { EnvironmentAssessmentInput, SiteOutcome } from "./environment.ts";
import type { Mission, Target } from "./types.ts";

export const administrativeInventoryInputSchema = z.object({
  contractVersion: z.literal(1),
  orgUrl: targetInputSchema.shape.orgUrl,
  environment: z.enum(ENVIRONMENTS),
  source: z.enum(["power-platform-admin-center", "pac", "other-administrative-source"]),
  capturedAt: z.string().datetime(),
  evidenceReference: z.string().trim().min(1).max(2048),
  sites: z.array(z.object({
    id: targetInputSchema.shape.siteId,
    name: z.string().trim().min(1).max(256),
    dataModel: z.enum(["standard", "enhanced"]),
    siteUrl: targetInputSchema.shape.siteUrl.optional(),
  }).strict()).max(10000),
}).strict();
export type AdministrativeInventoryInput = z.infer<typeof administrativeInventoryInputSchema>;

export const administrativeInventoryRecordSchema = z.object({
  id: z.string().uuid(),
  receivedAt: z.string().datetime(),
  independentVerification: z.literal("UNVERIFIED"),
  manifest: administrativeInventoryInputSchema,
}).strict();
export type AdministrativeInventoryRecord = z.infer<typeof administrativeInventoryRecordSchema>;

export const environmentAssessmentRecordSchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  administrativeInventoryId: z.string().uuid(),
  input: z.unknown(),
  missionReferences: z.array(z.object({ id: z.string().uuid(), updatedAt: z.string() }).strict()),
  unresolvedTargets: z.array(z.string().uuid()),
}).strict().transform(record => ({ ...record, input: parseEnvironmentAssessmentInput(record.input) }));
export type EnvironmentAssessmentRecord = z.infer<typeof environmentAssessmentRecordSchema>;

export function registeredAssessmentInput(
  administrative: AdministrativeInventoryRecord, targets: readonly Target[], missions: readonly Mission[],
): Pick<EnvironmentAssessmentRecord, "input" | "missionReferences" | "unresolvedTargets"> {
  const manifest = administrative.manifest;
  const scoped = targets.filter(target => target.orgUrl === manifest.orgUrl && target.environment === manifest.environment);
  const latest = new Map<string, Mission>();
  for (const mission of [...missions].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (mission.mode === "live" && !latest.has(mission.target.id)) latest.set(mission.target.id, mission);
  }
  const sites: EnvironmentAssessmentInput["discovery"]["sites"][number][] = [];
  const outcomes: SiteOutcome[] = [];
  const missionReferences: EnvironmentAssessmentRecord["missionReferences"] = [];
  const unresolvedTargets: string[] = [];
  for (const target of scoped) {
    const mission = latest.get(target.id);
    if (mission) missionReferences.push({ id: mission.id, updatedAt: mission.updatedAt });
    const dataModel = mission?.inventory?.dataModel ?? (target.dataModel === "auto" ? undefined : target.dataModel);
    if (!dataModel) { unresolvedTargets.push(target.id); continue; }
    sites.push({ id: target.siteId, name: target.name, dataModel, siteUrl: target.siteUrl });
    if (mission?.inventory) outcomes.push({ siteId: target.siteId, dataModel, status: "collected", inventory: mission.inventory });
    else if (mission?.status === "FAILED") outcomes.push({
      siteId: target.siteId, dataModel, status: "failed", reason: mission.error ?? "Latest collection failed without an inventory.",
    });
  }
  return {
    input: parseEnvironmentAssessmentInput({
      orgUrl: manifest.orgUrl, environment: manifest.environment,
      discovery: { status: "unknown", sites, reason: "Registered targets and stored missions are not complete administrative discovery." },
      outcomes,
      administrativeInventory: {
        orgUrl: manifest.orgUrl, environment: manifest.environment, status: "unknown",
        sites: manifest.sites.map(({ siteUrl, ...site }) => ({ ...site, ...(siteUrl !== undefined ? { siteUrl } : {}) })),
        provenance: { source: manifest.source, recordedAt: manifest.capturedAt,
          evidenceReferences: [manifest.evidenceReference], independence: "declared" },
      },
    }),
    missionReferences, unresolvedTargets,
  };
}

export function assessmentView(record: EnvironmentAssessmentRecord) {
  return { ...record, historicalSnapshot: true, assessment: assessEnvironment(record.input),
    notice: "This is an immutable historical comparison of supplied evidence, not authenticated discovery or environment sign-off." };
}
