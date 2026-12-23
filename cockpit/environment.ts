import { z } from "zod";
import { ENVIRONMENTS } from "../core/types.ts";
import type { CollectionCoverage, Environment, Inventory } from "../core/types.ts";
import { inspectWebApiSettings } from "../inventory/settings.ts";
import type { WildcardSetting } from "../inventory/settings.ts";
export type { WildcardSetting } from "../inventory/settings.ts";
import { columnSecuritySchema } from "../core/qualification.ts";
import { inventorySchema } from "./types.ts";
import { assessColumnSecurity, securityHash } from "./security.ts";
import type { ColumnSecurityAssessment } from "./security.ts";

export interface SiteIdentity {
  id: string;
  name: string;
  dataModel: Inventory["dataModel"];
  siteUrl?: string;
}

export interface SiteDiscovery {
  status: "complete" | "incomplete" | "unknown";
  sites: readonly SiteIdentity[];
  reason?: string;
}

export type SiteOutcome =
  | { siteId: string; dataModel: Inventory["dataModel"]; status: "collected"; inventory: Inventory }
  | { siteId: string; dataModel: Inventory["dataModel"]; status: "failed"; reason: string }
  | { siteId: string; dataModel: Inventory["dataModel"]; status: "excluded"; reason: string };

export interface EnvironmentAssessmentInput {
  environment: Environment;
  orgUrl?: string;
  discovery: SiteDiscovery;
  outcomes: readonly SiteOutcome[];
  administrativeInventory?: AdministrativeInventory;
  registeredSites?: SiteIdentity[];
}

export interface AdministrativeInventory {
  environment: Environment;
  orgUrl: string;
  status: "complete" | "incomplete" | "unknown";
  sites: readonly SiteIdentity[];
  provenance: {
    source: string;
    recordedAt: string;
    evidenceReferences: readonly string[];
    independence: "independent" | "declared" | "unknown";
  };
}

export interface InventoryReconciliation {
  status: "matched" | "mismatch" | "unknown";
  administrativeSiteCount: number;
  discoveredSiteCount: number;
  missing: SiteIdentity[];
  extra: SiteIdentity[];
  unregistered: SiteIdentity[];
  duplicateAdministrativeSites: SiteIdentity[];
  duplicateDiscoveredSites: SiteIdentity[];
  duplicateRegisteredSites: SiteIdentity[];
  excluded: SiteIdentity[];
  hostnameDifferences: SiteIdentity[];
  reasons: string[];
}

export interface SiteAssessment {
  site: SiteIdentity;
  status: "complete" | "incomplete" | "unknown" | "excluded";
  wildcardStatus: "present" | "absent" | "unknown";
  settingsCollectionStatus: "complete" | "incomplete" | "unknown";
  configurationStatus: "valid" | "issues" | "unknown";
  tableMetadataStatus: "complete" | "incomplete" | "unknown";
  accessMetadataStatus: "complete" | "incomplete" | "unknown";
  wildcards: WildcardSetting[];
  reasons: string[];
  collectionStatus: "collected" | "failed" | "unassessed" | "excluded";
  columnSecurity: ColumnSecurityAssessment;
  securityDigest?: string;
}

export interface EnvironmentCounts {
  administrativeListed: number;
  administrativeUnique: number;
  discoveredListed: number;
  discoveredUnique: number;
  denominator: number;
  collected: number;
  complete: number;
  failed: number;
  unassessed: number;
  excluded: number;
  wildcardPresent: number;
  wildcardAbsent: number;
  wildcardUnknown: number;
  missing: number;
  extra: number;
  unregistered: number;
  duplicateAdministrativeIdentities: number;
  duplicateDiscoveredIdentities: number;
  duplicateRegisteredIdentities: number;
  duplicateOutcomeIdentities: number;
  outcomeRows: number;
  undiscoveredOutcomeIdentities: number;
}

export interface EnvironmentAssessment {
  environment: Environment;
  discovery: SiteDiscovery;
  status: "complete" | "incomplete" | "unknown";
  wildcardStatus: "present" | "absent" | "unknown" | "no-sites";
  sites: SiteAssessment[];
  reasons: string[];
  reconciliation: InventoryReconciliation;
  assurance: "supplied-evidence-only";
  authoritative: false;
  counts: EnvironmentCounts;
  duplicateOutcomes: { siteId: string; dataModel: Inventory["dataModel"]; outcomeCount: number }[];
  undiscoveredOutcomes: { siteId: string; dataModel: Inventory["dataModel"]; outcomeCount: number }[];
}

const key = (id: string, model: Inventory["dataModel"]): string => JSON.stringify([model, id.trim().toLowerCase()]);
function coverageStatus(value?: CollectionCoverage, expectedRecords?: number): "complete" | "incomplete" | "unknown" {
  if (!value || value.status === "unknown") return "unknown";
  return value.status === "complete" && value.paginationComplete &&
    (expectedRecords === undefined || value.recordsRead === expectedRecords) ? "complete" : "incomplete";
}
const siteSchema = z.object({
  id: z.string(), name: z.string(), dataModel: z.enum(["standard", "enhanced"]), siteUrl: z.string().optional(),
}).strict();
const modelSchema = z.enum(["standard", "enhanced"]);
const administrativeInventorySchema = z.object({
  environment: z.enum(ENVIRONMENTS), orgUrl: z.string(),
  status: z.enum(["complete", "incomplete", "unknown"]), sites: z.array(siteSchema),
  provenance: z.object({
    source: z.string().trim().min(1), recordedAt: z.string().datetime(),
    evidenceReferences: z.array(z.string().trim().min(1)).min(1),
    independence: z.enum(["independent", "declared", "unknown"]),
  }).strict(),
}).strict();

export const environmentAssessmentInputSchema = z.object({
  environment: z.enum(ENVIRONMENTS), orgUrl: z.string().optional(),
  discovery: z.object({
    status: z.enum(["complete", "incomplete", "unknown"]), sites: z.array(siteSchema), reason: z.string().optional(),
  }).strict(),
  outcomes: z.array(z.discriminatedUnion("status", [
    z.object({
      siteId: z.string(), dataModel: modelSchema, status: z.literal("collected"),
      inventory: z.intersection(inventorySchema, z.object({ columnSecurity: columnSecuritySchema.optional() })),
    }).strict(),
    z.object({ siteId: z.string(), dataModel: modelSchema, status: z.literal("failed"), reason: z.string() }).strict(),
    z.object({ siteId: z.string(), dataModel: modelSchema, status: z.literal("excluded"), reason: z.string() }).strict(),
  ])),
  administrativeInventory: administrativeInventorySchema.optional(),
  registeredSites: z.array(siteSchema).optional(),
}).strict().transform(value => value as EnvironmentAssessmentInput);

export function parseEnvironmentAssessmentInput(value: unknown): EnvironmentAssessmentInput {
  return environmentAssessmentInputSchema.parse(value);
}

function origin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        url.port || url.pathname !== "/") return undefined;
    return url.origin;
  } catch { return undefined; }
}

function identities(sites: readonly SiteIdentity[]): Map<string, SiteIdentity[]> {
  const grouped = new Map<string, SiteIdentity[]>();
  for (const site of sites) {
    const id = key(site.id, site.dataModel);
    grouped.set(id, [...(grouped.get(id) ?? []), site]);
  }
  return grouped;
}

export function reconcileAdministrativeInventory(input: EnvironmentAssessmentInput): InventoryReconciliation {
  const admin = input.administrativeInventory;
  const expected = identities(admin?.sites ?? []);
  const discovered = identities(input.discovery.sites);
  const missing = [...expected].filter(([id]) => !discovered.has(id)).map(([, rows]) => rows[0]!);
  const registered = input.registeredSites ? identities(input.registeredSites) : undefined;
  const extra = [...new Map([...discovered, ...(registered ?? [])])].filter(([id]) => !expected.has(id))
    .map(([, rows]) => rows[0]!);
  const unregistered = registered ? [...new Map([...expected, ...discovered])].filter(([id]) => !registered.has(id))
    .map(([, rows]) => rows[0]!) : [];
  const duplicates = (groups: Map<string, SiteIdentity[]>): SiteIdentity[] =>
    [...groups.values()].filter(rows => rows.length > 1).map(rows => rows[0]!);
  const duplicateAdministrativeSites = duplicates(expected), duplicateDiscoveredSites = duplicates(discovered);
  // Two registered targets for one site make the registered side ambiguous, so reconciliation can never be "matched".
  const duplicateRegisteredSites = registered ? duplicates(registered) : [];
  const excluded = [...new Map([...expected, ...discovered])].filter(([id]) => input.outcomes.some(row =>
    key(row.siteId, row.dataModel) === id && row.status === "excluded")).map(([, rows]) => rows[0]!);
  const hostnameDifferences = [...expected].filter(([id, rows]) => rows[0]!.siteUrl !== undefined &&
    discovered.has(id) && (!origin(rows[0]!.siteUrl) ||
      origin(rows[0]!.siteUrl) !== origin(discovered.get(id)![0]!.siteUrl))).map(([, rows]) => rows[0]!);
  const reasons: string[] = [];
  if (!admin) reasons.push("An independent administrative inventory was not supplied.");
  if (admin && (!origin(input.orgUrl) || origin(admin.orgUrl) !== origin(input.orgUrl) ||
      admin.environment !== input.environment)) reasons.push("Administrative inventory organization or environment scope does not match.");
  if (admin && (admin.status !== "complete" || admin.provenance.independence !== "independent" ||
      !admin.provenance.source.trim() || !admin.provenance.evidenceReferences.length ||
      !z.string().datetime().safeParse(admin.provenance.recordedAt).success)) {
    reasons.push("Administrative completeness and independently acquired provenance are not established.");
  }
  if (!expected.size || !discovered.size) reasons.push("Empty administrative or discovered site sets do not establish completeness.");
  if ([...(admin?.sites ?? []), ...input.discovery.sites].some(site => !site.id.trim())) {
    reasons.push("An empty site identity cannot be reconciled.");
  }
  if (missing.length) reasons.push("Administrative sites are missing from discovery.");
  if (extra.length) reasons.push("Discovered sites are extra to the administrative inventory.");
  if (unregistered.length) reasons.push("Registered target missing for administrative or discovered sites.");
  if (duplicateAdministrativeSites.length || duplicateDiscoveredSites.length || duplicateRegisteredSites.length) {
    reasons.push("Duplicate site identities prevent exact reconciliation.");
  }
  if (excluded.length) reasons.push("Excluded sites remain in the denominator.");
  if (hostnameDifferences.length) reasons.push("Administrative and discovered website hostnames differ or are missing.");
  const difference = missing.length + extra.length + unregistered.length + duplicateAdministrativeSites.length +
    duplicateDiscoveredSites.length + duplicateRegisteredSites.length + excluded.length + hostnameDifferences.length;
  return {
    status: difference ? "mismatch" : reasons.length ? "unknown" : "matched",
    administrativeSiteCount: expected.size, discoveredSiteCount: discovered.size,
    missing, extra, unregistered, duplicateAdministrativeSites, duplicateDiscoveredSites, duplicateRegisteredSites,
    excluded, hostnameDifferences, reasons,
  };
}

// Completeness reflects supplied collection outcomes, not independent identity or runtime verification.
export function assessEnvironment(input: EnvironmentAssessmentInput): EnvironmentAssessment {
  const siteCounts = new Map<string, number>();
  const outcomes = new Map<string, SiteOutcome[]>();
  for (const site of input.discovery.sites) {
    const id = key(site.id, site.dataModel);
    siteCounts.set(id, (siteCounts.get(id) ?? 0) + 1);
  }
  for (const outcome of input.outcomes) {
    const id = key(outcome.siteId, outcome.dataModel);
    const entries = outcomes.get(id) ?? [];
    entries.push(outcome);
    outcomes.set(id, entries);
  }
  const sites: SiteAssessment[] = input.discovery.sites.map(site => {
    const id = key(site.id, site.dataModel);
    const unassessed = (status: "unknown" | "excluded", reason: string): SiteAssessment =>
      ({ site, status, collectionStatus: status === "excluded" ? "excluded" : "unassessed",
        settingsCollectionStatus: "unknown", configurationStatus: "unknown",
        tableMetadataStatus: "unknown", accessMetadataStatus: "unknown",
        columnSecurity: assessColumnSecurity(),
        wildcardStatus: "unknown", wildcards: [], reasons: [reason] });
    const entries = outcomes.get(id) ?? [];
    if (!site.id.trim()) return unassessed("unknown", "Discovered site ID is empty.");
    if (siteCounts.get(id) !== 1) return unassessed("unknown", "Duplicate discovered site identity.");
    if (!entries.length) return unassessed("unknown", "No collection outcome was supplied.");
    if (entries.length !== 1) return unassessed("unknown", "Multiple collection outcomes were supplied.");
    const outcome = entries[0]!;
    if (outcome.status === "excluded") return unassessed("excluded", outcome.reason);
    if (outcome.status === "failed") return {
      site, status: "incomplete", collectionStatus: "failed", columnSecurity: assessColumnSecurity(),
      settingsCollectionStatus: "unknown", configurationStatus: "unknown",
      tableMetadataStatus: "unknown", accessMetadataStatus: "unknown",
      wildcardStatus: "unknown", wildcards: [], reasons: [outcome.reason],
    };
    const inventory = outcome.inventory;
    if (!origin(input.orgUrl) || origin(inventory.orgUrl) !== origin(input.orgUrl) ||
        inventory.environment !== input.environment || key(inventory.siteId, inventory.dataModel) !== id) {
      return unassessed("unknown", "Inventory organization, environment or site identity is missing, invalid or does not match the requested scope.");
    }
    if (site.siteUrl !== undefined && (!origin(site.siteUrl) || origin(inventory.siteUrl) !== origin(site.siteUrl))) {
      return unassessed("unknown", "Inventory website hostname is missing, invalid or does not match the supplied site hostname.");
    }
    const inspection = inspectWebApiSettings(inventory.settings);
    const observed = inspection.wildcards;
    const confirmedWildcards = observed.filter(row => row.nameStatus === "valid");
    const inventoryReasons = [...new Set([...inventory.errors, ...inspection.reasons])];
    const coverage = inventory.coverage;
    const siteSettingsCoverage = coverage?.siteSettings;
    const rawSettingsStatus = coverageStatus(siteSettingsCoverage);
    const settingsCollectionStatus = rawSettingsStatus === "unknown" ? "unknown" :
      rawSettingsStatus === "complete" && siteSettingsCoverage &&
        siteSettingsCoverage.recordsRead >= siteSettingsCoverage.relevantRecords &&
        siteSettingsCoverage.relevantRecords === inventory.settings.length ? "complete" : "incomplete";
    const configurationIssues = inventory.configurationIssues;
    const configurationStatus = configurationIssues === undefined ? "unknown" :
      configurationIssues.length || inspection.reasons.length ? "issues" : "valid";
    const tableMetadataStatus = coverageStatus(coverage?.tableMetadata, coverage?.tableMetadata.expectedRecords);
    const accessMetadataStatus = coverageStatus(coverage?.accessMetadata);
    const complete = inventoryReasons.length === 0 && settingsCollectionStatus === "complete" &&
      configurationStatus === "valid" && tableMetadataStatus === "complete" && accessMetadataStatus === "complete";
    return {
      site, status: complete ? "complete" : inventoryReasons.length || settingsCollectionStatus === "incomplete" ||
        configurationStatus === "issues" || tableMetadataStatus === "incomplete" || accessMetadataStatus === "incomplete"
        ? "incomplete" : "unknown",
      collectionStatus: "collected", settingsCollectionStatus, configurationStatus,
      tableMetadataStatus, accessMetadataStatus,
      columnSecurity: assessColumnSecurity(inventory.columnSecurity),
      securityDigest: securityHash(inventory),
      wildcardStatus: confirmedWildcards.length ? "present" :
        settingsCollectionStatus === "complete" && inspection.wildcardIssues.length === 0 ? "absent" : "unknown",
      wildcards: observed, reasons: inventoryReasons,
    };
  });
  const uniqueSites = new Map(sites.map(site => [key(site.site.id, site.site.dataModel), site]));
  const reasons: string[] = [];
  const reconciliation = reconcileAdministrativeInventory(input);
  reasons.push(...reconciliation.reasons);
  if (!origin(input.orgUrl)) reasons.push("An explicit valid organization HTTPS origin is required to bind the environment scope.");
  if (input.discovery.status !== "complete") reasons.push(input.discovery.reason || "Site discovery was not complete.");
  if ([...outcomes.keys()].some(id => !siteCounts.has(id))) reasons.push("Collection outcomes include an undiscovered site.");
  if (sites.some(site => site.status !== "complete")) reasons.push("Not every discovered site has a complete inventory.");
  const status = reasons.length === 0 ? "complete" :
    input.discovery.status === "unknown" && sites.length === 0 ? "unknown" : "incomplete";
  const denominator = new Set([
    ...uniqueSites.keys(), ...(input.administrativeInventory?.sites ?? []).map(site => key(site.id, site.dataModel)),
        ...(input.registeredSites ?? []).map(site => key(site.id, site.dataModel)), ...outcomes.keys(),
  ]);
  const wildcardPresent = [...uniqueSites.values()].filter(site => site.wildcardStatus === "present").length;
  const wildcardAbsent = [...uniqueSites.values()].filter(site => site.wildcardStatus === "absent").length;
  const wildcardUnknown = denominator.size - wildcardPresent - wildcardAbsent;
  const wildcardStatus = wildcardPresent > 0 ? "present" :
    denominator.size > 0 && wildcardUnknown === 0 && reconciliation.status === "matched" &&
      input.discovery.status === "complete" ? "absent" :
      status === "complete" && sites.length === 0 ? "no-sites" : "unknown";
  const describeOutcomes = (entries: SiteOutcome[]) => ({
    siteId: entries[0]!.siteId, dataModel: entries[0]!.dataModel, outcomeCount: entries.length,
  });
  const duplicateOutcomes = [...outcomes.values()].filter(entries => entries.length > 1).map(describeOutcomes);
  const undiscoveredOutcomes = [...outcomes].filter(([id]) => !siteCounts.has(id)).map(([, entries]) => describeOutcomes(entries));
  const count = (state: SiteAssessment["collectionStatus"]) =>
    [...uniqueSites.values()].filter(site => site.collectionStatus === state).length;
  const counts: EnvironmentCounts = {
    administrativeListed: input.administrativeInventory?.sites.length ?? 0,
    administrativeUnique: reconciliation.administrativeSiteCount,
    discoveredListed: input.discovery.sites.length, discoveredUnique: uniqueSites.size, denominator: denominator.size,
    collected: count("collected"), complete: [...uniqueSites.values()].filter(site => site.status === "complete").length,
    failed: count("failed"), excluded: count("excluded"),
    unassessed: count("unassessed") + denominator.size - uniqueSites.size,
    wildcardPresent, wildcardAbsent, wildcardUnknown,
    missing: reconciliation.missing.length, extra: reconciliation.extra.length,
    unregistered: reconciliation.unregistered.length,
    duplicateAdministrativeIdentities: reconciliation.duplicateAdministrativeSites.length,
    duplicateDiscoveredIdentities: reconciliation.duplicateDiscoveredSites.length,
    duplicateRegisteredIdentities: reconciliation.duplicateRegisteredSites.length,
    duplicateOutcomeIdentities: duplicateOutcomes.length, outcomeRows: input.outcomes.length,
    undiscoveredOutcomeIdentities: undiscoveredOutcomes.length,
  };
  return {
    environment: input.environment, discovery: input.discovery, status, wildcardStatus, sites, reasons,
    reconciliation, assurance: "supplied-evidence-only", authoritative: false, counts, duplicateOutcomes, undiscoveredOutcomes,
  };
}
