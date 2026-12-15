import { evidenceFor } from "./engine.ts";
import type { ServerResponse } from "node:http";
import type { Mission } from "./types.ts";
import type { Gate } from "../core/types.ts";

const escape = (value: unknown) => String(value ?? "Not recorded")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const list = (items: string[], empty: string) => items.length
  ? `<ul>${items.map(item => `<li>${escape(item)}</li>`).join("")}</ul>` : `<p>${escape(empty)}</p>`;
const rows = (items: [string, unknown][]) => `<dl>${items.map(([name, value]) =>
  `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;

export function reportFor(input: Mission): string {
  const evidence = evidenceFor(input);
  const mission = evidence.mission;
  const { target, plan, scan, inventory, verification } = mission;
  const gates = (title: string, values: Gate[] | undefined) =>
    `<h3>${title}</h3>${values ? values.map(gate => `<article><strong>${escape(gate.id)}: ${gate.passed ? "PASS" : "FAIL"}</strong>${
      list(gate.failures.map(finding => `${finding.code}: ${finding.message}`), "No failures recorded for this gate.")}</article>`).join("") || "<p>No gates recorded.</p>" : "<p>Not recorded.</p>"}`;
  const changes = plan ? plan.changes.map(change => `<article>
    <h3>${escape(change.name)}</h3>${rows([["Table", change.table], ["Setting ID", change.settingId],
      ["Before", change.before || "(empty)"], ["Proposed after", change.after || "(empty)"]])}
    <h4>Column rationale / source references</h4>${list(change.evidence.map(item =>
      `${item.table}.${item.column} — ${item.kind}; ${item.file}:${item.line}; call ${item.callId}`), "No column evidence recorded.")}
    </article>`).join("") || "<p>No changes proposed in this plan. This does not establish a clean environment.</p>" : "<p>Plan not yet recorded.</p>";
  const dimensions = verification?.dimensions;
  const dimensionRows = dimensions ? (["configuration", "provenance", "columnSecurity", "runtime", "signOff"] as const)
    .map(key => `${key}: ${dimensions[key].status} — ${dimensions[key].detail}`) : [];
  const checkedAt = new Date().toISOString();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PortalScope change review report</title>
<script>
  (() => {
    const param = new URLSearchParams(window.location.search).get("clawpilotTheme");
    const theme =
      param || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", theme);
  })();
</script>
<style>
:root {
  color-scheme: light;
  --cp-bg: #f7f4ef;
  --cp-bg-elevated: #fcfbf8;
  --cp-surface: #ffffff;
  --cp-surface-soft: #f5f5f5;
  --cp-border: #dedede;
  --cp-border-strong: #919191;
  --cp-text: #242424;
  --cp-text-muted: #5c5c5c;
  --cp-text-soft: #6f6f6f;
  --cp-accent: #b11f4b;
  --cp-accent-hover: #9a1a41;
  --cp-accent-soft: rgba(177, 31, 75, 0.08);
  --cp-accent-fg: #ffffff;
  --cp-success: #16a34a;
  --cp-danger: #dc2626;
  --cp-warning: #f59e0b;
  --cp-link: #0078d4;
  --cp-shadow: 0 18px 48px rgba(0, 0, 0, 0.12);
  --cp-overlay: rgba(255, 255, 255, 0.8);
  --cp-panel: rgba(255, 255, 255, 0.86);
  --cp-panel-strong: rgba(255, 255, 255, 0.96);
  --cp-sheen: rgba(255, 255, 255, 0.55);
  --cp-highlight: rgba(177, 31, 75, 0.12);
}
html[data-theme="dark"] {
  color-scheme: dark;
  --cp-bg: #3d3b3a;
  --cp-bg-elevated: #343231;
  --cp-surface: #292929;
  --cp-surface-soft: #2e2e2e;
  --cp-border: #474747;
  --cp-border-strong: #5f5f5f;
  --cp-text: #dedede;
  --cp-text-muted: #919191;
  --cp-text-soft: #b0b0b0;
  --cp-accent: #fd8ea1;
  --cp-accent-hover: #fb7b91;
  --cp-accent-soft: rgba(253, 142, 161, 0.14);
  --cp-accent-fg: #1a1a1a;
  --cp-success: #4ade80;
  --cp-danger: #f87171;
  --cp-warning: #fbbf24;
  --cp-link: #4da6ff;
  --cp-shadow: 0 18px 48px rgba(0, 0, 0, 0.32);
  --cp-overlay: rgba(41, 41, 41, 0.88);
  --cp-panel: rgba(41, 41, 41, 0.72);
  --cp-panel-strong: rgba(41, 41, 41, 0.96);
  --cp-sheen: rgba(255, 255, 255, 0.04);
  --cp-highlight: rgba(253, 142, 161, 0.12);
}
:root { --cp-print-surface: #ffffff; --cp-print-text: #242424; --cp-print-muted: #5c5c5c; --cp-print-accent: #b11f4b; --cp-print-border: #dedede; }
body { margin: 0; background: var(--cp-bg); color: var(--cp-text); font: 15px/1.5 "Segoe UI", Aptos, Calibri, -apple-system, BlinkMacSystemFont, sans-serif; }
main { max-width: 980px; margin: auto; padding: 32px; }
header, section { background: var(--cp-surface); border: 1px solid var(--cp-border); border-radius: 16px; padding: 24px; margin-bottom: 16px; }
h1, h2, h3, h4 { line-height: 1.25; } h1 { margin-top: 0; } h2 { color: var(--cp-accent); }
article { border-top: 1px solid var(--cp-border); padding: 8px 0; }
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
dt { color: var(--cp-text-muted); font-weight: 600; } dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
li { margin: 4px 0; overflow-wrap: anywhere; } pre { white-space: pre-wrap; overflow-wrap: anywhere; font-family: Consolas, "Courier New", Courier, monospace; }
.notice { border-left: 4px solid var(--cp-accent); padding-left: 16px; } .muted { color: var(--cp-text-muted); }
@media print { html[data-theme] { color-scheme: light; --cp-surface: var(--cp-print-surface); --cp-text: var(--cp-print-text); --cp-text-muted: var(--cp-print-muted); --cp-accent: var(--cp-print-accent); --cp-border: var(--cp-print-border); }
body { background: var(--cp-surface); color: var(--cp-text); } main { max-width: none; padding: 0; }
header, section { border: 0; border-radius: 0; padding: 0; } h2, h3 { break-after: avoid; } article { break-inside: avoid; } }
</style></head><body><main>
<header><p class="muted">PORTALSCOPE · CHANGE ADVISORY BOARD</p><h1>Power Pages column change review</h1>
<p class="notice"><strong>${mission.mode === "synthetic" ? "SYNTHETIC SIMULATION — not live evidence." : "RECORDED LIVE ANALYSIS — not an approval or production sign-off."}</strong>
This is a point-in-time, redacted record. Independently validate the current target, release, permissions and deployment outcome.</p>
${rows([["Report generated (UTC)", checkedAt], ["Mission ID", mission.id], ["Recorded status", mission.status],
  ["Phase", mission.phase], ["Created", mission.createdAt], ["Last recorded update", mission.updatedAt],
  ["Evidence SHA-256", evidence.integrity.sha256]])}
<p>The digest identifies the redacted JSON snapshot embedded below. It is not a signature, freshness check, or proof of approval. A separately downloaded JSON must have the same digest to match this report.</p></header>
<section><h2>Scope and target</h2>${rows([["Target", target.name], ["Environment (operator-declared)", target.environment],
  ["Dataverse organization", target.orgUrl], ["Website", target.siteUrl], ["Website ID", target.siteId],
  ["Collected data model", inventory?.dataModel], ["Inventory collected", inventory?.collectedAt],
  ["Source files", scan?.files.length], ["API call sites", scan?.calls.length]])}
<p>The scope is this recorded site and collected inputs, not an independently established inventory of all sites or callers. Power Pages table permissions and column controls require separate assessment.</p></section>
<section><h2>Proposed settings changes</h2><p>Proposals affect existing Web API fields settings; they do not authorize or apply live changes.</p>
${rows([["Plan generated", plan?.generatedAt], ["Plan SHA-256", plan?.hash], ["Proposed changes", plan?.changes.length]])}${changes}</section>
<section><h2>Findings, exceptions and coverage gaps</h2>
<h3>Plan exceptions</h3>${plan ? list(plan.exceptions.map(item => `${item.code}: ${item.message}${item.table ? `; table ${item.table}` : ""}${item.callId ? `; call ${item.callId}` : ""}`), "No plan exceptions recorded.") : "<p>Plan not recorded; exceptions have not been assessed.</p>"}
<h3>Collection, scan and mission warnings</h3>${list([...(inventory?.errors ?? []), ...(scan?.errors ?? []), ...mission.warnings, ...(mission.error ? [mission.error] : [])], "No recorded errors or warnings; missing inputs are not a pass.")}
<h3>Source call sites</h3>${scan ? list(scan.calls.map(call => `${call.id} — ${call.file}:${call.line}; ${call.status}; ${call.method ?? "unknown method"}; ${call.entitySet ?? "unknown entity set"}; columns ${Object.entries(call.columns).map(([table, columns]) => `${table}: ${columns.join(", ")}`).join("; ") || "not recorded"}; ${call.reasons.join("; ") || "no recorded reasons"}`), "No call sites recorded; coverage is not established.") : "<p>Source scan not recorded.</p>"}
<h3>Recorded source reviews</h3>${list(mission.resolutions.map(item => `${item.kind} — call ${item.callId}; source SHA-256 ${item.sourceHash}; review note ${item.note}`), "No source reviews recorded.")}</section>
<section><h2>Gates and recorded verification</h2>
${gates("Current configuration gates", plan?.currentGates)}${gates("Proposed configuration gates", plan?.proposedGates)}
${rows([["Verification time", verification?.checkedAt], ["Scope", verification?.scope],
  ["Read-back passed", verification?.readBackPassed], ["Collected security unchanged", verification?.securityUnchanged],
  ["Verification complete within recorded scope", verification?.complete], ["Invalidated at", verification?.invalidatedAt]])}
<h3>Invalidation reasons</h3>${list(verification?.invalidationReasons ?? [], verification ? "No invalidation reasons recorded." : "Verification not recorded.")}
<h3>Verification dimensions</h3>${list(dimensionRows, "No verification dimensions recorded; all remain unverified.")}
<h3>Runtime checks</h3>${list(verification?.runtime.map(check => `${check.status} — ${check.name}; profile ${check.profile}; ${check.message}${check.httpStatus === undefined ? "" : `; HTTP ${check.httpStatus}`}`) ?? [], "No runtime checks recorded.")}
${gates("Verification gates", verification?.gates)}</section>
<section><h2>Application and approval boundary</h2><p>${mission.mode === "synthetic"
    ? "Recorded application is a simulation only; no live settings were changed."
    : "Live settings must be applied through an independently authorized external process. Recorded declarations and local approvals are not independent proof of approval or application."}</p>
${rows([["External declaration recorded", mission.external?.confirmedAt], ["Declared status", mission.external?.declaration?.declaredStatus],
  ["Read-back outcome", mission.external?.outcome?.state], ["Outcome checked", mission.external?.outcome?.checkedAt],
  ["Local handoff approval recorded", mission.handoff?.approval?.approvedAt], ["Approval expiry", mission.handoff?.approval?.expiresAt],
  ["Approval revoked", mission.handoff?.approval?.revokedAt]])}
<h3>Recorded application history</h3>${list(mission.applied.map(item => `${item.at} — ${item.name}: ${item.value}`), "No application history recorded.")}
<h3>Recorded per-setting external outcome</h3>${list(mission.external?.outcome?.settings.map(item => `${item.settingId}: ${item.state}`) ?? [], "No per-setting outcome recorded.")}
<p>Independent CAB decision, change ticket, deployer identity, scheduling, rollback and release authorization are not established by this report. Record them in the organization's approval system.</p></section>
<section><h2>Provenance and limitations</h2>${rows([["Source SHA-256", scan?.sourceHash], ["Git commit", mission.gitCommit],
  ["Plan security SHA-256", plan?.securityHash], ["Plan snapshot SHA-256", plan?.snapshotHash],
  ["Source provenance status", scan?.provenance?.status], ["Declared release", scan?.provenance?.releaseId],
  ["Declared artifact SHA-256", scan?.provenance?.artifactHash], ["Column-control collection status", inventory?.columnSecurity?.status],
  ["Column-control authorization model", inventory?.columnSecurity?.authorizationModel]])}
<p>Source and security collection records are not independent proof of the deployed release or effective access.</p>
<h3>Column-control collection reasons</h3>${list(inventory?.columnSecurity?.reasons ?? [], "No collection reasons recorded.")}
<h3>Missing verification dimensions</h3>${list(mission.exportEvidence?.missingDimensions ?? [], "No missing dimensions listed; see the recorded dimension statuses and limitations.")}
${list(evidence.limitations, "No limitations recorded.")}
<p>${escape(mission.exportEvidence?.integrityScope)}</p></section>
<section><h2>Recorded event timeline</h2>${list(mission.events.map(event => `${event.at} — ${event.phase} / ${event.level}: ${event.message}`), "No events recorded.")}</section>
<section><h2>Evidence JSON snapshot</h2><p>This exact redacted snapshot is included for correlation and recovery. Download the separate JSON for machine verification. Review both files for sensitive information before sharing.</p>
<details><summary>Show embedded evidence JSON</summary><pre>${escape(JSON.stringify(evidence, null, 2))}</pre></details></section>
</main></body></html>`;
}

export function sendReport(response: ServerResponse, mission: Mission): void {
  const html = reportFor(mission);
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Disposition": `attachment; filename="portalscope-${mission.id}-report.html"`,
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(html);
}
