import { z } from "zod";
import { SIGN_OFF_STATEMENT } from "./scope-contract.ts";

// Request body for POST /api/scope-signoffs. expectedDigest is the digest of the review the approver saw.
export const scopeSignOffRequestSchema = z.object({
  administrativeInventoryId: z.string().uuid(),
  discoverySnapshotId: z.string().uuid().optional(),
  approverName: z.string().trim().min(1).max(256),
  approverRole: z.string().trim().min(1).max(256),
  statement: z.literal(SIGN_OFF_STATEMENT),
  reviewedAssessmentId: z.string().uuid().optional(),
  expectedDigest: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type ScopeSignOffRequest = z.infer<typeof scopeSignOffRequestSchema>;

export const STALE_REVIEW_MESSAGE = "The scope changed since this review was loaded; reload and review again.";
