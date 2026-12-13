import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory } from "../fixtures/factory.ts";
import { scanText } from "../scanner/index.ts";
import { chooseDataModel, parseViewColumns } from "../inventory/index.ts";
import { ReadOnlyDataverseClient } from "../inventory/client.ts";
import { createHash } from "node:crypto";

const tables = inventory().tables;
test("unsupported transports, malformed scripts, and external dependencies remain visible", () => {
  for (const [file, source, reason] of [
    ["site.js", "new XMLHttpRequest();", "XMLHttpRequest"],
    ["site.js", 'axios.get("/_api/fixture_orders");', "Unsupported HTTP transport"],
    ["site.js", "$pages.webAPI[operation](value);", "Unsupported dynamic SDK"],
    ["site.js", "const broken = ;", "Script syntax"],
    ["site.html", '<script src="asset.js"></script><script>const x = 1;</script>', "External script dependency"],
  ] as const) {
    const calls = scanText(file, source, tables);
    assert.ok(calls.some(call => call.status === "UNRESOLVED" && call.reasons.some(item => item.includes(reason))), source);
    if (reason === "External script dependency") assert.equal(calls.filter(call => call.reasons.some(item => item.includes(reason))).length, 1);
  }
});
test("scanner extracts select/filter/orderby, nested expand, and response properties", () => {
  const source = `webapi.safeAjax({
    type: "GET",
    url: "/_api/fixture_orders?$select=fixture_name&$filter=fixture_status eq 1&$orderby=fixture_name desc&$expand=fixture_owner($select=fixture_label;$filter=fixture_label ne null)",
    success: function(data) { data.value.forEach(row => console.log(row.fixture_name, row.fixture_owner.fixture_label)); }
  });`;
  const calls = scanText("fixture.js", source, tables);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.status, "RESOLVED");
  assert.deepEqual(new Set(calls[0]!.columns.fixture_order), new Set(["fixture_name", "fixture_status", "fixture_ownerid"]));
  assert.deepEqual(calls[0]!.columns.fixture_person, ["fixture_label"]);
  assert.ok(calls[0]!.uses.some(u => u.kind === "response"));
});
test("scanner extracts payload keys from JSON.stringify without treating values as columns", () => {
  const calls = scanText("fixture.js", `fetch("/_api/fixture_orders", {
    method: "POST", body: JSON.stringify({ fixture_name: "synthetic", fixture_status: state })
  });`, tables);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "POST");
  assert.deepEqual(calls[0]!.columns.fixture_order, ["fixture_name", "fixture_status"]);
});
test("scanner blocks dynamic URLs, computed response access, and unparsed Liquid", () => {
  for (const source of [
    'fetch("/_api/" + runtimeName);',
    'fetch(dynamicUrl);',
    'webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name",success: data => consume(data[key])});',
    'fetch("/_api/fixture_orders?$filter=fixture_status eq {{ state }}");',
  ]) {
    const calls = scanText("fixture.html", source, tables);
    assert.ok(calls.length > 0, source);
    assert.ok(calls.some(c => c.status === "UNRESOLVED"), source);
  }
});
test("scanner does not silently drop unsupported OData or raw API markers", () => {
  for (const source of [
    'fetch("/_api/fixture_orders?$apply=aggregate(fixture_status with sum as total)");',
    '<a href="/_api/fixture_orders">unsupported HTML caller</a>',
    'fetch("/_api/fixture_orders?$expand=fixture_owner($expand=unknown($select=fixture_label))");',
  ]) {
    const calls = scanText("fixture.html", source, tables);
    assert.ok(calls.some(c => c.status === "UNRESOLVED"), source);
  }
});
test("scanner discovers SDK calls with no literal /_api/ marker", () => {
  const calls = scanText("fixture.js", '$pages.webAPI.retrieveMultipleRecords("fixture_order", "?$select=fixture_name");', tables);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.entitySet, "fixture_orders");
});
test("scanner distinguishes ambiguous dynamic callers from explicit API route and SDK provenance", () => {
  const calls = scanText("fixture.js", `fetch(dynamicUrl);
    fetch("/_api/" + runtimeName);
    $pages.webAPI.retrieveMultipleRecords("fixture_order", "?$select=fixture_name");
    const apiUrl = "/_api/fixture_orders?$select=fixture_name";
    fetch(apiUrl);
    $.ajax({url:dynamicUrl});
    jQuery.ajax({url:"/_api/" + runtimeName});
    webapi.safeAjax({url:dynamicUrl});`, tables);
  assert.deepEqual(calls.map(call => call.apiEvidence),
    ["ambiguous", "explicit", "explicit", "explicit", "ambiguous", "explicit", "explicit"]);
  assert.deepEqual(calls.map(call => call.status),
    ["UNRESOLVED", "UNRESOLVED", "RESOLVED", "RESOLVED", "UNRESOLVED", "UNRESOLVED", "UNRESOLVED"]);
  const raw = scanText("fixture.html", '<a href="/_api/fixture_orders">unsupported</a>', tables);
  assert.equal(raw[0]!.apiEvidence, "explicit");
  assert.equal(raw[0]!.status, "UNRESOLVED");
});
test("scanner tracks lookup OData properties and nested payload bindings", () => {
  const calls = scanText("fixture.js", `webapi.safeAjax({type:"PATCH",
    url:"/_api/fixture_orders(00000000-0000-0000-0000-000000000001)",
    data: JSON.stringify({"fixture_owner@odata.bind":"/fixture_people(00000000-0000-0000-0000-000000000002)"})
  });`, tables);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.columns.fixture_order!.includes("fixture_ownerid"));
});
test("enhanced model is detected per website record, not by table installation", async () => {
  assert.equal(await chooseDataModel(undefined, async name => name === "mspp_website"), "enhanced");
  await assert.rejects(chooseDataModel(undefined, async () => true), /ambiguous/i);
  await assert.rejects(chooseDataModel("standard", async () => false), /website/i);
});
test("view includes only displayed primary columns, not related/filter/order columns", () => {
  assert.deepEqual(parseViewColumns('<grid><row><cell name="fixture_name"/><cell name="alias.fixture_label"/></row></grid>'), ["fixture_name"]);
  assert.throws(() => parseViewColumns('<!DOCTYPE grid SYSTEM "https://example.invalid/x"><grid/>'), /DOCTYPE/i);
  assert.throws(() => parseViewColumns("<grid>"), /XML/i);
});
test("view extraction ignores related metadata and retains only primary displayed columns", () => {
  const xml = `<grid entityname="fixture_order"><row>
    <cell name="fixture_name" entityname="fixture_order"/>
    <cell name="fixture_status" related="false"/>
    <cell name="fixture_private" entityname="fixture_person"/>
    <cell name="fixture_ownerid" isrelated="true"/>
    <cell name="fixture_orderid" alias="related"/>
    <cell name="fixture_label" relationship="other"/>
    <cell name="fixture_other" link-entity="contact"/>
    <cell name="fixture_nested" linkentity="contact"/>
    <filter><cell name="fixture_filter"/></filter>
  </row></grid>`;
  assert.deepEqual(parseViewColumns(xml), ["fixture_name", "fixture_status"]);
});
test("explicit model selection rejects a missing requested model and accepts a matching site", async () => {
  assert.equal(await chooseDataModel("enhanced", async name => name === "mspp_website"), "enhanced");
  assert.equal(await chooseDataModel(undefined, async name => name === "adx_website"), "standard");
  await assert.rejects(chooseDataModel(undefined, async () => false), /neither website record/);
});
test("Dataverse reader follows pagination using GET without leaking tokens off-origin", async () => {
  const requests: { url: string; method: string | undefined }[] = [];
  const fake: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, method: init?.method });
    return Response.json(url.includes("skiptoken") ? { value: [{ id: "2" }] } :
      { value: [{ id: "1" }], "@odata.nextLink": "https://org.example.invalid/api/data/v9.2/rows?$skiptoken=two" });
  };
  const reader = new ReadOnlyDataverseClient("https://org.example.invalid", { getToken: async () => ({ token: "synthetic-token" }) }, fake);
  assert.deepEqual(await reader.list("rows"), [{ id: "1" }, { id: "2" }]);
  assert.ok(requests.every(r => r.method === "GET"));
  await assert.rejects(reader.list("https://other.example.invalid/api/data/v9.2/rows"), /origin/i);
});
test("Dataverse reader surfaces 403 and never treats it as an absent website", async () => {
  const reader = new ReadOnlyDataverseClient("https://org.example.invalid",
    { getToken: async () => ({ token: "synthetic-token" }) },
    async () => new Response('{"error":{"code":"synthetic-denied"}}', { status: 403 }));
  await assert.rejects(reader.get("rows(1)"), /403/);
});
test("HTML scripts retain source locations and hashes, resolve constants and JSON chains, and ignore comments", () => {
  const source = `<!-- /_api/fixture_orders -->
<script>
  const base = "/_api/";
  const url = \`\${base}fixture_orders?$select=fixture_name&$filter=contains(fixture_name,'fixture_private,()')\`;
  fetch(url).then(response => response.json()).then(data => data.value.forEach(row => render(row.fixture_name)));
  jQuery.ajax({url:"/_api/fixture_orders",type:"POST",data:{fixture_name:"fixture_private"}});
  // fetch("/_api/fixture_orders");
</script>
<a href="/_api/fixture_orders">unsupported</a>`;
  const calls = scanText("fixture.html", source, tables);
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.line, 5);
  assert.equal(calls[0]!.status, "RESOLVED");
  assert.deepEqual(calls[0]!.columns.fixture_order, ["fixture_name"]);
  assert.equal(calls[0]!.sourceHash, createHash("sha256").update(source).digest("hex"));
  assert.equal(calls[1]!.status, "RESOLVED");
  assert.deepEqual(calls[1]!.columns.fixture_order, ["fixture_name"]);
  assert.equal(calls[2]!.status, "UNRESOLVED");
  assert.deepEqual(calls.map(call => call.id), scanText("fixture.html", source, tables).map(call => call.id));
});
test("SDK writes and response lookup aliases map metadata, while empty reads and unsafe shapes block", () => {
  const calls = scanText("fixture.ts", `$pages.webAPI.createRecord("fixture_order", {fixture_name: runtimeValue});
    $pages.webAPI.updateRecord("fixture_order", "00000000-0000-0000-0000-000000000001",
      {"fixture_owner@odata.bind":"/fixture_people(00000000-0000-0000-0000-000000000002)"});
    $pages.webAPI.deleteRecord("fixture_order", "00000000-0000-0000-0000-000000000001");
    webapi.safeAjax({url:"/_api/fixture_orders?$select=_fixture_ownerid_value",
      success(data) { const rows=data.value; rows.forEach(row => render(row._fixture_ownerid_value)); }});`, tables);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.status === "RESOLVED"));
  assert.deepEqual(calls[0]!.columns.fixture_order, ["fixture_name"]);
  assert.ok(calls[1]!.columns.fixture_order!.includes("fixture_ownerid"));
  assert.deepEqual(calls[3]!.columns.fixture_order, ["fixture_ownerid"]);
  for (const source of [
    'fetch("/_api/fixture_orders");',
    'fetch("/_api/fixture_orders", {method:"POST",body:JSON.stringify({...runtimePayload})});',
    'const options={url:"/_api/fixture_orders?$select=fixture_name"}; options.url=runtimeUrl; $.ajax(options);',
    'const payload={fixture_name:"known"}; enrich(payload); fetch("/_api/fixture_orders",{method:"POST",body:JSON.stringify(payload)});',
    'const config={[runtimeKey]:"unknown",url:"/_api/fixture_orders?$select=fixture_name"}; fetch(config.url);',
    '$.ajax({url:"/_api/fixture_orders?$select=fixture_name",beforeSend:changeRequest});',
    'fetch("/_api/fixture_orders?$select=fixture_name").then(response => otherData()).then(data => render(data.fixture_name));',
  ]) assert.ok(scanText("fixture.js", source, tables).some(call => call.status === "UNRESOLVED"), source);
});
test("view layout deduplicates displayed cells and excludes explicitly related and non-display cells", async () => {
  assert.deepEqual(parseViewColumns(`<grid><row>
    <cell name="fixture_name"/><cell name="fixture_name"/>
    <cell name="fixture_label" entityname="alias"/><cell name="fixture_status" related="true"/>
    </row><filter><cell name="fixture_private"/></filter><order><cell name="fixture_status"/></order></grid>`),
  ["fixture_name"]);
  await assert.rejects(chooseDataModel(undefined, async () => false), /unavailable/i);
});
test("Dataverse reader rejects unsafe pagination, empty credentials and malformed records, and only 404 is absent", async () => {
  const credential = { getToken: async () => ({ token: "synthetic-token" }) };
  let requests = 0;
  const unsafe = new ReadOnlyDataverseClient("https://org.example.invalid/ignored", credential, async () => {
    requests++;
    return Response.json({value: [], "@odata.nextLink":"https://other.example.invalid/api/data/v9.2/rows"});
  });
  await assert.rejects(unsafe.list("rows"), /origin/i);
  assert.equal(requests, 1);
  await assert.rejects(unsafe.list("https://org.example.invalid/not-dataverse"), /api\/data\/v9\.2/i);
  assert.equal(requests, 1);
  const cycle = new ReadOnlyDataverseClient("https://org.example.invalid", credential,
    async () => Response.json({value: [], "@odata.nextLink":"https://org.example.invalid/api/data/v9.2/rows"}));
  await assert.rejects(cycle.list("rows"), /repeated/i);
  const empty = new ReadOnlyDataverseClient("https://org.example.invalid", {getToken: async () => null},
    async () => { throw new Error("must not fetch"); });
  await assert.rejects(empty.get("rows(1)"), /empty token/i);
  const malformed = new ReadOnlyDataverseClient("https://org.example.invalid", credential, async () => Response.json({value:[null]}));
  await assert.rejects(malformed.list("rows"), /record array.*200/i);
  const invalidGet = new ReadOnlyDataverseClient("https://org.example.invalid", credential, async () => Response.json(null));
  await assert.rejects(invalidGet.get("rows(1)"), /non-record.*200/i);
  const missing = new ReadOnlyDataverseClient("https://org.example.invalid", credential, async () => new Response(null, {status:404}));
  assert.equal(await missing.get("rows(1)"), undefined);
});
