import { z } from "zod";

export const QUALIFICATION_CONTRACT_VERSION = 1 as const;
export const evidenceStatusSchema = z.enum([
  "PASS", "FAIL", "UNKNOWN", "UNSUPPORTED", "EXCLUDED", "NOT_APPLICABLE", "UNVERIFIED", "SKIPPED",
]);
export type EvidenceStatus = z.infer<typeof evidenceStatusSchema>;

export const columnSecuritySchema = z.object({
  contractVersion: z.literal(QUALIFICATION_CONTRACT_VERSION),
  authorizationModel: z.enum(["power-pages", "enhanced", "unknown"]),
  status: evidenceStatusSchema,
  collectedAt: z.string().datetime(),
  evidenceReferences: z.array(z.string().trim().min(1).max(2048)),
  controls: z.array(z.object({
    id: z.string().trim().min(1),
    table: z.string().trim().min(1),
    column: z.string().trim().min(1),
    roleIds: z.array(z.string().trim().min(1)),
    privileges: z.array(z.enum(["create", "read", "update"])),
  }).strict()),
  reasons: z.array(z.string().trim().min(1)),
}).strict();
export type ColumnSecuritySnapshot = z.infer<typeof columnSecuritySchema>;

export const sourceProvenanceSchema = z.object({
  contractVersion: z.literal(QUALIFICATION_CONTRACT_VERSION),
  acquisition: z.enum(["traditional-export", "spa-project", "operator-local", "unknown"]),
  status: z.enum(["UNKNOWN", "DECLARED", "LINKED", "MISMATCH"]),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  orgUrl: z.string().url(),
  siteId: z.string().trim().min(1),
  releaseId: z.string().trim().min(1).max(256),
  artifactHash: z.string().regex(/^[a-f0-9]{64}$/),
  buildId: z.string().trim().min(1).max(256),
  evidenceReferences: z.array(z.string().trim().min(1).max(2048)),
  recordedAt: z.string().datetime(),
}).strict();
export type SourceProvenance = z.infer<typeof sourceProvenanceSchema>;

export const sourceManifestSchema = z.array(z.object({
  path: z.string().min(1),
  disposition: z.enum(["analyzed", "unsupported", "excluded-file", "excluded-tree", "oversized", "symlink"]),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict());
export type SourceManifestEntry = z.infer<typeof sourceManifestSchema>[number];
