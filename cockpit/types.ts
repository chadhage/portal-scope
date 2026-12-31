import { z } from "zod";
import { ENVIRONMENTS } from "../core/types.ts";
import { columnSecuritySchema, sourceManifestSchema, sourceProvenanceSchema } from "../core/qualification.ts";
export type { SourceManifestEntry } from "../core/qualification.ts";
import { scopedDimensions, normalizeReleaseSecurityWarnings } from "./verification.ts";
import type { CallSite, Gate, Inventory, Json, Scan, Table } from "../core/types.ts";

export class OperationError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) { super(message); this.name = "OperationError"; this.status = status; }
}
export class MissionCancelled extends Error {
  constructor() { super("Stopped after the current step. Confirmed applied changes remain recorded; recollect before further writes."); this.name = "MissionCancelled"; }
}
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const deliveryTargetSchema = z.object({
  id: z.string().uuid(), orgUrl: z.string().url(), siteUrl: z.string().url(),
  siteId: z.string().min(1), environment: z.enum(ENVIRONMENTS), dataModel: z.enum(["standard", "enhanced"]),
}).strict();
export const externalManifestSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal("settings-only-external-handoff"),
  target: deliveryTargetSchema, planHash: digest, sourceHash: digest, securityHash: digest, snapshotHash: digest,
  changes: z.array(z.object({
    settingId: z.string().min(1), name: z.string().regex(/^Webapi\/[_a-zA-Z][_a-zA-Z0-9]*\/fields$/),
    table: z.string().regex(/^[_a-zA-Z][_a-zA-Z0-9]*$/), before: z.string(),
    after: z.string().regex(/^[_a-zA-Z][_a-zA-Z0-9]*(,[_a-zA-Z][_a-zA-Z0-9]*)*$/),
    etag: z.string().optional(),
    evidence: z.array(z.object({
      table: z.string(), column: z.string(), file: z.string(), line: z.number(), kind: z.string(), callId: z.string(),
    }).strict()).min(1),
  }).strict()).min(1),
  limitations: z.array(z.string()), artifactDigest: digest,
}).strict().superRefine((manifest, context) => {
  const ids = new Set<string>(), names = new Set<string>();
  for (const change of manifest.changes) {
    if (ids.has(change.settingId) || names.has(change.name) || change.name !== `Webapi/${change.table}/fields` ||
      new Set(change.after.split(",")).size !== change.after.split(",").length) {
      context.addIssue({ code: "custom", message: "Manifest must contain unique exact settings-only targets and explicit columns." });
    }
    ids.add(change.settingId); names.add(change.name);
  }
});
export type ExternalManifest = z.infer<typeof externalManifestSchema>;
export const handoffApprovalInputSchema = z.object({
  target: deliveryTargetSchema, planHash: digest, artifactDigest: digest,
  confirmed: z.literal(true), reviewer: z.string().trim().min(1).max(100),
  note: z.string().trim().min(12).max(2000), expiresAt: z.string().datetime(),
  productionConfirmation: z.string().optional(),
}).strict();
export type HandoffApprovalInput = z.infer<typeof handoffApprovalInputSchema>;
export const handoffApprovalSchema = z.object({
  schemaVersion: z.literal(1), id: z.string().uuid(), target: deliveryTargetSchema,
  planHash: digest, artifactDigest: digest, reviewer: z.string(), note: z.string(),
  approvedAt: z.string().datetime(), expiresAt: z.string().datetime(),
  productionConfirmed: z.boolean(), revokedAt: z.string().datetime().optional(),
}).strict();
export type HandoffApproval = z.infer<typeof handoffApprovalSchema>;
export const handoffStateSchema = z.object({
  manifest: externalManifestSchema, approval: handoffApprovalSchema.optional(),
  preparedAt: z.string().datetime().optional(),
}).strict();
export type HandoffState = z.infer<typeof handoffStateSchema>;
export const externalDeclarationInputSchema = z.object({
  declarationId: z.string().uuid(), artifactDigest: digest, planHash: digest,
  declaredStatus: z.enum(["APPLIED", "PARTIAL", "NOT_APPLIED", "UNKNOWN"]),
  note: z.string().trim().min(12).max(2000), confirmed: z.literal(true),
}).strict();
export type ExternalDeclarationInput = z.infer<typeof externalDeclarationInputSchema>;
export const externalOutcomeSchema = z.object({
  schemaVersion: z.literal(1),
  state: z.enum(["CORROBORATED", "PARTIAL", "CONFLICT", "NOT_APPLIED", "UNKNOWN"]),
  checkedAt: z.string().datetime(),
  settings: z.array(z.object({
    settingId: z.string(), state: z.enum(["MATCHED", "UNCHANGED", "CONFLICT", "UNKNOWN"]),
  }).strict()),
}).strict();
export type ExternalOutcome = z.infer<typeof externalOutcomeSchema>;
export const externalRecordSchema = z.object({
  planHash: digest, confirmedAt: z.string(), note: z.string().trim().min(12).max(2000),
  declaration: externalDeclarationInputSchema.optional(),
  outcome: externalOutcomeSchema.optional(),
}).strict();
export type ExternalRecord = z.infer<typeof externalRecordSchema>;
export const monitorSchema = z.number().int().min(0).max(1440)
  .refine(value => value === 0 || value >= 15, "Read-only watch intervals must be at least 15 minutes.");

const httpsOrigin = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    ["", "/"].includes(url.pathname) && !url.port;
}, "Use an HTTPS origin without credentials, a path, a port, or a query.").transform(value => new URL(value).origin);

export const targetInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  environment: z.enum(ENVIRONMENTS),
  orgUrl: httpsOrigin.refine(value => {
    const host = new URL(value).hostname;
    return /\.(dynamics\.com|dynamics\.cn|microsoftdynamics\.us|microsoftdynamics\.cn)$/.test(host);
  }, "Use your Dataverse organization URL, not the Power Pages site URL."),
  siteUrl: httpsOrigin.refine(value => {
    const host = new URL(value).hostname;
    return host.includes(".") && !/^[\d.]+$/.test(host) && !host.includes(":") &&
      !/\.(localhost|local|internal)$/.test(host);
  }, "Use a public Power Pages HTTPS hostname."),
  siteId: z.guid(),
  dataModel: z.enum(["auto", "standard", "enhanced"]).default("auto"),
  sourceMode: z.enum(["download", "local"]).default("download"),
  sourcePath: z.string().trim().max(1024).optional(),
  sourceImportId: z.string().uuid().optional(),
  credential: z.enum(["azure-cli", "default"]).default("azure-cli"),
  tenantId: z.string().uuid().optional(),
  siteVersion: z.string().regex(/^\d+\.\d+\.\d+\.\d+$/).optional(),
  siteVersionEvidence: z.string().trim().min(1).max(1024).optional(),
  monitorMinutes: monitorSchema.default(0),
}).strict().superRefine((target, context) => {
  if (target.sourceMode === "local" && !target.sourcePath && !target.sourceImportId) {
    context.addIssue({ code: "custom", path: ["sourcePath"], message: "Select a dedicated site source directory." });
  }
  if (target.sourceImportId && target.sourceMode !== "local") {
    context.addIssue({ code: "custom", path: ["sourceImportId"], message: "Uploaded source requires local source mode." });
  }
  if (target.siteVersion && !target.siteVersionEvidence) {
    context.addIssue({ code: "custom", path: ["siteVersionEvidence"], message: "Identify the evidence for the supplied site version." });
  }
});
export type TargetInput = z.infer<typeof targetInputSchema>;
export type Target = Omit<TargetInput, "sourceImportId"> & { id: string; createdAt: string };
export const targetUpdateInputSchema = z.object({
  name: targetInputSchema.shape.name,
  environment: targetInputSchema.shape.environment,
  orgUrl: targetInputSchema.shape.orgUrl,
  siteUrl: targetInputSchema.shape.siteUrl,
  siteId: targetInputSchema.shape.siteId,
  dataModel: targetInputSchema.shape.dataModel,
  sourceMode: targetInputSchema.shape.sourceMode,
  credential: targetInputSchema.shape.credential,
  tenantId: targetInputSchema.shape.tenantId.nullable(),
  siteVersion: targetInputSchema.shape.siteVersion.nullable(),
  siteVersionEvidence: targetInputSchema.shape.siteVersionEvidence.nullable(),
  sourceImportId: targetInputSchema.shape.sourceImportId,
}).strict();
export type TargetUpdateInput = z.infer<typeof targetUpdateInputSchema>;
export const sitesSchema = z.object({
  sites: z.array(z.object({
    id: z.guid(), name: z.string(), dataModel: z.enum(["standard", "enhanced"]), siteUrl: z.string().url().optional(),
  })),
});
export type Phase = "collect" | "scan" | "plan" | "approve" | "apply" | "verify";
export type MissionStatus = "QUEUED" | "COLLECTING" | "SCANNING" | "PLANNING" | "BLOCKED" |
  "READY" | "APPLYING" | "VERIFYING" | "VERIFIED" | "CONFIG_VERIFIED" | "FAILED" | "CANCELLED";

export interface MissionEvent {
  at: string;
  phase: Phase;
  level: "info" | "warning" | "error";
  message: string;
}
export interface ModelInfo {
  prefix: "adx" | "mspp";
  settingsSet: string;
  settingsId: string;
  nameAttribute: string;
  valueAttribute: string;
}
export interface ColumnEvidence {
  table: string;
  column: string;
  file: string;
  line: number;
  kind: string;
  callId: string;
}
export interface Change {
  settingId: string;
  name: string;
  table: string;
  before: string;
  after: string;
  etag?: string;
  evidence: ColumnEvidence[];
}
export interface Exception {
  id: string;
  code: string;
  message: string;
  callId?: string;
  table?: string;
}
export interface Plan {
  hash: string;
  generatedAt: string;
  sourceHash: string;
  securityHash: string;
  snapshotHash?: string;
  changes: Change[];
  exceptions: Exception[];
  currentGates: Gate[];
  proposedGates: Gate[];
  columnEvidence: ColumnEvidence[];
}
const reviewBase = z.object({
  callId: z.string().min(1),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  note: z.string().trim().min(12).max(2000),
  confirmed: z.literal(true),
});
export const resolutionSchema = z.union([reviewBase.extend({
  kind: z.literal("resolve").default("resolve"),
  method: z.enum(["GET", "POST", "PATCH", "DELETE"]),
  url: z.string().min(1).max(4096),
  entitySet: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  columns: z.record(z.string(), z.array(z.string().regex(/^[_a-zA-Z][_a-zA-Z0-9]*$/))).refine(value => Object.keys(value).length > 0),
}).strict().refine(value => value.method === "DELETE" || Object.values(value.columns).some(columns => columns.length > 0),
"A reviewed read/create/update call needs at least one actual column."), reviewBase.extend({
  kind: z.literal("out-of-scope"),
  url: z.string().min(1).max(4096),
}).strict()]);
export type Resolution = z.infer<typeof resolutionSchema>;
export type ResolutionInput = z.input<typeof resolutionSchema>;

export const journeySchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(100),
  profileId: z.string().uuid(),
  isolatedNonproductionData: z.boolean().default(false),
  steps: z.array(z.discriminatedUnion("action", [
    z.object({ action: z.literal("goto"), path: z.string().startsWith("/").max(2048) }).strict(),
    z.object({ action: z.literal("visible"), selector: z.string().min(1).max(500) }).strict(),
    z.object({ action: z.literal("text"), selector: z.string().min(1).max(500), text: z.string().min(1).max(1000) }).strict(),
    z.object({ action: z.literal("click"), selector: z.string().min(1).max(500) }).strict(),
    z.object({ action: z.literal("fill"), selector: z.string().min(1).max(500), value: z.string().max(1000) }).strict(),
  ])).min(1).max(30),
}).strict().superRefine((journey, context) => {
  if (!journey.steps.some(step => step.action === "text" ||
      (step.action === "visible" && !["body", "html", ":root", "*"].includes(step.selector.trim().toLowerCase())))) {
    context.addIssue({ code: "custom", path: ["steps"], message: "Add a feature-specific visible assertion or nonempty expected text; page existence alone is not application verification." });
  }
});
export type JourneyInput = z.infer<typeof journeySchema>;
export type Journey = Omit<JourneyInput, "id"> & { id: string; targetId: string };
export interface RoleProfile {
  id: string;
  targetId: string;
  name: string;
  roleIds: string[];
  anonymous: boolean;
  status: "CAPTURING" | "READY" | "ANONYMOUS" | "CANCELLED";
  capturedAt?: string;
}
export interface RuntimeCheck {
  name: string;
  profile: string;
  status: "PASS" | "FAIL" | "UNVERIFIED" | "SKIPPED";
  message: string;
  httpStatus?: number;
}
export interface Verification {
  checkedAt: string;
  scope: "synthetic" | "read-only" | "configured-journeys";
  readBackPassed: boolean;
  securityUnchanged: boolean;
  gates: Gate[];
  runtime: RuntimeCheck[];
  complete: boolean;
  dimensions?: VerificationDimensions;
  binding?: { schemaVersion: 1; snapshotHash: string; sourceHash: string; planHash: string };
  invalidatedAt?: string;
  invalidationReasons?: string[];
}
export const localWorkflowSchema = z.object({
  reviews: z.array(z.object({
    settingId: z.string(), planHash: digest, columns: z.array(z.string()), reviewedAt: z.string(),
  }).strict()),
  files: z.array(z.object({
    path: z.string(), beforeHash: digest, afterHash: digest, settingId: z.string(),
    name: z.string(), value: z.string(), cleanBefore: z.boolean(),
  }).strict()),
  state: z.enum(["REVIEWING", "APPLYING", "APPLIED", "PARTIAL", "NO_CHANGES"]),
  sourceHashAfter: digest.optional(),
  verifiedAt: z.string().optional(), completedAt: z.string().optional(),
  commit: z.string().optional(), pushedAt: z.string().optional(),
}).strict();
export type LocalWorkflow = z.infer<typeof localWorkflowSchema>;
export const sourceManifestEntrySchema = sourceManifestSchema.element;
export type CockpitScan = Scan;
const dimensionSchema = z.object({
  status: z.enum(["PASS", "FAIL", "UNKNOWN", "UNVERIFIED", "UNSUPPORTED", "NOT_APPLICABLE"]),
  detail: z.string(),
}).strict();
export const verificationDimensionsSchema = z.object({
  schemaVersion: z.literal(1), configuration: dimensionSchema, provenance: dimensionSchema,
  columnSecurity: dimensionSchema, runtime: dimensionSchema, signOff: dimensionSchema,
}).strict();
export type VerificationDimensions = z.infer<typeof verificationDimensionsSchema>;
export interface Mission {
  id: string;
  mode: "live" | "synthetic";
  target: Target;
  status: MissionStatus;
  phase: Phase;
  createdAt: string;
  updatedAt: string;
  events: MissionEvent[];
  inventory?: Inventory;
  model?: ModelInfo;
  scan?: CockpitScan;
  plan?: Plan;
  resolutions: Resolution[];
  applied: { settingId: string; name: string; value: string; at: string }[];
  external?: ExternalRecord;
  handoff?: HandoffState;
  exportEvidence?: {
    schemaVersion: 1; redacted: true; freshness: "RECORDED_ONLY"; integrityScope: string; missingDimensions: string[];
  };
  verification?: Verification;
  local?: LocalWorkflow;
  warnings: string[];
  error?: string;
  sourceDirectory?: string;
  gitCommit: string | null;
}
export interface Capability {
  name: string;
  available: boolean;
  detail: string;
}
export interface CockpitState {
  targets: Target[];
  missions: MissionSummary[];
  profiles: RoleProfile[];
  journeys: Journey[];
  capabilities: Capability[];
}
export interface MissionSummary {
  id: string;
  mode: Mission["mode"];
  target: Target;
  status: MissionStatus;
  phase: Phase;
  createdAt: string;
  updatedAt: string;
  changes: number;
  exceptions: number;
  calls: number;
  resolved: number;
  wildcards: number;
}
export function summarize(mission: Mission): MissionSummary {
  return {
    id: mission.id, mode: mission.mode, target: mission.target, status: mission.status, phase: mission.phase,
    createdAt: mission.createdAt, updatedAt: mission.updatedAt, changes: mission.plan?.changes.length ?? 0,
    exceptions: mission.plan?.exceptions.length ?? 0, calls: mission.scan?.calls.length ?? 0,
    resolved: mission.scan?.calls.filter(call => (call.status === "RESOLVED" && call.reasons.length === 0) ||
      mission.resolutions.some(resolution => resolution.callId === call.id)).length ?? 0,
    wildcards: mission.plan?.currentGates.flatMap(gate => gate.failures).filter(finding => finding.code === "WILDCARD").length ??
      mission.inventory?.settings.filter(setting => /\/fields$/i.test(setting.name) && setting.value.includes("*")).length ?? 0,
  };
}
export function missionReachedReview(mission: Pick<MissionSummary, "status" | "phase">): boolean {
  return ["BLOCKED", "READY", "APPLYING", "VERIFYING", "VERIFIED", "CONFIG_VERIFIED"].includes(mission.status) ||
    ["approve", "apply", "verify"].includes(mission.phase);
}
export function missionIsActive(mission: Pick<MissionSummary, "status">): boolean {
  return ["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"].includes(mission.status);
}
export function redact(message: string): string {
  return message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/(["']?(?:access_?token|refresh_?token|client_?secret|password|device_code|user_code|__RequestVerificationToken)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1[redacted]")
    .slice(0, 6000);
}

const jsonSchema: z.ZodType<Json> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().finite(), z.string(), z.array(jsonSchema), z.record(z.string(), jsonSchema),
]));
export const targetSchema: z.ZodType<Target> = z.object({
  id: z.string().uuid(), createdAt: z.string(), name: z.string(), environment: z.enum(ENVIRONMENTS),
  orgUrl: z.string().url(), siteUrl: z.string().url(), siteId: z.string(),
  dataModel: z.enum(["auto", "standard", "enhanced"]), sourceMode: z.enum(["download", "local"]),
  sourcePath: z.string().optional(), credential: z.enum(["azure-cli", "default"]), tenantId: z.string().optional(),
  siteVersion: z.string().optional(), siteVersionEvidence: z.string().optional(),
  monitorMinutes: z.number().default(0),
}).strict();
const findingSchema = z.object({
  code: z.string(), message: z.string(), environment: z.enum(ENVIRONMENTS).optional(),
  callSite: z.string().optional(), table: z.string().optional(),
}).transform(row => ({
  code: row.code, message: row.message,
  ...(row.environment !== undefined ? { environment: row.environment } : {}),
  ...(row.callSite !== undefined ? { callSite: row.callSite } : {}),
  ...(row.table !== undefined ? { table: row.table } : {}),
}));
const gateSchema: z.ZodType<Gate> = z.object({
  id: z.enum(["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"]),
  passed: z.boolean(), failures: z.array(findingSchema),
});
const tableSchema: z.ZodType<Table> = z.object({
  logicalName: z.string(), entitySetName: z.string(), primaryId: z.string(),
  customActivity: z.literal(true).optional(),
  attributes: z.array(z.string()), lookupAttributes: z.array(z.string()),
  navigation: z.record(z.string(), z.object({ table: z.string(), attribute: z.string().optional() })
    .transform(row => ({ table: row.table, ...(row.attribute !== undefined ? { attribute: row.attribute } : {}) }))),
  view: z.object({ id: z.string(), name: z.string(), public: z.boolean(), active: z.boolean(), columns: z.array(z.string()) }).optional(),
}).transform(({ view, customActivity, ...row }) => ({
  ...row, ...(view !== undefined ? { view } : {}), ...(customActivity ? { customActivity } : {}),
}));
export const inventorySchema: z.ZodType<Inventory> = z.object({
  environment: z.enum(ENVIRONMENTS), orgUrl: z.string(), siteUrl: z.string(), siteId: z.string(),
  dataModel: z.enum(["standard", "enhanced"]), collectedAt: z.string(), siteVersion: z.string(), siteVersionEvidence: z.string(),
  settings: z.array(z.object({ id: z.string(), name: z.string(), value: z.string(), etag: z.string().optional() })
    .transform(({ etag, ...row }) => ({ ...row, ...(etag !== undefined ? { etag } : {}) }))),
  tables: z.array(tableSchema),
  roles: z.array(z.object({ id: z.string(), name: z.string(), attributes: z.record(z.string(), jsonSchema) })),
  permissions: z.array(z.object({
    id: z.string(), name: z.string(), table: z.string(), roleIds: z.array(z.string()), attributes: z.record(z.string(), jsonSchema),
  })),
  coverage: z.object({
    siteSettings: z.object({
      status: z.enum(["complete", "incomplete", "unknown"]), recordsRead: z.number().int().nonnegative(),
      relevantRecords: z.number().int().nonnegative(), paginationComplete: z.boolean(),
    }).strict(),
    tableMetadata: z.object({
      status: z.enum(["complete", "incomplete", "unknown"]), recordsRead: z.number().int().nonnegative(),
      expectedRecords: z.number().int().nonnegative(), paginationComplete: z.boolean(),
    }).strict(),
    accessMetadata: z.object({
      status: z.enum(["complete", "incomplete", "unknown"]), recordsRead: z.number().int().nonnegative(),
      paginationComplete: z.boolean(),
    }).strict(),
  }).strict().optional(),
  configurationIssues: z.array(z.string()).optional(),
  errors: z.array(z.string()),
  columnSecurity: columnSecuritySchema.optional(),
}).transform(({ columnSecurity, coverage, configurationIssues, ...row }) => ({
  ...row, ...(columnSecurity !== undefined ? { columnSecurity } : {}),
  ...(coverage !== undefined ? { coverage } : {}),
  ...(configurationIssues !== undefined ? { configurationIssues } : {}),
}));
const callSchema: z.ZodType<CallSite> = z.object({
  id: z.string(), file: z.string(), line: z.number().int().positive(), sourceHash: z.string(),
  status: z.enum(["RESOLVED", "UNRESOLVED"]), method: z.enum(["GET", "POST", "PATCH", "DELETE"]).optional(),
  entitySet: z.string().optional(), url: z.string().optional(), columns: z.record(z.string(), z.array(z.string())),
  uses: z.array(z.object({ kind: z.enum(["select", "filter", "orderby", "expand", "payload", "response"]), table: z.string(), column: z.string() })),
  responsePaths: z.array(z.string()), reasons: z.array(z.string()),
  apiEvidence: z.enum(["explicit", "ambiguous"]).optional(),
}).transform(({ method, entitySet, url, apiEvidence, ...row }) => ({
  ...row, ...(method !== undefined ? { method } : {}), ...(entitySet !== undefined ? { entitySet } : {}),
  ...(url !== undefined ? { url } : {}), ...(apiEvidence !== undefined ? { apiEvidence } : {}),
}));
export const scanSchema: z.ZodType<CockpitScan> = z.object({
  sourceRoot: z.string(), sourceHash: z.string(), files: z.array(z.object({ path: z.string(), sha256: z.string() })),
  calls: z.array(callSchema), errors: z.array(z.string()),
  provenance: sourceProvenanceSchema.optional(),
  manifest: sourceManifestSchema.optional(),
}).transform(({ provenance, manifest, ...row }) => ({
  ...row, ...(provenance !== undefined ? { provenance } : {}), ...(manifest !== undefined ? { manifest } : {}),
}));
const evidenceSchema = z.object({
  table: z.string(), column: z.string(), file: z.string(), line: z.number(), kind: z.string(), callId: z.string(),
});
const changeSchema: z.ZodType<Change> = z.object({
  settingId: z.string(), name: z.string(), table: z.string(), before: z.string(), after: z.string(),
  etag: z.string().optional(), evidence: z.array(evidenceSchema),
}).transform(({ etag, ...row }) => ({ ...row, ...(etag !== undefined ? { etag } : {}) }));
const exceptionSchema: z.ZodType<Exception> = z.object({
  id: z.string(), code: z.string(), message: z.string(), callId: z.string().optional(), table: z.string().optional(),
}).transform(({ callId, table, ...row }) => ({
  ...row, ...(callId !== undefined ? { callId } : {}), ...(table !== undefined ? { table } : {}),
}));
const planSchema: z.ZodType<Plan> = z.object({
  hash: z.string(), generatedAt: z.string(), sourceHash: z.string(), securityHash: z.string(), snapshotHash: z.string().optional(),
  changes: z.array(changeSchema), exceptions: z.array(exceptionSchema), currentGates: z.array(gateSchema),
  proposedGates: z.array(gateSchema), columnEvidence: z.array(evidenceSchema),
}).transform(({ snapshotHash, ...row }) => ({ ...row, ...(snapshotHash !== undefined ? { snapshotHash } : {}) }));
const runtimeCheckSchema: z.ZodType<RuntimeCheck> = z.object({
  name: z.string(), profile: z.string(), status: z.enum(["PASS", "FAIL", "UNVERIFIED", "SKIPPED"]), message: z.string(), httpStatus: z.number().optional(),
}).transform(({ httpStatus, ...row }) => ({ ...row, ...(httpStatus !== undefined ? { httpStatus } : {}) }));
const verificationSchema: z.ZodType<Verification> = z.object({
  checkedAt: z.string(), scope: z.enum(["synthetic", "read-only", "configured-journeys"]), readBackPassed: z.boolean(), securityUnchanged: z.boolean(),
  gates: z.array(gateSchema), runtime: z.array(runtimeCheckSchema), complete: z.boolean(),
  dimensions: verificationDimensionsSchema.optional(),
  binding: z.object({ schemaVersion: z.literal(1), snapshotHash: digest, sourceHash: digest, planHash: digest }).strict().optional(),
  invalidatedAt: z.string().datetime().optional(), invalidationReasons: z.array(z.string()).optional(),
}).transform(({ dimensions, binding, invalidatedAt, invalidationReasons, ...row }) => ({
  ...row, ...(dimensions !== undefined ? { dimensions } : {}), ...(binding !== undefined ? { binding } : {}),
  ...(invalidatedAt !== undefined ? { invalidatedAt } : {}), ...(invalidationReasons !== undefined ? { invalidationReasons } : {}),
}));
export const profileSchema: z.ZodType<RoleProfile> = z.object({
  id: z.string().uuid(), targetId: z.string().uuid(), name: z.string(), roleIds: z.array(z.string()),
  anonymous: z.boolean(), status: z.enum(["CAPTURING", "READY", "ANONYMOUS", "CANCELLED"]), capturedAt: z.string().optional(),
}).transform(({ capturedAt, ...row }) => ({ ...row, ...(capturedAt !== undefined ? { capturedAt } : {}) }));
export const missionSchema: z.ZodType<Mission> = z.object({
  id: z.string().uuid(), mode: z.enum(["live", "synthetic"]), target: targetSchema,
  status: z.enum(["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "BLOCKED", "READY", "APPLYING", "VERIFYING", "VERIFIED", "CONFIG_VERIFIED", "FAILED", "CANCELLED"]),
  phase: z.enum(["collect", "scan", "plan", "approve", "apply", "verify"]), createdAt: z.string(), updatedAt: z.string(),
  events: z.array(z.object({ at: z.string(), phase: z.enum(["collect", "scan", "plan", "approve", "apply", "verify"]),
    level: z.enum(["info", "warning", "error"]), message: z.string() })),
  inventory: inventorySchema.optional(), model: z.object({
    prefix: z.enum(["adx", "mspp"]), settingsSet: z.string(), settingsId: z.string(), nameAttribute: z.string(), valueAttribute: z.string(),
  }).optional(), scan: scanSchema.optional(), plan: planSchema.optional(), resolutions: z.array(resolutionSchema),
  applied: z.array(z.object({ settingId: z.string(), name: z.string(), value: z.string(), at: z.string() })),
  external: externalRecordSchema.optional(),
  handoff: handoffStateSchema.optional(),
  exportEvidence: z.object({
    schemaVersion: z.literal(1), redacted: z.literal(true), freshness: z.literal("RECORDED_ONLY"),
    integrityScope: z.string(), missingDimensions: z.array(z.string()),
  }).strict().optional(),
  verification: verificationSchema.optional(), warnings: z.array(z.string()), error: z.string().optional(),
  local: localWorkflowSchema.optional(),
  sourceDirectory: z.string().optional(), gitCommit: z.string().nullable(),
}).transform(value => {
  const { inventory, model, scan, plan, verification, local, external, handoff, exportEvidence, error, sourceDirectory, ...required } = value;
  const legacyLiveComplete = value.mode === "live" && (value.status === "VERIFIED" || verification?.complete === true);
  const liveVerification = value.mode === "live" && verification;
  const scopedVerification = liveVerification ? {
    ...verification, complete: false,
    dimensions: scopedDimensions(value, verification),
    runtime: [...normalizeReleaseSecurityWarnings(verification.runtime), ...(legacyLiveComplete ? [{
      name: "Historical live verification", profile: "All profiles", status: "UNVERIFIED" as const,
      message: "Earlier live results did not establish deployed-source identity or complete column security coverage.",
    }] : [])],
  } : verification;
  return {
    ...required, ...(legacyLiveComplete && required.status === "VERIFIED" ? { status: "CONFIG_VERIFIED" as const } : {}),
    ...(inventory !== undefined ? { inventory } : {}), ...(model !== undefined ? { model } : {}),
    ...(scan !== undefined ? { scan } : {}), ...(plan !== undefined ? { plan } : {}),
    ...(external !== undefined ? { external } : {}),
    ...(handoff !== undefined ? { handoff } : {}),
    ...(exportEvidence !== undefined ? { exportEvidence } : {}),
    ...(scopedVerification !== undefined ? { verification: scopedVerification } : {}), ...(error !== undefined ? { error } : {}),
    ...(local !== undefined ? { local } : {}),
    ...(sourceDirectory !== undefined ? { sourceDirectory } : {}),
  };
});
export const journeyDtoSchema: z.ZodType<Journey> = journeySchema.safeExtend({ id: z.string().uuid(), targetId: z.string().uuid() });
export const stateSchema: z.ZodType<CockpitState> = z.object({
  targets: z.array(targetSchema), missions: z.array(z.object({
    id: z.string().uuid(), mode: z.enum(["live", "synthetic"]), target: targetSchema,
    status: z.enum(["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "BLOCKED", "READY", "APPLYING", "VERIFYING", "VERIFIED", "CONFIG_VERIFIED", "FAILED", "CANCELLED"]),
    phase: z.enum(["collect", "scan", "plan", "approve", "apply", "verify"]), createdAt: z.string(), updatedAt: z.string(),
    changes: z.number(), exceptions: z.number(), calls: z.number(), resolved: z.number(), wildcards: z.number(),
  })), profiles: z.array(profileSchema),
  journeys: z.array(journeyDtoSchema), capabilities: z.array(z.object({ name: z.string(), available: z.boolean(), detail: z.string() })),
});
