import { createHash } from "node:crypto";
import { canonical } from "../core/types.ts";
import type { ENVIRONMENTS } from "../core/types.ts";
import type { DifferenceKind, DispositionKind, SCOPE_CONTRACT_VERSION, ScopeDifference, SiteKey } from "./scope-contract.ts";

// Node-only hashing for the scope contract. Kept apart from scope-contract.ts so the browser bundle can import
// the schemas without pulling in node:crypto.

// Typed digest payload. Mission updates are deliberately NOT bound: sign-off attests the site lists and their
// dispositions; per-site collection freshness is reported separately by the assessment.
export interface ScopeDigestPayload {
  contractVersion: typeof SCOPE_CONTRACT_VERSION;
  orgUrl: string;
  environment: (typeof ENVIRONMENTS)[number];
  administrativeInventory: { id: string; manifestDigest: string };
  discoverySnapshot?: { id: string; digest: string };
  registeredTargets: {
    targetId: string; siteId: string;
    // Declared on the target (may be "auto") and the model actually used; both are bound so changing either is stale.
    dataModel: SiteKey["dataModel"] | "auto"; resolvedDataModel: SiteKey["dataModel"] | null;
  }[];
  // The full current difference set, so a newly appearing difference (for example a hostname change) makes a sign-off stale.
  differences: ScopeDifference[];
  // Only dispositions that currently apply to a difference; superseded and orphaned records are excluded.
  dispositions: { id: string; sequence: number; site: SiteKey; difference: DifferenceKind; kind: DispositionKind; duplicateOf?: SiteKey }[];
}

export const sha256Hex = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

export function scopeDigest(payload: ScopeDigestPayload): string {
  const byCanonical = <T>(rows: readonly T[]): T[] => [...rows].sort((a, b) => canonical(a).localeCompare(canonical(b)));
  return sha256Hex({
    ...payload,
    registeredTargets: byCanonical(payload.registeredTargets),
    differences: byCanonical(payload.differences),
    dispositions: byCanonical(payload.dispositions),
  });
}
