import { useEffect, useState } from "react";
import { z } from "zod";
import { missionSchema } from "../types.ts";
import type { Mission, MissionSummary, Target } from "../types.ts";
import type { CallSite } from "../../core/types.ts";
import { api } from "./shared.tsx";
import type { OperationRunner } from "./shared.tsx";

type SourceKind = "existing" | "git" | "site";
interface Props {
  targets: Target[];
  missions: MissionSummary[];
  mission: Mission | null;
  selectedId: string;
  busy: string;
  run: OperationRunner;
  onSelect: (id: string) => void;
  onCollect: (target: Target) => void;
  onConnect: (kind: SourceKind) => void;
  onInspect: (call: CallSite) => void;
  onDecisionGuide: () => void;
}

export function WorkspaceWizard({ targets, missions, mission, selectedId, busy, run, onSelect, onCollect, onConnect, onInspect, onDecisionGuide }: Props) {
  const [remotes, setRemotes] = useState<string[]>([]);
  useEffect(() => { setRemotes([]); }, [mission?.id]);
  const row = mission?.id === selectedId ? mission : null;
  const plan = row?.plan;
  const local = row?.local;
  const applied = local?.state === "APPLIED" || local?.state === "NO_CHANGES";
  const noChanges = !!plan && !plan.changes.length && !plan.exceptions.length && ["READY", "CONFIG_VERIFIED"].includes(row?.status ?? "");
  const reviewed = plan?.changes.filter(change => local?.reviews.some(review =>
    review.planHash === plan.hash && review.settingId === change.settingId)).length ?? 0;
  const running = row && ["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"].includes(row.status);

  function action(name: string, payload: unknown, label: string) {
    if (!row) return;
    run(label, async () => { await api(`/missions/${row.id}/local/${name}`, missionSchema, payload); });
  }

  return <div className="guided">
    <div className="page-heading"><div><p className="eyebrow">Guided workflow</p><h1>Review the Web API wildcard</h1>
      <p>Prepare source, analyze and review, apply locally, then verify. No changes are deployed to Power Pages.</p></div>
      <button className="ghost" onClick={onDecisionGuide}>Open the optional decision guide</button></div>
    <nav aria-label="Workflow steps"><ol className="scope-counts">
      <li>1. Source and connection</li><li>2. Analyze and review</li><li>3. Apply locally</li><li>4. Verify and finish</li>
    </ol></nav>
    {!row && <section className="panel"><div className="panel-header"><div><h2>1. Choose your source</h2>
      <p>Choose a dedicated local working directory before analysis. Existing files are not overwritten.</p></div></div>
      <div className="panel-body"><div className="actions">
        <button className="primary" disabled={!!busy} onClick={() => onConnect("existing")}>Use my local source</button>
        <button disabled={!!busy} onClick={() => onConnect("git")}>Clone a Git repository</button>
        <button disabled={!!busy} onClick={() => onConnect("site")}>Download from Power Pages</button>
      </div>
      <p className="small muted">Site download requires a separate Power Platform CLI sign-in. Downloaded content may not include original SPA source or external callers.</p>
      {targets.length > 0 && <><h3>Continue existing work</h3>{targets.map(target => {
        const latest = missions.find(item => item.target.id === target.id && item.mode === "live");
        return <div className="guided-row" key={target.id}><div><strong>{target.name}</strong><p>{target.sourcePath ?? "No local source path"}</p></div>
          <div className="actions">{latest && <button disabled={!!busy} onClick={() => onSelect(latest.id)}>Open latest analysis</button>}
            <button disabled={!!busy} onClick={() => onCollect(target)}>Analyze again</button></div></div>;
      })}</>}
      {selectedId && <p role="status">Loading analysis...</p>}
    </div></section>}
    {row && <section className="panel"><div className="panel-header"><div><h2>2. Analyze and review</h2>
      <p>{row.target.name} / {row.target.environment} / {row.target.sourcePath ?? "source unavailable"}</p></div>
      <button disabled={!!busy} onClick={() => onSelect("")}>Choose different source</button></div>
      <div className="panel-body">
        {row.mode === "synthetic" && <p><strong>SYNTHETIC:</strong> this example cannot modify a real working directory.</p>}
        {running && <p role="status">Analysis is running: {row.status}.</p>}
        {row.error && <p role="alert">{row.error}</p>}
        <p>{row.scan?.files.length ?? 0} files analyzed; {row.scan?.calls.length ?? 0} caller occurrences found.
          External callers, excluded files and dynamic behavior may not be represented.</p>
        <p>Wildcard settings: {row.inventory?.settings.filter(setting => /\/fields$/i.test(setting.name) && setting.value.includes("*")).length ?? 0}.
          A wildcard setting is replaced by a list of columns, not by renaming a page field.</p>
        {!!plan?.exceptions.length && <div className="banner"><div><strong>{plan.exceptions.length} findings block local apply</strong>
          {plan.exceptions.map(exception => <p key={exception.id}>{exception.code}: {exception.message}{" "}
            {exception.callId && row.scan?.calls.find(call => call.id === exception.callId) &&
              <button onClick={() => onInspect(row.scan!.calls.find(call => call.id === exception.callId)!)}>Review caller</button>}</p>)}</div></div>}
        {row.scan?.calls.map(call => <details key={call.id}><summary>{call.file}:{call.line} / {row.resolutions.some(review => review.callId === call.id) ? "REVIEWED" : call.status}</summary>
          <p>{call.method ?? "Unknown method"} {call.url ?? "Dynamic request"}</p>
          <p>{Object.entries(call.columns).map(([table, columns]) => `${table}: ${columns.join(", ")}`).join("; ")}</p>
          <button disabled={!!busy || !["READY", "BLOCKED"].includes(row.status)} onClick={() => onInspect(call)}>Inspect and review caller</button></details>)}
        {plan?.changes.map(change => {
          const review = local?.reviews.find(item => item.settingId === change.settingId && item.planHash === plan.hash);
          const selected = new Set(review?.columns ?? change.after.split(","));
          const table = row.inventory?.tables.find(item => item.logicalName === change.table);
          const canReview = row.mode === "live" && row.status === "READY" && !plan.exceptions.length &&
            (!local || local.state === "REVIEWING") && !busy;
          return <form key={`${change.settingId}:${review?.reviewedAt ?? plan.hash}`} className="guided-card" onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            action("review", { confirmed: true, planHash: plan.hash, settingId: change.settingId, columns: form.getAll("columns") }, "Saving column review");
          }}><h3>{change.name} / {review ? "REVIEWED" : "NEEDS REVIEW"}</h3>
            <p>Current: <code>{change.before}</code>. Suggested: <code>{change.after}</code>.</p>
            <p className="small muted">Select the valid columns you need. Apply requires coverage of analyzed callers; external callers may need additional columns.</p>
            <details><summary>Observed column evidence ({change.evidence.length})</summary>
              {change.evidence.map((evidence, index) => <p key={`${evidence.callId}:${evidence.column}:${index}`}>
                {evidence.column} / {evidence.file}:{evidence.line} / {evidence.kind}</p>)}</details>
            <fieldset disabled={!canReview}><legend>Columns from table metadata</legend>
              {table?.attributes.map(column => <label className="checkbox" key={column}><input type="checkbox" name="columns" value={column}
                defaultChecked={selected.has(column)} />{column}{change.after.split(",").includes(column) ? " (suggested)" : ""}</label>)}
              <label className="checkbox"><input type="checkbox" required />I reviewed the selected columns and understand the coverage limits.</label>
              <button type="submit">Save review</button>
            </fieldset></form>;
        })}
        {plan && !plan.changes.length && <p>No automatically actionable setting change was identified. Check findings and source coverage.</p>}
      </div></section>}
    {row && plan && <section className="panel"><div className="panel-header"><div><h2>3. Apply locally</h2>
      <p>Reviewed {reviewed}/{plan.changes.length} settings. Only an unambiguous exported setting file with matching ID, name and current value can be edited.</p></div></div>
      <div className="panel-body">
        {!!plan.changes.length && (!local || local.state === "REVIEWING") && <form onSubmit={event => {
          event.preventDefault(); action("apply", { confirmed: true, planHash: plan.hash }, "Applying local settings");
        }}><label className="checkbox"><input type="checkbox" required />I approve these local file changes; this does not deploy them.</label>
          <button className="primary" disabled={!!busy || row.mode !== "live" || row.status !== "READY" ||
            !!plan.exceptions.length || !plan.changes.length || reviewed !== plan.changes.length}>Apply changes locally</button></form>}
        {local?.state === "APPLYING" && <p>Application was interrupted or is in progress. Inspect the working directory before any further action.</p>}
        {local?.state === "PARTIAL" && <div role="alert"><p>Application was interrupted or partial. Files may have changed without being recorded. Inspect the working directory and Git diff before analyzing again.</p>
          <button disabled={!!busy || !targets.some(target => target.id === row.target.id)} onClick={() => onCollect(row.target)}>Analyze again after inspection</button></div>}
        {local?.files.map(file => <p key={file.path}>{file.path}: {file.name} = {file.value}</p>)}
      </div></section>}
    {row && (applied || noChanges) && <section className="panel"><div className="panel-header"><div><h2>4. Verify and finish</h2>
      <p>Local verification checks file hashes and scanner coverage only. It does not test the deployed site, authorization or all runtime paths.</p></div></div>
      <div className="panel-body"><div className="actions">
        <button disabled={!!busy} onClick={() => action("verify", { confirmed: true }, "Verifying local files")}>Verify local files</button>
        <span>{local?.verifiedAt ? `Local files verified ${new Date(local.verifiedAt).toLocaleString()}` : "Not yet verified"}</span></div>
      {!!local?.files.length && <><form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget);
        action("commit", { confirmed: true, message: form.get("message") }, "Committing reviewed files");
      }}><h3>Optional: commit</h3><p className="small muted">Only edited setting files are staged. An untracked file is committed in full; other files are not included.</p>
        <label>Commit message<input name="message" required maxLength={200} defaultValue="Update reviewed Power Pages site settings" /></label>
        <label className="checkbox"><input type="checkbox" required />I reviewed the files and want to commit them.</label>
        <button disabled={!!busy || !local.verifiedAt || !!local.commit}>Commit changes</button>{local.commit && <p>Commit: <code>{local.commit}</code></p>}</form>
      <h3>Optional: push</h3><p className="small muted">Push explicitly sends the current branch to the selected remote. No force push is used.</p>
      <button disabled={!!busy || !local.commit} onClick={() => run("Loading remotes", async () => {
        const result = await api(`/missions/${row.id}/local/remotes`, z.object({ remotes: z.array(z.string()) }));
        setRemotes(result.remotes);
      })}>Find Git remotes</button>
      {!!remotes.length && <form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget);
        action("push", { confirmed: true, remote: form.get("remote") }, "Pushing current branch");
      }}><label>Remote<select name="remote">{remotes.map(remote => <option key={remote}>{remote}</option>)}</select></label>
        <label className="checkbox"><input type="checkbox" required />I confirm this push to the selected remote.</label>
        <button disabled={!!busy || !local.commit}>Push changes</button></form>}
      {local.pushedAt && <p>Push recorded {new Date(local.pushedAt).toLocaleString()}.</p>}</>}
      <form onSubmit={event => { event.preventDefault(); action("complete", { confirmed: true }, "Recording completion"); }}>
        <h3>Declare done</h3><label className="checkbox"><input type="checkbox" required />I declare my local review complete; deployment and runtime coverage are not implied.</label>
        <button className="primary" disabled={!!busy || !local?.verifiedAt}>Declare done</button>
        {local?.completedAt && <p>Local completion declared {new Date(local.completedAt).toLocaleString()}.</p>}</form>
      </div></section>}
  </div>;
}
