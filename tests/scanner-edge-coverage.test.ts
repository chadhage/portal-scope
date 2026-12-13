import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory } from "../fixtures/factory.ts";
import { scanText } from "../scanner/index.ts";

const tables = inventory().tables;

test("OData literal keys, operators and query limits resolve scoped columns", () => {
  const source = `fetch("/_api/fixture_orders(fixture_name='A')?$select=fixture_name&$filter=fixture_status in (1,2) and not (fixture_name eq 'O''Brien')&$orderby=fixture_name asc&$top=5&$skip=1&$count=true&$skiptoken=next");`;
  const [call] = scanText("queries.js", source, tables);
  assert.equal(call?.status, "RESOLVED", JSON.stringify(call?.reasons));
  assert.deepEqual(new Set(call?.columns.fixture_order), new Set(["fixture_name", "fixture_status"]));
  assert.ok(call?.uses.some(use => use.kind === "filter"));
});

test("invalid query options and record keys remain unresolved", () => {
  const sources = [
    "/_api/fixture_orders(bad-key)?$select=fixture_name",
    "/_api/fixture_orders?$select=fixture_name&$top=-1&$skip=abc&$count=maybe&$skiptoken=",
    "/_api/fixture_orders?$select=fixture_name&$select=fixture_status",
    "/_api/fixture_orders?$select=fixture_name&$filter=unknownfunc(fixture_name)",
    "/_api/fixture_orders?$select=fixture_name&$expand=fixture_owner(badoption)",
    "/_api/fixture_orders?$select=fixture_name&$orderby=fixture_name,,fixture_status",
  ];
  for (const url of sources) {
    const [call] = scanText("queries.js", `fetch(${JSON.stringify(url)});`, tables);
    assert.equal(call?.status, "UNRESOLVED", url);
    assert.ok(call.reasons.length > 0, url);
  }
});

test("ajax GET data is incorporated while unsafe options and mutations are flagged", () => {
  const source = `$.ajax({url:"/_api/fixture_orders",data:{$select:"fixture_name",$top:2}});
    $.ajax({url:"/_api/fixture_orders?$select=fixture_name",data:"$filter=fixture_status%20eq%201"});
    $.ajax({url:"/_api/fixture_orders?$select=fixture_name",data:{$top:runtime},dataType:"text"});
    fetch("/_api/fixture_orders?$select=fixture_name",{method:"GET",body:"x"});
    fetch("/_api/fixture_orders",{method:"PATCH",body:JSON.stringify({fixture_name:"x"})});`;
  const calls = scanText("options.js", source, tables);
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.map(call => call.status), ["RESOLVED", "RESOLVED", "UNRESOLVED", "UNRESOLVED", "UNRESOLVED"]);
  assert.ok(calls[1]!.columns.fixture_order?.includes("fixture_status"));
  assert.match(calls[2]!.reasons.join(" "), /dataType|statically/);
  assert.match(calls[3]!.reasons.join(" "), /GET fetch body/);
  assert.match(calls[4]!.reasons.join(" "), /record key/);
});

test("response destructuring and collection indexing preserve projected properties", () => {
  const source = `webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name",
    success({value}) { const [first] = value; render(first.fixture_name); }});
    webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name",
    success(data) { render(data.value[0].fixture_name); }});
    webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name",
    success({value = []}) { render(value); }});`;
  const calls = scanText("responses.js", source, tables);
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.status, "RESOLVED", JSON.stringify(calls[0]!.reasons));
  assert.equal(calls[1]!.status, "RESOLVED", JSON.stringify(calls[1]!.reasons));
  assert.ok(calls[0]!.uses.some(use => use.kind === "response" && use.column === "fixture_name"));
  assert.match(calls[2]!.reasons.join(" "), /rest\/default destructuring/);
});

test("static JSON payloads map nested records and reject invalid relationship bindings", () => {
  const body = JSON.stringify({ fixture_name: "test", fixture_owner: { fixture_label: "owner" },
    "fixture_owner@odata.bind": "/fixture_people(00000000-0000-0000-0000-000000000001)" });
  const invalidBind = JSON.stringify({ "fixture_owner@odata.bind": "/wrong_set(1)" });
  const source = `fetch("/_api/fixture_orders", {method:"POST",body:${JSON.stringify(body)}});
    fetch("/_api/fixture_orders", {method:"POST",body:${JSON.stringify(invalidBind)}});
    fetch("/_api/fixture_orders", {method:"POST",body:"not json"});
    fetch("/_api/fixture_orders", {method:"POST",body:"[]"});
    fetch("/_api/fixture_orders", {method:"POST",body:JSON.stringify({fixture_name:"x"}, replacer)});`;
  const calls = scanText("writes.js", source, tables);
  assert.equal(calls.length, 5);
  assert.equal(calls[0]!.status, "RESOLVED", JSON.stringify(calls[0]!.reasons));
  assert.deepEqual(new Set(calls[0]!.columns.fixture_order), new Set(["fixture_name", "fixture_ownerid"]));
  assert.deepEqual(calls[0]!.columns.fixture_person, ["fixture_label"]);
  assert.match(calls[1]!.reasons.join(" "), /target does not match/);
  assert.match(calls[2]!.reasons.join(" "), /valid static JSON/);
  assert.match(calls[3]!.reasons.join(" "), /statically known record/);
  assert.match(calls[4]!.reasons.join(" "), /replacers/);
});

test("mutable and opaque response shapes are not treated as complete", () => {
  const source = `const options={url:"/_api/fixture_orders?$select=fixture_name"};
    const alias=options; Object.assign(alias,{url:runtime}); $.ajax(options);
    webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name",success:runtimeCallback});
    webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name",success(data){return data.value.unknown();}});
    fetch("/_api/fixture_orders?$select=fixture_name").then(r=>r.json()).then(data=>data.value.map(row=>row.fixture_name.foo));
    function load(){return fetch("/_api/fixture_orders?$select=fixture_name");}`;
  const calls = scanText("unsafe-responses.js", source, tables);
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => call.status === "UNRESOLVED"));
  assert.match(calls[1]!.reasons.join(" "), /callback is not statically resolvable/i);
  assert.match(calls[2]!.reasons.join(" "), /response/i);
  assert.match(calls[3]!.reasons.join(" "), /scalar/i);
  assert.match(calls[4]!.reasons.join(" "), /returned outside/i);
});

test("malformed routes, expressions and incomplete expansions retain actionable reasons", () => {
  const cases: [string, RegExp][] = [
    ["ftp://host/_api/fixture_orders?$select=fixture_name", /scheme/],
    ["/_api/%zz?$select=fixture_name", /Invalid or unresolved request URL/],
    ["/_api/fixture_orders()?$select=fixture_name", /resource path/],
    ["/_api/missing?$select=fixture_name", /Missing table metadata/],
    ["/_api/fixture_orders?$select=fixture_owner", /explicit target columns/],
    ["/_api/fixture_orders?$select=fixture_name&$expand=fixture_owner", /no inferable target columns/],
    ["/_api/fixture_orders?$select=fixture_name&$filter=contains(fixture_name)", /malformed \$filter/],
    ["/_api/fixture_orders?$select=fixture_name&$filter=fixture_status in ()", /malformed \$filter/],
    ["/_api/fixture_orders?$select=fixture_name&$filter=fixture_owner/1 eq 1", /malformed \$filter/],
    ["/_api/fixture_orders?$select=fixture_name&$expand=fixture_owner()", /empty \$expand options/],
    ["/_api/fixture_orders?$select=fixture_name&$expand=fixture_owner($select=fixture_label;)", /empty \$expand options/],
  ];
  const calls = scanText("bad-routes.js", cases.map(([url]) => `fetch(${JSON.stringify(url)});`).join("\n"), tables);
  assert.equal(calls.length, cases.length);
  for (const [index, [url, reason]] of cases.entries()) {
    assert.equal(calls[index]!.status, "UNRESOLVED", url);
    assert.match(calls[index]!.reasons.join(" "), reason, url);
  }
  const [ambiguous] = scanText("ambiguous.js", 'fetch("/_api/fixture_orders?$select=fixture_name");', [...tables, tables[0]!]);
  assert.match(ambiguous!.reasons.join(" "), /Ambiguous table metadata/);
});

test("unsupported SDK and ajax options never silently resolve", () => {
  const source = `$pages.webAPI.retrieveRecord(runtimeTable, runtimeId, dynamicQuery);
    $pages.webAPI.retrieveRecord("fixture_order", runtimeId, "?$select=fixture_name");
    $pages.webAPI.retrieveMultipleRecords("fixture_order", dynamicQuery);
    $pages.webAPI.retrieveMultipleRecords("fixture_order", "$select=fixture_name");
    $pages.webAPI.someUnknownOperation("fixture_order");
    $.ajax("/_api/fixture_orders?$select=fixture_name",{method:"POST",type:"GET"});
    $.ajax("/_api/fixture_orders?$select=fixture_name",{dataFilter:filter});
    fetch("/_api/fixture_orders?$select=fixture_name",{method:dynamicMethod});`;
  const calls = scanText("sdk-options.js", source, tables);
  assert.equal(calls.length, 8);
  assert.ok(calls.every(call => call.status === "UNRESOLVED"));
  for (const [index, expected] of [
    [0, /dynamic or missing metadata/], [1, /record ID is dynamic/], [2, /query options are not statically/],
    [3, /must be an OData query/], [4, /Unsupported \$pages.webAPI operation/],
    [5, /Conflicting method and type/], [6, /modifier: dataFilter/], [7, /dynamic request method/],
  ] as const) assert.match(calls[index]!.reasons.join(" "), expected);
});

test("SDK write aliases and statically composed payloads map their actual keys", () => {
  const source = `const base = {fixture_name:"x"};
    const body = {...base, ["fixture_status"]: 1};
    $pages.webAPI.create("fixture_order", body);
    $pages.webAPI.update("fixture_order", "00000000-0000-0000-0000-000000000001", body);
    $pages.webAPI.delete("fixture_order", "00000000-0000-0000-0000-000000000001");`;
  const calls = scanText("sdk-writes.js", source, tables);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(call => call.method), ["POST", "PATCH", "DELETE"]);
  assert.ok(calls.every(call => call.status === "RESOLVED"), JSON.stringify(calls));
  assert.deepEqual(calls[0]!.columns.fixture_order, ["fixture_name", "fixture_status"]);
  assert.deepEqual(calls[1]!.columns.fixture_order, ["fixture_orderid", "fixture_name", "fixture_status"]);
  assert.deepEqual(calls[2]!.columns.fixture_order, ["fixture_orderid"]);
});

test("unclosed and non-executable HTML scripts are explicit source gaps", () => {
  const html = `<script type="application/json">{"url":"/_api/fixture_orders"}</script>
    <!-- <script src="ignored.js"></script> -->
    <script>fetch("/_api/fixture_orders?$select=fixture_name")`;
  const calls = scanText("page.html", html, tables);
  assert.equal(calls.length, 3);
  assert.match(calls[0]!.reasons.join(" "), /Raw \/_api\/ marker/);
  assert.ok(calls.slice(1).every(call => call.reasons.some(reason => reason.includes("Unclosed HTML script block"))));
  assert.ok(calls.every(call => call.status === "UNRESOLVED"));
  assert.ok(calls.every(call => !call.reasons.some(reason => reason.includes("External script"))));
});
