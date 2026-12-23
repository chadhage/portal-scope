import type { ColumnSecuritySnapshot, SourceManifestEntry, SourceProvenance } from "./qualification.ts";

export const ENVIRONMENTS = ["dev", "test", "uat", "preprod", "prod"] as const;
export type Environment = typeof ENVIRONMENTS[number];
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Method = "GET" | "POST" | "PATCH" | "DELETE";
export type GateId = "G1" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G8";

export interface Setting { id: string; name: string; value: string; etag?: string }
export const webApiFieldSettings = (settings: readonly Setting[]): Setting[] =>
  settings.filter(setting => /^webapi\/[^/]+\/fields$/i.test(setting.name));
export const wildcardFieldSettings = (fields: readonly Setting[]): Setting[] =>
  fields.filter(setting => setting.value.includes("*"));
export interface View {
  id: string;
  name: string;
  public: boolean;
  active: boolean;
  columns: string[];
}
export interface Navigation { table: string; attribute?: string }
export interface Table {
  logicalName: string;
  entitySetName: string;
  primaryId: string;
  customActivity?: true;
  attributes: string[];
  lookupAttributes: string[];
  navigation: Record<string, Navigation>;
  view?: View;
}
export interface WebRole {
  id: string;
  name: string;
  attributes: Record<string, Json>;
}
export interface Permission {
  id: string;
  name: string;
  table: string;
  roleIds: string[];
  attributes: Record<string, Json>;
}
export interface CollectionCoverage {
  status: "complete" | "incomplete" | "unknown";
  recordsRead: number;
  paginationComplete: boolean;
}
export interface InventoryCoverage {
  siteSettings: CollectionCoverage & { relevantRecords: number };
  tableMetadata: CollectionCoverage & { expectedRecords: number };
  accessMetadata: CollectionCoverage;
}
export interface Inventory {
  environment: Environment;
  orgUrl: string;
  siteUrl: string;
  siteId: string;
  dataModel: "standard" | "enhanced";
  collectedAt: string;
  siteVersion: string;
  siteVersionEvidence: string;
  settings: Setting[];
  tables: Table[];
  roles: WebRole[];
  permissions: Permission[];
  columnSecurity?: ColumnSecuritySnapshot;
  coverage?: InventoryCoverage;
  configurationIssues?: string[];
  errors: string[];
}
export type ColumnUseKind = "select" | "filter" | "orderby" | "expand" | "payload" | "response";
export interface ColumnUse { kind: ColumnUseKind; table: string; column: string }
export interface CallSite {
  id: string;
  file: string;
  line: number;
  sourceHash: string;
  status: "RESOLVED" | "UNRESOLVED";
  method?: Method;
  entitySet?: string;
  url?: string;
  columns: Record<string, string[]>;
  uses: ColumnUse[];
  responsePaths: string[];
  reasons: string[];
  apiEvidence?: "explicit" | "ambiguous";
}
export interface Scan {
  sourceRoot: string;
  sourceHash: string;
  provenance?: SourceProvenance;
  manifest?: SourceManifestEntry[];
  files: { path: string; sha256: string }[];
  calls: CallSite[];
  errors: string[];
}
export interface Finding {
  code: string;
  message: string;
  environment?: Environment;
  callSite?: string;
  table?: string;
}
export interface Gate {
  id: GateId;
  passed: boolean;
  failures: Finding[];
}
export function gate(id: GateId, failures: Finding[]): Gate {
  return { id, passed: failures.length === 0, failures };
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
