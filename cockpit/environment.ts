import type { Environment, Inventory, Setting } from "../core/types.ts";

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
  discovery: SiteDiscovery;
  outcomes: readonly SiteOutcome[];
}

export interface WildcardSetting {
  table: string;
  setting: Setting;
  enabled: "enabled" | "disabled" | "unknown";
}

export interface SiteAssessment {
  site: SiteIdentity;
  status: "complete" | "incomplete" | "unknown" | "excluded";
  wildcardStatus: "present" | "absent" | "unknown";
  wildcards: WildcardSetting[];
  reasons: string[];
}

export interface EnvironmentAssessment {
  environment: Environment;
  discovery: SiteDiscovery;
  status: "complete" | "incomplete" | "unknown";
  wildcardStatus: "present" | "absent" | "unknown" | "no-sites";
  sites: SiteAssessment[];
  reasons: string[];
}

const key = (id: string, model: Inventory["dataModel"]): string => JSON.stringify([model, id.trim().toLowerCase()]);

function wildcards(inventory: Inventory): WildcardSetting[] {
  const enabled = new Map<string, string[]>();
  for (const setting of inventory.settings) {
    const match = /^webapi\/([^/]+)\/enabled$/i.exec(setting.name);
    if (!match) continue;
    const table = match[1]!.toLowerCase();
    const values = enabled.get(table) ?? [];
    values.push(setting.value.trim().toLowerCase());
    enabled.set(table, values);
  }
  return inventory.settings.flatMap(setting => {
    const match = /^webapi\/([^/]+)\/fields$/i.exec(setting.name);
    if (!match || !setting.value.includes("*")) return [];
    const table = match[1]!;
    const values = enabled.get(table.toLowerCase());
    const state = values?.length === 1 && values[0] === "true" ? "enabled" :
      values?.length === 1 && values[0] === "false" ? "disabled" : "unknown";
    return [{ table, setting: { ...setting }, enabled: state }];
  });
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
      ({ site, status, wildcardStatus: "unknown", wildcards: [], reasons: [reason] });
    const entries = outcomes.get(id) ?? [];
    if (!site.id.trim()) return unassessed("unknown", "Discovered site ID is empty.");
    if (siteCounts.get(id) !== 1) return unassessed("unknown", "Duplicate discovered site identity.");
    if (!entries.length) return unassessed("unknown", "No collection outcome was supplied.");
    if (entries.length !== 1) return unassessed("unknown", "Multiple collection outcomes were supplied.");
    const outcome = entries[0]!;
    if (outcome.status === "excluded") return unassessed("excluded", outcome.reason);
    if (outcome.status === "failed") return {
      site, status: "incomplete", wildcardStatus: "unknown", wildcards: [], reasons: [outcome.reason],
    };
    const inventory = outcome.inventory;
    if (inventory.environment !== input.environment || key(inventory.siteId, inventory.dataModel) !== id) {
      return unassessed("unknown", "Inventory environment or site identity does not match the supplied outcome.");
    }
    const observed = wildcards(inventory);
    const complete = inventory.errors.length === 0;
    return {
      site, status: complete ? "complete" : "incomplete",
      wildcardStatus: observed.length ? "present" : complete ? "absent" : "unknown",
      wildcards: observed, reasons: [...inventory.errors],
    };
  });
  const reasons: string[] = [];
  if (input.discovery.status !== "complete") reasons.push(input.discovery.reason || "Site discovery was not complete.");
  if ([...outcomes.keys()].some(id => !siteCounts.has(id))) reasons.push("Collection outcomes include an undiscovered site.");
  if (sites.some(site => site.status !== "complete")) reasons.push("Not every discovered site has a complete inventory.");
  const status = reasons.length === 0 ? "complete" :
    input.discovery.status === "unknown" && sites.length === 0 ? "unknown" : "incomplete";
  const wildcardStatus = sites.some(site => site.wildcardStatus === "present") ? "present" :
    status !== "complete" ? "unknown" : sites.length === 0 ? "no-sites" : "absent";
  return { environment: input.environment, discovery: input.discovery, status, wildcardStatus, sites, reasons };
}
