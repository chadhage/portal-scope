import { useState, type FormEvent } from "react";
import {
  ALLOWED_DISPOSITIONS, SIGN_OFF_STATEMENT, dispositionRecordSchema, scopeSignOffSchema, siteKeyOf,
  type DifferenceKind, type DispositionKind, type SiteKey,
} from "../scope-contract.ts";
import { dispositionRequestSchema, signOffRequestSchema, type ScopeReview } from "./scope-api.ts";
import { api, Badge, get, Panel, type OperationRunner } from "./shared.tsx";

export interface ScopeReviewProps {
  busy: string;
  run: OperationRunner;
  inventoryId: string;
  // "" = no discovery snapshot bound to the review.
  snapshotId: string;
  // GET /api/scope-review result for (inventoryId, snapshotId); null while loading or when none is selected.
  review: ScopeReview | null;
  // Set when GET /api/scope-review failed.
  loadError: string;
  // Newest stored environment assessment id for this inventory, if any (sent as reviewedAssessmentId).
  latestAssessmentId: string | undefined;
  // Called after a disposition or sign-off was recorded; the shell re-fetches the review.
  onChanged: () => Promise<void>;
}

const MIN_REASON = 10;

const DIFFERENCE_LABELS: Record<DifferenceKind, string> = {
  "missing-from-registration": "In the administrative list or discovery, but not registered in PortalScope (no collection)",
  "missing-from-discovery": "In the administrative list, but not found by discovery",
  "extra-to-administrative-list": "Found by discovery or registered, but not in the administrative list",
  "duplicate-identity": "Duplicate site identity",
  "hostname-difference": "Hostname differs between sources",
  "excluded-outcome": "Site was excluded from the collection outcome",
};

const KIND_HELP: Record<DispositionKind, string> = {
  "register-and-collect": "Register-and-collect is a pending action: it does NOT resolve the difference. The site still needs registration and collection.",
  inaccessible: "Inaccessible resolves the difference, but the site stays UNASSESSED and is never reported wildcard-absent.",
  excluded: "Excluded resolves the difference, but the site stays UNASSESSED and is never reported wildcard-absent.",
  duplicate: "Duplicate: the site is the same site as another; choose which one it duplicates.",
  "extra-confirmed": "Extra confirmed: the site is intentionally outside the administrative list.",
  "hostname-accepted": "Hostname accepted: the hostname difference is understood and acceptable.",
};

type DecisionInput = { site: SiteKey; difference: DifferenceKind; kind: DispositionKind; reason: string; recordedBy: string; duplicateOf?: SiteKey };

const siteLabel = (site: SiteKey) => `${site.dataModel}/${site.id}`;

function readable(error: { issues: { path: PropertyKey[]; message: string }[] }): Error {
  return new Error(error.issues.map(issue => `${issue.path.map(String).join(".") || "request"}: ${issue.message}`).join("; "));
}

function parseSiteKey(key: string): string {
  try {
    const [model, id] = JSON.parse(key) as [string, string];
    return `${model}/${id}`;
  } catch {
    return key;
  }
}

function DispositionForm({ difference, site, sites, recordedBy, onRecordedBy, disabled, submit }: {
  difference: DifferenceKind; site: SiteKey; sites: SiteKey[]; recordedBy: string; onRecordedBy: (value: string) => void;
  disabled: boolean; submit: (value: DecisionInput) => void;
}) {
  const allowed = ALLOWED_DISPOSITIONS[difference];
  const [kind, setKind] = useState<DispositionKind>(allowed[0]!);
  const [reason, setReason] = useState("");
  const [duplicateOf, setDuplicateOf] = useState("");
  const missing = MIN_REASON - reason.trim().length;
  const label = `${site.id} ${difference}`;
  const candidates = sites.filter(row => siteKeyOf(row) !== siteKeyOf(site));
  const target = candidates.find(row => siteKeyOf(row) === duplicateOf);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit({ site, difference, kind, reason: reason.trim(), recordedBy: recordedBy.trim(), ...(kind === "duplicate" && target ? { duplicateOf: target } : {}) });
    setReason("");
  };
  return <form className="scope-disposition-form" onSubmit={onSubmit}>
    <label className="field">Decision<select aria-label={`Decision for ${label}`} value={kind} onChange={event => setKind(event.target.value as DispositionKind)}>
      {allowed.map(option => <option key={option} value={option}>{option}</option>)}
    </select></label>
    <small className="muted">{KIND_HELP[kind]}</small>
    {kind === "duplicate" && <label className="field">Duplicate of
      <select aria-label={`Duplicate of for ${label}`} required value={duplicateOf} onChange={event => setDuplicateOf(event.target.value)}>
        <option value="">Select a site</option>
        {candidates.map(row => <option key={siteKeyOf(row)} value={siteKeyOf(row)}>{siteLabel(row)}</option>)}
      </select></label>}
    <label className="field">Reason
      <textarea aria-label={`Reason for ${label}`} required minLength={MIN_REASON} maxLength={1000} rows={2} value={reason} onChange={event => setReason(event.target.value)} />
      <small>{missing > 0 ? `${missing} more character${missing === 1 ? "" : "s"} required (minimum ${MIN_REASON}).` : "Reason length is sufficient."}</small>
    </label>
    <label className="field">Decided by
      <input aria-label={`Decided by for ${label}`} required maxLength={256} value={recordedBy} onChange={event => onRecordedBy(event.target.value)} />
    </label>
    <button className="primary" type="submit" disabled={disabled || missing > 0 || !recordedBy.trim() || (kind === "duplicate" && !target)}>Record decision</button>
  </form>;
}

export function ScopeReviewPanel({ busy, run, inventoryId, snapshotId, review, loadError, latestAssessmentId, onChanged }: ScopeReviewProps) {
  const [recordedBy, setRecordedBy] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [approverName, setApproverName] = useState("");
  const [approverRole, setApproverRole] = useState("");

  const recordDecision = (value: DecisionInput) =>
    run("Recording site decision", async () => {
      const parsed = dispositionRequestSchema.safeParse({
        administrativeInventoryId: inventoryId,
        ...(snapshotId ? { discoverySnapshotId: snapshotId } : {}),
        disposition: value,
      });
      if (!parsed.success) throw readable(parsed.error);
      await api("/scope-dispositions", dispositionRecordSchema, parsed.data);
      await onChanged();
    });

  const recordSignOff = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = get(form, "approverName");
    const role = get(form, "approverRole");
    run("Recording scope sign-off", async () => {
      if (!name || !role) throw new Error("Approver name and approver role are required.");
      if (!review) throw new Error("Load the site scope review before signing off.");
      if (!confirmed) throw new Error("Confirm the sign-off statement before signing off.");
      const parsed = signOffRequestSchema.safeParse({
        administrativeInventoryId: inventoryId,
        ...(snapshotId ? { discoverySnapshotId: snapshotId } : {}),
        approverName: name, approverRole: role, statement: SIGN_OFF_STATEMENT, expectedDigest: review.digest,
        ...(latestAssessmentId ? { reviewedAssessmentId: latestAssessmentId } : {}),
      });
      if (!parsed.success) throw readable(parsed.error);
      await api("/scope-signoffs", scopeSignOffSchema, parsed.data);
      setConfirmed(false);
      await onChanged();
    });
  };

  if (loadError) {
    return <Panel title="Site scope review and sign-off"><div className="panel-body"><div className="banner bad" role="alert">{loadError}</div></div></Panel>;
  }
  if (!review) {
    return <Panel title="Site scope review and sign-off"><div className="panel-body"><p className="muted">No site scope review is loaded. Select an administrative site list to review its differences.</p></div></Panel>;
  }

  const effective = new Map(review.effectiveDispositions.map(row => [`${siteKeyOf(row.disposition.site)}|${row.disposition.difference}`, row]));
  const resolvedCount = review.differences.filter(row => {
    const record = effective.get(`${siteKeyOf(row.site)}|${row.difference}`);
    return record && record.disposition.kind !== "register-and-collect";
  }).length;
  const unresolvedCount = review.differences.length - resolvedCount;
  const unassessed = new Map<string, string>();
  for (const row of review.unassessedSites) unassessed.set(siteKeyOf(row.site), `${siteLabel(row.site)}: ${row.reason}`);
  for (const key of review.unassessedSiteKeys) if (!unassessed.has(key)) unassessed.set(key, parseSiteKey(key));
  const unassessedCount = unassessed.size;
  const allSites = new Map<string, SiteKey>();
  for (const row of review.differences) allSites.set(siteKeyOf(row.site), row.site);
  for (const row of review.registeredTargets) {
    if (row.dataModel === "standard" || row.dataModel === "enhanced") {
      const site: SiteKey = { id: row.siteId, dataModel: row.dataModel };
      allSites.set(siteKeyOf(site), site);
    }
  }
  const siteOptions = [...allSites.values()].sort((a, b) => siteLabel(a).localeCompare(siteLabel(b)));
  const reasons = [...review.blockers, ...(review.readiness.ready ? [] : review.readiness.reasons)];
  const incomplete = review.discovery.status.toLowerCase() !== "complete";
  const state = review.signOffState;
  const canSign = (state === "ready" || state === "stale") && reasons.length === 0;
  const latest = review.latestSignOff;

  return <Panel title="Site scope review and sign-off" subtitle="Per-site differences between the administrative list, discovery and registered targets need a recorded decision before sign-off.">
    <div className="panel-body">
      <p>{review.differences.length} difference{review.differences.length === 1 ? "" : "s"} reviewed: {unresolvedCount} unresolved, {resolvedCount} resolved; {unassessedCount} site{unassessedCount === 1 ? "" : "s"} unassessed.</p>
      <div className="scope-counts">
        <span>Differences: <strong>{review.differences.length}</strong></span>
        <span>Unresolved: <strong>{unresolvedCount}</strong></span>
        <span>Resolved: <strong>{resolvedCount}</strong></span>
        <span>Unassessed sites: <strong>{unassessedCount}</strong></span>
        <span>Orphaned decisions: <strong>{review.orphaned}</strong></span>
        <span>Discovery: {incomplete
          ? <span className="badge warn">{review.discovery.status.toUpperCase()} (warning)</span>
          : <Badge value={review.discovery.status.toUpperCase()} />}</span>
      </div>
      {incomplete && review.discovery.reason && <div className="banner warn">Discovery: {review.discovery.reason}</div>}
      {review.orphaned > 0 && <p className="muted">{review.orphaned} earlier decision{review.orphaned === 1 ? "" : "s"} no longer match a current difference; they are informational only.</p>}

      <div className="table-wrap">
        <table aria-label="Per-site differences">
          <caption className="muted">Each difference needs its own decision. A later decision supersedes an earlier one.</caption>
          <thead><tr><th>Site</th><th>Difference</th><th>Current decision</th><th>Action</th></tr></thead>
          <tbody>
            {review.differences.length === 0 && <tr><td colSpan={4} className="muted">No differences were found.</td></tr>}
            {review.differences.map(row => {
              const record = effective.get(`${siteKeyOf(row.site)}|${row.difference}`);
              const decision = record?.disposition;
              return <tr key={`${siteKeyOf(row.site)}|${row.difference}`}>
                <td><strong>{row.site.id}</strong><br /><span className="muted">{row.site.dataModel}</span></td>
                <td>{DIFFERENCE_LABELS[row.difference]}<br /><span className="muted">{row.difference}</span></td>
                <td>{record && decision ? <>
                  <strong>{decision.kind}</strong>
                  {decision.kind === "register-and-collect" && <> <span className="badge bad">UNRESOLVED (pending registration)</span></>}
                  {decision.duplicateOf && <><br />duplicate of {siteLabel(decision.duplicateOf)}</>}
                  <br />{decision.reason}
                  <br /><span className="muted">by {decision.recordedBy} · decision #{record.sequence}</span>
                </> : <span className="badge bad">UNRESOLVED</span>}</td>
                <td><DispositionForm difference={row.difference} site={row.site} sites={siteOptions} recordedBy={recordedBy}
                  onRecordedBy={setRecordedBy} disabled={Boolean(busy)} submit={recordDecision} /></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>

      {(reasons.length > 0 || review.unresolvedTargets.length > 0) && <section aria-label="Not ready for sign-off">
        <h3>Not ready for sign-off</h3>
        <ul>{reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
        {review.unresolvedTargets.length > 0 && <>
          <p>Registered targets whose data model is unresolved:</p>
          <ul>{review.unresolvedTargets.map(target => <li key={target.targetId}>{target.name} ({target.siteId})</li>)}</ul>
        </>}
      </section>}

      <section aria-label="Unassessed sites">
        <h3>Unassessed sites</h3>
        {unassessedCount === 0 ? <p className="muted">{unresolvedCount === 0
          ? "No sites are currently unassessed."
          : "No site has been recorded as unassessed, but sites named in unresolved differences have not been assessed either."}</p> : <>
          <p>These sites are outside any wildcard-absent conclusion: they are never reported wildcard-absent.</p>
          <ul>{[...unassessed].map(([key, label]) => <li key={key}>{label}</li>)}</ul>
          {unresolvedCount > 0 && <p className="muted">Sites named in unresolved differences have not been assessed either.</p>}
        </>}
        {review.otherSnapshotDispositions.length > 0 && <p className="muted">
          {review.otherSnapshotDispositions.length} decision{review.otherSnapshotDispositions.length === 1 ? " was" : "s were"} recorded against a different snapshot; informational only, not effective for this review.</p>}
      </section>

      <section aria-label="Scope sign-off">
        <h3>Scope sign-off</h3>
        <p className="muted">The approver identity is self-declared and not authenticated. A sign-off is an operator attestation about the site lists and decisions, not proof that the lists are complete, and it never makes PortalScope's result authoritative.</p>
        {state === "signed" && latest && <div className="banner good" role="status">Signed off by {latest.approverName} ({latest.approverRole}) at {latest.signedAt}. Digest <code title={latest.scopeDigest}>{latest.scopeDigest.slice(0, 12)}</code>.</div>}
        {state === "stale" && <div className="banner warn" role="alert">The evidence changed since the last sign-off (lists, registered targets or decisions). The earlier sign-off no longer applies and a re-sign is required.</div>}
        {!canSign && state !== "signed" && <div className="banner warn">Sign-off is disabled until the items under "Not ready for sign-off" are resolved.</div>}
        {state !== "signed" && <form className="form-grid" onSubmit={recordSignOff}>
          <label className="field">Approver name
            <input name="approverName" required maxLength={256} value={approverName} onChange={event => setApproverName(event.target.value)} disabled={!canSign} /></label>
          <label className="field">Approver role
            <input name="approverRole" required maxLength={256} value={approverRole} onChange={event => setApproverRole(event.target.value)} disabled={!canSign} /></label>
          <label className="check-row full">
            <input type="checkbox" name="statement" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={!canSign} />
            <span>{SIGN_OFF_STATEMENT}</span></label>
          <div className="full"><button className="primary" type="submit" disabled={!canSign || Boolean(busy) || !confirmed || !approverName.trim() || !approverRole.trim()}>Record scope sign-off</button></div>
        </form>}
        {review.signOffs.length > 0 && <div className="table-wrap">
          <table aria-label="Scope sign-off history">
            <caption className="muted">Previous scope sign-offs for this administrative list.</caption>
            <thead><tr><th>Signed at</th><th>Approver</th><th>Role</th><th>Digest</th></tr></thead>
            <tbody>{review.signOffs.map(row => <tr key={row.id}>
              <td>{row.signedAt}</td><td>{row.approverName}</td><td>{row.approverRole}</td>
              <td><code title={row.scopeDigest}>{row.scopeDigest.slice(0, 12)}</code></td></tr>)}</tbody>
          </table>
        </div>}
      </section>
    </div>
  </Panel>;
}
