import type { Setting } from "../core/types.ts";

export interface WildcardSetting {
  table: string;
  setting: Setting;
  enabled: "enabled" | "disabled" | "unknown";
  nameStatus: "valid" | "malformed";
}

export interface WebApiSettingsInspection {
  wildcards: WildcardSetting[];
  reasons: string[];
  wildcardIssues: string[];
}

export const isWebApiSetting = (name: string): boolean => /^webapi(?:\/|$)/i.test(name.trim());
export const tableWebApiSetting = (name: string): RegExpExecArray | null =>
  /^webapi\/([a-z][a-z0-9_]*)\/(fields|enabled|usefieldsfromview)$/i.exec(name);

export function inspectWebApiSettings(settings: readonly Setting[]): WebApiSettingsInspection {
  const enabled = new Map<string, string[]>();
  const counts = new Map<string, number>();
  const reasons: string[] = [];
  const wildcardIssues: string[] = [];
  for (const setting of settings) {
    if (!isWebApiSetting(setting.name)) continue;
    const name = setting.name.toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (name === "webapi/error/innererror") {
      if (!/^(true|false)$/i.test(setting.value.trim())) reasons.push(`Invalid Web API InnerError value: ${setting.name}`);
      continue;
    }
    const match = tableWebApiSetting(setting.name);
    if (!match) {
      reasons.push(`Malformed Web API setting name: ${setting.name}`);
      continue;
    }
    if (match[2]!.toLowerCase() !== "enabled") continue;
    const table = match[1]!.toLowerCase();
    const values = enabled.get(table) ?? [];
    values.push(setting.value.trim().toLowerCase());
    enabled.set(table, values);
    if (!["true", "false"].includes(setting.value.trim().toLowerCase())) {
      reasons.push(`Invalid Web API enabled value: ${setting.name}`);
    }
  }
  for (const [name, count] of counts) {
    if (count > 1) reasons.push(`Duplicate Web API setting name (${count}): ${name}`);
  }
  const wildcards = settings.flatMap((setting): WildcardSetting[] => {
    if (!isWebApiSetting(setting.name) || !setting.value.includes("*")) return [];
    const match = /^webapi\/([a-z][a-z0-9_]*)\/fields$/i.exec(setting.name);
    if (match) {
      const table = match[1]!.toLowerCase();
      const values = enabled.get(table);
      const state = values?.length === 1 && values[0] === "true" ? "enabled" :
        values?.length === 1 && values[0] === "false" ? "disabled" : "unknown";
      return [{ table: match[1]!, setting: { ...setting }, enabled: state, nameStatus: "valid" }];
    }

    const otherValid = /^webapi\/([a-z][a-z0-9_]*)\/(enabled|usefieldsfromview)$/i.test(setting.name);
    if (otherValid || setting.name.toLowerCase() === "webapi/error/innererror") {
      reasons.push(`Unexpected wildcard in non-fields setting: ${setting.name}`);
      return [];
    }

    const issue = `Wildcard in unclassified Web API setting: ${setting.name}`;
    wildcardIssues.push(issue);
    reasons.push(issue);
    const table = setting.name.trim().split("/")[1] ?? "";
    return [{
      table: table || "(unknown)", setting: { ...setting }, enabled: "unknown",
      nameStatus: "malformed",
    }];
  });
  return { wildcards, reasons, wildcardIssues };
}
