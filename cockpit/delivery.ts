import { randomUUID } from "node:crypto";
import { canonical } from "../core/types.ts";
import { sha256 } from "./source.ts";
import { makePlan, relevantSnapshotHash } from "./plan.ts";
import { deliveryTargetSchema, externalManifestSchema, handoffApprovalInputSchema, handoffApprovalSchema, OperationError } from "./types.ts";
import type { ExternalManifest, ExternalOutcome, HandoffApproval, HandoffApprovalInput, Mission, Target } from "./types.ts";
export { deliveryTargetSchema, externalManifestSchema, handoffApprovalInputSchema, handoffApprovalSchema,
  handoffStateSchema, externalDeclarationInputSchema, externalOutcomeSchema, externalRecordSchema } from "./types.ts";
export type { ExternalManifest, ExternalOutcome, HandoffApproval, HandoffApprovalInput, HandoffState, ExternalDeclarationInput, ExternalRecord } from "./types.ts";
import type { Inventory, Scan } from "../core/types.ts";

export function reconcileExternal(changes: ExternalManifest["changes"], inv?: Inventory, now = new Date()): ExternalOutcome {
  const settings: ExternalOutcome["settings"] = changes.map(change => {
    if (!inv || inv.errors.length) return { settingId: change.settingId, state: "UNKNOWN" };
    const matches = inv.settings.filter(row => row.id === change.settingId || row.name === change.name);
    if (!matches.length) return { settingId: change.settingId, state: "UNKNOWN" };
    if (matches.length !== 1 || matches[0]!.id !== change.settingId || matches[0]!.name !== change.name) {
      return { settingId: change.settingId, state: "CONFLICT" };
    }
    return { settingId: change.settingId, state: matches[0]!.value === change.after ? "MATCHED" :
      matches[0]!.value === change.before ? "UNCHANGED" : "CONFLICT" };
  });
  const all = (state: ExternalOutcome["settings"][number]["state"]) => settings.length > 0 && settings.every(row => row.state === state);
  const state: ExternalOutcome["state"] = all("MATCHED") ? "CORROBORATED" :
    settings.some(row => row.state === "CONFLICT") ? "CONFLICT" :
      settings.some(row => row.state === "MATCHED") ? "PARTIAL" : all("UNCHANGED") ? "NOT_APPLIED" : "UNKNOWN";
  return { schemaVersion: 1, state, checkedAt: now.toISOString(), settings };
}

export function assertHandoffApproval(manifest: ExternalManifest, approval: HandoffApproval, now = new Date()): void {
  assertManifest(manifest); handoffApprovalSchema.parse(approval);
  if (approval.revokedAt || Date.parse(approval.expiresAt) <= now.getTime() ||
      Date.parse(approval.approvedAt) > now.getTime() ||
      Date.parse(approval.expiresAt) - Date.parse(approval.approvedAt) > 30 * 60_000 ||
      approval.planHash !== manifest.planHash || approval.artifactDigest !== manifest.artifactDigest ||
      canonical(approval.target) !== canonical(manifest.target) ||
      (manifest.target.environment === "prod" && !approval.productionConfirmed)) {
    throw new OperationError("Local handoff approval is expired, revoked, or does not match the exact target, plan and artifact.");
  }
}
export function createHandoffApproval(manifest: ExternalManifest, input: HandoffApprovalInput, now = new Date()): HandoffApproval {
  const parsed = handoffApprovalInputSchema.parse(input);
  if (Date.parse(parsed.expiresAt) <= now.getTime() || Date.parse(parsed.expiresAt) > now.getTime() + 30 * 60_000) {
    throw new OperationError("Approval expiry must be in the next 30 minutes.", 422);
  }
  if (manifest.target.environment === "prod" && parsed.productionConfirmation !== `HANDOFF PROD ${manifest.target.siteId}`) {
    throw new OperationError(`Production handoff requires the exact confirmation: HANDOFF PROD ${manifest.target.siteId}`, 422);
  }
  const approval: HandoffApproval = {
    schemaVersion: 1, id: randomUUID(), target: parsed.target, planHash: parsed.planHash,
    artifactDigest: parsed.artifactDigest, reviewer: parsed.reviewer, note: parsed.note,
    approvedAt: now.toISOString(), expiresAt: parsed.expiresAt,
    productionConfirmed: manifest.target.environment === "prod",
  };
  assertHandoffApproval(manifest, approval, now);
  return approval;
}

export function deliveryTarget(target: Target, dataModel: "standard" | "enhanced") {
  return deliveryTargetSchema.parse({
    id: target.id, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId, environment: target.environment, dataModel,
  });
}
export function manifestDigest(manifest: ExternalManifest): string {
  const { artifactDigest: _digest, ...content } = manifest;
  return sha256(canonical(content));
}
export function assertManifest(manifest: ExternalManifest): void {
  externalManifestSchema.parse(manifest);
  if (manifestDigest(manifest) !== manifest.artifactDigest) throw new OperationError("External manifest artifact digest does not match.");
}
export function assertHandoffSnapshot(manifest: ExternalManifest, inv: Inventory, scan: Scan): void {
  assertManifest(manifest);
  if (relevantSnapshotHash(inv, scan) !== manifest.snapshotHash) {
    throw new OperationError("Relevant settings, metadata/views, security, source or provenance drifted before handoff. Recollect and reapprove.");
  }
}
export function createExternalManifest(mission: Mission): ExternalManifest {
  const { inventory, scan, plan } = mission;
  if (mission.mode !== "live" || mission.status !== "READY" || !inventory || !scan || !plan ||
      plan.exceptions.length || !plan.changes.length || !plan.snapshotHash) {
    throw new OperationError("A fresh unblocked live plan with changes is required for a settings-only handoff.");
  }
  if (plan.hash !== makePlan(mission.target, inventory, scan, mission.resolutions).hash ||
      plan.snapshotHash !== relevantSnapshotHash(inventory, scan)) throw new OperationError("The reviewed plan is stale. Recollect.");
  const content = {
    schemaVersion: 1 as const, kind: "settings-only-external-handoff" as const,
    target: deliveryTarget(mission.target, inventory.dataModel), planHash: plan.hash,
    sourceHash: plan.sourceHash, securityHash: plan.securityHash, snapshotHash: plan.snapshotHash,
    changes: structuredClone(plan.changes).sort((a, b) => a.settingId.localeCompare(b.settingId)),
    limitations: [
      "Local approval authorizes only this handoff; it does not authorize or control an external system.",
      "No broad upload, permission edits, automatic live writer, or wildcard rollback is included.",
      "External deployment is not atomic; partial/unknown results require read-only reconciliation and explicit recovery review.",
      "A read-only preflight cannot eliminate the manual race between snapshot collection and external application.",
      "Artifact digest is local content integrity, not a signature, deployment receipt, or platform attestation.",
    ],
  };
  return externalManifestSchema.parse({ ...content, artifactDigest: sha256(canonical(content)) });
}
