import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SITE_EXPORT_ALIASES, SITE_EXPORT_MAX_ROWS, describeExportColumns, parseSiteExport } from "../cockpit/admin-export.ts";
import { administrativeInventoryInputSchema } from "../cockpit/register.ts";

const A = "00000000-0000-0000-0000-000000000001";
const B = "00000000-0000-0000-0000-000000000002";
const C = "00000000-0000-0000-0000-000000000003";

test("JSON: bare array, wrapper objects, and key spellings", () => {
  const sites = [{ id: A, name: "Alpha", dataModel: "standard", siteUrl: "https://alpha.example.invalid" }];
  for (const wrapped of [sites, { value: sites }, { Sites: sites }, { items: sites }]) {
    const result = parseSiteExport(JSON.stringify(wrapped));
    assert.deepEqual(result.errors, []);
    assert.equal(result.detectedFormat, "json");
    assert.deepEqual(result.sites, sites);
  }
  for (const row of [
    { Id: A, Name: "Alpha", DataModel: "Standard" },
    { site_id: A, site_name: "Alpha", data_model: "STANDARD" },
    { WebsiteId: A, FriendlyName: "Alpha", SiteDataModel: "standard" },
    { adx_websiteid: A, adx_name: "Alpha", model: "v1" },
  ]) {
    assert.deepEqual(parseSiteExport(JSON.stringify([row])).sites, [{ id: A, name: "Alpha", dataModel: "standard" }]);
  }
  assert.match(parseSiteExport(JSON.stringify({ unrelated: [] })).errors[0]!.message, /no array/);
  assert.match(parseSiteExport("[]").errors[0]!.message, /no column/);
  assert.match(parseSiteExport(JSON.stringify([{ id: A, name: "A", dataModel: "standard" }, "text"])).errors[0]!.message, /Row 2: .*not an object/);
});

test("JSON: data model values and boolean columns", () => {
  const model = (value: unknown, key = "dataModel") =>
    parseSiteExport(JSON.stringify([{ id: A, name: "Alpha", [key]: value }]));
  for (const [value, expected] of [["Standard", "standard"], ["Enhanced", "enhanced"], [1, "standard"], [2, "enhanced"],
    ["1", "standard"], ["2", "enhanced"], ["v1", "standard"], ["V2", "enhanced"], ["Enhanced data model", "enhanced"]] as const) {
    assert.equal(model(value).sites[0]?.dataModel, expected, String(value));
  }
  assert.equal(model(true, "enhancedDataModel").sites[0]?.dataModel, "enhanced");
  assert.equal(model(false, "EnhancedDataModel").sites[0]?.dataModel, "standard");
  assert.equal(model("false", "is_enhanced_data_model").sites[0]?.dataModel, "standard");
  for (const value of [true, "3", "premium", {}]) {
    const result = model(value);
    assert.deepEqual(result.sites, []);
    assert.equal(result.errors.length, 1, String(value));
  }
});

test("JSON: bad syntax is a file-level error that never quotes the input", () => {
  const result = parseSiteExport(`{"id": "${"s".repeat(60)}" oops`, { format: "json" });
  assert.deepEqual(result.sites, []);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]!.row, 0);
  assert.doesNotMatch(result.errors[0]!.message, /sssss/);
});

test("CSV: quoting, BOM, CRLF, embedded commas, quotes and newlines", () => {
  const csv = `\uFEFFid,name,dataModel,siteUrl\r\n${A},"Alpha, Inc.",standard,https://alpha.example.invalid\r\n` +
    `${B},"Beta ""Portal""\r\nSecond line",enhanced,\r\n\r\n${C},Gamma,Enhanced,beta.example.invalid/\r\n`;
  const result = parseSiteExport(csv);
  assert.deepEqual(result.errors, []);
  assert.equal(result.detectedFormat, "csv");
  assert.deepEqual(result.sites, [
    { id: A, name: "Alpha, Inc.", dataModel: "standard", siteUrl: "https://alpha.example.invalid" },
    { id: B, name: "Beta \"Portal\"\r\nSecond line", dataModel: "enhanced" },
    { id: C, name: "Gamma", dataModel: "enhanced", siteUrl: "https://beta.example.invalid" },
  ]);
  const lf = parseSiteExport(`id,name,dataModel\n${A},Alpha,standard`);
  assert.equal(lf.sites.length, 1);
  assert.deepEqual(parseSiteExport(`id;name;dataModel\n${A};Alpha;standard`).sites[0]?.name, "Alpha");
  assert.deepEqual(parseSiteExport(`id\tname\tdataModel\n${A}\tAlpha\tenhanced\n`).sites[0]?.dataModel, "enhanced");
  assert.deepEqual(parseSiteExport(`id,name,dataModel\n${A},"A,B",standard`, { format: "csv" }).sites[0]?.name, "A,B");
});

test("CSV: pac-style headers map through aliases and unknown columns are reported", () => {
  const csv = `Index,Friendly Name,Website Id,Primary Domain,Data Model Version,Site Visibility\n` +
    `1,Alpha,{${A.toUpperCase()}},alpha.example.invalid,2,Private\n`;
  const result = parseSiteExport(csv);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.sites, [{ id: A, name: "Alpha", dataModel: "enhanced", siteUrl: "https://alpha.example.invalid" }]);
  assert.ok(result.warnings.some(warning => /Ignored columns: "Index", "Site Visibility"/.test(warning)));

  const both = parseSiteExport(`id,name,friendlyName,dataModel\n${A},,Alpha,standard\n`);
  assert.equal(both.sites[0]?.name, "Alpha");
  assert.ok(both.warnings.some(warning => /Several columns map to name/.test(warning)));
  for (const field of ["id", "name", "siteUrl", "dataModel"] as const) assert.ok(SITE_EXPORT_ALIASES[field].length > 0);
});

test("CSV: malformed structure is reported without throwing", () => {
  assert.match(parseSiteExport(`id,name,dataModel\n${A},"open,standard`).errors[0]!.message, /never closed/);
  assert.match(parseSiteExport(`id,name,dataModel\n${A},"Alpha"x,standard`).errors[0]!.message, /closing quote/);
  const shifted = parseSiteExport(`id,name,dataModel\n${A},Alpha, Inc.,standard,extra\n${B},Beta,enhanced\n`);
  assert.deepEqual(shifted.sites.map(site => site.id), [B]);
  assert.match(shifted.errors[0]!.message, /Row 1: .*more cells/);
  assert.match(parseSiteExport("id,name,dataModel\n").errors[0]!.message, /no site rows/);
  assert.match(parseSiteExport("   \n").errors[0]!.message, /empty/);
});

test("a missing data model is an error and is never guessed", () => {
  const rows = parseSiteExport(`id,name,dataModel\n${A},Alpha,\n${B},Beta,enhanced\n`);
  assert.deepEqual(rows.sites.map(site => site.id), [B]);
  assert.deepEqual(rows.errors.map(error => error.row), [1]);
  assert.match(rows.errors[0]!.message, /dataModel is missing/);

  const column = parseSiteExport(`id,name\n${A},Alpha\n`);
  assert.deepEqual(column.sites, []);
  assert.equal(column.errors.length, 1);
  assert.match(column.errors[0]!.message, /no column for: dataModel \(accepted: dataModel, siteDataModel/);

  const json = parseSiteExport(JSON.stringify([{ id: A, name: "Alpha", dataModel: "standard" }, { id: B, name: "Beta" }]));
  assert.deepEqual(json.errors.map(error => error.row), [2]);
});

test("ids must be GUIDs and are normalized", () => {
  const result = parseSiteExport(`id,name,dataModel\nnot-a-guid,Alpha,standard\n {${A.toUpperCase()}} ,Beta,standard\n,Gamma,standard\n`);
  assert.deepEqual(result.sites, [{ id: A, name: "Beta", dataModel: "standard" }]);
  assert.deepEqual(result.errors.map(error => error.row), [1, 3]);
  assert.match(result.errors[0]!.message, /id "not-a-guid" is not a GUID/);
  assert.match(result.errors[1]!.message, /id is missing/);
});

test("names: formula injection, length, and whitespace", () => {
  const names = ["=HYPERLINK(\"x\")", "+1", "@SUM(A1)", "-cmd", "- fine", "Contoso - East", "  Padded  "];
  const result = parseSiteExport(JSON.stringify(names.map((name, index) =>
    ({ id: `00000000-0000-0000-0000-00000000010${index}`, name, dataModel: "standard" }))));
  assert.deepEqual(result.errors.map(error => error.row), [1, 2, 3, 4]);
  assert.match(result.errors[0]!.message, /formula injection/);
  assert.deepEqual(result.sites.map(site => site.name), ["- fine", "Contoso - East", "Padded"]);

  const exact = "n".repeat(256);
  assert.equal(parseSiteExport(JSON.stringify([{ id: A, name: exact, dataModel: "standard" }])).sites[0]?.name, exact);
  const long = parseSiteExport(JSON.stringify([{ id: A, name: `${exact}x`, dataModel: "standard" }]));
  assert.deepEqual(long.sites, []);
  assert.match(long.errors[0]!.message, /257 characters.*never truncated/);
  assert.ok(long.errors[0]!.message.length < 200);
});

test("site URLs are origin-only HTTPS or dropped with a warning", () => {
  const urls = ["https://ok.example.invalid/", "ok2.example.invalid", "http://plain.example.invalid", "https://path.example.invalid/en-US/",
    "https://port.example.invalid:8443", "https://user:pw@cred.example.invalid", "https://localhost", "https://q.example.invalid?x=1", "not a url"];
  const result = parseSiteExport(JSON.stringify(urls.map((siteUrl, index) =>
    ({ id: `00000000-0000-0000-0000-00000000020${index}`, name: `Site ${index}`, dataModel: "enhanced", siteUrl }))));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.sites.map(site => site.siteUrl), ["https://ok.example.invalid", "https://ok2.example.invalid",
    ...Array<undefined>(7).fill(undefined)]);
  assert.equal(result.warnings.length, 7);
  assert.ok(result.warnings.every(warning => /^Row \d+: siteUrl .* was dropped because /.test(warning)));
  assert.ok(result.sites.every(site => !("siteUrl" in site) || typeof site.siteUrl === "string"));
});

test("duplicates are kept in order and warned about", () => {
  const result = parseSiteExport(`id,name,dataModel\n${A},One,standard\n${B},Two,standard\n${A},Three,standard\n${A},Four,enhanced\n`);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.sites.map(site => site.name), ["One", "Two", "Three", "Four"]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /Rows 1, 3 describe the same standard site 00000000-0000-0000-0000-000000000001/);
});

test("hard limits return a single error result", () => {
  const big = parseSiteExport(`id,name,dataModel\n${A},${"x".repeat(5 * 1024 * 1024)},standard`);
  assert.deepEqual(big.sites, []);
  assert.equal(big.errors.length, 1);
  assert.match(big.errors[0]!.message, /larger than 5 MB/);
  // Multi-byte characters count as bytes, not characters.
  assert.match(parseSiteExport(`id,name,dataModel\n${A},${"€".repeat(1_800_000)},standard`).errors[0]!.message, /larger than 5 MB/);

  const row = (index: number) => ({ id: `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`, name: `S${index}`, dataModel: "standard" });
  const limit = Array.from({ length: SITE_EXPORT_MAX_ROWS }, (_, index) => row(index + 1));
  assert.equal(parseSiteExport(JSON.stringify(limit)).sites.length, SITE_EXPORT_MAX_ROWS);
  const csvOf = (rows: ReturnType<typeof row>[]) => `id,name,dataModel\n${rows.map(r => `${r.id},${r.name},${r.dataModel}`).join("\n")}`;
  assert.equal(parseSiteExport(csvOf(limit)).sites.length, SITE_EXPORT_MAX_ROWS);

  const over = [...limit, row(SITE_EXPORT_MAX_ROWS + 1)];
  for (const result of [parseSiteExport(JSON.stringify(over)), parseSiteExport(csvOf(over))]) {
    assert.deepEqual(result.sites, []);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!.message, /more than 10000 rows/);
  }
});

test("messages never echo long values or secret-like strings", () => {
  const token = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ";
  const long = `${"word ".repeat(40)}end`;
  const result = parseSiteExport(JSON.stringify([
    { id: token, name: "Alpha", dataModel: "standard" },
    { id: A, name: "Beta", dataModel: long },
    { id: B, name: `=cmd|${token}`, dataModel: "standard" },
    { id: C, name: "Gamma", dataModel: "standard", siteUrl: `https://${"a".repeat(45)}.example.invalid:99` },
  ]));
  const messages = [...result.errors.map(error => error.message), ...result.warnings];
  assert.match(result.errors[0]!.message, /\[REDACTED\]/);
  assert.match(result.errors[2]!.message, /\[REDACTED\]/);
  for (const message of messages) {
    assert.ok(!message.includes(token) && !message.includes("a".repeat(41)), message);
    assert.ok(!message.includes(long), message);
  }
  assert.match(result.errors[1]!.message, /\(\d+ characters\)/);
});

test("explicit format wins over detection, and non-scalar values are rejected", () => {
  assert.match(parseSiteExport(`[{"id":"${A}"}]`, { format: "csv" }).errors[0]!.message, /no column/);
  assert.equal(parseSiteExport(`id,name,dataModel\n${A},Alpha,standard`, { format: "auto" }).detectedFormat, "csv");
  assert.match(parseSiteExport(undefined as unknown as string).errors[0]!.message, /must be text/);

  const result = parseSiteExport(JSON.stringify([
    { id: { nested: A }, name: "Alpha", dataModel: "standard" },
    { id: A, name: ["Beta"], dataModel: "standard" },
    { id: B, name: "Gamma", dataModel: { v: 1 } },
    { id: C, name: "Delta", dataModel: "enhanced", siteUrl: { host: "x" } },
  ]));
  assert.deepEqual(result.errors.map(error => error.row), [1, 2, 3]);
  assert.deepEqual(result.sites, [{ id: C, name: "Delta", dataModel: "enhanced" }]);
  assert.match(result.warnings.at(-1)!, /Row 4: siteUrl was dropped/);
});

test("competing id columns are never ranked; the operator picks one with idColumn", () => {
  const csv = `id,websiteRecordId,name,dataModel\n${A},${B},Alpha,standard\n`;
  const conflict = parseSiteExport(csv);
  assert.deepEqual(conflict.sites, []);
  assert.equal(conflict.errors.length, 1);
  assert.equal(conflict.errors[0]!.row, 0);
  assert.match(conflict.errors[0]!.message, /"id", "websiteRecordId".*idColumn option/);
  assert.equal(parseSiteExport(csv, { idColumn: "  " }).errors[0]!.row, 0);
  for (const keys of [["id", "adx_websiteid"], ["siteId", "mspp_websiteid"], ["Website Id", "WebsiteRecordId"]]) {
    const json = JSON.stringify([{ [keys[0]!]: A, [keys[1]!]: B, name: "Alpha", dataModel: "standard" }]);
    assert.match(parseSiteExport(json).errors[0]!.message, /several columns that could hold the site ID/, keys.join());
  }
  assert.deepEqual(parseSiteExport(`Id,id,name,dataModel\n${A},,Alpha,standard\n`).errors.length, 0);

  const recordId = parseSiteExport(csv, { idColumn: "WEBSITERECORDID" });
  assert.deepEqual(recordId.errors, []);
  assert.deepEqual(recordId.sites, [{ id: B, name: "Alpha", dataModel: "standard" }]);
  assert.match(recordId.warnings[0]!, /read only from "WEBSITERECORDID".*"id"/);
  assert.equal(parseSiteExport(csv, { idColumn: "ID" }).sites[0]?.id, A);
  assert.equal(parseSiteExport(JSON.stringify([{ id: A, websiteRecordId: B, name: "Alpha", dataModel: "standard" }]), { idColumn: "websiteRecordId" }).sites[0]?.id, B);

  // A row that is empty in the chosen column is an error, not a fallback to the other column.
  const empty = parseSiteExport(`id,websiteRecordId,name,dataModel\n${A},,Alpha,standard\n`, { idColumn: "websiteRecordId" });
  assert.deepEqual(empty.sites, []);
  assert.match(empty.errors[0]!.message, /Row 1: id is missing/);

  assert.equal(parseSiteExport(`websiteRecordId,name,dataModel\n${B},Alpha,standard\n`).sites[0]?.id, B);
  const custom = parseSiteExport(`Guid,id,name,dataModel\n${B},${A},Alpha,standard\n`, { idColumn: "guid" });
  assert.equal(custom.sites[0]?.id, B);
  assert.ok(!custom.warnings.some(warning => /Ignored columns/.test(warning)));
});

test("idColumn must name a real column that is not another field's", () => {
  const csv = `id,websiteRecordId,name,dataModel\n${A},${B},Alpha,standard\n`;
  const missing = parseSiteExport(csv, { idColumn: "siteGuid" });
  assert.deepEqual(missing.sites, []);
  assert.match(missing.errors[0]!.message, /idColumn "siteGuid" is not a column/);
  assert.match(parseSiteExport(csv, { idColumn: "name" }).errors[0]!.message, /another field/);
  assert.match(parseSiteExport(csv, { idColumn: "___" }).errors[0]!.message, /not a column/);
});

test("describeExportColumns lists detected names for the UI", () => {
  assert.deepEqual(describeExportColumns(`\uFEFFid,Website Record Id,,name\n${A},${B},x,Alpha\n`), ["id", "Website Record Id", "name"]);
  assert.deepEqual(describeExportColumns(JSON.stringify({ value: [{ id: A, Name: "a" }, { id: B, extra: 1 }] })), ["id", "Name", "extra"]);
  assert.deepEqual(describeExportColumns("id;name\n", { format: "csv" }), ["id", "name"]);
  assert.deepEqual(describeExportColumns("", {}), []);
  assert.deepEqual(describeExportColumns("[not json"), []);

  const wide = Array.from({ length: 60 }, (_, index) => `c${index}`).join(",");
  const listed = describeExportColumns(`${wide}\n`);
  assert.equal(listed.length, 50);
  assert.equal(listed[49], "c49");
  assert.equal(describeExportColumns(`${"h ".repeat(50)}\n1\n`)[0]!.length, 60);
  assert.deepEqual(describeExportColumns(`${"T".repeat(45)},x\n`), ["[REDACTED]", "x"]);
});

test("output is accepted by the administrative inventory schema", () => {
  const csv = `Website Id,Friendly Name,Primary Domain,Enhanced Data Model\n${A},Alpha,alpha.example.invalid,true\n` +
    `${B},"Beta, Two",https://beta.example.invalid,false\n${C},Gamma,,true\n`;
  const result = parseSiteExport(csv);
  assert.deepEqual(result.errors, []);
  const parsed = administrativeInventoryInputSchema.parse({
    contractVersion: 1,
    orgUrl: "https://org.crm.dynamics.com",
    environment: "dev",
    source: "pac",
    capturedAt: "2026-01-01T00:00:00.000Z",
    evidenceReference: "synthetic export",
    sites: result.sites,
  });
  assert.deepEqual(parsed.sites, result.sites);
  assert.deepEqual(result.sites.map(site => site.dataModel), ["enhanced", "standard", "enhanced"]);
});
