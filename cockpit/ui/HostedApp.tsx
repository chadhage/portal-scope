import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { missionSchema, resolutionSchema, targetSchema } from "../types.ts";
import type { Mission } from "../types.ts";
import { Brand, DisclaimerNotice } from "./App.tsx";

const hostedState = z.object({
  profile: z.enum(["analysis", "browser-verification"]),
  authorization: z.enum(["delegated", "application"]),
  targets: z.array(z.object({ id: z.string(), name: z.string(), orgUrl: z.string(), siteUrl: z.string(), connected: z.boolean() })),
  missions: z.array(z.object({ id: z.string().uuid(), target: targetSchema, status: z.string(), createdAt: z.string() })),
  incompleteHistory: z.boolean(),
});
type State = z.infer<typeof hostedState>;
const active = (mission: Mission | null) => !!mission &&
  ["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"].includes(mission.status);
const fileField = (form: FormData, key: string) => {
  const value = form.get(key);
  return value instanceof File && value.size ? value : undefined;
};
async function call<T>(path: string, schema: z.ZodType<T>, data?: unknown): Promise<T> {
  const response = await fetch(`/api/hosted${path}`, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
    ...(data === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    const reason = response.headers.get("content-type")?.includes("application/json")
      ? z.object({ error: z.string() }).safeParse(await response.json()) : undefined;
    throw new Error(reason?.success ? reason.data.error : `PortalScope request denied (HTTP ${response.status}). Check your invitation or sign in again.`);
  }
  return schema.parse(await response.json());
}

export function HostedApp() {
  const [state, setState] = useState<State | null>(null);
  const [mission, setMission] = useState<Mission | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = state?.targets.find(item => item.id === selected);
  const id = mission?.id;
  const polling = active(mission);
  const refresh = async () => setState(await call("/state", hostedState));
  const message = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason));
  async function run(operation: () => Promise<void>) {
    setError("");
    setBusy(true);
    try { await operation(); }
    catch (reason) { message(reason); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh().catch(message); }, []);
  useEffect(() => {
    if (!id || !polling) return;
    let current = true;
    async function poll() {
      try {
        const next = await call(`/missions/${id}`, missionSchema);
        if (!current) return;
        setMission(next);
        if (!active(next)) await refresh();
      } catch (reason) { if (current) message(reason); }
    }
    const timer = setInterval(() => void poll(), 2500);
    return () => { current = false; clearInterval(timer); };
  }, [id, polling]);
  const open = async (missionId: string) => setMission(await call(`/missions/${missionId}`, missionSchema));
  const create = async (input: unknown) => {
    setMission(await call("/missions", missionSchema, input));
  };
  const action = async (input: unknown) => {
    if (id) setMission(await call(`/missions/${id}`, missionSchema, input));
  };
  const submitSource = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      if (!target?.connected) throw new Error("Select and connect to an approved Dataverse target first.");
      const files = form.getAll("source").filter((file): file is File => file instanceof File && !!file.name);
      if (!files.length || files.length > 250 || files.some(file => file.size > 512 * 1024) ||
          files.reduce((total, file) => total + file.size, 0) > 2 * 1024 * 1024) {
        throw new Error("Select 1–250 source files, at most 512 KiB per file and 2 MiB in total.");
      }
      await create({ mode: "live", targetId: target.id, files: await Promise.all(files.map(async file =>
        ({ path: file.webkitRelativePath || file.name, text: await file.text() }))) });
    });
  };
  const needsDeclaration = !!mission?.plan?.changes.length && !mission.external;
  const canVerify = !!mission && !!mission.plan && !mission.plan.exceptions.length &&
    (needsDeclaration ? mission.status === "READY" : ["READY", "VERIFIED", "CONFIG_VERIFIED", "FAILED"].includes(mission.status));
  const submitVerify = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const session = fileField(form, "storageState");
      const journey = fileField(form, "journey");
      if (session && session.size > 512 * 1024 || journey && journey.size > 64 * 1024) throw new Error("The browser input file is too large.");
      const note = String(form.get("note") ?? "").trim();
      const roleIds = String(form.get("roleIds") ?? "").trim().split(/[\s,]+/).filter(Boolean);
      await action({ action: "verify", roleIds, ...(session ? { storageState: JSON.parse(await session.text()) as unknown } : {}),
        ...(journey ? { journey: JSON.parse(await journey.text()) as unknown } : {}),
        ...(note ? { declaration: { planHash: mission?.plan?.hash, note, confirmed: form.get("confirmed") === "on",
          ...(form.get("production") ? { productionConfirmation: form.get("production") } : {}) } } : {}) });
    });
  };

  return <div className="app-frame"><header className="topbar"><Brand /><div className="actions">
    <span>Invite-only hosted pilot</span><button disabled={busy} onClick={() => void run(async () => {
      await call("/logout", z.object({ signedOut: z.literal(true) }), {}); window.location.assign("/.auth/logout");
    })}>Sign out</button></div></header>
    <main className="hosted-content">
      <section className="panel"><div className="panel-header"><div><h1>Power Pages column analysis</h1>
        <p>Browser-only access. No live updates or production sign-off.</p></div></div>
        <div className="panel-body stack">
          {error && <p className="notice bad" role="alert">{error}</p>}
          {state?.incompleteHistory && <p role="status">Mission history is incomplete. Do not rely on it for sign-off.</p>}
          <div className="actions">
            <button disabled={!state || busy || polling} onClick={() => void run(() => create({ mode: "synthetic" }))}>Try synthetic mission</button>
            <button disabled={busy} onClick={() => void run(refresh)}>Refresh</button>
          </div>
          {state && <p>{state.profile === "analysis" ? "Read-only analysis and configuration read-back" : "Read-only analysis and hosted browser verification"}
            {" · "}{state.authorization === "delegated" ? "Delegated Dataverse sign-in" : "Dataverse application identity"}</p>}
        </div>
      </section>
      {state && <section className="panel"><div className="panel-header"><h2>Start live analysis</h2></div>
        <form className="panel-body stack" onSubmit={submitSource}>
          {state.targets.length === 0 && <p>Your invitation does not include access to any live target.</p>}
          <label className="field">Approved target<select required value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Select a target</option>{state.targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {target && <p className="muted">{target.orgUrl} · {target.siteUrl}</p>}
          {target && state.authorization === "delegated" && !target.connected && <div>
            <button type="button" disabled={busy || polling} onClick={() => void run(async () => {
              const { url } = await call("/authorization", z.object({ url: z.url() }), { targetId: target.id });
              if (new URL(url).origin !== "https://login.microsoftonline.com") throw new Error("Invalid authorization endpoint.");
              window.location.assign(url);
            })}>Connect to Dataverse</button></div>}
          <label className="field">Dedicated website source folder<input name="source" type="file" multiple required
            ref={input => { input?.setAttribute("webkitdirectory", ""); }} />
            <small>Upload only approved source. Do not include credentials, dependency trees, or tests. Limit: 250 files and 2 MiB.</small></label>
          <div><button className="primary" disabled={!target?.connected || busy || polling}>Collect and plan</button></div>
        </form>
      </section>}
      {!!state?.missions.length && <section className="panel"><div className="panel-header"><h2>Your mission history</h2></div>
        <div className="panel-body actions">{state.missions.map(item => <button key={item.id} disabled={busy || polling}
          onClick={() => void run(() => open(item.id))}>{item.target.name} · {item.status} · {new Date(item.createdAt).toLocaleString()}</button>)}</div>
      </section>}
      {mission && <section className="panel"><div className="panel-header"><div><h2>{mission.target.name}</h2>
        <p aria-live="polite">{mission.mode === "synthetic" ? "Synthetic" : "Live, read-only"} · {mission.status}</p></div>
        <div className="actions"><a href={`/api/hosted/missions/${mission.id}/evidence`} download={`portalscope-${mission.id}.json`}>Download evidence</a>
          <a href={`/api/hosted/missions/${mission.id}/report`} download={`portalscope-${mission.id}-report.html`}>Download printable CAB report</a></div></div>
        <div className="panel-body stack">
          {mission.error && <p role="alert">{mission.error}</p>}
          {mission.plan && <>
            <h3>Proposed settings</h3>
            {mission.plan.changes.length ? <ul>{mission.plan.changes.map(change => <li key={change.settingId}>
              <code>{change.name}</code>: <code>{change.before}</code> → <code>{change.after}</code></li>)}</ul> : <p>No settings changes proposed.</p>}
            {mission.plan.exceptions.length > 0 && <>
              <h3>Blocking findings</h3><ul>{mission.plan.exceptions.map(finding =>
                <li key={finding.id}>{finding.message}{finding.callId && <> · Call <code>{finding.callId}</code></>}</li>)}</ul>
              <details><summary>Source-bound call IDs and hashes</summary><ul>{mission.scan?.calls.map(callSite =>
                <li key={callSite.id}><code>{callSite.id}</code> · <code>{callSite.sourceHash}</code></li>)}</ul></details>
              <form className="stack" onSubmit={event => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void run(() => action({ action: "resolve", resolution: resolutionSchema.parse(JSON.parse(String(form.get("review")))) }));
              }}>
                <label className="field">Source-bound review JSON<textarea name="review" required /></label>
                <div><button disabled={busy || polling}>Record review</button></div>
              </form>
            </>}
            {mission.mode === "synthetic" && mission.status === "READY" && <div><button disabled={busy || polling}
              onClick={() => void run(() => action({ action: "simulate", planHash: mission.plan?.hash }))}>Approve synthetic simulation</button></div>}
            {mission.mode === "live" && canVerify && !polling && <form key={mission.id} className="stack" onSubmit={submitVerify}>
              <h3>Read-only verification</h3>
              {needsDeclaration && <>
                <label className="field">Describe the exact settings applied externally<textarea name="note" required minLength={12} maxLength={2000} /></label>
                <label><input name="confirmed" type="checkbox" required /> I confirm the reviewed settings were applied externally.</label>
                {mission.target.environment === "prod" && <label className="field">Type APPLY PROD {mission.target.siteId}
                  <input name="production" required /></label>}
              </>}
              {state?.profile === "browser-verification" && <>
                <label className="field">Approved, host-scoped Playwright session (optional)<input type="file" name="storageState" accept=".json" />
                  <small>Credentials stay in memory for this run. If policy forbids session export, do not upload a session.</small></label>
                <label className="field">Declared web role IDs (optional)<input name="roleIds" placeholder="Comma-separated role UUIDs" /></label>
                <label className="field">Read-only journey JSON (optional)<input name="journey" type="file" accept=".json" /></label>
              </>}
              <div><button disabled={busy}>Run verification</button></div>
            </form>}
          </>}
          {mission.verification && <div><h3>Recorded verification</h3><ul>{mission.verification.runtime.map((check, index) =>
            <li key={index}><strong>{check.status} · {check.name}</strong>: {check.message}</li>)}</ul></div>}
          <ol>{mission.events.map((event, index) => <li key={index}>{event.message}</li>)}</ol>
        </div>
      </section>}
    </main><DisclaimerNotice hosted />
  </div>;
}
