import { AzureCliCredential, DefaultAzureCredential } from "@azure/identity";
import { z } from "zod";
import { ReadOnlyDataverseClient } from "../inventory/client.ts";
import type { TokenSource } from "../inventory/client.ts";
import { chooseDataModel, parseViewColumns } from "../inventory/index.ts";
import { inspectWebApiSettings, isWebApiSetting, tableWebApiSetting } from "../inventory/settings.ts";
import type { Inventory, InventoryCoverage, Json, Table } from "../core/types.ts";
import type { ModelInfo, Target } from "./types.ts";
import { columnSecurityCollectionOutcome } from "./security.ts";
import type { DiscoverySnapshot } from "./scope-contract.ts";

const entitySchema = z.object({ LogicalName: z.string(), EntitySetName: z.string(), PrimaryIdAttribute: z.string() });
const apiTableSchema = entitySchema.extend({ IsActivity: z.boolean(), IsCustomEntity: z.boolean() });
const logicalName = /^[a-z][a-z0-9_]*$/;
function text(row: Record<string, unknown>, key: string): string {
  const result = z.string().min(1).safeParse(row[key]);
  if (!result.success) {
    throw new Error(`Dataverse field '${key}' failed validation: ${result.error.message}`);
  }
  return result.data;
}
function displayName(row: Record<string, unknown>, key: string, record: string, errors: string[]): string {
  const value = row[key];
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    errors.push(`Missing display name '${key}' for ${record}; access metadata is incomplete.`);
    return `[Unnamed ${record}]`;
  }
  return text(row, key);
}
function json(value: unknown): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return value;
  if (Array.isArray(value)) return value.map(json);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, json(child)]));
  }
  throw new Error("Dataverse returned a non-JSON metadata value.");
}
function attributes(row: Record<string, unknown>, prefix: string): Record<string, Json> {
  return Object.fromEntries(Object.entries(row)
    .filter(([key]) => key.startsWith(`${prefix}_`) || key.startsWith(`_${prefix}_`))
    .map(([key, value]) => [key, json(value)]));
}
export function credentialFor(target: Pick<Target, "credential" | "tenantId">): TokenSource {
  if (target.credential === "default") {
    if (target.tenantId && process.env.AZURE_TENANT_ID !== target.tenantId) {
      throw new Error("Default credentials use AZURE_TENANT_ID. Choose Azure CLI for an explicit tenant.");
    }
    return new DefaultAzureCredential();
  }
  return new AzureCliCredential(target.tenantId ? { tenantId: target.tenantId } : {});
}
export type DiscoveredSite = { id: string; name: string; dataModel: "standard" | "enhanced"; siteUrl?: string };
export type DiscoveryModelOutcome = DiscoverySnapshot["modelsQueried"][number];
export type DiscoveryResult = {
  sites: DiscoveredSite[]; modelsQueried: DiscoveryModelOutcome[]; reasons: string[]; status: DiscoverySnapshot["status"];
};
const MODEL_ENTITY = [["standard", "adx_website"], ["enhanced", "mspp_website"]] as const;

// "complete" requires both website models to be read with every page followed; this mirrors the persisted
// snapshot contract. Every other outcome carries a reason naming the model that is missing or partial.
export function summarizeDiscovery(models: readonly DiscoveryModelOutcome[]):
Pick<DiscoveryResult, "status" | "reasons"> {
  const reasons: string[] = [];
  for (const [dataModel, entity] of MODEL_ENTITY) {
    const model = models.find(row => row.dataModel === dataModel);
    if (!model) reasons.push(`The ${dataModel} website model (${entity}) was not queried.`);
    else if (model.status === "metadata-unavailable") {
      reasons.push(`The ${dataModel} website model (${entity}) was not readable, so no ${dataModel} sites were discovered.`);
    } else if (model.status === "failed") {
      reasons.push(`Reading the ${dataModel} website model (${entity}) failed; its sites are missing from the list.`);
    } else if (!model.paginationComplete) {
      reasons.push(`The ${dataModel} website list (${entity}) was not read to the last page; it may be partial.`);
    }
  }
  if (!models.some(model => model.status === "read")) {
    return { status: "unknown", reasons: [...reasons, "No website model was read."] };
  }
  return { status: reasons.length ? "incomplete" : "complete", reasons };
}
export async function discoverSites(
  connection: Pick<Target, "orgUrl" | "credential" | "tenantId">,
  credential: TokenSource = credentialFor(connection),
  fetcher: typeof fetch = fetch,
): Promise<DiscoveryResult> {
  const reader = new ReadOnlyDataverseClient(connection.orgUrl, credential, fetcher, connection.credential);
  const sites: DiscoveredSite[] = [];
  const modelsQueried: DiscoveryModelOutcome[] = [];
  // Any denied, malformed or failed request throws, so a model that returns here was fully read.
  for (const [prefix, dataModel] of [["adx", "standard"], ["mspp", "enhanced"]] as const) {
    const metadata = await reader.get(`EntityDefinitions(LogicalName='${prefix}_website')?$select=EntitySetName,PrimaryIdAttribute`);
    if (!metadata) {
      modelsQueried.push({ dataModel, status: "metadata-unavailable", recordsRead: 0, paginationComplete: false });
      continue;
    }
    const definition = z.object({ EntitySetName: z.string(), PrimaryIdAttribute: z.string() }).parse(metadata);
    // ReadOnlyDataverseClient.list follows every @odata.nextLink and rejects on a denied, malformed or repeated page.
    const rows = await reader.list(definition.EntitySetName);
    for (const row of rows) {
      const domain = row[`${prefix}_primarydomainname`];
      const siteUrl = typeof domain === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain) ? `https://${domain}` : undefined;
      sites.push({
        id: text(row, definition.PrimaryIdAttribute), name: text(row, `${prefix}_name`), dataModel,
        ...(siteUrl ? { siteUrl } : {}),
      });
    }
    modelsQueried.push({ dataModel, status: "read", recordsRead: rows.length, paginationComplete: true });
  }
  if (!modelsQueried.some(model => model.status === "read")) {
    throw new Error("Website discovery is unavailable: neither website model has readable metadata.");
  }
  return { sites, modelsQueried, ...summarizeDiscovery(modelsQueried) };
}
export async function collect(target: Target, credential: TokenSource = credentialFor(target), fetcher: typeof fetch = fetch):
Promise<{ inventory: Inventory; model: ModelInfo }> {
  const reader = new ReadOnlyDataverseClient(target.orgUrl, credential, fetcher, target.credential);
  async function entity(name: string) {
    if (!logicalName.test(name)) throw new Error(`Invalid metadata logical name: ${name}`);
    const row = await reader.get(`EntityDefinitions(LogicalName='${name}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute`);
    return row ? entitySchema.parse(row) : undefined;
  }
  const dataModel = await chooseDataModel(target.dataModel === "auto" ? undefined : target.dataModel, async name => {
    const definition = await entity(name);
    return !!definition && !!await reader.get(`${definition.EntitySetName}(${target.siteId})?$select=${definition.PrimaryIdAttribute}`);
  });
  const prefix = dataModel === "enhanced" ? "mspp" : "adx";
  const settingsDefinition = await entity(`${prefix}_sitesetting`);
  if (!settingsDefinition) throw new Error("Site-setting metadata is unavailable for the selected website model.");
  const model: ModelInfo = {
    prefix, settingsSet: settingsDefinition.EntitySetName, settingsId: settingsDefinition.PrimaryIdAttribute,
    nameAttribute: `${prefix}_name`, valueAttribute: `${prefix}_value`,
  };
  const rows = await reader.list(`${model.settingsSet}?$select=${model.settingsId},${model.nameAttribute},${model.valueAttribute}` +
    `&$filter=_${prefix}_websiteid_value eq ${target.siteId}`);
  if (rows.some(row => {
    const name = row[model.nameAttribute];
    return typeof name !== "string" || !name.trim();
  })) {
    throw new Error("Site-setting name is missing or not text; wildcard discovery cannot be completed.");
  }
  const settings = rows.filter(row => isWebApiSetting(String(row[model.nameAttribute]))).map(row => {
    const value = row[model.valueAttribute];
    if (value !== undefined && value !== null && typeof value !== "string") throw new Error("Site-setting value is not text.");
    return {
      id: text(row, model.settingsId), name: text(row, model.nameAttribute), value: value ?? "",
      ...(typeof row["@odata.etag"] === "string" ? { etag: row["@odata.etag"] } : {}),
    };
  });
  const configurationIssues = inspectWebApiSettings(settings).reasons;
  const tableNames = new Set(settings.map(setting => tableWebApiSetting(setting.name)?.[1]?.toLowerCase()).filter((name): name is string => !!name));
  const coverage: InventoryCoverage = {
    siteSettings: { status: "complete", recordsRead: rows.length, relevantRecords: settings.length, paginationComplete: true },
    tableMetadata: { status: "unknown", recordsRead: 0, expectedRecords: tableNames.size, paginationComplete: false },
    accessMetadata: { status: "unknown", recordsRead: 0, paginationComplete: false },
  };
  const inv: Inventory = {
    environment: target.environment, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId,
    dataModel, collectedAt: new Date().toISOString(), siteVersion: target.siteVersion ?? "",
    siteVersionEvidence: target.siteVersionEvidence ?? "Version not supplied; view-based configuration cannot be approved.",
    settings, tables: [], roles: [], permissions: [], configurationIssues,
    coverage,
    errors: [...configurationIssues],
  };
  inv.columnSecurity = columnSecurityCollectionOutcome({ outcome: "not-collected", collectedAt: inv.collectedAt });
  const definitions = new Map<string, z.infer<typeof apiTableSchema>>();
  for (const name of tableNames) {
    const row = await reader.get(`EntityDefinitions(LogicalName='${name}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,IsActivity,IsCustomEntity`);
    if (!row) { inv.errors.push(`Table metadata not found: ${name}`); continue; }
    definitions.set(name, apiTableSchema.parse(row));
  }
  for (const [name, definition] of definitions) {
    const metadata = (await reader.list(`EntityDefinitions(LogicalName='${name}')/Attributes?$select=LogicalName,AttributeType`))
      .map(row => ({ logicalName: text(row, "LogicalName"), attributeType: text(row, "AttributeType") }));
    const manyToOne = await reader.list(`EntityDefinitions(LogicalName='${name}')/ManyToOneRelationships` +
      "?$select=ReferencedEntity,ReferencingAttribute,ReferencingEntityNavigationPropertyName");
    const oneToMany = await reader.list(`EntityDefinitions(LogicalName='${name}')/OneToManyRelationships` +
      "?$select=ReferencingEntity,ReferencedEntityNavigationPropertyName");
    const table: Table = {
      logicalName: name, entitySetName: definition.EntitySetName, primaryId: definition.PrimaryIdAttribute,
      ...(definition.IsActivity && definition.IsCustomEntity ? { customActivity: true } : {}),
      attributes: metadata.map(row => row.logicalName),
      lookupAttributes: metadata.filter(row => ["Lookup", "Customer", "Owner"].includes(row.attributeType))
        .map(row => row.logicalName),
      navigation: {},
    };
    for (const row of manyToOne) {
      if (typeof row.ReferencingEntityNavigationPropertyName === "string" && typeof row.ReferencedEntity === "string" &&
          typeof row.ReferencingAttribute === "string") {
        table.navigation[row.ReferencingEntityNavigationPropertyName] = { table: row.ReferencedEntity, attribute: row.ReferencingAttribute };
      }
    }
    for (const row of oneToMany) {
      if (typeof row.ReferencedEntityNavigationPropertyName === "string" && typeof row.ReferencingEntity === "string") {
        table.navigation[row.ReferencedEntityNavigationPropertyName] = { table: row.ReferencingEntity };
      }
    }
    if (settings.some(setting => setting.name.toLowerCase() === `webapi/${name}/usefieldsfromview` && setting.value.trim().toLowerCase() === "true")) {
      const views = await reader.list("savedqueries?$select=savedqueryid,name,layoutxml,statecode" +
        `&$filter=name eq 'Power Pages Web API Columns' and returnedtypecode eq '${name}'`);
      if (views.length === 1) {
        const view = views[0]!;
        table.view = {
          id: text(view, "savedqueryid"), name: text(view, "name"), public: true, active: view.statecode === 0,
          columns: parseViewColumns(text(view, "layoutxml")),
        };
      } else {
        const issue = `Expected one public Power Pages Web API Columns view for ${name}; found ${views.length}.`;
        inv.errors.push(issue);
        configurationIssues.push(issue);
      }
    }
    inv.tables.push(table);
  }
  coverage.tableMetadata = {
    status: inv.tables.length === tableNames.size ? "complete" : "incomplete",
    recordsRead: inv.tables.length, expectedRecords: tableNames.size, paginationComplete: true,
  };
  const roleDefinition = await entity(`${prefix}_webrole`);
  const permissionDefinition = await entity(`${prefix}_entitypermission`);
  if (!roleDefinition || !permissionDefinition) throw new Error("Web-role or table-permission metadata is unavailable; live changes are blocked.");
  const roleRows = await reader.list(`${roleDefinition.EntitySetName}?$filter=_${prefix}_websiteid_value eq ${target.siteId}`);
  inv.roles = roleRows.map(row => {
    const id = text(row, roleDefinition.PrimaryIdAttribute);
    return {
      id, name: displayName(row, `${prefix}_name`, `${prefix}_webrole(${id})`, inv.errors), attributes: attributes(row, prefix),
    };
  });
  const relationships = await reader.list(`EntityDefinitions(LogicalName='${prefix}_entitypermission')/ManyToManyRelationships` +
    "?$select=Entity1LogicalName,Entity2LogicalName,Entity1NavigationPropertyName,Entity2NavigationPropertyName");
  const roleRelationship = relationships.find(row =>
    [row.Entity1LogicalName, row.Entity2LogicalName].includes(`${prefix}_webrole`));
  if (!roleRelationship) throw new Error("Table-permission/web-role relationship cannot be resolved; live changes are blocked.");
  const navigation = roleRelationship.Entity1LogicalName === `${prefix}_entitypermission` ?
    text(roleRelationship, "Entity1NavigationPropertyName") : text(roleRelationship, "Entity2NavigationPropertyName");
  const permissionRows = await reader.list(`${permissionDefinition.EntitySetName}?$filter=_${prefix}_websiteid_value eq ${target.siteId}` +
    `&$expand=${navigation}($select=${roleDefinition.PrimaryIdAttribute})`);
  for (const row of permissionRows) {
    const id = text(row, permissionDefinition.PrimaryIdAttribute);
    const membershipLink = `${navigation}@odata.nextLink`;
    // A single-level $expand link identifies the full collection, not the next page.
    const memberships = row[membershipLink] === undefined ? row[navigation] : await reader.list(text(row, membershipLink));
    const roles = z.array(z.record(z.string(), z.unknown())).safeParse(memberships);
    if (!roles.success) {
      throw new Error(`Dataverse field '${navigation}' failed validation: ${roles.error.message}`);
    }
    inv.permissions.push({
      id, name: displayName(row, `${prefix}_name`, `${prefix}_entitypermission(${id})`, inv.errors),
      table: text(row, `${prefix}_entityname`), roleIds: roles.data.map(role => text(role, roleDefinition.PrimaryIdAttribute)),
      attributes: attributes(row, prefix),
    });
  }
  coverage.accessMetadata = {
    status: inv.errors.some(error => error.startsWith("Missing display name ")) ? "incomplete" : "complete",
    recordsRead: roleRows.length + permissionRows.length, paginationComplete: true,
  };
  return { inventory: inv, model };
}
