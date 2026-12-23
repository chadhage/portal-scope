import { ALLOWED_DISPOSITIONS, SCOPE_CONTRACT_VERSION, siteKeyOf } from "./scope-contract.ts";
import { sha256Hex } from "./scope-digest.ts";
import type { ScopeDigestPayload } from "./scope-digest.ts";
import type {
  DifferenceKind, DiscoverySnapshot, DispositionKind, DispositionRecord, ScopeDifference,
  ScopeSignOff, ScopeSignOffReadiness, SiteDisposition, SiteKey,
} from "./scope-contract.ts";
import type { InventoryReconciliation, SiteIdentity } from "./environment.ts";
import type { AdministrativeInventoryRecord } from "./register.ts";
import type { Target } from "./types.ts";

// Pure readiness rules for administrator-supplied scope evidence. Nothing here authenticates the administrator
// or proves that an administrative list is complete; it only checks that every recorded difference has a decision.

export type SignOffState = "none" | "ready" | "not-ready" | "signed" | "stale";

// `orphaned` counts latest dispositions that match no current difference. It is informational and never blocks.
export type ScopeReadinessReport = ScopeSignOffReadiness & { orphaned: number };

export interface ScopeDifferenceInput {
  administrative: readonly SiteIdentity[];
  discovery?: readonly SiteIdentity[];
  registered: readonly SiteIdentity[];
  reconciliation: Pick<InventoryReconciliation,
    "duplicateAdministrativeSites" | "duplicateDiscoveredSites" | "duplicateRegisteredSites" | "hostnameDifferences" | "excluded">;
}

export interface ScopeDigestArgs {
  orgUrl: string;
  environment: ScopeDigestPayload["environment"];
  administrativeInventory: Pick<AdministrativeInventoryRecord, "id" | "manifest">;
  discoverySnapshot?: DiscoverySnapshot;
  // `dataModel` is the declared target model (may be "auto"); `resolvedDataModel` is the model used for comparison.
  registeredTargets: readonly (Pick<Target, "id" | "siteId" | "dataModel"> & { resolvedDataModel?: SiteKey["dataModel"] | undefined })[];
  differences: readonly ScopeDifference[];
  dispositions: readonly DispositionRecord[];
}

const MIN_REASON_LENGTH = 10; // mirrors siteDispositionSchema.reason
const UNASSESSED_KINDS: readonly DispositionKind[] = ["inaccessible", "excluded"];
const DIFFERENCE_PHRASES: Record<DifferenceKind, string> = {
  "missing-from-registration": "is on the administrative list or in the discovery snapshot but is not registered in PortalScope",
  "missing-from-discovery": "is on the administrative list but was not found by the discovery snapshot",
  "extra-to-administrative-list": "is in the discovery snapshot or registered in PortalScope but is not on the administrative list",
  "duplicate-identity": "is listed more than once under the same site identity",
  "hostname-difference": "has a website hostname that differs between the administrative list and discovery",
  "excluded-outcome": "has an excluded collection outcome while remaining in the denominator",
};

const entryKey = (site: SiteKey, difference: DifferenceKind): string => JSON.stringify([siteKeyOf(site), difference]);
const siteLabel = (site: SiteKey): string => `"${site.id}" (${site.dataModel} data model)`;
const differenceKeyOf = (record: DispositionRecord): string => entryKey(record.disposition.site, record.disposition.difference);
const recordKey = (record: DispositionRecord): string =>
  JSON.stringify([differenceKeyOf(record), record.discoverySnapshotId ?? null]);

// Dispositions are evidence-scoped: only records made against the review's bound snapshot (both absent counts as
// equal) apply. Pass the result to the other functions in this module, which then supersede within that snapshot.
export function forSnapshot(records: readonly DispositionRecord[], snapshotId: string | undefined): DispositionRecord[] {
  return records.filter(record => record.discoverySnapshotId === snapshotId);
}

// Latest records made against a different snapshot (or none): informational only, never effective for this review.
export function otherSnapshotDispositions(records: readonly DispositionRecord[], snapshotId: string | undefined): DispositionRecord[] {
  return supersede(records.filter(record => record.discoverySnapshotId !== snapshotId));
}

function uniqueDifferences(differences: readonly ScopeDifference[]): ScopeDifference[] {
  const seen = new Map<string, ScopeDifference>();
  for (const value of differences) {
    const key = entryKey(value.site, value.difference);
    if (!seen.has(key)) seen.set(key, value);
  }
  return [...seen.values()];
}

// Append-only supersession: the highest store-assigned sequence wins per site and difference. The caller's
// recordedAt is never used for ordering. Pass records of a single administrative inventory.
function supersede(records: readonly DispositionRecord[]): DispositionRecord[] {
  const latest = new Map<string, DispositionRecord>();
  for (const record of [...records].sort((a, b) => a.sequence - b.sequence)) {
    const key = recordKey(record);
    latest.delete(key);
    latest.set(key, record);
  }
  return [...latest.values()];
}

// Compares A (administrative list), D (discovery, only when supplied) and R (registered targets). One site can
// carry several differences at once and each one needs its own disposition.
export function scopeDifferences(input: ScopeDifferenceInput): ScopeDifference[] {
  const keyed = (sites: readonly SiteIdentity[] = []): Map<string, SiteIdentity> => {
    const result = new Map<string, SiteIdentity>();
    for (const site of sites) if (!result.has(siteKeyOf(site))) result.set(siteKeyOf(site), site);
    return result;
  };
  const administrative = keyed(input.administrative), registered = keyed(input.registered), discovered = keyed(input.discovery);
  const absentFrom = (source: ReadonlyMap<string, SiteIdentity>, other: ReadonlyMap<string, SiteIdentity>): SiteIdentity[] =>
    [...source].filter(([key]) => !other.has(key)).map(([, site]) => site);
  const { reconciliation } = input;
  const groups: [DifferenceKind, readonly SiteIdentity[]][] = [
    ["missing-from-registration", [...absentFrom(administrative, registered), ...absentFrom(discovered, registered)]],
    ["missing-from-discovery", input.discovery === undefined ? [] : absentFrom(administrative, discovered)],
    ["extra-to-administrative-list", [...absentFrom(discovered, administrative), ...absentFrom(registered, administrative)]],
    ["duplicate-identity", [
      ...reconciliation.duplicateAdministrativeSites, ...reconciliation.duplicateDiscoveredSites,
      ...reconciliation.duplicateRegisteredSites,
    ]],
    ["hostname-difference", reconciliation.hostnameDifferences],
    ["excluded-outcome", reconciliation.excluded],
  ];
  return uniqueDifferences(groups.flatMap(([difference, sites]) =>
    sites.map(site => ({ site: { id: site.id.trim(), dataModel: site.dataModel }, difference }))));
}

// Latest record per site and difference for one administrative inventory, ordered by sequence.
export function latestDispositions(records: readonly DispositionRecord[], administrativeInventoryId: string): DispositionRecord[] {
  return supersede(records.filter(record => record.administrativeInventoryId === administrativeInventoryId));
}

// Latest records that apply to a current difference; superseded and orphaned records are excluded.
export function effectiveDispositions(
  differences: readonly ScopeDifference[], records: readonly DispositionRecord[],
): DispositionRecord[] {
  const current = new Set(uniqueDifferences(differences).map(value => entryKey(value.site, value.difference)));
  return supersede(records).filter(record => current.has(differenceKeyOf(record)));
}

// Latest records that no longer match any current difference, for example after the lists were corrected.
export function findOrphanedDispositions(
  differences: readonly ScopeDifference[], records: readonly DispositionRecord[],
): DispositionRecord[] {
  const current = new Set(uniqueDifferences(differences).map(value => entryKey(value.site, value.difference)));
  return supersede(records).filter(record => !current.has(differenceKeyOf(record)));
}

// duplicateOf must name a different known site identity: a disposition cannot resolve a duplicate by pointing at itself.
export function resolutionProblem(
  value: ScopeDifference, disposition: SiteDisposition | undefined, sitesInScope: ReadonlySet<string>,
): string | undefined {
  const subject = `Site ${siteLabel(value.site)} ${DIFFERENCE_PHRASES[value.difference]}`;
  if (!disposition) return `${subject} and has no recorded disposition.`;
  const kind = disposition.kind;
  const allowed = ALLOWED_DISPOSITIONS[value.difference];
  if (!allowed.includes(kind)) {
    return `${subject}, but the recorded disposition "${kind}" is not valid for this difference (allowed: ${allowed.join(", ")}).`;
  }
  if (kind === "register-and-collect") {
    return `${subject}; it is only marked register-and-collect, which is a pending action and does not resolve the difference until the site is registered and collected.`;
  }
  if (disposition.reason.trim().length < MIN_REASON_LENGTH || !disposition.recordedBy.trim()) {
    return `${subject}, but its "${kind}" disposition lacks a reason of at least ${MIN_REASON_LENGTH} characters or a recording author.`;
  }
  if (kind === "duplicate") {
    if (!disposition.duplicateOf) return `${subject}, but its "duplicate" disposition does not name the site it duplicates.`;
    if (siteKeyOf(disposition.duplicateOf) === siteKeyOf(value.site)) {
      return `${subject}, but its "duplicate" disposition names the site itself; it must name a different site identity.`;
    }
    if (!sitesInScope.has(siteKeyOf(disposition.duplicateOf))) {
      return `${subject}, but it is recorded as a duplicate of ${siteLabel(disposition.duplicateOf)}, which is not among the current scope differences.`;
    }
  }
  return undefined;
}

function resolutions(differences: readonly ScopeDifference[], records: readonly DispositionRecord[]) {
  const latest = new Map(supersede(records).map(record => [differenceKeyOf(record), record.disposition]));
  const sitesInScope = new Set(differences.map(value => siteKeyOf(value.site)));
  return differences.map(value => {
    const disposition = latest.get(entryKey(value.site, value.difference));
    return { value, disposition, problem: resolutionProblem(value, disposition, sitesInScope) };
  });
}

// A matched reconciliation with no differences is ready; an "unknown" one is not, because completeness is not
// established. Orphaned dispositions are counted but never block. inaccessible and excluded dispositions resolve
// a difference; denominatorDisposition reports that those sites stay unassessed.
export function evaluateSignOffReadiness(
  differences: readonly ScopeDifference[], records: readonly DispositionRecord[],
  reconciliation?: Pick<InventoryReconciliation, "status" | "reasons">,
): ScopeReadinessReport {
  const current = uniqueDifferences(differences);
  const unresolved: ScopeDifference[] = [];
  const reasons: string[] = [];
  for (const { value, problem } of resolutions(current, records)) {
    if (problem) { unresolved.push(value); reasons.push(problem); }
  }
  if (reconciliation?.status === "unknown") {
    reasons.push(`The reconciliation is unknown, so completeness of the administrative list is not established: ${reconciliation.reasons.join(" ")}`);
  }
  const orphaned = findOrphanedDispositions(current, records).length;
  return reasons.length ? { ready: false, reasons, unresolved, differences: current, orphaned }
    : { ready: true, differences: current, orphaned };
}

export function isSignOffCurrent(signOff: ScopeSignOff, currentDigest: string): boolean {
  return signOff.scopeDigest === currentDigest;
}

// "none": nothing to evaluate yet. A sign-off is "stale" once its digest no longer equals the current one,
// or when the current digest cannot be computed.
export function describeSignOffState(
  readiness: ScopeSignOffReadiness | undefined, signOff: ScopeSignOff | undefined, currentDigest: string | undefined,
): SignOffState {
  if (signOff) return currentDigest !== undefined && isSignOffCurrent(signOff, currentDigest) ? "signed" : "stale";
  if (!readiness) return "none";
  return readiness.ready ? "ready" : "not-ready";
}

// Sites whose resolving disposition is inaccessible or excluded. They were never assessed, so the wildcard
// diagnosis must keep them unassessed and must never count them as wildcard-absent. Orphaned records are ignored.
export function denominatorDisposition(
  differences: readonly ScopeDifference[], records: readonly DispositionRecord[],
): string[] {
  const unassessed = new Set<string>();
  for (const { value, disposition, problem } of resolutions(uniqueDifferences(differences), records)) {
    if (disposition && UNASSESSED_KINDS.includes(disposition.kind) && !problem) unassessed.add(siteKeyOf(value.site));
  }
  return [...unassessed].sort();
}

// `dispositions` must already be the effective ones (see effectiveDispositions). The digest includes each record's id
// and sequence, so changing a decision and changing it back still yields a different digest.
export function buildScopeDigestPayload(args: ScopeDigestArgs): ScopeDigestPayload {
  return {
    contractVersion: SCOPE_CONTRACT_VERSION,
    orgUrl: args.orgUrl,
    environment: args.environment,
    administrativeInventory: { id: args.administrativeInventory.id, manifestDigest: sha256Hex(args.administrativeInventory.manifest) },
    ...(args.discoverySnapshot ? { discoverySnapshot: { id: args.discoverySnapshot.id, digest: sha256Hex(args.discoverySnapshot) } } : {}),
    registeredTargets: args.registeredTargets.map(target => ({
      targetId: target.id, siteId: target.siteId, dataModel: target.dataModel,
      resolvedDataModel: target.resolvedDataModel ?? null,
    })),
    differences: args.differences.map(({ site, difference }) => ({ site: { id: site.id, dataModel: site.dataModel }, difference })),
    dispositions: args.dispositions.map(({ id, sequence, disposition }) => ({
      id, sequence, site: { id: disposition.site.id, dataModel: disposition.site.dataModel },
      difference: disposition.difference, kind: disposition.kind,
      ...(disposition.duplicateOf ? { duplicateOf: { id: disposition.duplicateOf.id, dataModel: disposition.duplicateOf.dataModel } } : {}),
    })),
  };
}
