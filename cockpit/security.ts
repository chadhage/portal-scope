import { columnSecuritySchema } from "../core/qualification.ts";
import type { ColumnSecuritySnapshot, EvidenceStatus } from "../core/qualification.ts";
import { createHash } from "node:crypto";
import { canonical } from "../core/types.ts";
import type { Inventory } from "../core/types.ts";

const stringSet = (values: readonly string[]): string[] => [...new Set(values)].sort();
const records = <T>(values: readonly T[]): T[] => [...values].sort((a, b) => {
  const left = canonical(a), right = canonical(b);
  return left < right ? -1 : left > right ? 1 : 0;
});

export function securityHash(inv: Inventory): string {
  const snapshot = inv.columnSecurity;
  const columnSecurity = snapshot ? {
    contractVersion: snapshot.contractVersion, authorizationModel: snapshot.authorizationModel, status: snapshot.status,
    evidenceReferences: stringSet(snapshot.evidenceReferences),
    controls: records(snapshot.controls.map(control => ({
      ...control, roleIds: stringSet(control.roleIds), privileges: stringSet(control.privileges),
    }))),
    reasons: snapshot.reasons,
  } : null;
  // Only declared membership sets are normalized; opaque attribute arrays and reasons retain order.
  return createHash("sha256").update(canonical({
    roles: records(inv.roles),
    permissions: records(inv.permissions.map(permission => ({ ...permission, roleIds: stringSet(permission.roleIds) }))),
    columnSecurity,
  })).digest("hex");
}

export interface ColumnSecurityAssessment {
  status: EvidenceStatus;
  reportedStatus: EvidenceStatus | "MISSING" | "INVALID";
  authorizationModel: ColumnSecuritySnapshot["authorizationModel"];
  collectionStatus: "unknown" | "reported-empty" | "reported-controls" | "denied" | "unsupported";
  independentlyAttested: false;
  controlCount: number;
  evidenceReferences: string[];
  reasons: string[];
}

export interface ColumnSecurityCollectionInput {
  outcome: "not-collected" | "collected" | "denied" | "unsupported";
  collectedAt: string;
  authorizationModel?: ColumnSecuritySnapshot["authorizationModel"];
  controls?: ColumnSecuritySnapshot["controls"];
  evidenceReferences?: string[];
  reasons?: string[];
}

export function columnSecurityCollectionOutcome(input: ColumnSecurityCollectionInput): ColumnSecuritySnapshot {
  if (input.outcome === "collected" && !input.evidenceReferences?.length) {
    throw new Error("Collected column controls, including known-empty collections, require evidence references.");
  }
  if (input.outcome !== "collected" && input.controls?.length) {
    throw new Error("Uncollected column controls cannot be represented as a successful collection.");
  }
  const reason = {
    "not-collected": "NOT_COLLECTED: Applicable authorization model and supported column-control mapping have not been independently established.",
    collected: "COLLECTION_REPORTED: Supplied collection evidence is not independent platform attestation.",
    denied: "ACCESS_DENIED: Column-control collection was denied; empty controls do not establish absence.",
    unsupported: "UNSUPPORTED: A supported column-control collection mapping has not been established.",
  }[input.outcome];
  return columnSecuritySchema.parse({
    contractVersion: 1, authorizationModel: input.authorizationModel ?? "unknown",
    status: input.outcome === "collected" ? "UNVERIFIED" :
      input.outcome === "denied" ? "FAIL" : input.outcome === "unsupported" ? "UNSUPPORTED" : "UNKNOWN",
    collectedAt: input.collectedAt, controls: input.controls ?? [],
    evidenceReferences: input.evidenceReferences ?? [], reasons: [reason, ...(input.reasons ?? [])],
  });
}

export function assessColumnSecurity(snapshot?: ColumnSecuritySnapshot): ColumnSecurityAssessment {
  const parsed = columnSecuritySchema.safeParse(snapshot);
  if (!parsed.success) return {
    status: "UNKNOWN", reportedStatus: snapshot === undefined ? "MISSING" : "INVALID",
    authorizationModel: "unknown", collectionStatus: "unknown", independentlyAttested: false,
    controlCount: 0, evidenceReferences: [],
    reasons: [snapshot === undefined ? "Legacy inventory has no column-control snapshot; coverage is unknown." :
      "Column-control snapshot is invalid; coverage is unknown."],
  };
  const value = parsed.data;
  const reportedCollection = ["PASS", "UNVERIFIED"].includes(value.status) && value.evidenceReferences.length > 0;
  return {
    status: value.status === "PASS" ? "UNVERIFIED" :
      value.status === "UNVERIFIED" && !reportedCollection ? "UNKNOWN" : value.status,
    reportedStatus: value.status, authorizationModel: value.authorizationModel,
    collectionStatus: value.status === "UNSUPPORTED" ? "unsupported" :
      value.status === "FAIL" && value.reasons.some(reason => reason.startsWith("ACCESS_DENIED:")) ? "denied" :
        reportedCollection ? value.controls.length ? "reported-controls" : "reported-empty" : "unknown",
    independentlyAttested: false, controlCount: value.controls.length,
    evidenceReferences: [...value.evidenceReferences],
    reasons: [...value.reasons, ...(value.status === "PASS" ?
      ["Imported PASS is a declaration, not independent column-control attestation."] : [])],
  };
}
