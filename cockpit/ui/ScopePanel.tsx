import { useEffect, useState } from "react";
import { z } from "zod";
import { compareInstants } from "../scope-contract.ts";
import type { DiscoverySnapshot } from "../scope-contract.ts";
import { ScopeDiscovery } from "./ScopeDiscovery.tsx";
import { ScopeImport } from "./ScopeImport.tsx";
import { ScopeReviewPanel } from "./ScopeReview.tsx";
import {
  administrativeAssessmentSchema, administrativeRecordsSchema, discoverySnapshotsSchema, scopeReviewSchema,
} from "./scope-api.ts";
import type { AdministrativeAssessment, AdministrativeRecord, ScopeReview } from "./scope-api.ts";
import { Badge, Icon, Panel, api } from "./shared.tsx";
import type { OperationRunner } from "./shared.tsx";

const assessmentListSchema = z.object({
  records: z.array(z.object({ id: z.string(), administrativeInventoryId: z.string().optional(), discoverySnapshotId: z.string().optional(),
    createdAt: z.string().optional() }).passthrough()),
}).passthrough();

const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const newestFirst = (a: DiscoverySnapshot, b: DiscoverySnapshot) => compareInstants(b.capturedAt, a.capturedAt);

export function ScopePanel({ busy, run }: { busy: string; run: OperationRunner }) {
  const [records, setRecords] = useState<AdministrativeRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loadError, setLoadError] = useState("");
  const [snapshots, setSnapshots] = useState<DiscoverySnapshot[]>([]);
  const [snapshotId, setSnapshotId] = useState("");
  const [snapshotError, setSnapshotError] = useState("");
  const [review, setReview] = useState<ScopeReview | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [reviewTick, setReviewTick] = useState(0);
  const [assessment, setAssessment] = useState<AdministrativeAssessment | null>(null);
  const [latestAssessment, setLatestAssessment] = useState<{ id: string; inventoryId?: string | undefined; snapshotId?: string | undefined } | undefined>();

  const currentRecord = records.find(record => record.id === selectedId);
  const orgOrigin = currentRecord ? new URL(currentRecord.manifest.orgUrl).origin : "";
  const environment = currentRecord?.manifest.environment ?? "";

  useEffect(() => {
    let alive = true;
    api("/administrative-inventories", administrativeRecordsSchema)
      .then(result => {
        if (!alive) return;
        const sorted = [...result.records].sort((a, b) => compareInstants(b.manifest.capturedAt, a.manifest.capturedAt));
        setRecords(sorted);
        setSelectedId(sorted[0]?.id ?? "");
      }, failure => { if (alive) setLoadError(message(failure)); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setSnapshots([]);
    setSnapshotError("");
    if (!orgOrigin) return () => { alive = false; };
    api(`/discovery-snapshots?orgUrl=${encodeURIComponent(orgOrigin)}&environment=${encodeURIComponent(environment)}`, discoverySnapshotsSchema)
      .then(result => {
        if (!alive) return;
        const sorted = [...result.records].sort(newestFirst);
        setSnapshots(sorted);
        setSnapshotId(current => sorted.some(row => row.id === current) ? current : "");
      }, failure => { if (alive) setSnapshotError(message(failure)); });
    return () => { alive = false; };
  }, [orgOrigin, environment]);

  useEffect(() => {
    let alive = true;
    setReviewError("");
    setReview(null);
    if (!selectedId) return () => { alive = false; };
    const query = `administrativeInventoryId=${encodeURIComponent(selectedId)}${snapshotId ? `&discoverySnapshotId=${encodeURIComponent(snapshotId)}` : ""}`;
    api(`/scope-review?${query}`, scopeReviewSchema)
      .then(result => { if (alive) setReview(result); }, failure => {
        if (!alive) return;
        setReview(null);
        setReviewError(message(failure));
      });
    return () => { alive = false; };
  }, [selectedId, snapshotId, reviewTick]);

  useEffect(() => {
    let alive = true;
    setLatestAssessment(undefined);
    if (!selectedId) return () => { alive = false; };
    api("/environment-assessments", assessmentListSchema).then(result => {
      if (!alive) return;
      const mine = result.records.filter(row => row.administrativeInventoryId === selectedId)
        .sort((a, b) => compareInstants(b.createdAt ?? "", a.createdAt ?? ""))[0];
      setLatestAssessment(current => current ?? (mine
        ? { id: mine.id, inventoryId: mine.administrativeInventoryId, snapshotId: mine.discoverySnapshotId } : undefined));
    }, () => undefined);
    return () => { alive = false; };
  }, [selectedId]);

  function select(id: string): void {
    setSelectedId(id);
    setSnapshotId("");
    setAssessment(null);
  }

  async function compare(id: string, snapshot: string): Promise<void> {
    const result = await api("/environment-assessments", administrativeAssessmentSchema,
      { administrativeInventoryId: id, ...(snapshot ? { discoverySnapshotId: snapshot } : {}) });
    setAssessment(result);
    setLatestAssessment({ id: result.id, inventoryId: id, snapshotId: snapshot || undefined });
    setSelectedId(id);
    setReviewTick(tick => tick + 1);
  }

  async function imported(record: AdministrativeRecord): Promise<void> {
    setRecords(current => [record, ...current.filter(row => row.id !== record.id)]);
    setSelectedId(record.id);
    setSnapshotId("");
    setAssessment(null);
    await compare(record.id, "");
  }

  async function captured(snapshot: DiscoverySnapshot): Promise<void> {
    setSnapshots(current => [snapshot, ...current.filter(row => row.id !== snapshot.id)].sort(newestFirst));
    setSnapshotId(snapshot.id);
  }

  const reviewMatchesSelection = review !== null && review.administrativeInventoryId === selectedId
    && (review.discoverySnapshotId ?? "") === snapshotId;
  const result = assessment?.assessment;
  const lists = result?.reconciliation;
  const signOff = assessment?.scopeSignOff;
  const differences = [
    ["Administrative sites missing from registered targets", lists?.missing ?? []],
    ["Registered targets absent from the administrative list", lists?.extra ?? []],
    ["Duplicate administrative identities", lists?.duplicateAdministrativeSites ?? []],
    ["Duplicate discovered site identities", lists?.duplicateDiscoveredSites ?? []],
    ["Duplicate registered target identities", lists?.duplicateRegisteredSites ?? []],
    ["Excluded sites", lists?.excluded ?? []],
    ["Hostname differences", lists?.hostnameDifferences ?? []],
    ...(lists?.unregistered ? [["Discovered sites not registered as targets", lists.unregistered] as const] : []),
  ] as const;

  return <>
    <Panel title="Administrative site scope" subtitle="Import a separately acquired site list and compare it with the current registered-target snapshot.">
      <div className="panel-body">
        <div className="banner warning"><Icon name="alert" /><div><strong>COMPARISON ONLY — NOT VERIFIED DISCOVERY</strong>
          <p>Imported lists remain operator-supplied. This comparison uses registered targets, their latest stored missions and any selected discovery snapshot;
            it does not authenticate the source. Sign-off is operator-attested: the approver identity is self-declared and not authenticated.
            PortalScope never makes this result authoritative.</p></div></div>
        {loadError && <p role="alert">Saved lists could not be loaded: {loadError}</p>}
        {records.length > 0 && <div className="actions">
          <label className="field">Saved administrative list<select aria-label="Saved administrative list" value={selectedId}
            onChange={event => select(event.target.value)}>{records.map(record => <option key={record.id} value={record.id}>
              {record.manifest.environment.toUpperCase()} / {record.manifest.sites.length} listed / {record.manifest.capturedAt}
            </option>)}</select></label>
          <button disabled={!!busy || !selectedId}
            onClick={() => void run("Comparing saved administrative list", () => compare(selectedId, snapshotId))}>Compare saved list</button>
        </div>}
        {currentRecord && <p className="small muted">Selected list: {currentRecord.id} / stored {currentRecord.receivedAt} / independent verification {currentRecord.independentVerification}.</p>}
        <ScopeImport busy={busy} run={run} onImported={imported} />
        {result && lists && <div className="panel-body">
          <div className="check-row"><div><h3>Supplied-evidence comparison</h3>
            <p>Assessment: {result.status}; wildcard status: {result.wildcardStatus}. Authoritative: no.</p>
            {result.wildcardStatus === "absent" && <p className="small muted">"absent" only means no wildcard was found in the supplied evidence; it is not proof of absence.</p>}</div>
            <Badge value={lists.status.toUpperCase()} /></div>
          <p>Administrative list: {result.counts.administrativeUnique} unique sites. Registered targets with resolved model compared: {result.counts.discoveredUnique}.
            Combined identity denominator: {result.counts.denominator}.</p>
          <ul className="scope-counts" aria-label="Administrative reconciliation counts">
            <li>Admin sites missing from registered targets: {result.counts.missing}</li>
            <li>Registered targets absent from admin list: {result.counts.extra}</li>
            {result.counts.unregistered !== undefined && <li>Discovered sites not registered as targets: {result.counts.unregistered}</li>}
            <li>Registered targets with unresolved model: {assessment.unresolvedTargets.length}</li>
            <li>Latest collections: {result.counts.collected}; complete inventories: {result.counts.complete}</li>
            <li>Failed: {result.counts.failed}; unassessed: {result.counts.unassessed}; excluded: {result.counts.excluded}</li>
          </ul>
          {signOff && <p className="small" aria-label="Scope sign-off state">Scope sign-off: <Badge value={signOff.state === "signed" ? "SIGNED / OPERATOR-ATTESTED" : signOff.state === "stale" ? "STALE" : "NONE"} />
            {signOff.state === "signed" && ` ${signOff.approverName ?? "unknown approver"}${signOff.approverRole ? ` (${signOff.approverRole})` : ""}${signOff.signedAt ? ` / ${signOff.signedAt}` : ""}; self-declared, not authenticated.`}
            {signOff.state === "stale" && " Evidence changed since sign-off; it no longer applies."}</p>}
          {!!assessment.unresolvedTargets.length && <p>Unresolved registered target IDs: {assessment.unresolvedTargets.join(", ")}</p>}
          {!!assessment.laterCollections?.length && <div className="banner warning" role="status">
            {assessment.laterCollections.length} referenced collection{assessment.laterCollections.length === 1 ? " has" : "s have"} changed or been superseded since this snapshot was recorded: {assessment.laterCollections.join(", ")}.</div>}
          {differences.map(([title, rows]) => <details key={title}><summary>{title} ({rows.length})</summary>
            {rows.length ? <ul>{rows.map((site, index) => <li key={`${site.dataModel}:${site.id}:${index}`}>
              {site.name} / {site.dataModel} / {site.id}{site.siteUrl ? ` / ${site.siteUrl}` : ""}
            </li>)}</ul> : <p className="small muted">None recorded in this comparison. That does not prove upstream scope completeness.</p>}
          </details>)}
          {!!result.reasons.length && <div><h3>Assessment limitations</h3><ul>{result.reasons.map((reason, index) => <li key={`${reason}:${index}`}>{reason}</li>)}</ul></div>}
          <p className="small muted">{assessment.notice}</p>
        </div>}
      </div>
    </Panel>
    {currentRecord && <>
      {snapshotError && <p className="small muted">Discovery snapshots could not be loaded: {snapshotError}</p>}
      <ScopeDiscovery busy={busy} run={run} inventory={currentRecord} snapshots={snapshots} selectedSnapshotId={snapshotId}
        onSelect={setSnapshotId} onCaptured={captured} />
      <ScopeReviewPanel busy={busy} run={run} inventoryId={currentRecord.id} snapshotId={snapshotId}
        review={reviewMatchesSelection ? review : null}
        loadError={reviewError} onChanged={async () => setReviewTick(tick => tick + 1)}
        latestAssessmentId={latestAssessment && latestAssessment.inventoryId === currentRecord.id
          && (latestAssessment.snapshotId ?? "") === snapshotId ? latestAssessment.id : undefined} />
    </>}
  </>;
}
