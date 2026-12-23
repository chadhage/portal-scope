import { z } from "zod";
import { ENVIRONMENTS } from "../core/types.ts";
import { targetInputSchema } from "./types.ts";
import { assessEnvironment, parseEnvironmentAssessmentInput, reconcileAdministrativeInventory } from "./environment.ts";
import type { EnvironmentAssessmentInput, InventoryReconciliation, SiteDiscovery, SiteIdentity, SiteOutcome } from "./environment.ts";
import { compareInstants, siteKeyOf } from "./scope-contract.ts";
import { scopeDigest } from "./scope-digest.ts";
import type {
  DiscoverySnapshot, DispositionRecord, ScopeDifference, ScopeSignOff, SiteKey,
} from "./scope-contract.ts";
import {
  buildScopeDigestPayload, denominatorDisposition, describeSignOffState, effectiveDispositions, evaluateSignOffReadiness,
  scopeDifferences,
  forSnapshot, otherSnapshotDispositions,
} from "./scope-readiness.ts";
import type { ScopeReadinessReport, SignOffState } from "./scope-readiness.ts";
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
  discoverySnapshotId: z.string().uuid().optional(),
  signOffId: z.string().uuid().optional(),
  input: z.unknown(),
  missionReferences: z.array(z.object({ id: z.string().uuid(), updatedAt: z.string() }).strict()),
  unresolvedTargets: z.array(z.string().uuid()),
}).strict().transform(record => ({ ...record, input: parseEnvironmentAssessmentInput(record.input) }));
export type EnvironmentAssessmentRecord = z.infer<typeof environmentAssessmentRecordSchema>;

const REGISTERED_ONLY_REASON = "Registered targets and stored missions are not complete administrative discovery.";
const identity = (site: { id: string; name: string; dataModel: SiteKey["dataModel"]; siteUrl?: string | undefined }): SiteIdentity =>
  ({ id: site.id, name: site.name, dataModel: site.dataModel, ...(site.siteUrl !== undefined ? { siteUrl: site.siteUrl } : {}) });

interface ResolvedTarget { target: Target; dataModel: SiteKey["dataModel"] }

const failedMission = (mission: Mission) => mission.status === "FAILED" || mission.status === "CANCELLED";

// Sort comparator, newest first: the later creation instant wins. The store keeps no insertion order, so equal instants
// carry no ordering information; there a failed or cancelled mission wins (a success never masks a failure), then the
// later update, then the id so the result never depends on read order.
export const missionRecency = (a: Mission, b: Mission): number =>
  compareInstants(b.createdAt, a.createdAt) || Number(failedMission(b)) - Number(failedMission(a))
  || compareInstants(b.updatedAt, a.updatedAt) || b.id.localeCompare(a.id);

// Newest persisted snapshot for the same organization and environment; ties on capturedAt break by id.
export function latestSnapshotId(snapshots: readonly DiscoverySnapshot[], manifest: { orgUrl: string; environment: string }): string | undefined {
  const origin = new URL(manifest.orgUrl).origin;
  return snapshots.filter(row => row.environment === manifest.environment && new URL(row.orgUrl).origin === origin)
    .sort((a, b) => compareInstants(b.capturedAt, a.capturedAt) || b.id.localeCompare(a.id))[0]?.id;
}

function resolveRegistered(manifest: AdministrativeInventoryInput, targets: readonly Target[], missions: readonly Mission[]) {
  const scoped = targets.filter(target => target.orgUrl === manifest.orgUrl && target.environment === manifest.environment);
  const latest = new Map<string, Mission>();
  for (const mission of [...missions].sort(missionRecency)) {
    if (mission.mode === "live" && !latest.has(mission.target.id)) latest.set(mission.target.id, mission);
  }
  const registered: ResolvedTarget[] = [];
  const outcomes: SiteOutcome[] = [];
  const missionReferences: EnvironmentAssessmentRecord["missionReferences"] = [];
  const unresolved: Target[] = [];
  for (const target of scoped) {
    const mission = latest.get(target.id);
    if (mission) missionReferences.push({ id: mission.id, updatedAt: mission.updatedAt });
    const dataModel = mission?.inventory?.dataModel ?? (target.dataModel === "auto" ? undefined : target.dataModel);
    if (!dataModel) { unresolved.push(target); continue; }
    registered.push({ target, dataModel });
    if (mission?.inventory && mission.status !== "FAILED" && mission.status !== "CANCELLED") {
      outcomes.push({ siteId: target.siteId, dataModel, status: "collected", inventory: mission.inventory });
    } else if (mission?.status === "FAILED" || mission?.status === "CANCELLED") {
      // Collection sets mission.inventory before scanning, so a mission that later failed or was cancelled can still
      // carry one. A terminal failure is never counted as collected; the retained inventory is deliberately not used.
      outcomes.push({
        siteId: target.siteId, dataModel, status: "failed",
        reason: mission.error ?? (mission.status === "CANCELLED" ? "Latest collection was cancelled." : "Latest collection failed without an inventory."),
      });
    }
  }
  return { registered, unresolved, outcomes, missionReferences };
}

// An incomplete snapshot is accepted only when every model that was not fully read had unavailable metadata and the
// administrative list has no site of that model; partial pagination, failures and unknown results are never accepted.
// "metadata-unavailable" is recorded only when the EntityDefinitions lookup for adx_website / mspp_website returned
// HTTP 404 (ReadOnlyDataverseClient.get yields undefined for nothing else; every other status or body fault throws),
// meaning that website table does not exist in the organization, so no site of that model can exist.
function effectiveDiscovery(snapshot: DiscoverySnapshot | undefined, manifest: AdministrativeInventoryInput):
Pick<SiteDiscovery, "status" | "reason"> {
  if (!snapshot) return { status: "unknown", reason: REGISTERED_ONLY_REASON };
  if (snapshot.status === "complete") return { status: "complete" };
  const reason = snapshot.reasons.join(" ") || "The discovery snapshot is not complete.";
  if (snapshot.status === "incomplete") {
    const listed = new Set(manifest.sites.map(site => site.dataModel));
    const gaps = (["standard", "enhanced"] as const).map(model => ({ model, row: snapshot.modelsQueried.find(item => item.dataModel === model) }))
      .filter(({ row }) => !(row?.status === "read" && row.paginationComplete));
    if (gaps.length && gaps.every(({ model, row }) => row?.status === "metadata-unavailable" && !listed.has(model))) {
      return { status: "complete", reason: `${reason} Accepted because the administrative list has no site of the unavailable model.` };
    }
    return { status: "incomplete", reason };
  }
  return { status: "unknown", reason };
}

export interface ScopeEvidenceSet {
  administrative: AdministrativeInventoryRecord;
  snapshot?: DiscoverySnapshot | undefined;
  targets: readonly Target[];
  missions: readonly Mission[];
  dispositions: readonly DispositionRecord[];
  signOffs: readonly ScopeSignOff[];
  // Id of the newest discovery snapshot for this organization and environment. When defined and different from the
  // bound snapshot, the evidence is outdated: sign-off is never current and is blocked until the newest is reviewed.
  latestSnapshotId?: string | undefined;
}

export const NEWER_SNAPSHOT_BLOCKER =
  "A newer discovery snapshot exists for this organization and environment; select it and review again before signing off.";

// Recomputes the three-way reconciliation and its digest from current evidence. The engine's reconciliation status is
// deliberately not consulted: it requires independence, which only a sign-off over this review can later grant.
export function computeScopeReview(evidence: ScopeEvidenceSet) {
  const { administrative, snapshot } = evidence;
  const newerSnapshotExists = evidence.latestSnapshotId !== undefined && evidence.latestSnapshotId !== snapshot?.id;
  const manifest = administrative.manifest;
  const resolved = resolveRegistered(manifest, evidence.targets, evidence.missions);
  const registeredSites = resolved.registered.map(({ target, dataModel }) =>
    identity({ id: target.siteId, name: target.name, dataModel, siteUrl: target.siteUrl }));
  const administrativeSites = manifest.sites.map(identity);
  const discoverySites = snapshot ? snapshot.sites.map(identity) : registeredSites;
  const reconciliation = reconcileAdministrativeInventory({
    environment: manifest.environment, orgUrl: manifest.orgUrl,
    discovery: { status: "unknown", sites: discoverySites }, outcomes: resolved.outcomes, registeredSites,
    administrativeInventory: {
      environment: manifest.environment, orgUrl: manifest.orgUrl, status: "unknown", sites: administrativeSites,
      provenance: { source: manifest.source, recordedAt: manifest.capturedAt,
        evidenceReferences: [manifest.evidenceReference], independence: "declared" },
    },
  });
  const differences = scopeDifferences({
    administrative: administrativeSites, ...(snapshot ? { discovery: discoverySites } : {}), registered: registeredSites, reconciliation,
  });
  const records = forSnapshot(evidence.dispositions.filter(row => row.administrativeInventoryId === administrative.id), snapshot?.id);
  const otherSnapshotRecords = otherSnapshotDispositions(
    evidence.dispositions.filter(row => row.administrativeInventoryId === administrative.id), snapshot?.id);
  const effective = effectiveDispositions(differences, records);
  const readiness: ScopeReadinessReport = evaluateSignOffReadiness(differences, records);
  const blockers: string[] = [];
  if (!manifest.sites.length) blockers.push("The administrative list has no sites.");
  if (manifest.sites.some(site => !site.id.trim())) blockers.push("The administrative list contains an empty site identity.");
  for (const target of resolved.unresolved) {
    blockers.push(`Registered target "${target.name}" (${target.siteId}) has no resolvable data model; collect it or set its data model.`);
  }
  if (newerSnapshotExists) blockers.push(NEWER_SNAPSHOT_BLOCKER);
  const outcomeKeys = new Set(resolved.outcomes.map(row => siteKeyOf({ id: row.siteId, dataModel: row.dataModel })));
  // Registered sites whose latest collection did not produce an inventory, so their wildcard state is not assessed.
  const unassessedSites: { site: SiteKey; reason: string }[] = [
    ...resolved.outcomes.filter(row => row.status !== "collected").map(row => ({
      site: { id: row.siteId, dataModel: row.dataModel },
      reason: "reason" in row ? row.reason : "The collection outcome is not a collected inventory.",
    })),
    ...resolved.registered.filter(({ target, dataModel }) => !outcomeKeys.has(siteKeyOf({ id: target.siteId, dataModel })))
      .map(({ target, dataModel }) => ({
        site: { id: target.siteId, dataModel },
        reason: "The registered target has no finished collection yet.",
      })),
  ];
  const digest = scopeDigest(buildScopeDigestPayload({
    orgUrl: new URL(manifest.orgUrl).origin, environment: manifest.environment,
    administrativeInventory: administrative, ...(snapshot ? { discoverySnapshot: snapshot } : {}),
    registeredTargets: [
      ...resolved.registered.map(({ target, dataModel }) =>
        ({ id: target.id, siteId: target.siteId, dataModel: target.dataModel, resolvedDataModel: dataModel })),
      ...resolved.unresolved.map(target => ({ id: target.id, siteId: target.siteId, dataModel: target.dataModel })),
    ],
    differences, dispositions: effective,
  }));
  const binding = evidence.signOffs
    .filter(row => row.administrativeInventoryId === administrative.id && row.discoverySnapshotId === snapshot?.id)
    .sort((a, b) => compareInstants(a.signedAt, b.signedAt));
  const signOff = [...binding].reverse().find(row => row.scopeDigest === digest) ?? binding.at(-1);
  const signOffCurrent = signOff !== undefined && signOff.scopeDigest === digest && !newerSnapshotExists;
  return {
    differences,
    reconciliation: {
      duplicateAdministrativeSites: reconciliation.duplicateAdministrativeSites,
      duplicateDiscoveredSites: reconciliation.duplicateDiscoveredSites,
      duplicateRegisteredSites: reconciliation.duplicateRegisteredSites,
      hostnameDifferences: reconciliation.hostnameDifferences, excluded: reconciliation.excluded,
    } satisfies Partial<InventoryReconciliation>,
    registeredTargets: resolved.registered.map(({ target, dataModel }) =>
      ({ targetId: target.id, name: target.name, siteId: target.siteId, dataModel })),
    unresolvedTargets: resolved.unresolved.map(target => ({ targetId: target.id, name: target.name, siteId: target.siteId })),
    effectiveDispositions: effective, orphaned: readiness.orphaned, readiness,
    // Latest decisions recorded against a different snapshot; informational, never effective for this review.
    otherSnapshotDispositions: otherSnapshotRecords,
    unassessedSites,
    unassessedSiteKeys: denominatorDisposition(differences, records),
    blockers, digest, signOff, signOffCurrent, newerSnapshotExists,
    signOffState: (newerSnapshotExists ? (signOff ? "stale" : "not-ready") : describeSignOffState(readiness, signOff, digest)) satisfies SignOffState,
    discovery: effectiveDiscovery(snapshot, manifest),
    resolved, discoverySites, administrativeSites,
  };
}
export type ScopeReview = ReturnType<typeof computeScopeReview>;

export interface RegisteredScope {
  snapshot?: DiscoverySnapshot | undefined;
  dispositions?: readonly DispositionRecord[];
  signOffs?: readonly ScopeSignOff[];
  // See ScopeEvidenceSet.latestSnapshotId.
  latestSnapshotId?: string | undefined;
}

export function registeredAssessmentInput(
  administrative: AdministrativeInventoryRecord, targets: readonly Target[], missions: readonly Mission[],
  scope: RegisteredScope = {},
): Pick<EnvironmentAssessmentRecord, "input" | "missionReferences" | "unresolvedTargets" | "discoverySnapshotId" | "signOffId"> {
  const manifest = administrative.manifest;
  const review = computeScopeReview({
    administrative, snapshot: scope.snapshot, targets, missions,
    dispositions: scope.dispositions ?? [], signOffs: scope.signOffs ?? [], latestSnapshotId: scope.latestSnapshotId,
  });
  const signed = scope.snapshot !== undefined && review.signOff !== undefined && review.signOffCurrent &&
    review.readiness.ready && review.blockers.length === 0;
  // Discovery from a superseded snapshot cannot be treated as complete.
  const discovery = review.newerSnapshotExists
    ? { status: review.discovery.status === "unknown" ? "unknown" as const : "incomplete" as const,
        reason: [review.discovery.reason, NEWER_SNAPSHOT_BLOCKER].filter(Boolean).join(" ") }
    : review.discovery;
  return {
    input: parseEnvironmentAssessmentInput({
      orgUrl: manifest.orgUrl, environment: manifest.environment,
      discovery: { ...discovery, sites: review.discoverySites },
      outcomes: review.resolved.outcomes,
      registeredSites: review.resolved.registered.map(({ target, dataModel }) =>
        identity({ id: target.siteId, name: target.name, dataModel, siteUrl: target.siteUrl })),
      administrativeInventory: {
        orgUrl: manifest.orgUrl, environment: manifest.environment, status: signed ? "complete" : "unknown",
        sites: review.administrativeSites,
        provenance: { source: manifest.source, recordedAt: manifest.capturedAt,
          evidenceReferences: [manifest.evidenceReference], independence: signed ? "independent" : "declared" },
      },
    }),
    missionReferences: review.resolved.missionReferences, unresolvedTargets: review.resolved.unresolved.map(target => target.id),
    ...(scope.snapshot ? { discoverySnapshotId: scope.snapshot.id } : {}),
    ...(signed ? { signOffId: review.signOff!.id } : {}),
  };
}

export interface ScopeSignOffView {
  state: "none" | "signed" | "stale";
  signOffId?: string;
  approverName?: string;
  approverRole?: string;
  signedAt?: string;
}

export interface RevalidationContext {
  administrativeInventories: readonly AdministrativeInventoryRecord[];
  snapshots: readonly DiscoverySnapshot[];
  dispositions: readonly DispositionRecord[];
  signOffs: readonly ScopeSignOff[];
  targets: readonly Target[];
  missions: readonly Mission[];
  // See ScopeEvidenceSet.latestSnapshotId: a snapshot captured after the one bound by a sign-off makes it stale.
  latestSnapshotId?: string | undefined;
}

// "signed" only when the referenced sign-off still exists and its digest equals one recomputed from current evidence.
export function revalidateSignOff(record: EnvironmentAssessmentRecord, context: RevalidationContext): ScopeSignOffView {
  if (!record.signOffId) return { state: "none" };
  const signOff = context.signOffs.find(row => row.id === record.signOffId);
  const stale: ScopeSignOffView = { state: "stale", signOffId: record.signOffId,
    ...(signOff ? { approverName: signOff.approverName, approverRole: signOff.approverRole, signedAt: signOff.signedAt } : {}) };
  const administrative = context.administrativeInventories.find(row => row.id === record.administrativeInventoryId);
  const snapshot = record.discoverySnapshotId ? context.snapshots.find(row => row.id === record.discoverySnapshotId) : undefined;
  if (!signOff || !administrative || (record.discoverySnapshotId && !snapshot)) return stale;
  const review = computeScopeReview({
    administrative, snapshot, targets: context.targets, missions: context.missions,
    dispositions: context.dispositions, signOffs: [], latestSnapshotId: context.latestSnapshotId,
  });
  return signOff.scopeDigest === review.digest && review.readiness.ready && review.blockers.length === 0 &&
    signOff.administrativeInventoryId === administrative.id && signOff.discoverySnapshotId === snapshot?.id
    ? { ...stale, state: "signed" } : stale;
}

// Lists referenced missions that no longer match the recorded reference (updated, removed) or whose target has since
// had a newer live mission. Stored records are never mutated; this only qualifies how current a historical view is.
export function laterCollections(record: EnvironmentAssessmentRecord, missions: readonly Mission[]): string[] {
  const changed: string[] = [];
  for (const reference of record.missionReferences) {
    const mission = missions.find(row => row.id === reference.id);
    if (!mission) { changed.push(reference.id); continue; }
    const newer = missions.some(row => row.mode === "live" && row.target.id === mission.target.id && missionRecency(row, mission) < 0);
    if (mission.updatedAt !== reference.updatedAt || newer) changed.push(reference.id);
  }
  return changed;
}

export function assessmentView(
  record: EnvironmentAssessmentRecord,
  scopeSignOff: ScopeSignOffView = record.signOffId ? { state: "stale", signOffId: record.signOffId } : { state: "none" },
  missions?: readonly Mission[],
) {
  const admin = record.input.administrativeInventory;
  const downgrade = scopeSignOff.state === "stale" && record.signOffId !== undefined && admin !== undefined;
  const input: EnvironmentAssessmentInput = downgrade
    ? { ...record.input, administrativeInventory: { ...admin, status: "unknown", provenance: { ...admin.provenance, independence: "declared" } } }
    : record.input;
  const later = missions ? laterCollections(record, missions) : [];
  const base = "This is an immutable historical comparison of supplied evidence, not authenticated discovery or authoritative environment sign-off.";
  const changedNote = later.length
    ? ` ${later.length} collection(s) it references have changed, failed, been removed or been superseded by a newer collection since it was recorded; it does not reflect the current state.`
    : "";
  const notice = (scopeSignOff.state === "signed"
    ? `${base} It is bound to an operator-recorded scope sign-off whose approver identity is self-declared and not authenticated.`
    : downgrade
      ? `${base} The scope sign-off recorded with this assessment is stale (its evidence has since changed or been removed), so the administrative list is shown as declared and unverified.`
      : base) + changedNote;
  return { ...record, historicalSnapshot: true, assessment: assessEnvironment(input), scopeSignOff, notice, laterCollections: later };
}
