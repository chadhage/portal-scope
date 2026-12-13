import { gate } from "../core/types.ts";
import type { Finding, Gate, Inventory, Scan, Table } from "../core/types.ts";

export function tableSetting(inv: Inventory, table: string, suffix: string): string | undefined {
  const rows = inv.settings.filter(s => s.name === `Webapi/${table}/${suffix}`);
  return rows.length === 1 ? rows[0]!.value : undefined;
}
export function supportsViews(version: string): boolean {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.split(".").map(Number);
  for (const [i, minimum] of [9, 8, 8].entries()) {
    if (parts[i]! !== minimum) return parts[i]! > minimum;
  }
  return true;
}
export function explicitColumns(inv: Inventory, table: string): string[] {
  const value = tableSetting(inv, table, "fields");
  return value?.trim() ? value.split(",").map(s => s.trim()) : [];
}
export function allowedColumns(inv: Inventory, table: string): Set<string> {
  const columns = explicitColumns(inv, table);
  if (tableSetting(inv, table, "UseFieldsFromView")?.toLowerCase() === "true" && supportsViews(inv.siteVersion)) {
    const view = inv.tables.find(t => t.logicalName === table)?.view;
    if (view?.public && view.active && view.name === "Power Pages Web API Columns") columns.push(...view.columns);
  }
  return new Set(columns);
}
export function logicalColumn(table: Table, property: string): string {
  const match = /^_(.+)_value$/.exec(property);
  return match && table.lookupAttributes.includes(match[1]!) ? match[1]! : property;
}
function findings(inv: Inventory): { failures: Finding[]; add: (code: string, message: string, table?: string) => void } {
  const failures: Finding[] = [];
  return {
    failures,
    add: (code, message, table) => failures.push({ code, message, environment: inv.environment, ...(table ? { table } : {}) }),
  };
}
export function auditConfig(inv: Inventory): Gate {
  const { failures, add } = findings(inv);
  for (const error of inv.errors) add("INVENTORY_INCOMPLETE", error);
  if (!inv.settings.length || !inv.tables.length) add("EMPTY_INVENTORY", "TODO: collect settings and table metadata.");
  const seen = new Set<string>();
  for (const setting of inv.settings) {
    if (!/^webapi\//i.test(setting.name)) continue;
    if (seen.has(setting.name.toLowerCase())) add("DUPLICATE_SETTING", `Duplicate site setting: ${setting.name}`);
    seen.add(setting.name.toLowerCase());
    const match = /^Webapi\/([^/]+)\/(fields|enabled|UseFieldsFromView)$/i.exec(setting.name);
    if (!match) continue;
    const [, table, suffix] = match;
    if (suffix!.toLowerCase() === "fields" && setting.value.includes("*")) {
      add("WILDCARD", `${setting.name} contains '*'.`, table);
    }
    if (suffix!.toLowerCase() !== "fields" && !/^(true|false)$/i.test(setting.value)) {
      add("INVALID_BOOLEAN", `${setting.name} must be true or false.`, table);
    }
    if (suffix!.toLowerCase() !== "enabled" || setting.value.toLowerCase() !== "true") continue;
    const useView = tableSetting(inv, table!, "UseFieldsFromView")?.toLowerCase() === "true";
    const view = inv.tables.find(t => t.logicalName === table)?.view;
    if (useView && (!supportsViews(inv.siteVersion) || !view?.public || !view.active ||
        view.name !== "Power Pages Web API Columns" || view.columns.length === 0)) {
      add("UNRESOLVED_VIEW", "TODO: resolve an active public Power Pages Web API Columns view on site version >= 9.8.8.x.", table);
    }
    if (allowedColumns(inv, table!).size === 0) add("EMPTY_ALLOW_LIST", "Enabled table has no eligible columns.", table);
    if (inv.tables.some(row => row.logicalName === table && row.customActivity)) {
      add("CUSTOM_ACTIVITY_REVIEW", "Custom activity tables require a directly defined column in the effective configuration and any $select. PortalScope does not verify column origin; review and migrate this table through the supported manual process.", table);
    }
  }
  if (!inv.settings.some(s => /^Webapi\/[^/]+\/enabled$/.test(s.name) && s.value.toLowerCase() === "true")) {
    add("NO_ENABLED_TABLES", "TODO: discover the Web API tables used by the selected site.");
  }
  return gate("G1", failures);
}
export function auditNames(inv: Inventory): Gate {
  const { failures, add } = findings(inv);
  for (const setting of inv.settings) {
    const match = /^Webapi\/([^/]+)\/(fields|enabled|UseFieldsFromView)$/i.exec(setting.name);
    if (!match) continue;
    const [, tableName, suffix] = match;
    const table = inv.tables.find(t => t.logicalName === tableName);
    if (!table || !setting.name.startsWith(`Webapi/${tableName}/`) ||
        !["fields", "enabled", "UseFieldsFromView"].includes(suffix!)) {
      add("INVALID_TABLE_OR_SETTING", `Use exact table logical names and setting casing: ${setting.name}`, tableName);
      continue;
    }
    if (suffix !== "fields") continue;
    const seen = new Set<string>();
    for (const column of explicitColumns(inv, table.logicalName)) {
      if (seen.has(column)) add("DUPLICATE_COLUMN", `Duplicate logical name: ${column}`, table.logicalName);
      seen.add(column);
      if (!table.attributes.includes(column)) add("INVALID_COLUMN", `Not an attribute logical name: ${column || "(empty)"}`, table.logicalName);
    }
  }
  for (const table of inv.tables) {
    if (tableSetting(inv, table.logicalName, "UseFieldsFromView")?.toLowerCase() !== "true" || !table.view) continue;
    const seen = new Set<string>();
    for (const column of table.view.columns) {
      if (seen.has(column)) add("DUPLICATE_COLUMN", `Duplicate displayed view column: ${column}`, table.logicalName);
      seen.add(column);
      if (!table.attributes.includes(column)) add("INVALID_COLUMN", `View contains an invalid primary-table column: ${column}`, table.logicalName);
    }
  }
  return gate("G2", failures);
}
export function auditCoverage(inv: Inventory, scan: Scan): Gate {
  const { failures, add } = findings(inv);
  for (const error of scan.errors) add("SCAN_INCOMPLETE", error);
  if (!scan.calls.length || !scan.files.length) add("EMPTY_SCAN", "TODO: download and scan the complete site source.");
  const ids = new Set<string>();
  for (const call of scan.calls) {
    const fail = (code: string, message: string, table?: string): void => {
      failures.push({ code, message, callSite: call.id, environment: inv.environment, ...(table ? { table } : {}) });
    };
    if (ids.has(call.id)) fail("DUPLICATE_CALLSITE", "Call-site IDs must be unique.");
    ids.add(call.id);
    if (call.status !== "RESOLVED" || call.reasons.length) {
      fail("UNRESOLVED", call.reasons.join("; ") || "TODO: manually resolve this call with source-bound review.");
    }
    const primary = inv.tables.find(t => t.entitySetName === call.entitySet);
    if (!primary || !call.method || !call.url || !Object.keys(call.columns).includes(primary.logicalName)) {
      fail("UNMAPPED_CALL", "Call does not map to a discovered inventory table and complete request.");
    }
    if (primary && call.url) {
      try {
        const path = decodeURIComponent(new URL(call.url, inv.siteUrl).pathname);
        const resource = /^\/_api\/([a-z_][a-z\d_]*)(?:\([^/]+\))?(?:\/|$)/i.exec(path);
        if (resource?.[1] !== primary.entitySetName) {
          fail("MISMATCHED_CALL_TABLE", "Request URL does not match the reviewed entity set.");
        }
      } catch {
        fail("INVALID_CALL_URL", "Request URL cannot be parsed.");
      }
    }
    for (const [tableName, columns] of Object.entries(call.columns)) {
      const table = inv.tables.find(t => t.logicalName === tableName);
      if (!table || tableSetting(inv, tableName, "enabled")?.toLowerCase() !== "true") {
        fail("TABLE_NOT_ENABLED", "Referenced table is missing or not enabled.", tableName);
        continue;
      }
      const allowed = allowedColumns(inv, tableName);
      for (const property of columns) {
        const column = logicalColumn(table, property);
        if (!table.attributes.includes(column) || !allowed.has(column)) {
          fail("MISSING_COLUMN", `Required column is not an allowed attribute: ${column}`, tableName);
        }
      }
    }
  }
  return gate("G3", failures);
}
