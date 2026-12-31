import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory } from "../fixtures/factory.ts";
import { scanText } from "../scanner/index.ts";

const tables = inventory().tables;
const route = "/_api/fixture_orders?$select=fixture_name";

test("large or deeply nested inputs fail closed instead of blocking or overflowing", () => {
  for (const [source, reason] of [
    ["var a=1;".repeat(40_000), /256 KiB/],
    ["(".repeat(20_000) + ")".repeat(20_000), /nesting/],
  ] as const) {
    const calls = scanText("large.js", source, tables);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.status, "UNRESOLVED");
    assert.match(calls[0]!.reasons[0]!, reason);
  }
});

for (const [label, source] of [
  ["fetch", `fetch("${route}");`],
  ["window.fetch", `window.fetch("${route}");`],
  ["globalThis.fetch", `globalThis.fetch("${route}");`],
  ["jquery.ajax", `$.ajax({url:"${route}"});`],
  ["jQuery.ajax", `jQuery.ajax({url:"${route}",type:"GET"});`],
  ["safeAjax wrapper", `webapi.safeAjax({url:"${route}",type:"GET"});`],
  ["window safeAjax wrapper", `window.webapi.safeAjax({url:"${route}"});`],
  ["SDK retrieve multiple", '$pages.webAPI.retrieveMultipleRecords("fixture_order", "?$select=fixture_name");'],
  ["SDK retrieve record", '$pages.webAPI.retrieveRecord("fixture_order", "00000000-0000-0000-0000-000000000001", "?$select=fixture_name");'],
  ["constant URL", `const url = "${route}"; fetch(url);`],
  ["TypeScript assertions", `const url = "${route}" as const; fetch(url);`],
] as const) test(`G04 supported transport: ${label}`, () => {
  const calls = scanText("transport.ts", source, tables);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.status, "RESOLVED", JSON.stringify(calls[0]!.reasons));
  assert.equal(calls[0]!.method, "GET");
  assert.equal(calls[0]!.entitySet, "fixture_orders");
  assert.deepEqual(calls[0]!.columns.fixture_order,
    label === "SDK retrieve record" ? ["fixture_orderid", "fixture_name"] : ["fixture_name"]);
});

test("G04 arbitrary wrappers do not inherit known-wrapper support", () => {
  const calls = scanText("wrapper.js", `customRequest("${route}");`, tables);
  assert.ok(calls.some(call => call.status === "UNRESOLVED"));
});

for (const [label, source, method, columns, kind] of [
  ["fetch JSON payload", 'fetch("/_api/fixture_orders", {method:"POST",body:JSON.stringify({fixture_name:state,fixture_status:1})});',
    "POST", ["fixture_name", "fixture_status"], "payload"],
  ["ajax object payload", '$.ajax({url:"/_api/fixture_orders",type:"POST",data:{fixture_name:"fixture_private"}});',
    "POST", ["fixture_name"], "payload"],
  ["SDK create", '$pages.webAPI.createRecord("fixture_order", {fixture_name:state});',
    "POST", ["fixture_name"], "payload"],
  ["lookup bind", 'webapi.safeAjax({url:"/_api/fixture_orders(00000000-0000-0000-0000-000000000001)",type:"PATCH",data:JSON.stringify({"fixture_owner@odata.bind":"/fixture_people(00000000-0000-0000-0000-000000000002)"})});',
    "PATCH", ["fixture_orderid", "fixture_ownerid"], "payload"],
  ["lookup response alias", 'webapi.safeAjax({url:"/_api/fixture_orders?$select=_fixture_ownerid_value",success(data){data.value.forEach(row=>render(row._fixture_ownerid_value));}});',
    "GET", ["fixture_ownerid"], "response"],
  ["fetch JSON chain response", `fetch("${route}").then(r=>r.json()).then(data=>data.value.map(row=>row.fixture_name));`,
    "GET", ["fixture_name"], "response"],
] as const) test(`G05 payload/response: ${label}`, () => {
  const calls = scanText("payload.js", source, tables);
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.status, "RESOLVED", JSON.stringify(call.reasons));
  assert.equal(call.method, method);
  assert.deepEqual(call.columns.fixture_order, columns);
  assert.ok(call.uses.some(use => use.kind === kind));
  assert.ok(!call.columns.fixture_order?.includes("fixture_private"));
});

test("G05 relationship navigation and expanded response map both sides", () => {
  const [call] = scanText("relationship.js",
    'webapi.safeAjax({url:"/_api/fixture_orders?$select=fixture_name&$expand=fixture_owner($select=fixture_label)",success(data){data.value.forEach(row=>render(row.fixture_owner.fixture_label));}});', tables);
  assert.equal(call!.status, "RESOLVED", JSON.stringify(call!.reasons));
  assert.deepEqual(call!.columns.fixture_order, ["fixture_name", "fixture_ownerid"]);
  assert.deepEqual(call!.columns.fixture_person, ["fixture_label"]);
  assert.ok(call!.uses.some(use => use.kind === "response" && use.table === "fixture_person"));
});

for (const [label, source] of [
  ["object escape", `fetch("${route}").then(r=>r.json()).then(data=>consume(data));`],
  ["computed response", `webapi.safeAjax({url:"${route}",success:data=>render(data[key])});`],
  ["spread payload", 'fetch("/_api/fixture_orders",{method:"POST",body:JSON.stringify({...runtimePayload})});'],
  ["relationship ref mutation", 'fetch("/_api/fixture_orders(00000000-0000-0000-0000-000000000001)/fixture_owner/$ref",{method:"DELETE"});'],
] as const) test(`G05 unresolved consumer: ${label}`, () => {
  assert.ok(scanText("unsafe.js", source, tables).some(call => call.status === "UNRESOLVED"));
});

test("G06 OData select/filter/orderby/expand records exact scoped columns and use kinds", () => {
  const [call] = scanText("odata.js", `fetch("/_api/fixture_orders?$select=fixture_name&$filter=contains(fixture_name,'fixture_private') and fixture_status eq 1&$orderby=fixture_status desc&$expand=fixture_owner($select=fixture_label;$filter=fixture_label ne null)");`, tables);
  assert.equal(call!.status, "RESOLVED", JSON.stringify(call!.reasons));
  assert.deepEqual(new Set(call!.columns.fixture_order), new Set(["fixture_name", "fixture_status", "fixture_ownerid"]));
  assert.deepEqual(call!.columns.fixture_person, ["fixture_label"]);
  for (const kind of ["select", "filter", "orderby", "expand"]) {
    assert.ok(call!.uses.some(use => use.kind === kind), kind);
  }
  assert.ok(!JSON.stringify(call!.columns).includes("fixture_private"));
});

for (const [label, source] of [
  ["dynamic URL", 'fetch(dynamicUrl);'],
  ["dynamic API suffix", 'fetch("/_api/" + runtimeName);'],
  ["Liquid interpolation", 'fetch("/_api/fixture_orders?$filter=fixture_status eq {{ state }}");'],
  ["mutated constant", `let url="${route}"; url=runtimeUrl; fetch(url);`],
  ["unsupported apply", 'fetch("/_api/fixture_orders?$apply=aggregate(fixture_status with sum as total)");'],
  ["unknown expand", 'fetch("/_api/fixture_orders?$expand=unknown($select=fixture_label)");'],
  ["malformed filter", 'fetch("/_api/fixture_orders?$filter=contains(fixture_name,");'],
  ["wildcard select", 'fetch("/_api/fixture_orders?$select=*");'],
  ["unknown column", 'fetch("/_api/fixture_orders?$select=does_not_exist");'],
] as const) test(`G06 conservative unknown: ${label}`, () => {
  const calls = scanText("dynamic.js", source, tables);
  assert.ok(calls.some(call => call.status === "UNRESOLVED" && call.reasons.length > 0));
  assert.ok(!calls.some(call => Object.values(call.columns).some(columns => columns.includes("*"))));
});

for (const [label, file, source, reason] of [
  ["framework JSX", "component.tsx", `const element = <Widget />; fetch("${route}");`, "Framework"],
  ["framework template", "component.vue", "<template><Widget /></template>", "Framework"],
  ["generated header", "generated.js", `// @generated\nfetch("${route}");`, "Generated"],
  ["minified name", "site.min.js", `fetch("${route}");`, "Generated"],
  ["bundle name", "site.bundle.js", `fetch("${route}");`, "Generated"],
  ["external HTML", "site.html", '<script src="https://cdn.example.invalid/site.js"></script>', "External script"],
  ["static module", "site.js", 'import {request} from "./request.js"; request();', "Module dependency"],
  ["re-export module", "site.js", 'export {request} from "./request.js";', "Module dependency"],
  ["dynamic module", "site.js", "import(runtimeModule);", "Runtime module"],
  ["commonjs module", "site.js", 'const helper = require("./helper.cjs");', "Runtime module"],
  ["parse failure", "broken.js", 'const value = ; fetch("/_api/fixture_orders");', "syntax"],
  ["unsupported transport", "site.js", `axios.get("${route}");`, "Unsupported HTTP"],
] as const) test(`G07 explicit source gap: ${label}`, () => {
  const calls = scanText(file, source, tables);
  assert.ok(calls.some(call => call.status === "UNRESOLVED" && call.reasons.some(item => item.includes(reason))),
    JSON.stringify(calls));
});

test("G07 type-only imports do not introduce runtime dependency gaps", () => {
  const calls = scanText("plain.ts", `import type {Local} from "./types.ts"; fetch("${route}");`, tables);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.status, "RESOLVED");
});
