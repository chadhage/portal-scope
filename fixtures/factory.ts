import { ENVIRONMENTS } from "../core/types.ts";
import type { CallSite, Environment, Inventory, Scan } from "../core/types.ts";
import { createHash } from "node:crypto";

export const FIXTURE_NOTICE = "SYNTHETIC FIXTURE ONLY - NOT EVIDENCE OF A LIVE SITE OR DEPLOYMENT";
export const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
export function inventory(environment: Environment = "uat"): Inventory {
  return {
    environment,
    orgUrl: `https://${environment}.example.invalid`,
    siteUrl: `https://${environment}-site.example.invalid`,
    siteId: `${environment}-site-id`,
    dataModel: "standard",
    collectedAt: "2026-12-11T00:00:00.000Z",
    siteVersion: "9.8.8.1",
    siteVersionEvidence: "https://example.invalid/synthetic/version",
    settings: [
      { id: "s1", name: "Webapi/fixture_order/enabled", value: "true" },
      { id: "s2", name: "Webapi/fixture_order/fields", value: "fixture_orderid,fixture_name,fixture_status,fixture_ownerid" },
      { id: "s3", name: "Webapi/fixture_person/enabled", value: "true" },
      { id: "s4", name: "Webapi/fixture_person/fields", value: "fixture_personid,fixture_label" },
    ],
    tables: [
      {
        logicalName: "fixture_order", entitySetName: "fixture_orders", primaryId: "fixture_orderid",
        attributes: ["fixture_orderid", "fixture_name", "fixture_status", "fixture_ownerid", "fixture_private"],
        lookupAttributes: ["fixture_ownerid"],
        navigation: { fixture_owner: { table: "fixture_person", attribute: "fixture_ownerid" } },
      },
      {
        logicalName: "fixture_person", entitySetName: "fixture_people", primaryId: "fixture_personid",
        attributes: ["fixture_personid", "fixture_label", "fixture_private"],
        lookupAttributes: [], navigation: {},
      },
    ],
    roles: [{ id: `${environment}-role`, name: "fixture-approver", attributes: { authenticated: true } }],
    permissions: [{
      id: `${environment}-permission`, name: "fixture-read", table: "fixture_order",
      roleIds: [`${environment}-role`],
      attributes: { scope: 0, read: true, write: false, website: `${environment}-site-id` },
    }],
    coverage: {
      siteSettings: { status: "complete", recordsRead: 4, relevantRecords: 4, paginationComplete: true },
      tableMetadata: { status: "complete", recordsRead: 2, expectedRecords: 2, paginationComplete: true },
      accessMetadata: { status: "complete", recordsRead: 2, paginationComplete: true },
    },
    configurationIssues: [],
    errors: [],
  };
}
export function inventories(): Inventory[] { return ENVIRONMENTS.map(inventory); }
export function call(): CallSite {
  return {
    id: "synthetic.js:1:0", file: "synthetic.js", line: 1, sourceHash: sha("synthetic"),
    status: "RESOLVED", method: "GET", entitySet: "fixture_orders",
    url: "/_api/fixture_orders?$select=fixture_name&$expand=fixture_owner($select=fixture_label)",
    columns: { fixture_order: ["fixture_name", "fixture_ownerid"], fixture_person: ["fixture_label"] },
    uses: [
      { kind: "select", table: "fixture_order", column: "fixture_name" },
      { kind: "expand", table: "fixture_order", column: "fixture_ownerid" },
      { kind: "expand", table: "fixture_person", column: "fixture_label" },
    ],
    responsePaths: ["value[].fixture_name", "value[].fixture_owner.fixture_label"],
    reasons: [],
  };
}
export function scan(calls: CallSite[] = [call()]): Scan {
  return {
    sourceRoot: "SYNTHETIC", sourceHash: sha("synthetic"),
    files: [{ path: "synthetic.js", sha256: sha("synthetic") }], calls, errors: [],
  };
}
export function setFields(inv: Inventory, table: string, value: string): void {
  const setting = inv.settings.find(s => s.name === `Webapi/${table}/fields`);
  if (!setting) throw new Error("Missing synthetic fixture setting");
  setting.value = value;
}
