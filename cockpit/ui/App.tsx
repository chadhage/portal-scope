import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { z } from "zod";
import {
  inventorySchema as baseInventorySchema, journeyDtoSchema, journeySchema, missionSchema as baseMissionSchema, profileSchema, sitesSchema, stateSchema,
  missionIsActive, missionReachedReview, summarize, targetInputSchema, targetSchema, targetUpdateInputSchema,
} from "../types.ts";
import type { Mission, Phase, Target } from "../types.ts";
import type { CallSite } from "../../core/types.ts";
import { sourceProvenanceSchema } from "../../core/qualification.ts";
import { ApiError, Badge, Field, Icon, Panel, api, get, icons, keyName } from "./shared.tsx";
import type { OperationRunner } from "./shared.tsx";
import { ScopePanel } from "./ScopePanel.tsx";
import { GuidedMode } from "./GuidedMode.tsx";
import { WorkspaceWizard } from "./WorkspaceWizard.tsx";
import { initialFlow } from "./guided.ts";
import type { GuidedFlow } from "./guided.ts";

const missionSchema = baseMissionSchema.and(z.object({
  inventory: baseInventorySchema.optional(),
  scan: z.object({ provenance: sourceProvenanceSchema.optional() }).optional(),
}));
const cockpitStateSchema = stateSchema.and(z.object({
  historyDiagnostics: z.array(z.object({
    missionId: z.string(), filename: z.string(), code: z.string(), message: z.string(),
  })),
}));
type CockpitState = z.infer<typeof cockpitStateSchema>;
const targetDeletionSchema = z.object({
  deleted: z.literal(true), targetId: z.string().uuid(), missionsDeleted: z.number().int().nonnegative(),
  profilesDeleted: z.number().int().nonnegative(), journeysDeleted: z.number().int().nonnegative(),
  sourceCleanup: z.enum(["deleted", "retained", "failed", "none"]),
});

declare const __PORTALSCOPE_BUILD__: string;

export function Brand() {
  return <div className="brand"><div className="brand-mark"><svg width="26" height="26" viewBox="0 0 48 48" fill="none"
    stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 6h27a4 4 0 0 1 4 4v23a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4Z" />
    <path d="M3 15h35M17 15v20M27 15v20M9 21h3m8 0h3m8 0h2M9 27h3m8 0h3m8 0h2M9 33h3m8 0h3" />
    <circle cx="34" cy="34" r="11" fill="var(--surface)" />
    <path d="m34 34 5-7-3 9-7 4 5-6Z" fill="currentColor" />
    <circle cx="34" cy="34" r="1.5" fill="currentColor" stroke="none" />
  </svg></div>
    <div><strong>PortalScope</strong><small>Power Pages column audit</small></div></div>;
}
export function DisclaimerNotice({ hosted = false }: { hosted?: boolean }) {
  return <footer className="site-disclaimer" aria-label="Project disclaimer">
    <span>AS IS. No warranties. Use at your own risk.</span>
    <span>Independent; not Microsoft-supported.</span>
    <a href={hosted ? "/disclaimer.txt" : "/disclaimer"} target="_blank" rel="noopener noreferrer">Full disclaimer</a>
    <span className="build-id" title="Source fingerprint of this UI build">Build {__PORTALSCOPE_BUILD__}</span>
  </footer>;
}
function Modal({ open, title, close, children }: { open: boolean; title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && ref.current && !ref.current.open) ref.current.showModal();
    if (!open && ref.current?.open) ref.current.close();
  }, [open]);
  return <dialog ref={ref} onCancel={close} aria-label={title}><div className="dialog-header"><h2>{title}</h2>
    <button className="icon-button ghost" aria-label="Close dialog" onClick={close}><Icon name="x" /></button></div>
    <div className="dialog-body">{children}</div><DisclaimerNotice /></dialog>;
}
const phases: { id: Phase; name: string; detail: string; icon: keyof typeof icons }[] = [
  { id: "collect", name: "Identify", detail: "Website inventory", icon: "radar" },
  { id: "scan", name: "Analyze", detail: "Source-bound calls", icon: "code" },
  { id: "plan", name: "Evaluate", detail: "G1-G3 + diff", icon: "shield" },
  { id: "approve", name: "Review", detail: "Batch review", icon: "lock" },
  { id: "apply", name: "Modify", detail: "Synthetic only here", icon: "settings" },
  { id: "verify", name: "Verify", detail: "Read-back + browser", icon: "check" },
];
type Tab = "overview" | "plan" | "calls" | "verify" | "history" | "scope" | "setup";
const nav: { id: Tab; name: string; icon: keyof typeof icons }[] = [
  { id: "overview", name: "Command center", icon: "grid" }, { id: "plan", name: "Change plans", icon: "shield" },
  { id: "calls", name: "Call sites & exceptions", icon: "code" }, { id: "verify", name: "Verification", icon: "check" },
  { id: "history", name: "Mission history", icon: "clock" }, { id: "scope", name: "Scope reconciliation", icon: "file" },
  { id: "setup", name: "Connections & sessions", icon: "settings" },
];

function VerificationDimensions({ mission }: { mission: Mission }) {
  const verification = mission.verification;
  const security = mission.inventory?.columnSecurity;
  const provenance = mission.scan?.provenance;
  const checks = verification?.runtime ?? [];
  const passed = checks.filter(check => check.status === "PASS").length;
  const failed = checks.filter(check => check.status === "FAIL").length;
  const missing = checks.filter(check => ["SKIPPED", "UNVERIFIED"].includes(check.status)).length;
  return <Panel title="Verification dimensions" subtitle={mission.mode === "synthetic"
    ? "SIMULATION ONLY — no live release, security or application qualification."
    : "CONFIG_VERIFIED means scoped configuration checks only, not full verification or release approval."}>
    <div className="panel-body checks">
      <div className="check-row"><div><h3>Configuration read-back</h3><p>Exact planned values within the recorded {verification?.scope ?? "unavailable"} scope.
        No read-back is not a pass; equality alone is not runtime proof.</p></div>
        <Badge value={verification ? verification.readBackPassed ? "MATCH / SCOPED" : "FAIL" : "UNVERIFIED"} /></div>
      <div className="check-row"><div><h3>Source / release provenance</h3>
        <p>{provenance ? `Intake ${provenance.status}; release ${provenance.releaseId}. Local source/artifact linkage is not independent proof of the deployed release.` :
          "UNVERIFIED — no release-bound provenance in this record, including legacy records. A source hash or Git commit is insufficient."}</p></div>
        <Badge value={provenance ? `${provenance.status} / INTAKE ONLY` : "UNVERIFIED"} /></div>
      <div className="check-row"><div><h3>Security / column controls</h3>
        <p>Collected role/table permission comparison: {verification ? verification.securityUnchanged ? "unchanged within snapshot scope" : "changed / failed" : "unverified"}.
          Column-control collection: {security?.status ?? "UNKNOWN / legacy snapshot absent"}.
          {security ? ` Authorization model: ${security.authorizationModel}; ${security.controls.length} collected control(s). ${security.reasons.join("; ")}` : ""}
          {" "}Neither collection nor unchanged metadata proves effective role/record/column authorization; independent coverage is UNVERIFIED.</p></div>
        <Badge value={security?.status === "FAIL" || (verification && !verification.securityUnchanged) ? "FAIL" :
          security?.status === "UNSUPPORTED" ? "UNSUPPORTED" : "UNVERIFIED"} /></div>
      <div className="check-row"><div><h3>Runtime / behavior coverage</h3>
        <p>{passed}/{checks.length} recorded checks passed; {failed} failed; {missing} skipped/unverified.
          {!checks.length ? " No runtime checks recorded." : ""} Unconfigured roles, record scopes, column denies and unvisited branches are not proven by this denominator.</p></div>
        <Badge value={failed ? "FAIL" : "UNVERIFIED / SCOPED"} /></div>
      <div className="check-row"><div><h3>Independent sign-off</h3><p>No independent sign-off is established by these local records.
        External application declarations are not approval or proof of application. Production remains NO-GO pending independent qualification.</p></div><Badge value="UNVERIFIED" /></div>
    </div>
  </Panel>;
}

function RegisteredTargets({ state, mission, open }: { state: CockpitState | null; mission: Mission | null; open: (id: string) => void }) {
  const rows = state?.targets.map(target => {
    const history = state.missions.filter(row => row.mode === "live" && row.target.id === target.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const latest = history[0];
    const detail = latest && mission?.mode === "live" && mission.id === latest.id ? mission : undefined;
    return { target, history, latest, detail };
  }) ?? [];
  const total = rows.length;
  const missing = rows.filter(row => !row.latest).length;
  const failed = rows.filter(row => row.latest && ["FAILED", "CANCELLED"].includes(row.latest.status)).length;
  const unsupported = rows.filter(row => row.detail?.inventory?.columnSecurity?.status === "UNSUPPORTED").length;
  const inspected = rows.filter(row => row.detail?.inventory?.columnSecurity).length;
  const selectedInventory = rows.find(row => row.detail)?.detail?.inventory;
  return <Panel title="Registered-target environment register" subtitle="Registered-only scope, not independent administrative discovery or authoritative sign-off.">
    <div className="panel-body">
      {!!state?.historyDiagnostics.length && <p><strong>HISTORY INCOMPLETE.</strong> Damaged or missing records are excluded below.
        The latest available run may not be the latest actual run; these counts cannot establish complete or clean environment evidence.</p>}
      <p>Denominator: <strong>{total} registered targets</strong>. Organization, environment and hostname are operator declarations; unregistered sites are outside this register.</p>
      <p className="small muted">History scope: all stored mission summaries via /api/state?history=all, registered targets only.
        The latest updated stored live run per target is shown; synthetic runs are excluded. Deleted or never-collected evidence is unavailable.
        Only the selected latest mission has detailed evidence here; summaries cannot prove unsupported-input or security coverage.</p>
      <ul className="scope-counts" aria-label="Registered scope denominators">
        <li>Missing/unavailable stored analysis: {missing}/{total}</li>
        <li>Failed/cancelled latest stored run: {failed}/{total}</li>
        <li>Unsupported column controls (known): {unsupported}/{total}; detail unknown: {total - inspected}/{total}</li>
        <li>Independent sign-off unverified: {total}/{total}</li>
      </ul>
      {selectedInventory && <ul className="scope-counts" aria-label="Selected inventory collection coverage">
        <li>Site settings: {selectedInventory.coverage?.siteSettings ?
          `${selectedInventory.coverage.siteSettings.status.toUpperCase()}; ${selectedInventory.coverage.siteSettings.recordsRead} records read; ` +
          `${selectedInventory.coverage.siteSettings.relevantRecords} Web API settings; pagination ${selectedInventory.coverage.siteSettings.paginationComplete ? "complete" : "incomplete"}` :
          "UNKNOWN / legacy coverage not recorded"}</li>
        <li>Settings diagnosis: {selectedInventory.configurationIssues === undefined ? "UNKNOWN / legacy evidence" :
          selectedInventory.configurationIssues.length ? `ISSUES (${selectedInventory.configurationIssues.length})` : "VALID"}</li>
        <li>Table metadata: {selectedInventory.coverage?.tableMetadata ?
          `${selectedInventory.coverage.tableMetadata.status.toUpperCase()}; ${selectedInventory.coverage.tableMetadata.recordsRead}/${selectedInventory.coverage.tableMetadata.expectedRecords} tables` :
          "UNKNOWN / legacy coverage not recorded"}</li>
        <li>Roles and permissions: {selectedInventory.coverage?.accessMetadata ?
          `${selectedInventory.coverage.accessMetadata.status.toUpperCase()}; ${selectedInventory.coverage.accessMetadata.recordsRead} records; ` +
          `pagination ${selectedInventory.coverage.accessMetadata.paginationComplete ? "complete" : "incomplete"}` :
          "UNKNOWN / legacy coverage not recorded"}</li>
      </ul>}
    </div>
    <div className="table-wrap"><table><thead><tr><th>Registered scope</th><th>Latest stored live run</th><th>Evidence limits</th><th>Action</th></tr></thead><tbody>
      {rows.map(({ target, latest, history, detail }) => <tr key={target.id}>
        <td><strong>{target.name}</strong><p>{target.orgUrl}</p><Badge value={target.environment} /><p>{target.siteUrl}</p><code>{target.siteId}</code></td>
        <td><Badge value={state?.historyDiagnostics.length ? "HISTORY INCOMPLETE" : latest?.status ?? "MISSING / UNAVAILABLE"} />
          {state?.historyDiagnostics.length ? <p>Available record: {latest?.status ?? "MISSING / UNAVAILABLE"}</p> : null}
          <p>{history.length} available stored live run(s)</p></td>
        <td><p>Column controls: {detail?.inventory?.columnSecurity?.status ?? "UNKNOWN / detail not available"}</p>
          <p>Source support: {detail?.scan ? detail.scan.errors.length || detail.scan.calls.some(call => call.status !== "RESOLVED" || call.reasons.length)
            ? "Incomplete / unsupported inputs require review" : "No recorded scan errors; not proof of full source support" : "UNKNOWN / no selected scan"}</p>
          <p>Independent sign-off: UNVERIFIED</p></td>
        <td>{latest ? <button onClick={() => open(latest.id)}>Inspect latest evidence</button> : "Locate older evidence or collect a website-scoped analysis"}</td>
      </tr>)}
    </tbody></table></div>
    {!total && <div className="empty">No registered targets. Zero registered targets is not proof of an empty environment.</div>}
  </Panel>;
}

export function App() {
  const [unlocked, setUnlocked] = useState(false);
  const [state, setState] = useState<CockpitState | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [mission, setMission] = useState<Mission | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [guided, setGuided] = useState(false);
  const [decisionGuide, setDecisionGuide] = useState(false);
  const [flow, setFlow] = useState<GuidedFlow>(initialFlow);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [loginNotice, setLoginNotice] = useState("");
  const [stopping, setStopping] = useState("");
  const [revision, setRevision] = useState(0);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const [targetModal, setTargetModal] = useState(false);
  const [editingTarget, setEditingTarget] = useState<Target | null>(null);
  const [targetFormVersion, setTargetFormVersion] = useState(0);
  const [targetStep, setTargetStep] = useState(0);
  const [deletingTarget, setDeletingTarget] = useState<Target | null>(null);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [approval, setApproval] = useState<Mission | null>(null);
  const [review, setReview] = useState<CallSite | null>(null);
  const [reviewKind, setReviewKind] = useState<"resolve" | "out-of-scope">("resolve");
  const [snippet, setSnippet] = useState<{ text: string; firstLine: number; hash: string } | null>(null);
  const [sessionModal, setSessionModal] = useState(false);
  const [journeyModal, setJourneyModal] = useState(false);
  const [sessionTarget, setSessionTarget] = useState("");
  const [sourceMode, setSourceMode] = useState("local");
  const [sourceFiles, setSourceFiles] = useState<File[]>([]);
  const [sourceFolderName, setSourceFolderName] = useState("");
  const [workspaceKind, setWorkspaceKind] = useState<"upload" | "existing" | "git" | "site">("existing");
  const [workspacePath, setWorkspacePath] = useState("");
  const [workspaceRemote, setWorkspaceRemote] = useState("");
  const [workspaceSiteType, setWorkspaceSiteType] = useState<"traditional" | "spa">("traditional");
  const [workspace, setWorkspace] = useState<{ directory: string; notice: string; binding?: string } | null>(null);
  const [, refreshTargetForm] = useState(0);
  const targetFormRef = useRef<HTMLFormElement>(null);
  const targetStepRef = useRef<HTMLHeadingElement>(null);
  const sourcePickerRef = useRef<HTMLInputElement>(null);
  const [sites, setSites] = useState<z.infer<typeof sitesSchema>["sites"]>([]);
  const [discoveredId, setDiscoveredId] = useState("");
  const [discoveredUrl, setDiscoveredUrl] = useState("");
  const [discoveredModel, setDiscoveredModel] = useState("auto");
  const [filter, setFilter] = useState("");
  function openTarget(target?: Target, kind: "existing" | "git" | "site" = "existing") {
    setEditingTarget(target ?? null);
    setTargetStep(0);
    setTargetFormVersion(version => version + 1);
    setSites([]); setDiscoveredId(""); setDiscoveredUrl(""); setDiscoveredModel("auto");
    setLoginNotice(""); setError("");
    setSourceMode("local");
    setSourceFiles([]); setSourceFolderName(""); setWorkspaceKind(target ? "upload" : kind); setWorkspacePath(""); setWorkspaceRemote(""); setWorkspace(null);
    if (target) {
      setDiscoveredId(target.siteId);
      setDiscoveredUrl(target.siteUrl);
      setDiscoveredModel(target.dataModel);
    }
    setTargetModal(true);
  }
  function targetManagementLock(target: Target): string {
    if (state?.historyDiagnostics.length) return "Mission history is incomplete; targets cannot be changed safely.";
    const missions = state?.missions.filter(row => row.target.id === target.id) ?? [];
    if (missions.some(missionReachedReview)) return "Locked: a mission has reached the Review step.";
    if (missions.some(missionIsActive)) return "Wait for the active mission to finish before changing this target.";
    return "";
  }
  const sourceSelectionRequired = sourceMode === "local" && (workspaceKind === "upload"
    ? !sourceFiles.length && (!editingTarget || editingTarget.sourceMode !== "local" || !editingTarget.sourcePath)
    : !workspace);
  function targetFieldsValid(): boolean {
    const form = targetFormRef.current;
    return !!form && Array.from(form.elements).every(control => {
      if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
        return control.validity.valid;
      }
      return true;
    });
  }
  const guidedTarget = guided && !editingTarget;
  useEffect(() => {
    if (targetModal && guidedTarget) targetStepRef.current?.focus();
  }, [targetModal, guidedTarget, targetStep]);
  function clearGuidedWebsite() {
    setSites([]); setDiscoveredId(""); setDiscoveredUrl(""); setDiscoveredModel("auto");
    if (workspaceKind === "site") setWorkspace(null);
  }
  function nextTargetStep() {
    const form = targetFormRef.current;
    if (!form) return;
    const valid = (name: string) => {
      const field = form.elements.namedItem(name);
      return (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && field.validity.valid;
    };
    if (targetStep === 0 && !valid("orgUrl")) {
      setError("Enter a valid Dataverse organization URL to continue.");
      return;
    }
    if (targetStep === 1 && (!valid("siteId") || !valid("siteUrl"))) {
      setError("Select a website and provide its site URL, or enter its details manually.");
      return;
    }
    if (targetStep === 1 && workspaceKind === "site" && discoveredModel === "auto") {
      setError("Choose the website's data model before downloading its source.");
      return;
    }
    if (targetStep === 2 && sourceSelectionRequired) {
      setError("Prepare the working directory before continuing.");
      return;
    }
    setError("");
    setTargetStep(step => Math.min(step + 1, 3));
  }

  useEffect(() => {
    const unlockFromUrl = () => {
      const key = new URLSearchParams(location.hash.slice(1)).get("key");
      if (key) {
        sessionStorage.setItem(keyName, key);
        history.replaceState(null, "", location.pathname + location.search);
        setError("");
      }
      setUnlocked(!!sessionStorage.getItem(keyName));
    };
    unlockFromUrl();
    window.addEventListener("hashchange", unlockFromUrl);
    return () => window.removeEventListener("hashchange", unlockFromUrl);
  }, []);
  useEffect(() => {
    if (!unlocked) return;
    let alive = true;
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const [next, detail] = await Promise.allSettled([api("/state?history=all", cockpitStateSchema),
          selectedId ? api(`/missions/${selectedId}`, missionSchema) : Promise.resolve(null)]);
        if (next.status === "rejected") throw next.reason;
        if (alive) setState(next.value);
        if (detail.status === "rejected") {
          if (alive) setMission(null);
          throw detail.reason;
        }
        if (alive) setMission(detail.value);
      } catch (failure) {
        if (alive) {
          setError(failure instanceof Error ? failure.message : String(failure));
          if (failure instanceof ApiError && failure.status === 401) { sessionStorage.removeItem(keyName); setUnlocked(false); }
        }
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 1500);
    return () => { alive = false; clearInterval(timer); };
  }, [unlocked, selectedId, revision]);
  useEffect(() => {
    if (!review || !mission) { setSnippet(null); return; }
    setReviewKind(mission.resolutions.find(row => row.callId === review.id)?.kind ?? "resolve");
    let alive = true;
    api(`/missions/${mission.id}/snippet?file=${encodeURIComponent(review.file)}&line=${review.line}`,
      z.object({ text: z.string(), firstLine: z.number(), hash: z.string(), file: z.string() }))
      .then(value => { if (alive) setSnippet(value); }, failure => { if (alive) setError(String(failure)); });
    return () => { alive = false; };
  }, [review, mission?.id]);

  async function run(label: string, operation: () => Promise<void>) {
    setBusy(label); setError("");
    try { await operation(); setRevision(value => value + 1); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(""); }
  }
  async function launch(target?: Target, blockedExample = false) {
    const next = await api("/missions", missionSchema, target ? { targetId: target.id } : { synthetic: true, blockedExample });
    setSelectedId(next.id); setMission(next); setTab("overview");
  }
  async function uploadSource(files: File[]): Promise<string> {
    const sourceImport = await api("/source-imports", z.object({ id: z.string().uuid() }), {});
    try {
      for (const file of files) {
        const relativePath = file.webkitRelativePath.split("/").slice(1).join("/");
        if (!relativePath) throw new Error("The selected directory did not provide relative file paths. Choose the source folder again.");
        const response = await fetch(`/api/source-imports/${sourceImport.id}?path=${encodeURIComponent(relativePath)}`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${sessionStorage.getItem(keyName) ?? ""}`, "Content-Type": "application/octet-stream" },
          body: file,
          signal: AbortSignal.timeout(90000),
        });
        const result: unknown = await response.json();
        if (!response.ok) {
          const error = z.object({ error: z.string() }).safeParse(result);
          throw new ApiError(error.success ? error.data.error : `Source upload failed: HTTP ${response.status}`, response.status);
        }
        z.object({ uploaded: z.literal(true) }).parse(result);
      }
      return sourceImport.id;
    } catch (failure) {
      try {
        const cleanup = await fetch(`/api/source-imports/${sourceImport.id}`, {
          method: "DELETE", headers: { Authorization: `Bearer ${sessionStorage.getItem(keyName) ?? ""}` },
        });
        if (!cleanup.ok) throw new Error(`Temporary source cleanup returned HTTP ${cleanup.status}.`);
      } catch (cleanupFailure) {
        const originalMessage = failure instanceof Error ? failure.message : String(failure);
        throw new Error(`${originalMessage} Temporary source cleanup also failed: ${cleanupFailure instanceof Error ? cleanupFailure.message : String(cleanupFailure)}`);
      }
      throw failure;
    }
  }
  async function download() {
    if (!mission) return;
    const report = await api(`/missions/${mission.id}/evidence`, z.unknown());
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `mission-${mission.id}-${mission.mode}.json`; anchor.click();
    URL.revokeObjectURL(url);
  }
  async function downloadReport() {
    if (!mission) return;
    const response = await fetch(`/api/missions/${mission.id}/report`, {
      headers: { Authorization: `Bearer ${sessionStorage.getItem(keyName) ?? ""}` },
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) {
      const error = z.object({ error: z.string() }).safeParse(await response.json());
      throw new ApiError(error.success ? error.data.error : `Report request failed: HTTP ${response.status}`, response.status);
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `portalscope-${mission.id}-report.html`; anchor.click();
    URL.revokeObjectURL(url);
  }
  const chosenTarget = state?.targets.find(target => target.id === sessionTarget) ?? state?.targets[0];
  useEffect(() => {
    if (tab !== "setup" || !chosenTarget || mission?.target.id === chosenTarget.id) return;
    const latest = state?.missions.find(row => row.mode === "live" && row.target.id === chosenTarget.id);
    if (latest) setSelectedId(latest.id);
  }, [tab, chosenTarget?.id, mission?.target.id, state?.missions]);
  const current = mission ? summarize(mission) : state?.missions.find(row => row.id === selectedId);
  const mode = mission?.mode === "synthetic";
  const active = mission && ["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"].includes(mission.status);
  const liveRoles = mission?.mode === "live" && mission.target.id === chosenTarget?.id ? mission.inventory?.roles ?? [] : [];
  const filteredCalls = mission?.scan?.calls.filter(call => `${call.file} ${call.entitySet} ${call.reasons.join(" ")}`.toLowerCase().includes(filter.toLowerCase())) ?? [];

  const themeToggle = <button className="icon-button ghost" aria-label="Toggle color theme" aria-pressed={dark}
    title={dark ? "Switch to light theme" : "Switch to dark theme"} onClick={() => {
      const next = !dark;
      setDark(next);
      document.documentElement.dataset.theme = next ? "dark" : "light";
    }}><Icon name={dark ? "sun" : "moon"} /></button>;
  const modeSwitch = <div className="mode-switch" role="group" aria-label="Portal mode">
    <button aria-pressed={guided} onClick={() => setGuided(true)}>Guided mode</button>
    <button aria-pressed={!guided} onClick={() => setGuided(false)}>Advanced mode</button></div>;
  const statusBanners = <>
    {error && <div className="banner error" role="alert"><Icon name="alert" /><div><strong>Operation needs attention</strong><p>{error}</p></div>
      <button className="icon-button ghost" aria-label="Dismiss error" onClick={() => setError("")}><Icon name="x" /></button></div>}
    {busy && <div className="banner" role="status"><Icon name="refresh" spinning /><p>{busy}...</p></div>}
  </>;
  const historyBanner = !!state?.historyDiagnostics.length && <div className="banner error" role="alert"><Icon name="alert" /><div>
    <strong>Mission history is incomplete</strong>
    <p>{state.historyDiagnostics.length} damaged or missing record(s). Valid history remains available; registered environment assessment is blocked.
      Inspect the original files in private cockpit storage; no damaged evidence has been changed.</p>
    <ul>{state.historyDiagnostics.map(row => <li key={row.filename}><code>{row.filename}</code>: {row.code}</li>)}</ul>
  </div></div>;

  if (!unlocked) return <div className="app-frame"><div className="login">
    <header className="topbar"><Brand />{themeToggle}</header>
    <main className="login-content"><section className="panel login-card" aria-labelledby="unlock-title">
      <div className="login-icon"><Icon name="lock" size={24} /></div>
      <h1 id="unlock-title">Unlock your local cockpit</h1>
      <p>You do not need to find or remember the key.</p>
      <div className="unlock-recovery"><strong>To reopen on Windows:</strong>
        <ol><li>Leave your original PortalScope window open, if it is still running.</li>
          <li>In File Explorer, open the same folder you used to start PortalScope.</li>
          <li>Double-click <strong>Start PortalScope.cmd</strong> and wait.</li>
          <li>Use the new browser tab that opens; you can close this locked tab. If a new PortalScope server window opened, keep it open.</li></ol>
        <p>If no tab opens, paste the complete private address from the PortalScope server window into your browser's address bar. Use the original window, or the new one if it was closed. Do not share the address.</p>
        <p>Started from a terminal? Run this from the project folder:</p><code>npm run kit -- open</code>
        <p>For a custom data folder, add the same <code>--data-dir</code> shown in the original server window. Reopening does not connect to a live environment.</p></div>
      {error && <div role="alert" className="banner error"><Icon name="alert" /><span>{error}</span></div>}
      <details className="manual-unlock"><summary>Enter a private key manually</summary>
        <p className="small muted">Enter only the key here. To use the full private address instead, paste it into your browser's address bar. Never share either.</p>
        <form onSubmit={event => { event.preventDefault(); sessionStorage.setItem(keyName, get(new FormData(event.currentTarget), "key")); setUnlocked(true); }}>
        <Field name="key" title="Local access key" type="password" required /><button className="primary"><Icon name="lock" />Unlock cockpit</button>
      </form></details>
      <p className="login-note"><Icon name="shield" size={16} />Unlocking does not connect to a live environment.</p>
    </section></main>
  </div><DisclaimerNotice /></div>;

  return <div className="app-frame"><div className={`shell${guided ? " guided-shell" : ""}`}>{!guided && <aside className="sidebar"><Brand />
    <div><p className="eyebrow nav-label">Operations</p><nav className="nav" aria-label="Operations">{nav.map(item =>
      <button key={item.id} className={tab === item.id ? "active" : ""} aria-current={tab === item.id ? "page" : undefined} onClick={() => setTab(item.id)}><Icon name={item.icon} />{item.name}
        {item.id === "calls" && (current?.exceptions ?? 0) > 0 && <span className="count">{current?.exceptions}</span>}</button>)}</nav></div>
    <section className="sidebar-section"><p className="eyebrow">Connected targets</p>
      {state?.targets.slice(0, 5).map(target => <button key={target.id} className="target-item" onClick={() => void run("Launching", () => launch(target))}>
        <Icon name="link" size={14} /><span>{target.name}</span><Badge value={target.environment} /></button>)}
      {!state?.targets.length && <p className="small muted">No live target configured.</p>}
      <button className="ghost small" onClick={() => openTarget()}><Icon name="plus" size={14} />Connect a website</button>
    </section><div className="sidebar-bottom"><div className="small"><span className="local-dot" /> Local, loopback only</div>
      <p className="small muted">Live settings changes are manual only.<br />Synthetic approval is a simulation.</p>
    </div></aside>}<main><header className="topbar">{guided ? <Brand /> : <div className="breadcrumb"><span>Power Pages</span><span>/</span><span>Advanced mode</span><span>/</span><strong>{nav.find(item => item.id === tab)?.name}</strong></div>}
      <div className="actions toolbar">{modeSwitch}<span className="toolbar-status"><Icon name="shield" size={16} />Live settings: manual only</span>
        {themeToggle}
        <button className="icon-button ghost" aria-label="Lock cockpit" title="Lock cockpit" onClick={() => {
          sessionStorage.removeItem(keyName); setUnlocked(false); setState(null); setMission(null); setFlow(initialFlow());
        }}><Icon name="lock" /></button></div>
    </header><div className="workspace">{guided ? <>{statusBanners}{historyBanner}
      {decisionGuide ? <><button className="ghost" onClick={() => setDecisionGuide(false)}>Workspace workflow</button>
      <GuidedMode targets={state?.targets ?? []} missions={state?.missions ?? []} mission={mission} selectedId={selectedId} busy={busy}
        flow={flow} onFlow={setFlow}
        onSelect={id => { setSelectedId(id); if (!id) setMission(null); }}
        onCollect={target => void run("Collecting evidence", () => launch(target))}
        onSynthetic={() => void run("Training", () => launch())}
        onConnect={() => openTarget()}
        onAdvanced={next => { setGuided(false); setTab(next); }} /></> :
      <WorkspaceWizard targets={state?.targets ?? []} missions={state?.missions ?? []} mission={mission} selectedId={selectedId} busy={busy} run={run}
        onSelect={id => { setSelectedId(id); if (!id) setMission(null); }}
        onCollect={target => void run("Collecting evidence", () => launch(target))}
        onConnect={kind => openTarget(undefined, kind)} onInspect={setReview}
        onDecisionGuide={() => setDecisionGuide(true)} />}</> : <>
      <div className="page-heading"><div><p className="eyebrow">Column access remediation</p><h1>{tab === "history" ? "Mission history" : tab === "setup" ? "Connections & sessions" :
        tab === "scope" ? "Scope reconciliation" : mission ? mission.target.name : "Your operation, under control."}</h1>
        <p>{mission && !["history", "setup", "scope"].includes(tab) ? `Mission ${mission.id.slice(0, 8)} / ${mission.target.environment.toUpperCase()} / ${mission.mode === "synthetic" ? "isolated synthetic training" : "selected live website"}` :
          "Collect website-scoped evidence, review a proposed allow list, and assess the recorded verification scope."}</p></div>
        <div className="actions"><button disabled={!!busy} onClick={() => void run("Training", () => launch())}><Icon name="play" />Try synthetic mission</button>
          <button className="primary" disabled={!!busy} onClick={() => openTarget()}><Icon name="plus" />Connect website</button></div></div>
      {statusBanners}
      {mode && !["history", "setup", "scope"].includes(tab) && <div className="banner info"><Icon name="shield" /><div><strong>SYNTHETIC TRAINING / NOT LIVE EVIDENCE</strong>
        <p>This mission uses fabricated metadata and code. Applying its plan is a simulation and never changes a Power Pages environment.</p></div></div>}
      {mission?.mode === "live" && !["history", "setup", "scope"].includes(tab) && <div className="banner warning"><Icon name="shield" /><div><strong>LIVE BATCH / MANUAL ONLY</strong>
        <p>This cockpit does not apply live settings changes. Historical statuses are scoped evidence, not authoritative sign-off.</p></div></div>}
      {historyBanner}
      {mission?.error && !["history", "setup", "scope"].includes(tab) && <div className="banner error"><Icon name="alert" /><div><strong>Mission did not complete</strong><p>{mission.error}</p></div></div>}

      {["overview", "setup", "scope"].includes(tab) && <RegisteredTargets state={state} mission={mission} open={id => { setSelectedId(id); setTab("overview"); }} />}
      {mission && !["history", "setup", "scope"].includes(tab) && <VerificationDimensions mission={mission} />}

      {tab === "scope" ? <ScopePanel busy={busy} run={run} /> : tab === "history" ? <Panel title="Recorded operations" subtitle="Historical statuses reflect recorded scope, not authoritative live sign-off. Synthetic evidence is not live evidence.">
        <div className="table-wrap"><table><thead><tr><th>Mission / target</th><th>Status</th><th>Changes</th><th>Calls</th><th>Started</th><th /></tr></thead><tbody>
          {state?.missions.map(row => <tr key={row.id}><td><strong>{row.target.name}</strong><code>{row.id.slice(0, 8)}</code> <Badge value={row.mode === "synthetic" ? "SYNTHETIC" : row.target.environment} /></td>
            <td><Badge value={row.status} /></td><td>{row.changes}</td><td>{row.resolved}/{row.calls}</td><td>{new Date(row.createdAt).toLocaleString()}</td>
            <td><button className="ghost" onClick={() => { setSelectedId(row.id); setTab("overview"); }}>Open<Icon name="arrow" /></button></td></tr>)}</tbody></table></div>
        {!state?.missions.length && <div className="empty">No missions have run yet.</div>}
      </Panel> : tab === "setup" ? <>
        <Panel title="Operating capabilities" subtitle="Missing tooling is explicit; no synthetic fallback is used for live operations."><div className="panel-body checks">
          {state?.capabilities.map(tool => <div className="check-row" key={tool.name}><div><h3>{tool.name}</h3><p>{tool.detail}</p></div><Badge value={tool.available ? "READY" : "SETUP NEEDED"} /></div>)}
          <div className="actions"><button disabled={!!busy} onClick={() => {
            setLoginNotice("");
            void run("Complete Azure CLI sign-in in the new window", async () => {
              const result = await api("/auth/login", z.object({ signedIn: z.boolean(), notice: z.string() }), { confirmed: true, ...(chosenTarget?.tenantId ? { tenantId: chosenTarget.tenantId } : {}) });
              setLoginNotice(result.notice);
            });
          }}><Icon name="lock" />Sign in to Azure CLI</button><a href="https://learn.microsoft.com/power-platform/developer/cli/introduction" target="_blank" rel="noreferrer">Power Platform CLI setup</a></div>
          {loginNotice && <p role="status">{loginNotice}</p>}
          <p className="small muted">On Windows, complete sign-in in the separate console and account windows. If sign-in times out, complete or close that console before retrying.</p>
          <p className="small muted">The cockpit uses your existing Azure CLI session by default. Signing in can change the active account in that shared profile. Browser sessions and mission data stay in your local user-data directory, outside Git.</p>
        </div></Panel>
        <Panel title="Connected websites & read-only watch" subtitle="Targets can be edited or deleted only before any mission reaches Review. Optional scheduled analysis never approves changes or executes interactive write journeys.">
          <div className="table-wrap"><table><thead><tr><th>Target</th><th>Watch</th><th>Actions</th></tr></thead><tbody>
            {state?.targets.map(target => {
              const latest = state.missions.find(row => row.mode === "live" && row.target.id === target.id);
              const paused = latest && (["BLOCKED", "FAILED", "CANCELLED"].includes(latest.status) || (latest.status === "READY" && latest.changes > 0));
              const managementLock = targetManagementLock(target);
              return <tr key={target.id}><td><strong>{target.name}</strong><Badge value={target.environment} /><p>{target.siteUrl}</p></td>
                <td><Badge value={target.monitorMinutes ? paused ? "WATCH PAUSED" : `READ ONLY / ${target.monitorMinutes}M` : "WATCH OFF"} /></td>
                <td><div className="actions"><button disabled={!!busy} onClick={() => void run("Launching analysis", () => launch(target))}>Analyze now</button>
                  <button disabled={!!busy} onClick={() => void run("Updating read-only watch", async () => { await api(`/targets/${target.id}/watch`, targetSchema, { minutes: target.monitorMinutes ? 0 : 30 }); })}>
                    {target.monitorMinutes ? "Stop watch" : "Watch every 30 min"}</button>
                  <button disabled={!!busy || !!managementLock} title={managementLock || undefined} onClick={() => openTarget(target)}>Edit</button>
                  <button disabled={!!busy || !!managementLock} title={managementLock || undefined} onClick={() => {
                    setDeleteConfirmed(false); setDeletingTarget(target);
                  }}>Delete</button></div>
                  {managementLock && <p className="small muted">{managementLock}</p>}</td></tr>;
            })}</tbody></table></div>
          {!state?.targets.length && <div className="empty">Connect a website to enable optional read-only monitoring.</div>}
        </Panel>
        <Panel title="Private role sessions" subtitle="Capture sign-in once, then reuse it for verification. Role labels are operator-declared, not an identity attestation."
          action={<button disabled={!state?.targets.length || !!busy} onClick={() => setSessionModal(true)}><Icon name="plus" />Add role session</button>}>
          <div className="panel-body"><label className="field">Target<select value={chosenTarget?.id ?? ""} onChange={event => setSessionTarget(event.target.value)}>
            {state?.targets.map(target => <option key={target.id} value={target.id}>{target.name} ({target.environment})</option>)}</select></label></div>
          <div className="table-wrap"><table><thead><tr><th>Profile</th><th>Declared roles</th><th>State</th><th /></tr></thead><tbody>
            {state?.profiles.filter(profile => profile.targetId === chosenTarget?.id).map(profile => <tr key={profile.id}><td><strong>{profile.name}</strong>{profile.anonymous ? "Anonymous context" : "Private browser storage"}</td>
              <td>{profile.roleIds.length} role(s)</td><td><Badge value={profile.status} /></td><td>{profile.status === "CAPTURING" && <div className="actions">
                <button onClick={() => void run("Saving session", async () => { await api(`/profiles/${profile.id}/finish`, profileSchema, { confirmed: true }); })}>Finish sign-in</button>
                <button className="ghost" onClick={() => void run("Closing session", async () => { await api(`/profiles/${profile.id}/finish`, profileSchema, { confirmed: true, cancel: true }); })}>Cancel</button>
              </div>}</td></tr>)}</tbody></table></div>
        </Panel>
        <Panel title="Reusable application journeys" subtitle="Configure once. Production permits navigation/assertions only; interactive journeys require isolated nonproduction data."
          action={<button disabled={!state?.profiles.some(profile => profile.targetId === chosenTarget?.id) || !!busy} onClick={() => setJourneyModal(true)}><Icon name="plus" />Add journey</button>}>
          <div className="panel-body checks">{state?.journeys.filter(journey => journey.targetId === chosenTarget?.id).map(journey =>
            <div className="check-row" key={journey.id}><div><h3>{journey.name}</h3><p>{journey.steps.length} steps / {state.profiles.find(profile => profile.id === journey.profileId)?.name}</p></div><Badge value="CONFIGURED" /></div>)}
            {!state?.journeys.some(journey => journey.targetId === chosenTarget?.id) && <p className="muted small">No journey configured for this target. API probes alone do not prove the application works.</p>}</div>
        </Panel>
      </> : !mission ? <>
        <section className="panel hero"><div><p className="eyebrow">One cockpit. One reviewed batch.</p><h2>From wildcard to a proposed allow list.</h2>
          <p>Collect metadata and trace API column use, then inspect the proposed delta and its source evidence. Live changes must be handled manually; approval here is synthetic only.</p>
          <div className="actions"><button className="primary" onClick={() => setGuided(true)}><Icon name="arrow" />Launch guided mode</button>
            <button onClick={() => openTarget()}><Icon name="link" />Connect your website</button>
            <button className="ghost" onClick={() => void run("Training", () => launch())}>Explore a synthetic run<Icon name="arrow" /></button></div></div>
          <div className="hero-workflow">{phases.filter(phase => ["collect", "plan", "approve", "verify"].includes(phase.id)).map((phase, index) =>
            <div className="mini-step" key={phase.id}><span>0{index + 1}</span><div><h3>{phase.name}</h3><small>{phase.detail}</small></div></div>)}</div></section>
        <div className="grid-two"><Panel title="Available analysis and evidence" subtitle="Results depend on collected inputs and configured verification scope."><div className="panel-body checks">
          {["Website-scoped metadata and source collection", "AST analysis, column evidence, and G1-G3 evaluation", "Settings-only before/after batch plans", "Configuration read-back where available", "Role probes, configured journeys, and integrity-hashed evidence"].map(text =>
            <div className="check-row" key={text}><span>{text}</span><Icon name="check" /></div>)}</div></Panel>
          <Panel title="What stays in your control" subtitle="Automation does not mean unguarded access."><div className="panel-body detail-list">
            <div><h3>Exceptions</h3><p className="small muted">Dynamic or unsupported calls require source-bound review.</p></div>
            <div><h3>Environment changes</h3><p className="small muted">Live batches are manual only. The cockpit can approve synthetic simulations.</p></div>
            <div><h3>Live verification</h3><p className="small muted">Missing sessions, empty data, and unvisited branches are never presented as full proof.</p></div>
          </div></Panel></div>
      </> : <>
        <div className="metrics">{[
          { title: "Wildcards identified", value: current?.wildcards ?? 0, note: "From the collected configuration", icon: "alert" as const },
          { title: "Call sites resolved", value: `${current?.resolved ?? 0}/${current?.calls ?? 0}`, note: `${mission.scan?.files.length ?? 0} source files in the manifest`, icon: "code" as const },
          { title: "Settings in this batch", value: mission.plan?.changes.length ?? 0, note: "Existing settings only / no permission edits", icon: "settings" as const },
          { title: "Verification checks", value: mission.verification?.runtime.filter(check => check.status === "PASS").length ?? 0, note: mission.verification ? `${mission.verification.scope} scope` : "Awaiting application and live scope", icon: "shield" as const },
        ].map(metric => <div className="metric" key={metric.title}><span className="metric-icon"><Icon name={metric.icon} /></span><p className="eyebrow">{metric.title}</p><strong>{metric.value}</strong><small>{metric.note}</small></div>)}</div>
        <Panel title="Mission execution" subtitle="Real phase state, not a simulated progress timer." action={<div className="actions"><Badge value={mission.status} />
          {active && <button disabled={stopping === mission.id || !!busy} onClick={() => {
            if (confirm("Stop this mission after the current step? Confirmed changes remain recorded; no rollback will be attempted.")) {
              void run("Requesting a controlled stop", async () => { await api(`/missions/${mission.id}/cancel`, z.object({ requested: z.boolean() }), { confirmed: true }); setStopping(mission.id); });
            }
          }}>{stopping === mission.id ? "Stopping after current step" : "Stop mission"}</button>}
          <button disabled={!!busy || !!active} className="primary" onClick={() => {
            if (mission.status === "READY" && mission.plan?.changes.length) { if (mode) setApproval(mission); else setTab("plan"); }
            else if (mission.status === "BLOCKED") setTab("calls");
            else if (mission.status === "VERIFIED") void run("Downloading evidence", download);
            else if (["READY", "CONFIG_VERIFIED"].includes(mission.status)) void run("Verifying", async () => { await api(`/missions/${mission.id}/verify`, missionSchema, {}); });
            else if (["FAILED", "CANCELLED"].includes(mission.status)) void run("Recollecting", () => launch(mode ? undefined : mission.target));
          }}><Icon name={active ? "refresh" : mission.status === "READY" ? "lock" : "arrow"} spinning={!!active} />
            {active ? "Operation running" : mission.status === "READY" && mission.plan?.changes.length ? mode ? "Review simulated batch" : "View manual batch" :
              mission.status === "BLOCKED" ? "Review exceptions" : mission.status === "VERIFIED" ? "Download evidence" : ["FAILED", "CANCELLED"].includes(mission.status) ? "Recollect" : "Verify again"}</button>
        </div>}><div className="phases">{phases.map((phase, index) => {
          const currentIndex = phases.findIndex(item => item.id === mission.phase);
          const done = index < currentIndex || (mission.status === "VERIFIED" && index === currentIndex);
          return <div className={`phase ${done ? "done" : index === currentIndex ? "current" : ""}`} key={phase.id}>
            <div className="phase-circle"><Icon name={done ? "check" : phase.icon} /></div><strong>{phase.name}</strong><small>{phase.detail}</small></div>;
        })}</div></Panel>
        <nav className="tabbar" aria-label="Current mission">{nav.filter(item => !["history", "setup", "scope"].includes(item.id)).map(item =>
          <button key={item.id} className={tab === item.id ? "active" : ""} aria-current={tab === item.id ? "page" : undefined} onClick={() => setTab(item.id)}>{item.name}</button>)}</nav>
        <div style={{ marginTop: 20 }}>
        {tab === "overview" ? <div className="grid-two"><div><Panel title="Proposed configuration gates" subtitle="Current wildcard failures are expected; the proposed configuration must pass every gate.">
          <div className="panel-body">{mission.plan?.proposedGates.map(gate => <div className="gate" key={gate.id}><span className="gate-id">{gate.id}</span><div>
            <h3>{gate.id === "G1" ? "Configuration integrity" : gate.id === "G2" ? "Logical name validity" : "API column coverage"}</h3>
            <p>{gate.failures.length ? gate.failures[0]?.message : "No findings in the proposed configuration."}</p></div><Badge value={gate.passed ? "PASS" : "FAIL"} /></div>)}
            {!mission.plan && <p className="muted">Gates appear after inventory and source analysis complete.</p>}</div></Panel>
          <Panel title="Approval boundary" subtitle="A local plan is not a live-environment verdict."><div className="panel-body checks">
            <div className="check-row"><div><h3>{mission.plan?.exceptions.length ?? 0} findings requiring attention</h3><p>Unresolved calls and incomplete inputs block changes. No columns are guessed.</p></div><Badge value={mission.plan?.exceptions.length ? "BLOCKED" : mission.plan ? "CLEAR" : "PENDING"} /></div>
            <div className="check-row"><div><h3>{mission.applied.length} changes {mode ? "simulated" : "recorded in application history"}</h3><p>{mode ? "Approval enables simulation only." : "Live settings changes must be handled manually; recorded outcomes are not independent proof of application."}</p></div><Icon name="lock" /></div>
            {mission.verification && <div className="check-row"><div><h3>Verification scope: {mission.verification.scope}</h3><p>{mission.verification.complete ? "Recorded checks passed within this scope; unvisited branches are not proven." : "Configuration and runtime completion are reported separately."}</p></div><Badge value={mission.verification.complete ? "PASS" : "UNVERIFIED"} /></div>}
          </div></Panel></div><div><Panel title="Live mission log" subtitle="Persisted phase events and explicit failures."><div className="panel-body timeline">
            {mission.events.slice(-9).reverse().map((event, index) => <div className={`timeline-item ${event.level}`} key={`${event.at}-${index}`}><span className="dot" /><div>
              <time>{new Date(event.at).toLocaleTimeString()}</time><strong>{event.phase}</strong><p>{event.message}</p></div></div>)}
          </div></Panel><Panel title="Mission provenance"><div className="panel-body detail-list">
            <div><dt>Website</dt><dd>{mission.target.siteUrl}</dd></div><div><dt>Data model</dt><dd>{mission.inventory?.dataModel ?? "Detecting"}</dd></div>
            <div><dt>Collected source SHA-256</dt><dd className="mono">{mission.scan?.sourceHash ?? "Pending"}</dd><p className="small muted">This identifies collected source, not a deployed release.</p></div>
            <div><dt>Git commit</dt><dd className="mono">{mission.gitCommit ?? "Unavailable / source hashes retained"}</dd></div>
            <button onClick={() => void run("Downloading evidence", download)}><Icon name="download" />Download mission evidence</button>
            <button onClick={() => void run("Downloading report", downloadReport)}><Icon name="download" />Download printable CAB report</button>
          </div></Panel></div></div> :
        tab === "plan" ? <><Panel title="Reviewed settings delta" subtitle="Valid existing columns are retained. Only required repairs/additions are proposed."
          action={mode ? <button disabled={mission.status !== "READY" || !mission.plan?.changes.length || !!busy} className="primary" onClick={() => setApproval(mission)}><Icon name="lock" />Review batch</button> : undefined}>
          {!mode && <div className="panel-body"><strong>Manual only:</strong> independently assess and apply any live changes outside this cockpit.</div>}
          <div className="table-wrap"><table><thead><tr><th>Setting / table</th><th>Before and after</th><th>Column evidence</th></tr></thead><tbody>
            {mission.plan?.changes.map(change => <tr key={change.settingId}><td><strong>{change.table}</strong><code>{change.name}</code><p>{mode ? "Synthetic update" : "Manual change / review required"}</p></td>
              <td><div className="diff-before"><code>- {change.before || "(empty)"}</code></div><div className="diff-after"><code>+ {change.after}</code></div></td>
              <td>{[...new Set(change.evidence.map(row => row.column))].map(column => <details key={column}><summary><code>{column}</code></summary>
                {change.evidence.filter(row => row.column === column).map((row, index) => <p key={index}><button className="ghost small" onClick={() => setReview(mission.scan?.calls.find(call => call.id === row.callId) ?? null)}>
                  {row.file}:{row.line}</button><br />{row.kind}</p>)}</details>)}</td></tr>)}</tbody></table></div>
          {mission.plan && !mission.plan.changes.length && <div className="empty">No settings-only change is necessary or safely derivable. Review any findings below.</div>}
        </Panel>{!!mission.plan?.exceptions.length && <Panel title="Blocking findings"><div className="panel-body checks">{mission.plan.exceptions.map(exception =>
          <div className="check-row" key={exception.id}><div><h3>{exception.code}</h3><p>{exception.message}</p></div>{exception.callId && <button onClick={() => setReview(mission.scan?.calls.find(call => call.id === exception.callId) ?? null)}>Review caller</button>}</div>)}</div></Panel>}
        {mission.plan && <div className="evidence"><strong>Plan SHA-256</strong><br /><code>{mission.plan.hash}</code><br />Not proof of deployed release identity or comprehensive drift and permission checks.</div>}
        {!mode && <Panel title="Manual handoff & recovery" subtitle="No cockpit approval grants live authorization. Direct live settings writes remain disabled.">
          <div className="panel-body detail-list">
            <div><h3>Before external delivery</h3><p>Have an independent reviewer confirm the exact organization, website, environment,
              release/source linkage, explicit before/after values and plan hash. An authorized deployer uses the supported site-specific
              configuration or ALM process; do not upload a broad site export or edit permissions to force a pass.</p></div>
            <div><h3>Recollect before handoff</h3><p>Recheck current settings, views, roles, column controls and release evidence.
              Drift requires a fresh reviewed plan. Manual delivery is not atomic; changes can race after collection.
              Production validation is read-only and remains NO-GO until independently qualified.</p></div>
            <div><h3>Partial, conflicting or unknown result</h3><p>Stop and preserve the actual outcome and sanitized read-back.
              Do not declare the whole batch applied, retry automatically, or restore wildcard values.
              Recollect, compare each setting and obtain a newly approved explicit configuration or release-specific forward recovery.
              Session expiry, missing evidence and generic errors remain unverified.</p></div>
            <div><h3>What a declaration proves</h3><p>Only that an operator made a statement about this plan. Reconciliation checks scoped read-back;
              it does not attest who approved or deployed it, effective managed layers, runtime behavior, or independent sign-off.</p>
              {mission.external && <p>External declaration recorded at {mission.external.confirmedAt}; independent corroboration remains UNVERIFIED.</p>}</div>
          </div>
        </Panel>}
        {!mode && mission.status === "READY" && !!mission.plan?.changes.length && !mission.plan.exceptions.length &&
          <Panel title="Reconcile an external change" subtitle="Only after an authorized operator applies this batch outside the cockpit. This declaration is not approval or proof of application.">
            <form className="panel-body" onSubmit={event => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void run("Recording declaration and checking read-back", async () => {
                await api(`/missions/${mission.id}/external-verify`, missionSchema, {
                  planHash: mission.plan!.hash, confirmed: form.get("confirmed") === "on",
                  note: get(form, "note"),
                  ...(get(form, "productionConfirmation") ? { productionConfirmation: get(form, "productionConfirmation") } : {}),
                });
              });
            }}>
              <label className="field">External application description<textarea name="note" required minLength={12} maxLength={2000} placeholder="Describe the approved external process; do not enter secrets." /></label>
              {mission.target.environment === "prod" && <Field name="productionConfirmation" title={`Type APPLY PROD ${mission.target.siteId}`} required />}
              <label className="checkbox"><input type="checkbox" name="confirmed" required />I declare this exact plan was applied externally and request read-only reconciliation.</label>
              <button disabled={!!busy || !!active} type="submit">Record declaration &amp; verify</button>
            </form>
          </Panel>}</> :
        tab === "calls" ? <Panel title="Source-bound API inventory" subtitle="Unsupported callers stay visible. A manual review describes actual runtime behavior; it does not rewrite source code."
          action={<input aria-label="Filter call sites" placeholder="Filter file, table, or reason..." value={filter} onChange={event => setFilter(event.target.value)} style={{ maxWidth: 280 }} />}>
          <div className="table-wrap"><table><thead><tr><th>Source / request</th><th>Column use</th><th>Resolution</th><th /></tr></thead><tbody>
            {filteredCalls.map(call => {
              const decision = mission.resolutions.find(row => row.callId === call.id);
              const resolution = decision?.kind === "resolve" ? decision : undefined;
              return <tr key={call.id}><td><strong>{call.file}:{call.line}</strong><code>{resolution?.method ?? call.method ?? "UNKNOWN"} {resolution?.url ?? call.url ?? "(dynamic URL)"}</code>
                <p className="mono">SHA {call.sourceHash.slice(0, 12)}</p></td><td>{Object.entries(resolution?.columns ?? call.columns).map(([table, columns]) =>
                  <p key={table}><strong>{table}</strong><code>{columns.join(", ") || "(no known columns)"}</code></p>)}</td><td><Badge value={decision?.kind === "out-of-scope" ? "OUT OF SCOPE" : resolution ? "REVIEWED" : call.status} />
                    {call.reasons.map(reason => <p key={reason}>{reason}</p>)}</td><td><button disabled={!["READY", "BLOCKED"].includes(mission.status)} onClick={() => setReview(call)}>Inspect / review</button></td></tr>;
            })}</tbody></table></div>{!filteredCalls.length && <div className="empty">No matching call sites. An empty scan never passes the coverage gate.</div>}
        </Panel> : <><Panel title="Configuration read-back" subtitle="Checks cover collected inputs, not comprehensive drift or permission coverage.">
          <div className="panel-body checks">{[
            ["Planned values present", mission.verification?.readBackPassed], ["Collected web roles / table permissions unchanged", mission.verification?.securityUnchanged],
          ].map(([label, passed]) => <div className="check-row" key={String(label)}><strong>{label}</strong><Badge value={passed === undefined ? "PENDING" : passed ? "PASS" : "FAIL"} /></div>)}
            <div className="actions"><button disabled={!!active || !!busy || !mission.plan || !!mission.plan.exceptions.length || (!!mission.plan.changes.length && !mission.applied.length)}
              onClick={() => void run("Verifying", async () => { await api(`/missions/${mission.id}/verify`, missionSchema, {}); })}><Icon name="refresh" />Verify again</button>
              {!mode && <button onClick={() => { setSessionTarget(mission.target.id); setTab("setup"); }}><Icon name="settings" />Configure sessions & journeys</button>}</div></div>
        </Panel><Panel title={mode ? "Synthetic verification only" : "Runtime verification"} subtitle="Records are not stored. Missing data, sessions, and unvisited mutation paths stay unverified.">
          <div className="table-wrap"><table><thead><tr><th>Check</th><th>Profile</th><th>Result</th><th>Observed evidence</th></tr></thead><tbody>
            {mission.verification?.runtime.map((check, index) => <tr key={index}><td><strong>{check.name.split(" [")[0]}</strong>{check.name.includes(" [") && <p className="mono">{check.name.slice(check.name.indexOf(" [") + 1)}</p>}</td><td>{check.profile}</td><td><Badge value={check.status} /></td>
              <td>{check.httpStatus && <code>HTTP {check.httpStatus} / </code>}{check.message}</td></tr>)}</tbody></table></div>
          {!mission.verification && <div className="empty">Verification has not run. A passing static plan is not runtime proof.</div>}
        </Panel></>}
        </div>{mission.warnings.length > 0 && <details><summary>Scope notes and limitations ({mission.warnings.length})</summary>{mission.warnings.map(warning => <p className="small muted" key={warning} style={{ marginBottom: 8 }}>{warning}</p>)}</details>}
      </>}
    </>}
    </div></main>

    <Modal open={targetModal} title={editingTarget ? "Edit target" : "Connect and analyze a website"} close={() => setTargetModal(false)}>
      <form key={targetFormVersion} ref={targetFormRef} onInput={event => {
        if (event.target instanceof HTMLSelectElement || (event.target instanceof HTMLInputElement && event.target.type === "file")) return;
        if (guidedTarget && event.target instanceof HTMLInputElement && ["orgUrl", "tenantId"].includes(event.target.name)) clearGuidedWebsite();
        refreshTargetForm(value => value + 1);
      }} onChange={event => {
        if (event.target instanceof HTMLInputElement && event.target.type === "file") return;
        if (guidedTarget && event.target instanceof HTMLSelectElement && event.target.name === "credential") clearGuidedWebsite();
        if (guidedTarget && workspaceKind === "site" &&
            (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) &&
            ["siteId", "dataModel"].includes(event.target.name)) setWorkspace(null);
        refreshTargetForm(value => value + 1);
      }} onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (guidedTarget && targetStep < 3) { nextTargetStep(); return; }
        const form = new FormData(event.currentTarget);
        const targetBeingEdited = editingTarget;
        void run(targetBeingEdited ? "Saving target" : "Creating target and collecting live evidence", async () => {
          if (sourceSelectionRequired) throw new Error("Browse to a dedicated website source directory before saving.");
          if (workspace?.binding && workspace.binding !== JSON.stringify([get(form, "orgUrl"), get(form, "siteId"), get(form, "dataModel")])) {
            throw new Error("The selected environment, website or data model changed after download. Prepare the workspace again.");
          }
          const sourceImportId = sourceFiles.length ? await uploadSource(sourceFiles) : undefined;
          let sourceAttached = false;
          try {
            const fields = {
              name: get(form, "name"), environment: get(form, "environment"), orgUrl: get(form, "orgUrl"),
              siteUrl: get(form, "siteUrl"), siteId: get(form, "siteId"), dataModel: get(form, "dataModel"),
              sourceMode, credential: get(form, "credential"),
            };
            if (targetBeingEdited) {
              const update = targetUpdateInputSchema.parse({
                ...fields,
                tenantId: get(form, "tenantId") || null,
                siteVersion: get(form, "siteVersion") || null,
                siteVersionEvidence: get(form, "siteVersionEvidence") || null,
                ...(sourceImportId ? { sourceImportId } : {}),
              });
              await api(`/targets/${targetBeingEdited.id}`, targetSchema, update, "PUT");
              sourceAttached = true;
              setTargetModal(false); setEditingTarget(null);
            } else {
              if (!sourceImportId && !workspace) throw new Error("Prepare a dedicated website source directory before connecting.");
              const input = targetInputSchema.parse({
                ...fields, ...(sourceImportId ? { sourceImportId } : { sourcePath: workspace!.directory }), monitorMinutes: 0,
                ...(get(form, "tenantId") ? { tenantId: get(form, "tenantId") } : {}),
                ...(get(form, "siteVersion") ? { siteVersion: get(form, "siteVersion"), siteVersionEvidence: get(form, "siteVersionEvidence") } : {}),
              });
              const target = await api("/targets", targetSchema, input);
              sourceAttached = true;
              await launch(target); setTargetModal(false);
            }
          } catch (failure) {
            if (sourceImportId && !sourceAttached) {
              const cleanup = await fetch(`/api/source-imports/${sourceImportId}`, {
                method: "DELETE", headers: { Authorization: `Bearer ${sessionStorage.getItem(keyName) ?? ""}` },
              });
              if (!cleanup.ok) {
                throw new Error(`${failure instanceof Error ? failure.message : String(failure)} Temporary source cleanup returned HTTP ${cleanup.status}.`);
              }
            }
            throw failure;
          }
        });
      }}><div className="banner"><Icon name="lock" /><p>{editingTarget ? "Editing updates this target only. Existing missions remain unchanged." : "Connecting and analyzing are read-only. Nothing is changed on your website."}</p></div>
      {error && <div className="banner error" role="alert">{error}</div>}
      {loginNotice && <p role="status">{loginNotice}</p>}
      {guidedTarget && <><p className="eyebrow">Step {targetStep + 1} of 4</p>
        <h3 ref={targetStepRef} tabIndex={-1}>{["Connect to your environment", "Choose your website", "Prepare your working directory", "Review and start analysis"][targetStep]}</h3>
        <p>{[
          "Enter your organization URL. Sign in if you have not already done so.",
          "Find the website you want to review. Your website will not be modified.",
          "Choose where the source will be kept on this computer.",
          "Give this analysis a name and confirm its environment. You can review findings before making local changes.",
        ][targetStep]}</p>{busy && <p role="status">{busy}...</p>}</>}
      <div className="form-grid"><div className="target-step" hidden={guidedTarget && targetStep !== 3}>
        <Field name="name" title="Target label" required value={editingTarget?.name ?? ""} help="A memorable label, not a credential." />
        <label className="field">Environment<select name="environment" aria-label="Environment" required={guidedTarget} defaultValue={guidedTarget ? "" : editingTarget?.environment ?? "uat"}>
          {guidedTarget && <option value="">Select an environment</option>}{["dev", "test", "uat", "preprod", "prod"].map(env => <option key={env}>{env}</option>)}</select></label>
        </div><div className="target-step" hidden={guidedTarget && targetStep !== 0}>
        <Field name="orgUrl" title="Dataverse organization URL" type="url" required full value={editingTarget?.orgUrl ?? ""} help="https://yourorg.crm.dynamics.com" />
        {guidedTarget ? <details className="field full"><summary>Connection options (optional)</summary><div className="form-grid">
          <label className="field">Credential strategy<select name="credential" defaultValue="azure-cli"><option value="azure-cli">Azure CLI session</option><option value="default">Configured default Azure credential</option></select></label>
          <Field name="tenantId" title="Tenant ID (optional)" help="Use for an explicit Azure CLI tenant." />
        </div></details> : <>
        <label className="field">Credential strategy<select name="credential" defaultValue={editingTarget?.credential ?? "azure-cli"}><option value="azure-cli">Azure CLI session</option><option value="default">Configured default Azure credential</option></select></label>
        <Field name="tenantId" title="Tenant ID (optional)" value={editingTarget?.tenantId ?? ""} help="Use for an explicit Azure CLI tenant." />
        </>}
        <div className="field full"><div className="actions"><button type="button" disabled={!!busy} onClick={event => {
          const form = new FormData(event.currentTarget.form!);
          setLoginNotice("");
          void run("Complete Azure CLI sign-in in the new window", async () => {
            const result = await api("/auth/login", z.object({ signedIn: z.boolean(), notice: z.string() }), {
              confirmed: true, ...(get(form, "tenantId") ? { tenantId: get(form, "tenantId") } : {}),
            });
            setLoginNotice(result.notice);
          });
        }}>Sign in to Azure CLI</button>
        {!guidedTarget && workspaceKind === "site" && <button type="button" disabled={!!busy} onClick={event => {
          const form = new FormData(event.currentTarget.form!);
          setLoginNotice("");
          void run("Complete Power Platform CLI sign-in in the new window", async () => {
            const result = await api("/auth/pac-login", z.object({ signedIn: z.boolean(), notice: z.string() }),
              { confirmed: true, orgUrl: get(form, "orgUrl") });
            setLoginNotice(result.notice);
          });
        }}>Sign in to Power Platform CLI</button>}</div>
          <small>{guidedTarget ? "Your existing Azure CLI session is used automatically. Signing in opens a separate window and may change its active account." : "Azure CLI is used for discovery; signing in can change its active account. Power Platform CLI uses a separate profile."}</small></div>
        </div><div className="target-step" hidden={guidedTarget && targetStep !== 1}>
        <div className="field full"><button type="button" disabled={!!busy} onClick={event => {
          const form = new FormData(event.currentTarget.form!);
          void run("Discovering website records", async () => {
            const found = await api("/sites", sitesSchema, { orgUrl: get(form, "orgUrl"), credential: get(form, "credential"),
              ...(get(form, "tenantId") ? { tenantId: get(form, "tenantId") } : {}) });
            setSites(found.sites);
            if (!found.sites.length) throw new Error("No website records were found in this environment.");
          });
        }}><Icon name="radar" />Discover websites</button>{sites.length > 0 && <select aria-label="Discovered website" value={discoveredId ? `${discoveredId}:${discoveredModel}` : ""} onChange={event => {
          const [id, model] = event.target.value.split(":");
          if (guidedTarget && workspaceKind === "site" && (id !== discoveredId || model !== discoveredModel)) setWorkspace(null);
          setDiscoveredId(id ?? ""); setDiscoveredModel(model ?? "auto");
          const site = sites.find(row => row.id === id && row.dataModel === model); setDiscoveredUrl(site?.siteUrl ?? "");
        }}><option value="">Select a discovered website</option>{sites.map(site => <option key={`${site.id}-${site.dataModel}`} value={`${site.id}:${site.dataModel}`}>{site.name} / {site.dataModel}</option>)}</select>}
          <small>Sign in from Connections & sessions first if needed. Discovery reads website records, not just installed tables.</small></div>
        {guidedTarget ? <details className="field full"><summary>Enter website details manually</summary><div className="form-grid">
          <label className="field">Website ID<input name="siteId" required pattern="[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}" value={discoveredId} onChange={event => setDiscoveredId(event.target.value)} /></label>
          <label className="field">Data model<select name="dataModel" value={discoveredModel} onChange={event => setDiscoveredModel(event.target.value)}><option value="auto">Detect selected website</option><option value="standard">Standard</option><option value="enhanced">Enhanced</option></select></label>
        </div></details> : <>
          <label className="field">Website ID<input name="siteId" required pattern="[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}" value={discoveredId} onChange={event => setDiscoveredId(event.target.value)} /></label>
          <label className="field">Data model<select name="dataModel" value={discoveredModel} onChange={event => setDiscoveredModel(event.target.value)}><option value="auto">Detect selected website</option><option value="standard">Standard</option><option value="enhanced">Enhanced</option></select></label>
        </>}
        <label className="field full">Power Pages site URL<input name="siteUrl" type="url" required value={discoveredUrl} onChange={event => setDiscoveredUrl(event.target.value)} /><small>Enter the hostname if discovery cannot supply it.</small></label>
        </div><div className="target-step" hidden={guidedTarget && targetStep !== 2}>
        {!editingTarget && !guidedTarget && <label className="field full">How will you obtain the source?<select value={workspaceKind} onChange={event => {
          setWorkspaceKind(event.target.value as typeof workspaceKind); setWorkspace(null); setSourceFiles([]);
        }}><option value="upload">Upload a private copy (existing behavior)</option>
          <option value="existing">Use an existing local working directory</option>
          <option value="git">Clone a Git repository into a new directory</option>
          <option value="site">Download a website into a new directory</option></select></label>}
        {!editingTarget && workspaceKind !== "upload" && <div className="field full">
          {guidedTarget && <p>{workspaceKind === "existing" ? "Using your existing local source." :
            workspaceKind === "git" ? "Cloning a Git repository into a new directory." : "Downloading this website into a new directory."}</p>}
          <label>Absolute working-directory path<input value={workspacePath} onChange={event => { setWorkspacePath(event.target.value); setWorkspace(null); }}
            placeholder="C:\work\my-site" /></label>
          {workspaceKind === "git" && <label>Git remote URL<input value={workspaceRemote} onChange={event => { setWorkspaceRemote(event.target.value); setWorkspace(null); }}
            placeholder="https://example.com/team/site.git" /></label>}
          {workspaceKind === "site" && <label>Website type<select value={workspaceSiteType} onChange={event => {
            setWorkspaceSiteType(event.target.value as typeof workspaceSiteType); setWorkspace(null);
          }}><option value="traditional">Traditional Power Pages website</option><option value="spa">Code site (SPA)</option></select></label>}
          {guidedTarget && workspaceKind === "site" && <button type="button" disabled={!!busy} onClick={event => {
            const form = new FormData(event.currentTarget.form!);
            setLoginNotice("");
            void run("Complete Power Platform CLI sign-in in the new window", async () => {
              const result = await api("/auth/pac-login", z.object({ signedIn: z.boolean(), notice: z.string() }),
                { confirmed: true, orgUrl: get(form, "orgUrl") });
              setLoginNotice(result.notice);
            });
          }}>Sign in to Power Platform CLI</button>}
          <small>{workspaceKind === "existing"
            ? "Select the repository root or a dedicated folder. PortalScope initializes Git if no repository exists."
            : "Enter a new directory path. PortalScope will not overwrite an existing folder."}
            {workspaceKind === "site" && " Select a website and its data model above. Power Platform CLI must be installed and signed in separately; Azure CLI sign-in does not sign in PAC."}</small>
          <div className="actions"><button type="button" disabled={!!busy || !workspacePath} onClick={event => {
            const form = new FormData(event.currentTarget.form!);
            void run("Preparing workspace", async () => {
              const binding = JSON.stringify([get(form, "orgUrl"), get(form, "siteId"), get(form, "dataModel")]);
              const payload = workspaceKind === "existing" ? { kind: "existing", directory: workspacePath } :
                workspaceKind === "git" ? { kind: "git", directory: workspacePath, remote: workspaceRemote } :
                  { kind: "site", directory: workspacePath, orgUrl: get(form, "orgUrl"), siteId: get(form, "siteId"),
                    dataModel: get(form, "dataModel"), siteType: workspaceSiteType };
              const result = await api("/workspaces", z.object({ directory: z.string(), notice: z.string() }), payload);
              setWorkspace({ ...result, ...(workspaceKind === "site" ? { binding } : {}) });
            });
          }}>Prepare working directory</button></div>
          {workspace && <p role="status"><strong>Ready: {workspace.directory}</strong> {workspace.notice}</p>}
        </div>}
        {sourceMode === "local" && (editingTarget || workspaceKind === "upload") && <div className="field full">Dedicated website source directory
          <div className="actions"><input aria-label="Selected source directory" value={sourceFiles.length ? sourceFolderName :
            editingTarget?.sourceMode === "local" && editingTarget.sourcePath ? "Current source will be kept" : sourceFolderName}
            placeholder="No source directory selected" readOnly />
            <button type="button" disabled={!!busy} onClick={() => sourcePickerRef.current?.click()}>Browse…</button></div>
          <input ref={element => {
            sourcePickerRef.current = element;
            element?.setAttribute("webkitdirectory", "");
          }} type="file" multiple hidden onChange={event => {
            const selected = Array.from(event.currentTarget.files ?? []);
            const root = selected[0]?.webkitRelativePath.split("/")[0] ?? "";
            const excluded = new Set(["node_modules", ".git", "dist", "build", "coverage", ".auth", ".cockpit", "tests", "__tests__", "test-results", "playwright-report"]);
            const files = selected.filter(file => {
              const parts = file.webkitRelativePath.split("/").slice(1);
              return parts.length > 0 && !parts.some(part => part.startsWith(".") || excluded.has(part)) &&
                !/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(parts.at(-1) ?? "");
            });
            setSourceFolderName(root);
            setSourceFiles(files);
            event.currentTarget.value = "";
          }} />
          <small>{sourceFiles.length ? `${sourceFiles.length} source file(s) selected. Dependencies, hidden files, and tests are skipped.` :
            editingTarget?.sourceMode === "local" && editingTarget.sourcePath ? "The current source remains unless you select a replacement." :
              sourceFolderName ? "The selected folder has no source files PortalScope can analyze." :
                "Choose the locally acquired website source folder. The selected files are sent only to this loopback cockpit."}</small>
        </div>}</div>
      </div><details hidden={guidedTarget && targetStep !== 3}><summary>Optional view-version evidence</summary><div className="form-grid">
        <Field name="siteVersion" title="Site version" value={editingTarget?.siteVersion ?? ""} help="Only needed to approve UseFieldsFromView; e.g. 9.8.8.1." />
        <Field name="siteVersionEvidence" title="Version evidence" value={editingTarget?.siteVersionEvidence ?? ""} help="Describe where this version was observed." />
      </div></details>{guidedTarget && targetStep === 3 && <p className="small muted">Website: {discoveredUrl}. Working directory: {workspace?.directory}. Analysis reads the website configuration and local source; it does not deploy changes.</p>}
      <div className="form-footer"><button type="button" disabled={!!busy} onClick={() => setTargetModal(false)}>Cancel</button>
        {guidedTarget && targetStep > 0 && <button type="button" disabled={!!busy} onClick={() => { setError(""); setTargetStep(step => step - 1); }}>Back</button>}
        {guidedTarget && targetStep < 3 ? <button type="button" className="primary" disabled={!!busy} onClick={nextTargetStep}>Continue</button> : <button className="primary"
        disabled={!!busy || !targetFieldsValid() || sourceSelectionRequired || sourceMode !== "local" || (!!editingTarget && !!targetManagementLock(editingTarget))}>
        <Icon name={editingTarget ? "settings" : "radar"} />{editingTarget ? "Save target" : "Connect & analyze"}</button>}</div></form>
    </Modal>

    <Modal open={!!deletingTarget} title="Delete target and associated data" close={() => {
      setDeletingTarget(null); setDeleteConfirmed(false);
    }}>
      {deletingTarget && <form onSubmit={event => {
        event.preventDefault();
        const target = deletingTarget;
        void run("Deleting target and associated data", async () => {
          const result = await api(`/targets/${target.id}`, targetDeletionSchema, undefined, "DELETE");
          setDeletingTarget(null); setDeleteConfirmed(false);
          if (mission?.target.id === target.id) { setSelectedId(""); setMission(null); setTab("setup"); }
          if (result.sourceCleanup === "failed") {
            setError("The target and associated records were deleted, but PortalScope could not remove a private source copy. Review local cockpit storage.");
          }
        });
      }}><p>This permanently removes <strong>{deletingTarget.name}</strong>, all associated missions, role profiles and saved sessions, and journeys. PortalScope-owned source is removed when no other retained record uses it. External source folders are never deleted.</p>
        <label className="checkbox"><input type="checkbox" required checked={deleteConfirmed} onChange={event => setDeleteConfirmed(event.target.checked)} />
          I understand this deletion cannot be undone.</label>
        <div className="form-footer"><button type="button" onClick={() => {
          setDeletingTarget(null); setDeleteConfirmed(false);
        }}>Cancel</button><button className="primary" disabled={!!busy || !deleteConfirmed}>Delete target</button></div>
      </form>}
    </Modal>

    <Modal open={approval?.mode === "synthetic"} title="Approve synthetic simulation" close={() => setApproval(null)}>
      {approval?.mode === "synthetic" && approval.plan && <form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget);
        void run("Submitting approval", async () => {
          await api(`/missions/${approval.id}/approve`, missionSchema, { planHash: approval.plan!.hash, confirmed: form.get("confirmed") === "on",
            ...(get(form, "productionConfirmation") ? { productionConfirmation: get(form, "productionConfirmation") } : {}) });
          setApproval(null);
        });
      }}><div className="banner"><Icon name="lock" /><div><strong>{approval.target.name} / {approval.target.environment.toUpperCase()}</strong>
        <p>Simulation only. No real environment will be contacted.</p></div></div>
        {approval.plan.changes.map(change => <div key={change.settingId} style={{ marginBottom: 16 }}><h3>{change.name}</h3><div className="diff-before"><code>{change.before}</code></div><div className="diff-after"><code>{change.after}</code></div></div>)}
        <p className="small muted" style={{ marginBottom: 16 }}>Read-back and configured verification follow automatically. Permissions are never modified. Partial failures remain recorded; unsupported wildcard rollback is never attempted.</p>
        <label className="checkbox"><input type="checkbox" name="confirmed" required />I reviewed this exact batch and authorize its simulation.</label>
        <div className="form-footer"><button type="button" onClick={() => setApproval(null)}>Cancel</button><button className="primary" disabled={!!busy}><Icon name="lock" />Approve simulation</button></div></form>}
    </Modal>

    <Modal open={!!review} title="Inspect and resolve a source-bound caller" close={() => setReview(null)}>
      {review && mission && <form key={review.id} onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget);
        void run("Saving source-bound review", async () => {
          await api(`/missions/${mission.id}/resolve`, missionSchema, {
            callId: review.id, sourceHash: review.sourceHash, kind: reviewKind, url: get(form, "url"),
            ...(reviewKind === "resolve" ? { method: get(form, "method"), entitySet: get(form, "entitySet"),
              columns: JSON.parse(get(form, "columns")) as unknown } : {}),
            note: get(form, "note"), confirmed: form.get("confirmed") === "on",
          }); setReview(null);
        });
      }}><p className="small muted">{review.file}:{review.line} / SHA {review.sourceHash.slice(0, 16)}</p>
        {snippet && <pre className="evidence">{snippet.text.split("\n").map((line, index) => `${snippet.firstLine + index}  ${line}`).join("\n")}</pre>}
        <div className="banner"><Icon name="alert" /><p>Describe the actual runtime call after reviewing the source. This does not rename fields or fix application code. Unknown columns still block the plan.</p></div>
        <div className="form-grid"><label className="field full">Review disposition<select value={reviewKind} onChange={event => setReviewKind(event.target.value === "out-of-scope" ? "out-of-scope" : "resolve")}>
          <option value="resolve">Resolve the actual Power Pages request</option><option value="out-of-scope" disabled={review.apiEvidence !== "ambiguous"}>Exclude a proven non-Power-Pages request</option></select>
          <small>Explicit API routes and SDK callers cannot be excluded. Ambiguous fetch/AJAX calls need actual endpoint evidence.</small></label>
          {reviewKind === "resolve" && <><label className="field">Method<select name="method" defaultValue={review.method ?? "GET"}>{["GET", "POST", "PATCH", "DELETE"].map(method => <option key={method}>{method}</option>)}</select></label>
          <label className="field">Entity set<select name="entitySet" defaultValue={review.entitySet ?? ""} required><option value="">Select metadata entity set</option>{mission.inventory?.tables.map(table => <option key={table.logicalName} value={table.entitySetName}>{table.entitySetName}</option>)}</select></label>
          </>}
          <Field name="url" title={reviewKind === "resolve" ? "Actual API URL" : "Actual non-Power-Pages URL"} required full value={review.url ?? ""} />
          {reviewKind === "resolve" && <label className="field full">Actual columns by table logical name (JSON)<textarea name="columns" defaultValue={JSON.stringify(review.columns, null, 2)} required /><small>Available tables: {mission.inventory?.tables.map(table => table.logicalName).join(", ")}. Include related-table and payload/response columns.</small></label>}
          <label className="field full">Review evidence / explanation<textarea name="note" required minLength={12} placeholder="Explain how you established the actual runtime request and its columns." /></label>
        </div><label className="checkbox" style={{ marginTop: 16 }}><input name="confirmed" type="checkbox" required />I reviewed the source/runtime behavior and confirm this mapping. It is bound to this source hash.</label>
        <div className="form-footer"><button type="button" onClick={() => setReview(null)}>Close</button><button className="primary" disabled={!!busy || !["READY", "BLOCKED"].includes(mission.status)}>Save review & re-evaluate</button></div></form>}
    </Modal>

    <Modal open={sessionModal} title="Create a private verification session" close={() => setSessionModal(false)}>
      {chosenTarget && <form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget);
        void run("Opening private role session", async () => {
          const file = form.get("storage");
          const storageState: unknown = file instanceof File && file.size > 0 ? JSON.parse(await file.text()) : undefined;
          await api(`/targets/${chosenTarget.id}/profiles`, profileSchema, { name: get(form, "name"), roleIds: form.getAll("roleIds"),
            anonymous: form.get("anonymous") === "on", ...(storageState !== undefined ? { storageState } : {}) });
          setSessionModal(false);
        });
      }}><p className="muted small" style={{ marginBottom: 20 }}>Target: {chosenTarget.name}. Sign in in the opened browser, then choose Finish sign-in here. Only state belonging to this website is retained.</p>
        <Field name="name" title="Profile label" required help="For example: approver test session. Do not enter a password." />
        <div className="checkbox-list">{liveRoles.map(role => <label className="checkbox" key={role.id}><input type="checkbox" name="roleIds" value={role.id} />{role.name}</label>)}
          {!liveRoles.length && <p className="small muted">Open this target's collected mission first to choose its relevant web roles.</p>}
          <label className="checkbox"><input type="checkbox" name="anonymous" />Anonymous session / no sign-in browser</label></div>
        <label className="field">Optional existing Playwright storage-state file<input name="storage" type="file" accept=".json" /><small>Private local state only. Never commit or include this file in evidence.</small></label>
        <div className="form-footer"><button type="button" onClick={() => setSessionModal(false)}>Cancel</button><button className="primary" disabled={!!busy}>Create session</button></div></form>}
    </Modal>
    <Modal open={journeyModal} title="Configure a reusable application journey" close={() => setJourneyModal(false)}>
      {chosenTarget && <form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget);
        void run("Saving journey", async () => {
          await api(`/targets/${chosenTarget.id}/journeys`, journeyDtoSchema, journeySchema.parse({
            name: get(form, "name"), profileId: get(form, "profileId"), isolatedNonproductionData: form.get("isolated") === "on",
            steps: JSON.parse(get(form, "steps")) as unknown,
          })); setJourneyModal(false);
        });
      }}><div className="form-grid"><Field name="name" title="Journey name" required />
        <label className="field">Role profile<select name="profileId" required>{state?.profiles.filter(profile => profile.targetId === chosenTarget.id && profile.status !== "CANCELLED").map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>
        <label className="field full">Journey steps (JSON)<textarea name="steps" rows={9} required defaultValue={JSON.stringify([
          { action: "goto", path: "/" }, { action: "visible", selector: "#replace-with-your-feature-selector" },
        ], null, 2)} /><small>Actions: goto(path), visible(selector), text(selector,text), click(selector), fill(selector,value). Replace the sample with meaningful feature assertions. No arbitrary JavaScript or credential storage.</small></label></div>
        <label className="checkbox"><input name="isolated" type="checkbox" />I authorize the configured interactive steps using isolated nonproduction records. Production permits navigation and assertions only.</label>
        <div className="form-footer"><button type="button" onClick={() => setJourneyModal(false)}>Cancel</button><button className="primary" disabled={!!busy}>Save reusable journey</button></div></form>}
    </Modal>
  </div><DisclaimerNotice /></div>;
}
