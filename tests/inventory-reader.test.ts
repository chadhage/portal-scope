import { test } from "node:test";
import assert from "node:assert/strict";
import { ReadOnlyDataverseClient } from "../inventory/client.ts";
import { inspectWebApiSettings } from "../inventory/settings.ts";
import { collect, credentialFor, discoverSites, summarizeDiscovery } from "../cockpit/collect.ts";
import { DISCOVERY_SOURCE, SCOPE_CONTRACT_VERSION, discoverySnapshotSchema } from "../cockpit/scope-contract.ts";
import { assessEnvironment } from "../cockpit/environment.ts";
import { makePlan } from "../cockpit/plan.ts";
import type { Target } from "../cockpit/types.ts";

const orgUrl = "https://org.example.invalid";
const credential = { getToken: async () => ({ token: "synthetic-only" }) };
const connection = { orgUrl, credential: "azure-cli" as const };
const target: Target = {
  ...connection, id: "synthetic-target", name: "Synthetic only", environment: "uat",
  siteId: "00000000-0000-0000-0000-000000000001", siteUrl: "https://site.example.invalid",
  dataModel: "standard", sourceMode: "local", sourcePath: "unused", monitorMinutes: 0,
  createdAt: "2026-12-12T00:00:00.000Z",
};
function transport(handler: (url: URL) => Response | Promise<Response>): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, orgUrl);
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "manual");
    return handler(url);
  };
}
const definition = (name: string) => ({
  LogicalName: name, EntitySetName: `${name}s`, PrimaryIdAttribute: `${name}id`,
});
const asSnapshot = (result: Awaited<ReturnType<typeof discoverSites>>) => ({
  contractVersion: SCOPE_CONTRACT_VERSION, id: "00000000-0000-4000-8000-000000000001", capturedAt: "2026-12-23T12:00:00.000Z",
  orgUrl, environment: "uat", source: DISCOVERY_SOURCE, ...result,
});

test("field wildcards are separated from non-fields stars and ambiguous names", () => {
  const findings = inspectWebApiSettings([
    { id: "ordinary", name: "Site/Description", value: "*" },
    { id: "unscoped", name: "Webapi", value: "*" },
    { id: "enabled", name: "Webapi/fixture_order/enabled", value: "*" },
    { id: "fields", name: "Webapi/fixture_order/fields", value: "*" },
  ]);
  assert.deepEqual(findings.reasons, [
    "Malformed Web API setting name: Webapi",
    "Invalid Web API enabled value: Webapi/fixture_order/enabled",
    "Wildcard in unclassified Web API setting: Webapi",
    "Unexpected wildcard in non-fields setting: Webapi/fixture_order/enabled",
  ]);
  assert.deepEqual(findings.wildcards.map(row => [row.setting.id, row.table, row.enabled, row.nameStatus]), [
    ["unscoped", "(unknown)", "unknown", "malformed"],
    ["fields", "fixture_order", "unknown", "valid"],
  ]);
  assert.deepEqual(findings.wildcardIssues, ["Wildcard in unclassified Web API setting: Webapi"]);
});

test("known non-fields setting warnings do not create a field-wildcard ambiguity", () => {
  const findings = inspectWebApiSettings([
    { id: "inner-error", name: "Webapi/error/innererror", value: "true*" },
    { id: "enabled", name: "Webapi/fixture_order/enabled", value: "*" },
    { id: "view", name: "Webapi/fixture_order/usefieldsfromview", value: "*" },
  ]);
  assert.deepEqual(findings.wildcards, []);
  assert.deepEqual(findings.wildcardIssues, []);
  assert.ok(findings.reasons.some(reason => /Invalid Web API InnerError value/.test(reason)));
  assert.equal(findings.reasons.filter(reason => /Unexpected wildcard in non-fields setting/.test(reason)).length, 3);
});

test("reader follows complete GET pagination and distinguishes absent records from denied access", async () => {
  let calls = 0;
  const reader = new ReadOnlyDataverseClient(orgUrl, credential, transport(url => {
    calls++;
    return Response.json(url.search ? { value: [{ id: "two" }] } :
      { value: [{ id: "one" }], "@odata.nextLink": "?$skiptoken=two" });
  }));
  assert.deepEqual(await reader.list("rows"), [{ id: "one" }, { id: "two" }]);
  assert.equal(calls, 2);
  const absent = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => new Response(null, { status: 404 })));
  assert.equal(await absent.get("rows(1)"), undefined);
  await assert.rejects(absent.list("rows"), /404/);
  const denied = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => new Response(null, { status: 403 })));
  await assert.rejects(denied.get("rows(1)"), /403/);
});

test("reader rejects denied malformed repeated and off-origin later pages instead of returning partial no-findings", async () => {
  for (const [later, expected] of [
    [() => new Response(null, { status: 403 }), /403/],
    [() => Response.json({ value: "invalid" }), /record array/],
    [() => Response.json({ value: [], "@odata.nextLink": "?$skiptoken=two" }), /repeated/],
    [() => Response.json({ value: [], "@odata.nextLink": "https://other.example.invalid/api/data/v9.2/rows" }), /origin/],
    [() => Response.json({ value: [], "@odata.nextLink": "" }), /nextLink/],
    [() => new Response(null, { status: 302, headers: { Location: "https://other.example.invalid" } }), /302/],
  ] as const) {
    let calls = 0;
    const reader = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => {
      calls++;
      return calls === 1 ? Response.json({ value: [], "@odata.nextLink": "?$skiptoken=two" }) : later();
    }));
    await assert.rejects(reader.list("rows"), expected);
    assert.equal(calls, 2);
  }
});

test("reader retries short throttles and bounds pagination without returning partial results", async () => {
  let requests = 0;
  const throttled = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => {
    requests++;
    return requests === 1 ? new Response(null, { status: 429, headers: { "Retry-After": "0" } }) : Response.json({ value: [{ id: "ok" }] });
  }));
  assert.deepEqual(await throttled.list("rows"), [{ id: "ok" }]);
  assert.equal(requests, 2);
  const longDelay = new ReadOnlyDataverseClient(orgUrl, credential, transport(() =>
    new Response(null, { status: 429, headers: { "Retry-After": "120" } })));
  await assert.rejects(longDelay.list("rows"), /retry after 120 seconds/i);
  requests = 0;
  const pages = new ReadOnlyDataverseClient(orgUrl, credential, transport(() =>
    Response.json({ value: [], "@odata.nextLink": `?$skiptoken=${++requests}` })));
  await assert.rejects(pages.list("rows"), /1000-page safety limit.*incomplete/i);
  assert.equal(requests, 1000);
});

test("reader rejects unsafe organization and request URLs before requesting credentials", async () => {
  for (const org of ["not a url", "http://org.example.invalid", "https://user:password@org.example.invalid"]) {
    assert.throws(() => new ReadOnlyDataverseClient(org, credential), /HTTPS URL/);
  }
  const reader = new ReadOnlyDataverseClient(orgUrl, {
    getToken: async () => { throw new Error("Credentials should not be requested"); },
  }, transport(() => { throw new Error("Transport should not be called"); }));
  for (const path of ["https://[", "/api/data/v9.2/%ZZ", "/api/data/v9.2/rows#fragment"]) {
    await assert.rejects(reader.get(path), /Invalid Dataverse request path|must remain within/);
  }
});

test("reader reports credential, network, invalid JSON and unsafe final response errors", async () => {
  const failedCredential = new ReadOnlyDataverseClient(orgUrl, { getToken: async () => {
    throw new Error("synthetic credential failure");
  } }, transport(() => { throw new Error("Transport must not be called"); }));
  await assert.rejects(failedCredential.get("rows"), /credential acquisition failed/);
  const failedNetwork = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => {
    throw new Error("synthetic network failure");
  }));
  await assert.rejects(failedNetwork.get("rows"), /network error or request timeout/);
  const invalidJson = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => new Response("{bad")));
  await assert.rejects(invalidJson.get("rows"), /invalid JSON/);
  const redirected = new ReadOnlyDataverseClient(orgUrl, credential, transport(() => {
    const response = Response.json({ value: [] });
    Object.defineProperty(response, "url", { value: "https://other.example.invalid/api/data/v9.2/rows" });
    return response;
  }));
  await assert.rejects(redirected.list("rows"), /unsafe response origin or path/);
});

test("discovery provides strategy-specific credential guidance without exposing credential errors", async () => {
  const failing = { getToken: async () => { throw new Error("private credential details"); } };
  for (const [strategy, guidance] of [
    ["azure-cli", /Azure CLI session used by PortalScope/],
    ["default", /configured default Azure credential/],
  ] as const) {
    await assert.rejects(discoverSites({ orgUrl, credential: strategy }, failing, transport(() => {
      throw new Error("Transport must not be called");
    })), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /credential acquisition failed/);
      assert.match(error.message, guidance);
      assert.doesNotMatch(error.message, /private credential details/);
      return true;
    });
  }
});

test("discovery reads paginated mixed models using injected mock transport only", async () => {
  const fake = transport(url => {
    const path = decodeURIComponent(url.pathname);
    const metadata = /EntityDefinitions\(LogicalName='(adx|mspp)_website'\)/.exec(path);
    if (metadata) return Response.json(definition(`${metadata[1]}_website`));
    const prefix = path.includes("mspp_websites") ? "mspp" : "adx";
    const last = url.searchParams.has("$skiptoken");
    return Response.json({
      value: [{
        [`${prefix}_websiteid`]: `${prefix}-${last ? "two" : "one"}`,
        [`${prefix}_name`]: "Synthetic site", [`${prefix}_primarydomainname`]: `${prefix}.example.invalid`,
      }],
      ...(!last ? { "@odata.nextLink": "?$skiptoken=two" } : {}),
    });
  });
  const result = await discoverSites(connection, credential, fake);
  assert.deepEqual(result.sites.map(site => [site.id, site.dataModel]), [
    ["adx-one", "standard"], ["adx-two", "standard"], ["mspp-one", "enhanced"], ["mspp-two", "enhanced"],
  ]);
  assert.equal(result.sites[0]!.siteUrl, "https://adx.example.invalid");
  assert.deepEqual(result.modelsQueried, [
    { dataModel: "standard", status: "read", recordsRead: 2, paginationComplete: true },
    { dataModel: "enhanced", status: "read", recordsRead: 2, paginationComplete: true },
  ]);
  assert.equal(result.status, "complete");
  assert.deepEqual(result.reasons, []);
});

test("discovery reports a model without readable metadata as incomplete instead of silently skipping it", async () => {
  for (const [missing, present] of [["mspp", "adx"], ["adx", "mspp"]] as const) {
    const fake = transport(url => {
      const path = decodeURIComponent(url.pathname);
      if (path.includes(`${missing}_website`)) return new Response(null, { status: 404 });
      if (path.includes("EntityDefinitions")) return Response.json(definition(`${present}_website`));
      return Response.json({ value: [{ [`${present}_websiteid`]: "one", [`${present}_name`]: "Synthetic" }] });
    });
    const result = await discoverSites(connection, credential, fake);
    const dataModel = (prefix: string) => prefix === "mspp" ? "enhanced" : "standard";
    assert.deepEqual(result.sites.map(site => site.dataModel), [dataModel(present)]);
    assert.deepEqual(result.modelsQueried.find(model => model.dataModel === dataModel(missing)),
      { dataModel: dataModel(missing), status: "metadata-unavailable", recordsRead: 0, paginationComplete: false });
    assert.equal(result.status, "incomplete");
    assert.equal(result.reasons.length, 1);
    assert.match(result.reasons[0]!, new RegExp(`${missing}_website\\) was not readable`));
    assert.ok(discoverySnapshotSchema.parse(asSnapshot(result)));
  }
});

test("a metadata-unavailable discovery model means HTTP 404 only; any other status or empty body is a failure", async () => {
  const lookup = (status: number, body: BodyInit | null = null) => transport(url => {
    const path = decodeURIComponent(url.pathname);
    if (path.includes("adx_website")) return new Response(body, { status });
    if (path.includes("EntityDefinitions")) return Response.json(definition("mspp_website"));
    return Response.json({ value: [] });
  });
  const absent = await discoverSites(connection, credential, lookup(404));
  assert.equal(absent.modelsQueried.find(row => row.dataModel === "standard")!.status, "metadata-unavailable");
  for (const [status, body] of [[403, null], [500, null], [204, null], [200, ""]] as const) {
    await assert.rejects(discoverSites(connection, credential, lookup(status, body)), /Dataverse GET/, `HTTP ${status}`);
  }
});

test("discovery results satisfy the persisted snapshot contract only when honestly labelled", async () => {
  const both = await discoverSites(connection, credential, transport(url => {
    const path = decodeURIComponent(url.pathname);
    const metadata = /EntityDefinitions\(LogicalName='(adx|mspp)_website'\)/.exec(path);
    if (metadata) return Response.json(definition(`${metadata[1]}_website`));
    const prefix = path.includes("mspp_websites") ? "mspp" : "adx";
    return Response.json({ value: [{ [`${prefix}_websiteid`]: `${prefix}-one`, [`${prefix}_name`]: "Synthetic" }] });
  }));
  assert.equal(both.status, "complete");
  assert.equal(discoverySnapshotSchema.parse(asSnapshot(both)).status, "complete");
  assert.equal(discoverySnapshotSchema.safeParse(asSnapshot({ ...both, modelsQueried: both.modelsQueried.slice(0, 1) })).success, false);
});

test("discovery status is complete only when both models are fully read, with a reason otherwise", () => {
  const read = (dataModel: "standard" | "enhanced", paginationComplete = true) =>
    ({ dataModel, status: "read" as const, recordsRead: 3, paginationComplete });
  const unavailable = (dataModel: "standard" | "enhanced") =>
    ({ dataModel, status: "metadata-unavailable" as const, recordsRead: 0, paginationComplete: false });
  const failed = (dataModel: "standard" | "enhanced") =>
    ({ dataModel, status: "failed" as const, recordsRead: 0, paginationComplete: false });
  assert.deepEqual(summarizeDiscovery([read("standard"), read("enhanced")]), { status: "complete", reasons: [] });
  const missing = summarizeDiscovery([read("standard"), unavailable("enhanced")]);
  assert.equal(missing.status, "incomplete");
  assert.match(missing.reasons.join(" "), /enhanced website model \(mspp_website\) was not readable/);
  const partial = summarizeDiscovery([read("standard", false), read("enhanced")]);
  assert.equal(partial.status, "incomplete");
  assert.match(partial.reasons[0]!, /standard website list \(adx_website\) was not read to the last page/);
  const failure = summarizeDiscovery([read("standard"), failed("enhanced")]);
  assert.equal(failure.status, "incomplete");
  assert.match(failure.reasons[0]!, /enhanced website model \(mspp_website\) failed/);
  const notQueried = summarizeDiscovery([read("standard")]);
  assert.equal(notQueried.status, "incomplete");
  assert.match(notQueried.reasons[0]!, /enhanced website model \(mspp_website\) was not queried/);
  const none = summarizeDiscovery([unavailable("standard"), unavailable("enhanced")]);
  assert.equal(none.status, "unknown");
  assert.ok(none.reasons.length > 0);
  assert.equal(summarizeDiscovery([]).status, "unknown");
});

test("partial denied and unavailable discovery cannot become successful empty inventory", async () => {
  for (const denyAt of ["enhanced-metadata", "second-page"] as const) {
    const fake = transport(url => {
      const path = decodeURIComponent(url.pathname);
      if (path.includes("mspp_website") || url.searchParams.has("$skiptoken")) {
        return new Response(null, { status: 403 });
      }
      if (path.includes("EntityDefinitions")) return Response.json(definition("adx_website"));
      return Response.json({
        value: [{ adx_websiteid: "one", adx_name: "Synthetic" }],
        ...(denyAt === "second-page" ? { "@odata.nextLink": "?$skiptoken=two" } : {}),
      });
    });
    await assert.rejects(discoverSites(connection, credential, fake), /403/);
  }
  await assert.rejects(discoverSites(connection, credential,
    transport(() => new Response(null, { status: 404 }))), /neither website model/);
});

function collectionTransport(
  settings: Record<string, unknown>[], denySettingsPage = false,
  access: { roles?: Record<string, unknown>[]; permissions?: Record<string, unknown>[] } = {},
  paginateSettings = false,
): typeof fetch {
  return transport(url => {
    const path = decodeURIComponent(url.pathname);
    if (path.includes("ManyToManyRelationships")) return Response.json({ value: [{
      Entity1LogicalName: "adx_entitypermission", Entity2LogicalName: "adx_webrole",
      Entity1NavigationPropertyName: "roles", Entity2NavigationPropertyName: "permissions",
    }] });
    const metadata = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(path);
    if (metadata) {
      if (metadata[1] === "fixture_activity") {
        if (path.endsWith("/Attributes")) return Response.json({ value: [{ LogicalName: "subject", AttributeType: "String" }] });
        if (path.endsWith("Relationships")) return Response.json({ value: [] });
        return Response.json({ ...definition(metadata[1]), IsActivity: true, IsCustomEntity: true });
      }
      return ["adx_website", "adx_sitesetting", "adx_webrole", "adx_entitypermission"].includes(metadata[1]!) ?
        Response.json(definition(metadata[1]!)) : new Response(null, { status: 404 });
    }
    if (path.includes(`adx_websites(${target.siteId})`)) return Response.json({ adx_websiteid: target.siteId });
    if (path.endsWith("adx_sitesettings")) {
      if (denySettingsPage && url.searchParams.has("$skiptoken")) return new Response(null, { status: 403 });
      if (paginateSettings) {
        const secondPage = url.searchParams.has("$skiptoken");
        return Response.json({
          value: secondPage ? settings.slice(1) : settings.slice(0, 1),
          ...(!secondPage ? { "@odata.nextLink": "?$skiptoken=second" } : {}),
        });
      }
      return Response.json({ value: settings, ...(denySettingsPage ? { "@odata.nextLink": "?$skiptoken=denied" } : {}) });
    }
    if (path.endsWith("adx_webroles")) return Response.json({ value: access.roles ?? [] });
    if (path.endsWith("adx_entitypermissions")) return Response.json({ value: access.permissions ?? [] });
    throw new Error(`Unexpected mock request: ${path}`);
  });
}

test("collection recognizes the global InnerError setting without requesting an error table", async () => {
  const row = { adx_sitesettingid: "diagnostics", adx_name: "Webapi/error/innererror", adx_value: "False" };
  const { inventory } = await collect(target, credential, collectionTransport([row]));
  assert.deepEqual(inventory.errors, []);
  assert.deepEqual(inventory.tables, []);
  assert.deepEqual(inventory.settings.map(setting => setting.name), [row.adx_name]);
  const invalid = await collect(target, credential, collectionTransport([{ ...row, adx_value: "sometimes" }]));
  assert.match(invalid.inventory.errors.join(), /Invalid Web API InnerError value/);
});

test("settings collection coverage stays complete when access metadata has unnamed records", async () => {
  const { inventory } = await collect(target, credential, collectionTransport([
    { adx_sitesettingid: "site-name", adx_name: "Site/Name", adx_value: "Synthetic" },
    { adx_sitesettingid: "site-description", adx_name: "Site/Description", adx_value: "Fixture only" },
  ], false, {
    roles: [{ adx_webroleid: "role-1", adx_name: null }],
    permissions: [{
      adx_entitypermissionid: "permission-1", adx_name: null, adx_entityname: "fixture_order",
      roles: [{ adx_webroleid: "role-1" }],
    }],
  }));
  assert.deepEqual(inventory.coverage, {
    siteSettings: { status: "complete", recordsRead: 2, relevantRecords: 0, paginationComplete: true },
    tableMetadata: { status: "complete", recordsRead: 0, expectedRecords: 0, paginationComplete: true },
    accessMetadata: { status: "incomplete", recordsRead: 2, paginationComplete: true },
  });
  assert.deepEqual(inventory.configurationIssues, []);
  assert.equal(inventory.errors.filter(error => error.startsWith("Missing display name ")).length, 2);

  const result = assessEnvironment({
    environment: target.environment, orgUrl,
    discovery: { status: "complete", sites: [{ id: target.siteId, name: "Synthetic", dataModel: "standard" }] },
    outcomes: [{ siteId: target.siteId, dataModel: "standard", status: "collected", inventory }],
  });
  assert.equal(result.sites[0]!.status, "incomplete");
  assert.equal(result.sites[0]!.settingsCollectionStatus, "complete");
  assert.equal(result.sites[0]!.accessMetadataStatus, "incomplete");
  assert.equal(result.sites[0]!.wildcardStatus, "absent");
});

test("settings coverage records all pages before diagnosing wildcard absence", async () => {
  const { inventory } = await collect(target, credential, collectionTransport([
    { adx_sitesettingid: "site-name", adx_name: "Site/Name", adx_value: "Synthetic" },
    { adx_sitesettingid: "inner-error", adx_name: "Webapi/error/innererror", adx_value: "false" },
  ], false, {}, true));
  assert.equal(inventory.coverage?.siteSettings.status, "complete");
  assert.equal(inventory.coverage?.siteSettings.recordsRead, 2);
  assert.equal(inventory.coverage?.siteSettings.relevantRecords, 1);
  assert.equal(inventory.coverage?.siteSettings.paginationComplete, true);
  assert.deepEqual(inventory.configurationIssues, []);
});

test("collection distinguishes custom activity metadata from inherited attribute names", async () => {
  const { inventory } = await collect(target, credential, collectionTransport([
    { adx_sitesettingid: "activity", adx_name: "Webapi/fixture_activity/fields", adx_value: "*" },
  ]));
  assert.deepEqual(inventory.errors, []);
  assert.equal(inventory.tables[0]?.customActivity, true);
  assert.deepEqual(inventory.tables[0]?.attributes, ["subject"]);
});

test("actual collector preserves disabled malformed wildcard evidence and explicit unknown column controls", async () => {
  const settings = [
    { adx_sitesettingid: "one", adx_name: "Webapi/account/fields", adx_value: "*" },
    { adx_sitesettingid: "two", adx_name: "Webapi/account/enabled", adx_value: "false" },
    { adx_sitesettingid: "three", adx_name: " Webapi//fields ", adx_value: "*" },
  ];
  const { inventory } = await collect(target, credential, collectionTransport(settings));
  assert.equal(inventory.settings.length, 3);
  assert.equal(inventory.columnSecurity!.status, "UNKNOWN");
  assert.equal(inventory.columnSecurity!.authorizationModel, "unknown");
  assert.ok(inventory.errors.some(reason => /Malformed/.test(reason)));
  assert.ok(inventory.errors.some(reason => /Table metadata not found/.test(reason)));
  const result = assessEnvironment({
    environment: target.environment, orgUrl,
    discovery: { status: "complete", sites: [{ id: target.siteId, name: "Synthetic", dataModel: "standard" }] },
    outcomes: [{ siteId: target.siteId, dataModel: "standard", status: "collected", inventory }],
  });
  assert.equal(result.wildcardStatus, "present");
  assert.equal(result.sites[0]!.wildcards.length, 2);
  assert.equal(result.sites[0]!.columnSecurity.status, "UNKNOWN");
});

test("actual collection rejects denied setting pagination and unnamed settings rather than claiming wildcard absence", async () => {
  await assert.rejects(collect(target, credential, collectionTransport([], true)), /403/);
  for (const name of [undefined, null, "", "   "]) {
    await assert.rejects(collect(target, credential, collectionTransport([
      { adx_sitesettingid: "unnamed", adx_name: name, adx_value: "*" },
    ])), /name is missing or not text/);
  }
});

type MockOptions = {
  prefix?: "adx" | "mspp";
  settings?: Record<string, unknown>[];
  roles?: Record<string, unknown>[];
  permissions?: Record<string, unknown>[];
  relationships?: Record<string, unknown>[];
  views?: Record<string, unknown>[];
  override?: (url: URL) => Response | undefined;
};

function completeCollectionTransport(options: MockOptions = {}): typeof fetch {
  const prefix = options.prefix ?? "adx";
  return transport(url => {
    const overridden = options.override?.(url);
    if (overridden) return overridden;
    const path = decodeURIComponent(url.pathname);
    if (path.endsWith("/Attributes")) return Response.json({ value: [
      { LogicalName: "name", AttributeType: "String" },
      { LogicalName: "ownerid", AttributeType: "Owner" },
      { LogicalName: "customerid", AttributeType: "Customer" },
      { LogicalName: "parentid", AttributeType: "Lookup" },
    ] });
    if (path.endsWith("/ManyToOneRelationships")) return Response.json({ value: [
      { ReferencingEntityNavigationPropertyName: "parent", ReferencedEntity: "account", ReferencingAttribute: "parentid" },
      { ReferencingEntityNavigationPropertyName: null, ReferencedEntity: "account", ReferencingAttribute: "parentid" },
    ] });
    if (path.endsWith("/OneToManyRelationships")) return Response.json({ value: [
      { ReferencedEntityNavigationPropertyName: "children", ReferencingEntity: "contact" },
      { ReferencedEntityNavigationPropertyName: "invalid", ReferencingEntity: null },
    ] });
    if (path.endsWith("/ManyToManyRelationships")) return Response.json({ value: options.relationships ?? [{
      Entity1LogicalName: `${prefix}_entitypermission`, Entity2LogicalName: `${prefix}_webrole`,
      Entity1NavigationPropertyName: "roles", Entity2NavigationPropertyName: "permissions",
    }] });
    const metadata = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(path);
    if (metadata) {
      const name = metadata[1]!;
      if (name === "account") return Response.json({ ...definition(name), IsActivity: false, IsCustomEntity: false });
      if ([`${prefix}_website`, `${prefix}_sitesetting`, `${prefix}_webrole`, `${prefix}_entitypermission`].includes(name)) {
        return Response.json(definition(name));
      }
      return new Response(null, { status: 404 });
    }
    if (path.includes(`${prefix}_websites(${target.siteId})`)) return Response.json({ id: target.siteId });
    if (path.endsWith(`${prefix}_sitesettings`)) return Response.json({ value: options.settings ?? [] });
    if (path.endsWith(`${prefix}_webroles`)) return Response.json({ value: options.roles ?? [] });
    if (path.endsWith(`${prefix}_entitypermissions`)) return Response.json({ value: options.permissions ?? [] });
    if (path.endsWith("savedqueries")) return Response.json({ value: options.views ?? [] });
    throw new Error(`Unexpected mock request: ${path}`);
  });
}

test("collector maps enhanced metadata, public view, navigations and role permissions from real requests", async () => {
  const requests: string[] = [];
  const settings = [
    { mspp_sitesettingid: "fields", mspp_name: "Webapi/account/fields", mspp_value: "*", "@odata.etag": 'W/"1"' },
    { mspp_sitesettingid: "view", mspp_name: "Webapi/account/usefieldsfromview", mspp_value: " TRUE " },
    { mspp_sitesettingid: "null", mspp_name: "Webapi/error/innererror", mspp_value: null },
    { mspp_name: "unrelated", mspp_value: 42 },
  ];
  const roleAttributes = { mspp_name: "Readers", mspp_nested: { flag: true, number: 2, empty: null, list: ["x", false] }, _mspp_ref: "ref" };
  const permissionAttributes = { mspp_name: "Read account", mspp_entityname: "account", mspp_read: true };
  const fake = completeCollectionTransport({
    prefix: "mspp", settings,
    roles: [{ mspp_webroleid: "role-1", ...roleAttributes, ignored: "not included" }],
    permissions: [{ mspp_entitypermissionid: "permission-1", ...permissionAttributes, roles: [{ mspp_webroleid: "role-1" }] }],
    views: [{ savedqueryid: "view-1", name: "Power Pages Web API Columns", statecode: 0,
      layoutxml: '<grid><row><cell name="name"/><cell name="ownerid"/></row></grid>' }],
    override: url => { requests.push(decodeURIComponent(url.href)); return undefined; },
  });
  const { inventory, model } = await collect({
    ...target, dataModel: "auto", siteVersion: "9.7", siteVersionEvidence: "observed",
  }, credential, fake);
  assert.equal(inventory.dataModel, "enhanced");
  assert.equal(inventory.siteVersion, "9.7");
  assert.equal(inventory.siteVersionEvidence, "observed");
  assert.equal(model.prefix, "mspp");
  assert.equal(model.settingsSet, "mspp_sitesettings");
  assert.equal(inventory.settings.length, 3);
  assert.equal(inventory.settings[0]?.etag, 'W/"1"');
  assert.equal(inventory.settings[2]?.value, "");
  assert.deepEqual(inventory.tables, [{
    logicalName: "account", entitySetName: "accounts", primaryId: "accountid",
    attributes: ["name", "ownerid", "customerid", "parentid"],
    lookupAttributes: ["ownerid", "customerid", "parentid"],
    navigation: { parent: { table: "account", attribute: "parentid" }, children: { table: "contact" } },
    view: { id: "view-1", name: "Power Pages Web API Columns", public: true, active: true, columns: ["name", "ownerid"] },
  }]);
  assert.deepEqual(inventory.roles, [{
    id: "role-1", name: "Readers", attributes: { mspp_webroleid: "role-1", ...roleAttributes },
  }]);
  assert.deepEqual(inventory.permissions, [{
    id: "permission-1", name: "Read account", table: "account", roleIds: ["role-1"],
    attributes: { mspp_entitypermissionid: "permission-1", ...permissionAttributes },
  }]);
  assert.ok(requests.some(url => url.includes("$expand=roles($select=mspp_webroleid)")));
  assert.ok(requests.some(url => url.includes("returnedtypecode eq 'account'")));
});

test("collector supports reverse permission relationship and inactive view", async () => {
  const { inventory } = await collect(target, credential, completeCollectionTransport({
    settings: [{ adx_sitesettingid: "v", adx_name: "Webapi/account/usefieldsfromview", adx_value: "true" }],
    relationships: [{ Entity1LogicalName: "adx_webrole", Entity2LogicalName: "adx_entitypermission",
      Entity1NavigationPropertyName: "permissions", Entity2NavigationPropertyName: "assignedRoles" }],
    permissions: [{ adx_entitypermissionid: "p", adx_name: "Permission", adx_entityname: "account",
      assignedRoles: [{ adx_webroleid: "a" }, { adx_webroleid: "b" }] }],
    views: [{ savedqueryid: "v", name: "Power Pages Web API Columns", statecode: 1,
      layoutxml: '<grid><row><cell name="name"/></row></grid>' }],
  }));
  assert.equal(inventory.tables[0]?.view?.active, false);
  assert.deepEqual(inventory.permissions[0]?.roleIds, ["a", "b"]);
});

test("collector records missing or duplicate views and rejects malformed view XML", async () => {
  const settings = [{ adx_sitesettingid: "v", adx_name: "Webapi/account/usefieldsfromview", adx_value: "true" }];
  for (const views of [[], [{}, {}]]) {
    const { inventory } = await collect(target, credential, completeCollectionTransport({ settings, views }));
    assert.ok(inventory.errors.some(error => error.includes(`found ${views.length}`)));
    assert.equal(inventory.tables[0]?.view, undefined);
  }
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    settings, views: [{ savedqueryid: "v", name: "Broken", statecode: 0, layoutxml: "<grid>" }],
  })), /Invalid layout XML/);
});

test("collector fails closed on missing security metadata, relationships and malformed records", async () => {
  for (const missing of ["adx_sitesetting", "adx_webrole", "adx_entitypermission"]) {
    await assert.rejects(collect(target, credential, completeCollectionTransport({
      override: url => decodeURIComponent(url.pathname).includes(`LogicalName='${missing}'`) ?
        new Response(null, { status: 404 }) : undefined,
    })), missing === "adx_sitesetting" ? /Site-setting metadata/ : /Web-role or table-permission metadata/);
  }
  await assert.rejects(collect(target, credential, completeCollectionTransport({ relationships: [] })), /relationship cannot be resolved/);
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    settings: [{ adx_sitesettingid: "bad", adx_name: "Webapi/account/fields", adx_value: 17 }],
  })), /Site-setting value is not text/);
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    roles: [{ adx_webroleid: "r", adx_name: 42 }],
  })), /Dataverse field 'adx_name' failed validation/);
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    permissions: [{ adx_entitypermissionid: "p", adx_name: "P", adx_entityname: "account" }],
  })), /expected array/);
});

test("collector identifies missing required fields without including record contents", async () => {
  for (const [field, options] of [
    ["adx_sitesettingid", { settings: [{ adx_name: "Webapi/account/fields", adx_value: "*" }] }],
    ["LogicalName", { settings: [{ adx_sitesettingid: "s", adx_name: "Webapi/account/fields", adx_value: "*" }],
      override: (url: URL) => url.pathname.endsWith("/Attributes") ? Response.json({ value: [{}] }) : undefined }],
    ["adx_webroleid", { roles: [{ adx_name: "Readers", privateNote: "private-record-content" }] }],
    ["adx_entityname", { permissions: [{ adx_entitypermissionid: "p", adx_name: "P", roles: [] }] }],
  ] satisfies [string, MockOptions][]) {
    await assert.rejects(collect(target, credential, completeCollectionTransport(options)), error => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(`Dataverse field '${field}' failed validation`));
      assert.doesNotMatch(error.message, /private-record-content/);
      return true;
    });
  }
});

test("collector retains unnamed role and permission records as explicit incomplete evidence", async () => {
  for (const prefix of ["adx", "mspp"] as const) {
    for (const name of [undefined, null, "", "   "]) {
      const { inventory } = await collect({
        ...target, dataModel: prefix === "adx" ? "standard" : "enhanced",
      }, credential, completeCollectionTransport({
        prefix,
        roles: [{ [`${prefix}_webroleid`]: "role-1", [`${prefix}_name`]: name }],
        permissions: [{
          [`${prefix}_entitypermissionid`]: "permission-1", [`${prefix}_name`]: name,
          [`${prefix}_entityname`]: "account", roles: [{ [`${prefix}_webroleid`]: "role-1" }],
        }],
      }));
      assert.equal(inventory.roles[0]?.id, "role-1");
      assert.equal(inventory.roles[0]?.name, `[Unnamed ${prefix}_webrole(role-1)]`);
      assert.equal(inventory.permissions[0]?.name, `[Unnamed ${prefix}_entitypermission(permission-1)]`);
      assert.equal(inventory.permissions[0]?.table, "account");
      assert.deepEqual(inventory.permissions[0]?.roleIds, ["role-1"]);
      assert.deepEqual(inventory.errors, [
        `Missing display name '${prefix}_name' for ${prefix}_webrole(role-1); access metadata is incomplete.`,
        `Missing display name '${prefix}_name' for ${prefix}_entitypermission(permission-1); access metadata is incomplete.`,
      ]);
      const plan = makePlan(target, inventory, {
        sourceRoot: "SYNTHETIC", sourceHash: "a".repeat(64), files: [], calls: [], errors: [],
      }, []);
      assert.ok(plan.exceptions.some(exception =>
        exception.code === "INVENTORY_INCOMPLETE" && exception.message.includes(`${prefix}_webrole(role-1)`)));
    }
  }
});

test("collector does not silently classify attributes with missing or malformed types as non-lookups", async () => {
  for (const attributeType of [undefined, null, "", 42]) {
    await assert.rejects(collect(target, credential, completeCollectionTransport({
      settings: [{ adx_sitesettingid: "s", adx_name: "Webapi/account/fields", adx_value: "*" }],
      override: url => url.pathname.endsWith("/Attributes") ? Response.json({ value: [
        { LogicalName: "ownerid", AttributeType: attributeType },
      ] }) : undefined,
    })), /Dataverse field 'AttributeType' failed validation/);
  }
});

test("collector reads the complete related-role collection without duplicating expanded rows", async () => {
  for (const prefix of ["adx", "mspp"] as const) {
    const membershipPath = `/api/data/v9.2/${prefix}_entitypermissions(permission-1)/roles`;
    const requests: string[] = [];
    const { inventory } = await collect({
      ...target, dataModel: prefix === "adx" ? "standard" : "enhanced",
    }, credential, completeCollectionTransport({
      prefix,
      permissions: [{
        [`${prefix}_entitypermissionid`]: "permission-1", [`${prefix}_name`]: "Read account",
        [`${prefix}_entityname`]: "account", roles: [{ [`${prefix}_webroleid`]: "role-1" }],
        "roles@odata.nextLink": `${orgUrl}${membershipPath}?$select=${prefix}_webroleid`,
      }],
      override: url => {
        if (url.pathname !== membershipPath) return undefined;
        requests.push(url.href);
        return Response.json(url.searchParams.has("$skiptoken") ?
          { value: [{ [`${prefix}_webroleid`]: "role-2" }] } :
          { value: [{ [`${prefix}_webroleid`]: "role-1" }],
            "@odata.nextLink": `${orgUrl}${membershipPath}?$select=${prefix}_webroleid&$skiptoken=two` });
      },
    }));
    assert.deepEqual(inventory.permissions[0]?.roleIds, ["role-1", "role-2"]);
    assert.equal(requests.length, 2);
  }
});

test("collector does not accept partial or malformed related-role collections", async () => {
  const membershipPath = "/api/data/v9.2/adx_entitypermissions(permission-1)/roles";
  const permission = {
    adx_entitypermissionid: "permission-1", adx_name: "Read account", adx_entityname: "account",
    roles: [{ adx_webroleid: "role-1" }],
  };
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    permissions: [{ ...permission, "roles@odata.nextLink": `${orgUrl}${membershipPath}` }],
    override: url => url.pathname === membershipPath ?
      (url.searchParams.has("$skiptoken") ? new Response(null, { status: 403 }) :
        Response.json({ value: [], "@odata.nextLink": `${orgUrl}${membershipPath}?$skiptoken=denied` })) : undefined,
  })), /403/);
  for (const nextLink of [null, 42, "", "https://other.example.invalid/api/data/v9.2/roles"]) {
    await assert.rejects(collect(target, credential, completeCollectionTransport({
      permissions: [{ ...permission, "roles@odata.nextLink": nextLink }],
    })), /roles@odata.nextLink|origin/);
  }
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    permissions: [{ ...permission, "roles@odata.nextLink": `${orgUrl}${membershipPath}` }],
    override: url => url.pathname === membershipPath ? Response.json({ value: [{}] }) : undefined,
  })), /Dataverse field 'adx_webroleid' failed validation/);
});

test("collector identifies a missing expanded-role field instead of an anonymous array error", async () => {
  await assert.rejects(collect(target, credential, completeCollectionTransport({
    permissions: [{ adx_entitypermissionid: "permission-1", adx_name: "Read account", adx_entityname: "account" }],
  })), /Dataverse field 'roles' failed validation/);
});

test("discovery handles missing model metadata and untrusted domains", async () => {
  const result = await discoverSites(connection, credential, transport(url => {
    const path = decodeURIComponent(url.pathname);
    if (path.includes("mspp_website")) return new Response(null, { status: 404 });
    if (path.includes("EntityDefinitions")) return Response.json(definition("adx_website"));
    return Response.json({ value: [
      { adx_websiteid: "one", adx_name: "One", adx_primarydomainname: "https://not-a-domain.example" },
      { adx_websiteid: "two", adx_name: "Two", adx_primarydomainname: null },
    ] });
  }));
  assert.deepEqual(result.sites, [
    { id: "one", name: "One", dataModel: "standard" },
    { id: "two", name: "Two", dataModel: "standard" },
  ]);
});

test("credential selection honors explicit tenant rules without acquiring tokens", () => {
  assert.equal(credentialFor({ credential: "azure-cli" }).constructor.name, "AzureCliCredential");
  assert.equal(credentialFor({ credential: "azure-cli", tenantId: "tenant" }).constructor.name, "AzureCliCredential");
  assert.equal(credentialFor({ credential: "default" }).constructor.name, "DefaultAzureCredential");
  assert.throws(() => credentialFor({
    credential: "default", tenantId: `${process.env.AZURE_TENANT_ID ?? ""}-different`,
  }), /AZURE_TENANT_ID/);
});
