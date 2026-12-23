import { z } from "zod";
import { ENVIRONMENTS } from "../core/types.ts";

// Shared contract for site-scope reconciliation records. Everything here is operator-supplied evidence;
// nothing in this module authenticates the administrator or proves that an administrative list is complete.

export const SCOPE_CONTRACT_VERSION = 1 as const;
const contractVersion = z.literal(SCOPE_CONTRACT_VERSION);
const uuid = z.string().uuid();
const dataModel = z.enum(["standard", "enhanced"]);

export const siteKeySchema = z.object({ id: z.string().trim().min(1).max(256), dataModel }).strict();
export type SiteKey = z.infer<typeof siteKeySchema>;

// Three site sets are compared: A = administrative list, D = fresh discovery snapshot, R = registered targets.
//   missing-from-registration     site in A or D, not in R (it has no collection)
//   missing-from-discovery        site in A, not in D (only when a discovery snapshot is bound)
//   extra-to-administrative-list  site in D or R, not in A
export const DIFFERENCE_KINDS = [
  "missing-from-registration", "missing-from-discovery", "extra-to-administrative-list", "duplicate-identity",
  "hostname-difference", "excluded-outcome",
] as const;
export type DifferenceKind = typeof DIFFERENCE_KINDS[number];

// A disposition is the recorded human decision for one difference. "register-and-collect" is a pending
// action and never resolves a difference; every other kind does once it has a reason and an author.
export const DISPOSITION_KINDS = [
  "register-and-collect", "inaccessible", "excluded", "duplicate", "extra-confirmed", "hostname-accepted",
] as const;
export type DispositionKind = typeof DISPOSITION_KINDS[number];

export const ALLOWED_DISPOSITIONS: Record<DifferenceKind, readonly DispositionKind[]> = {
  "missing-from-registration": ["register-and-collect", "inaccessible", "excluded"],
  "missing-from-discovery": ["inaccessible", "excluded"],
  "extra-to-administrative-list": ["extra-confirmed", "excluded"],
  "duplicate-identity": ["duplicate"],
  "hostname-difference": ["hostname-accepted"],
  "excluded-outcome": ["excluded"],
};

export const siteDispositionSchema = z.object({
  site: siteKeySchema,
  difference: z.enum(DIFFERENCE_KINDS),
  kind: z.enum(DISPOSITION_KINDS),
  reason: z.string().trim().min(10).max(1000),
  duplicateOf: siteKeySchema.optional(),
  recordedBy: z.string().trim().min(1).max(256),
  recordedAt: z.string().datetime(),
}).strict().superRefine((value, context) => {
  if (!ALLOWED_DISPOSITIONS[value.difference].includes(value.kind)) {
    context.addIssue({ code: "custom", path: ["kind"], message: `${value.kind} is not valid for ${value.difference}.` });
  }
  if ((value.kind === "duplicate") !== (value.duplicateOf !== undefined)) {
    context.addIssue({ code: "custom", path: ["duplicateOf"], message: "duplicateOf is required for, and only for, the duplicate disposition." });
  }
});
export type SiteDisposition = z.infer<typeof siteDispositionSchema>;

// Append-only. `sequence` is assigned by the store inside its serialized write (1, 2, 3, ...) and, not the caller's
// timestamp, decides which record supersedes an earlier one for the same administrative inventory, site and difference.
export const dispositionRecordSchema = z.object({
  contractVersion,
  id: uuid,
  sequence: z.number().int().min(1),
  administrativeInventoryId: uuid,
  // The discovery snapshot the decision was made against; absent for a review with no snapshot bound. A decision is
  // effective only for a review bound to the same snapshot (see scope-readiness forSnapshot).
  discoverySnapshotId: uuid.optional(),
  disposition: siteDispositionSchema,
}).strict();
export type DispositionRecord = z.infer<typeof dispositionRecordSchema>;

export const DISCOVERY_SOURCE = "portalscope-read-only-discovery" as const;

const discoveryModelSchema = z.object({
  dataModel, status: z.enum(["read", "metadata-unavailable", "failed"]), recordsRead: z.number().int().min(0),
  paginationComplete: z.boolean(),
}).strict();

// A persisted result of the read-only site discovery. It is a second, separately acquired list; PortalScope
// does not authenticate it. "complete" requires BOTH website models to have been fully read: a model whose
// metadata is unavailable makes the snapshot "incomplete" (the assessment builder may still accept that model's
// absence when the administrative list contains no site of that model).
export const discoverySnapshotSchema = z.object({
  contractVersion,
  id: uuid,
  capturedAt: z.string().datetime(),
  orgUrl: z.string().url(),
  environment: z.enum(ENVIRONMENTS),
  source: z.literal(DISCOVERY_SOURCE),
  status: z.enum(["complete", "incomplete", "unknown"]),
  modelsQueried: z.array(discoveryModelSchema).max(2),
  reasons: z.array(z.string()),
  sites: z.array(z.object({
    id: z.string().trim().min(1).max(256), name: z.string().max(256), dataModel, siteUrl: z.string().optional(),
  }).strict()).max(10000),
}).strict().superRefine((value, context) => {
  const models = new Set(value.modelsQueried.map(row => row.dataModel));
  if (models.size !== value.modelsQueried.length) {
    context.addIssue({ code: "custom", path: ["modelsQueried"], message: "Each data model may be reported once." });
  }
  const read = (model: "standard" | "enhanced") => value.modelsQueried.find(row => row.dataModel === model);
  const fullyRead = (["standard", "enhanced"] as const).every(model => {
    const row = read(model);
    return row?.status === "read" && row.paginationComplete;
  });
  if (value.status === "complete" && !fullyRead) {
    context.addIssue({ code: "custom", path: ["status"], message: "A complete snapshot requires both data models to be fully read." });
  }
  for (const model of ["standard", "enhanced"] as const) {
    const count = value.sites.filter(site => site.dataModel === model).length;
    const row = read(model);
    if (row?.status === "read" && count !== row.recordsRead) {
      context.addIssue({ code: "custom", path: ["modelsQueried"], message: `${model} recordsRead does not match the listed sites.` });
    }
    if (row?.status !== "read" && count > 0) {
      context.addIssue({ code: "custom", path: ["sites"], message: `${model} sites are listed although that model was not read.` });
    }
  }
  if (value.status !== "complete" && value.reasons.length === 0) {
    context.addIssue({ code: "custom", path: ["reasons"], message: "An incomplete or unknown snapshot must state why." });
  }
});
export type DiscoverySnapshot = z.infer<typeof discoverySnapshotSchema>;

export const SIGN_OFF_STATEMENT =
  "I confirm that the administrative site list is the complete set of Power Pages sites for this organization and environment, and that every difference between the administrative list, the discovery snapshot and PortalScope's registered scope has a recorded disposition." as const;

// Immutable. `scopeDigest` is the SHA-256 of a ScopeDigestPayload, so any later change to the lists, the registered
// targets or the effective dispositions makes the sign-off stale. The approver identity is self-declared; PortalScope
// does not authenticate it, and the file store has no tamper evidence beyond this digest binding.
export const scopeSignOffSchema = z.object({
  contractVersion,
  id: uuid,
  administrativeInventoryId: uuid,
  discoverySnapshotId: uuid.optional(),
  reviewedAssessmentId: uuid.optional(),
  approverName: z.string().trim().min(1).max(256),
  approverRole: z.string().trim().min(1).max(256),
  statement: z.literal(SIGN_OFF_STATEMENT),
  signedAt: z.string().datetime(),
  scopeDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type ScopeSignOff = z.infer<typeof scopeSignOffSchema>;

export const siteKeyOf = (site: SiteKey): string => JSON.stringify([site.dataModel, site.id.trim().toLowerCase()]);

// Orders RFC 3339 timestamps by instant; string comparison ranks "...:00Z" after "...:00.001Z".
export const compareInstants = (a: string, b: string): number => Date.parse(a) - Date.parse(b);

export interface ScopeDifference { site: SiteKey; difference: DifferenceKind }

export type ScopeSignOffReadiness =
  | { ready: true; differences: ScopeDifference[] }
  | { ready: false; reasons: string[]; unresolved: ScopeDifference[]; differences: ScopeDifference[] };
