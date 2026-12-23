import { z } from "zod";
import {
  discoverySnapshotSchema, dispositionRecordSchema, scopeSignOffSchema, siteKeySchema,
  DIFFERENCE_KINDS, DISPOSITION_KINDS, SIGN_OFF_STATEMENT,
} from "../scope-contract.ts";
import { targetInputSchema } from "../types.ts";

// Client-side parsers for the local cockpit scope-reconciliation routes. Response shapes mirror cockpit/server.ts.
export const administrativeSiteSchema = z.object({
  id: targetInputSchema.shape.siteId,
  name: z.string().trim().min(1).max(256),
  dataModel: z.enum(["standard", "enhanced"]),
  siteUrl: targetInputSchema.shape.siteUrl.optional(),
}).strict();
export const administrativeManifestSchema = z.object({
  contractVersion: z.literal(1),
  orgUrl: targetInputSchema.shape.orgUrl,
  environment: z.enum(["dev", "test", "uat", "preprod", "prod"]),
  source: z.enum(["power-platform-admin-center", "pac", "other-administrative-source"]),
  capturedAt: z.string().datetime(),
  evidenceReference: z.string().trim().min(1).max(2048),
  sites: z.array(administrativeSiteSchema).max(10000),
}).strict();
export const administrativeRecordSchema = z.object({
  id: z.string().uuid(), receivedAt: z.string().datetime(), independentVerification: z.literal("UNVERIFIED"),
  manifest: administrativeManifestSchema,
}).strict();
export const administrativeRecordsSchema = z.object({
  records: z.array(administrativeRecordSchema), notice: z.string(),
}).strict();
export type AdministrativeRecord = z.infer<typeof administrativeRecordSchema>;

const reconciliationSiteSchema = z.object({
  id: z.string(), name: z.string(), dataModel: z.enum(["standard", "enhanced"]), siteUrl: z.string().optional(),
}).passthrough();
export const administrativeAssessmentSchema = z.object({
  id: z.string().uuid(), historicalSnapshot: z.boolean(), notice: z.string(), unresolvedTargets: z.array(z.string()),
  laterCollections: z.array(z.string()).optional(),
  scopeSignOff: z.object({
    state: z.enum(["none", "signed", "stale"]), signOffId: z.string().optional(), approverName: z.string().optional(),
    approverRole: z.string().optional(), signedAt: z.string().optional(),
  }).passthrough().optional(),
  assessment: z.object({
    status: z.enum(["complete", "incomplete", "unknown"]),
    wildcardStatus: z.enum(["present", "absent", "unknown", "no-sites"]),
    authoritative: z.literal(false), assurance: z.literal("supplied-evidence-only"),
    reasons: z.array(z.string()),
    counts: z.object({
      administrativeListed: z.number(), administrativeUnique: z.number(), discoveredListed: z.number(),
      discoveredUnique: z.number(), denominator: z.number(), collected: z.number(), complete: z.number(),
      failed: z.number(), unassessed: z.number(), excluded: z.number(), missing: z.number(), extra: z.number(),
      unregistered: z.number().optional(),
      duplicateAdministrativeIdentities: z.number(), duplicateDiscoveredIdentities: z.number(),
      duplicateRegisteredIdentities: z.number(),
    }).passthrough(),
    reconciliation: z.object({
      status: z.enum(["matched", "mismatch", "unknown"]),
      missing: z.array(reconciliationSiteSchema), extra: z.array(reconciliationSiteSchema),
      unregistered: z.array(reconciliationSiteSchema).optional(),
      duplicateAdministrativeSites: z.array(reconciliationSiteSchema), duplicateDiscoveredSites: z.array(reconciliationSiteSchema),
      duplicateRegisteredSites: z.array(reconciliationSiteSchema),
      excluded: z.array(reconciliationSiteSchema), hostnameDifferences: z.array(reconciliationSiteSchema),
      reasons: z.array(z.string()),
    }).passthrough(),
  }).passthrough(),
}).passthrough();
export type AdministrativeAssessment = z.infer<typeof administrativeAssessmentSchema>;

export const scopeNotice = z.object({ notice: z.string() });

export const discoverySnapshotsSchema = z.object({ records: z.array(discoverySnapshotSchema), notice: z.string() }).passthrough();
export const dispositionsSchema = z.object({ records: z.array(dispositionRecordSchema), notice: z.string() }).passthrough();
export const signOffsSchema = z.object({ records: z.array(scopeSignOffSchema), notice: z.string() }).passthrough();

export const scopeDifferenceSchema = z.object({ site: siteKeySchema, difference: z.enum(DIFFERENCE_KINDS) }).strict();

export const scopeReviewSchema = z.object({
  administrativeInventoryId: z.string().uuid(),
  discoverySnapshotId: z.string().uuid().optional(),
  differences: z.array(scopeDifferenceSchema),
  registeredTargets: z.array(z.object({ targetId: z.string(), name: z.string(), siteId: z.string(), dataModel: z.string() }).passthrough()),
  unresolvedTargets: z.array(z.object({ targetId: z.string(), name: z.string(), siteId: z.string() }).passthrough()),
  effectiveDispositions: z.array(dispositionRecordSchema),
  orphaned: z.number(),
  readiness: z.union([
    z.object({ ready: z.literal(true) }).passthrough(),
    z.object({ ready: z.literal(false), reasons: z.array(z.string()) }).passthrough(),
  ]),
  blockers: z.array(z.string()),
  unassessedSiteKeys: z.array(z.string()),
  unassessedSites: z.array(z.object({ site: siteKeySchema, reason: z.string() }).strict()),
  otherSnapshotDispositions: z.array(dispositionRecordSchema),
  discovery: z.object({ status: z.string(), reason: z.string().optional() }).passthrough(),
  digest: z.string(),
  signOffState: z.enum(["none", "ready", "not-ready", "signed", "stale"]),
  latestSignOff: scopeSignOffSchema.optional(),
  signOffs: z.array(scopeSignOffSchema),
  notice: z.string(),
}).passthrough();
export type ScopeReview = z.infer<typeof scopeReviewSchema>;

// Request body for POST /api/scope-dispositions: recordedAt is set by the server.
export const dispositionRequestSchema = z.object({
  administrativeInventoryId: z.string().uuid(),
  discoverySnapshotId: z.string().uuid().optional(),
  disposition: z.object({
    site: siteKeySchema, difference: z.enum(DIFFERENCE_KINDS), kind: z.enum(DISPOSITION_KINDS),
    reason: z.string().trim().min(10).max(1000), duplicateOf: siteKeySchema.optional(),
    recordedBy: z.string().trim().min(1).max(256),
  }).strict(),
}).strict();

// Request body for POST /api/scope-signoffs: expectedDigest is the review digest the approver saw.
export const signOffRequestSchema = z.object({
  administrativeInventoryId: z.string().uuid(),
  discoverySnapshotId: z.string().uuid().optional(),
  approverName: z.string().trim().min(1).max(256),
  approverRole: z.string().trim().min(1).max(256),
  statement: z.literal(SIGN_OFF_STATEMENT),
  reviewedAssessmentId: z.string().uuid().optional(),
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
