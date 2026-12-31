import { canonical } from "../core/types.ts";
import type { Inventory, Scan } from "../core/types.ts";
import { allowedColumns, auditConfig, auditCoverage, auditNames, explicitColumns, logicalColumn } from "../audit/index.ts";
import { sha256 } from "./source.ts";
import { securityHash } from "./security.ts";
export { securityHash } from "./security.ts";
import type { ColumnEvidence, Exception, Plan, Resolution, Target } from "./types.ts";

const sortedRows = <T>(rows: T[]): T[] => [...rows].sort((a, b) => canonical(a).localeCompare(canonical(b)));
const strings = (rows: string[]) => [...new Set(rows)].sort();
export function provenanceBinding(scan: Scan) {
  if (!scan.provenance) return null;
  const { recordedAt: _at, ...provenance } = scan.provenance;
  return { ...provenance, evidenceReferences: strings(provenance.evidenceReferences) };
}
export function relevantSnapshotHash(inv: Inventory, scan: Scan): string {
  return sha256(canonical({
    identity: { environment: inv.environment, orgUrl: inv.orgUrl, siteUrl: inv.siteUrl, siteId: inv.siteId, dataModel: inv.dataModel },
    siteVersion: inv.siteVersion, siteVersionEvidence: inv.siteVersionEvidence,
    settings: sortedRows(inv.settings),
    tables: sortedRows(inv.tables.map(table => ({
      ...table, attributes: strings(table.attributes), lookupAttributes: strings(table.lookupAttributes),
    }))),
    coverage: inv.coverage ?? null, configurationIssues: inv.configurationIssues ?? null,
    security: securityHash(inv), errors: strings(inv.errors),
    sourceHash: scan.sourceHash, provenance: provenanceBinding(scan),
    sourceManifest: scan.manifest ? sortedRows(scan.manifest) : null,
  }));
}
export const audit = (inv: Inventory, scan: Scan) => [auditConfig(inv), auditNames(inv), auditCoverage(inv, scan)];
export function reviewCalls(scan: Scan, resolutions: Resolution[], target: Target): Scan {
  const reviewed = structuredClone(scan);
  for (const resolution of resolutions) {
    const call = reviewed.calls.find(row => row.id === resolution.callId);
    if (!call || call.sourceHash !== resolution.sourceHash) throw new Error("A source-bound review is stale or references an unknown call.");
    if (call.reasons.some(reason => /^(?:Script syntax is not completely parseable|Unclosed HTML script block|External script dependency is not linked|Inline HTML event handlers are not analyzed|Source exceeds the 256 KiB safe per-file analysis limit|Source nesting exceeds the scanner's safe analysis limit)/.test(reason))) {
      throw new Error("Incomplete source coverage cannot be resolved as an individual request; correct or include the source.");
    }
    if (resolution.kind === "out-of-scope") {
      const url = new URL(resolution.url, target.siteUrl);
      if (call.apiEvidence !== "ambiguous" || decodeURIComponent(url.pathname).toLowerCase().startsWith("/_api/")) {
        throw new Error("Explicit Power Pages API callers cannot be excluded. Resolve their actual request instead.");
      }
      reviewed.calls = reviewed.calls.filter(row => row.id !== call.id);
      continue;
    }
    Object.assign(call, {
      method: resolution.method, url: resolution.url, entitySet: resolution.entitySet,
      columns: resolution.columns, status: "RESOLVED", reasons: [],
    });
  }
  return reviewed;
}
export function makePlan(target: Target, inv: Inventory, originalScan: Scan, resolutions: Resolution[], synthetic = false): Plan {
  const scan = reviewCalls(originalScan, resolutions, target);
  const exceptions: Exception[] = [];
  const evidence: ColumnEvidence[] = [];
  const candidate = structuredClone(inv);
  const changes: Plan["changes"] = [];
  for (const error of scan.errors) exceptions.push({ id: `scan:${exceptions.length}`, code: "SCAN_INCOMPLETE", message: error });
  for (const call of scan.calls) {
    if (call.status === "UNRESOLVED" || call.reasons.length) {
      exceptions.push({ id: call.id, callId: call.id, code: "UNRESOLVED_CALL", message: call.reasons.join("; ") || "Review the actual runtime request." });
    }
    if (call.url) {
      try {
        const url = new URL(call.url, target.siteUrl);
        if (url.origin !== new URL(target.siteUrl).origin || !url.pathname.startsWith("/_api/")) {
          exceptions.push({ id: `${call.id}:origin`, callId: call.id, code: "API_ORIGIN", message: "The call is not bound to this website's /_api/ origin." });
        }
      } catch { exceptions.push({ id: `${call.id}:url`, callId: call.id, code: "INVALID_URL", message: "The API URL cannot be resolved." }); }
    }
    for (const [tableName, columns] of Object.entries(call.columns)) {
      const table = inv.tables.find(row => row.logicalName === tableName);
      for (const property of columns) {
        const column = table ? logicalColumn(table, property) : property;
        evidence.push({
          table: tableName, column, file: call.file, line: call.line, callId: call.id,
          kind: call.uses.filter(use => use.table === tableName && (use.column === property || use.column === column))
            .map(use => use.kind).filter((kind, index, all) => all.indexOf(kind) === index).join(", ") || "reviewed request",
        });
      }
    }
  }
  for (const table of inv.tables) {
    if (table.customActivity) continue;
    const rows = inv.settings.filter(row => row.name === `Webapi/${table.logicalName}/fields`);
    const required = evidence.filter(row => row.table === table.logicalName);
    const invalidRequired = required.filter(row => !table.attributes.includes(row.column));
    for (const row of invalidRequired) exceptions.push({
      id: `${row.callId}:${row.column}`, callId: row.callId, table: table.logicalName,
      code: "INVALID_REQUEST_COLUMN", message: `The request uses unknown column ${row.column}; fixing a setting cannot repair incorrect source code.`,
    });
    if (rows.length !== 1) {
      if (required.length || rows.some(row => row.value.includes("*"))) exceptions.push({
        id: `${table.logicalName}:settings`, table: table.logicalName, code: "SETTING_NOT_UNIQUE",
        message: "A unique existing fields setting is required. Creating/deleting ambiguous settings is not automated.",
      });
      continue;
    }
    const setting = rows[0]!;
    const existing = explicitColumns(inv, table.logicalName);
    const wildcard = setting.value.includes("*");
    const invalidExisting = existing.some(column => !table.attributes.includes(column));
    const effective = allowedColumns(inv, table.logicalName);
    const missing = required.some(row => !effective.has(row.column));
    if (!wildcard && !invalidExisting && !missing && new Set(existing).size === existing.length) continue;
    if (!required.length) {
      exceptions.push({ id: `${table.logicalName}:unused`, table: table.logicalName, code: "NO_CALLER_EVIDENCE",
        message: "No caller was discovered for this table. It is not safe to assume it is unused or allow every metadata column." });
      continue;
    }
    const columns = new Set(existing.filter(column => table.attributes.includes(column)));
    for (const row of required) if (table.attributes.includes(row.column)) columns.add(row.column);
    const after = [...columns].sort().join(",");
    if (after !== setting.value) {
      changes.push({
        settingId: setting.id, name: setting.name, table: table.logicalName, before: setting.value, after,
        ...(setting.etag ? { etag: setting.etag } : {}), evidence: required,
      });
      candidate.settings.find(row => row.id === setting.id)!.value = after;
    }
  }
  const proposedGates = audit(candidate, scan);
  for (const gate of proposedGates) for (const failure of gate.failures) {
    if (!exceptions.some(row => row.code === failure.code && row.callId === failure.callSite &&
        row.table === failure.table && row.message === failure.message)) {
      exceptions.push({
        id: `${gate.id}:${exceptions.length}`, code: failure.code, message: failure.message,
        ...(failure.callSite ? { callId: failure.callSite } : {}), ...(failure.table ? { table: failure.table } : {}),
      });
    }
  }
  const hash = sha256(canonical({
    target: { id: target.id, siteId: target.siteId, orgUrl: target.orgUrl, siteUrl: target.siteUrl, environment: target.environment },
    sourceHash: scan.sourceHash, snapshotHash: relevantSnapshotHash(inv, scan),
    changes: sortedRows(changes.map(change => ({ ...change, evidence: sortedRows(change.evidence) }))),
    resolutions: sortedRows(resolutions.map(row => row.kind === "out-of-scope" ? row : ({
      ...row, columns: Object.fromEntries(Object.entries(row.columns).map(([table, columns]) => [table, strings(columns)])),
    }))),
  }));
  return {
    hash, generatedAt: new Date().toISOString(), sourceHash: scan.sourceHash, securityHash: securityHash(inv),
    snapshotHash: relevantSnapshotHash(inv, scan),
    changes, exceptions, currentGates: audit(inv, scan), proposedGates, columnEvidence: evidence,
  };
}
