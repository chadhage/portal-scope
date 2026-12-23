// Converts an administrator's site export (CSV or JSON from the Power Platform
// admin center or `pac`) into the `sites` array of an administrative inventory.
// Pure and browser-safe: no I/O, no throwing on bad input.

export type SiteExportFormat = "json" | "csv";
export type SiteExportDataModel = "standard" | "enhanced";

export interface SiteExportSite {
  id: string;
  name: string;
  dataModel: SiteExportDataModel;
  siteUrl?: string;
}

export interface SiteExportError {
  /** 1-based data row (header and blank lines excluded); 0 for a file-level problem. */
  row: number;
  message: string;
}

export interface SiteExportResult {
  sites: SiteExportSite[];
  errors: SiteExportError[];
  warnings: string[];
  detectedFormat: SiteExportFormat;
}

export interface SiteExportOptions {
  format?: "auto" | SiteExportFormat;
  /** Header/key name (case-insensitive) that holds the site ID; required when several id columns exist. */
  idColumn?: string;
}

export const SITE_EXPORT_MAX_BYTES = 5 * 1024 * 1024;
export const SITE_EXPORT_MAX_ROWS = 10000;
// Stable marker in the file-level error raised when several id columns compete; the UI uses it to offer a choice.
export const COMPETING_ID_COLUMNS_MARKER = "several columns that could hold the site ID";
const NAME_MAX = 256;
const ECHO_MAX = 80;
const COLUMN_NAME_MAX = 60;
const COLUMN_LIST_MAX = 50;

type Field = "id" | "name" | "siteUrl" | "dataModel";

// Header/key aliases in priority order. Matching ignores case and every
// non-alphanumeric character, so `Website Id`, `website_id` and `WebsiteId` are equal.
// Several id aliases in one export are never resolved by priority: see `idColumn`.
export const SITE_EXPORT_ALIASES: Readonly<Record<Field, readonly string[]>> = {
  id: ["id", "siteId", "websiteId", "websiteRecordId", "powerPagesSiteId", "adx_websiteid", "mspp_websiteid"],
  name: ["name", "siteName", "friendlyName", "adx_name", "mspp_name"],
  siteUrl: ["siteUrl", "url", "websiteUrl", "primaryDomain", "domain"],
  dataModel: ["dataModel", "siteDataModel", "dataModelVersion", "modelVersion", "enhancedDataModel", "isEnhancedDataModel", "model"],
};
const BOOLEAN_DATA_MODEL_COLUMNS = new Set(["enhanceddatamodel", "isenhanceddatamodel"]);
const WRAPPER_KEYS = ["value", "sites", "items"];

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, "");
const ALIASES: Readonly<Record<Field, readonly string[]>> = {
  id: SITE_EXPORT_ALIASES.id.map(normalizeKey),
  name: SITE_EXPORT_ALIASES.name.map(normalizeKey),
  siteUrl: SITE_EXPORT_ALIASES.siteUrl.map(normalizeKey),
  dataModel: SITE_EXPORT_ALIASES.dataModel.map(normalizeKey),
};
const KNOWN_KEYS = new Set(Object.values(ALIASES).flat());

const STANDARD_VALUES = new Set(["standard", "standarddatamodel", "std", "v1", "1", "version1"]);
const ENHANCED_VALUES = new Set(["enhanced", "enhanceddatamodel", "v2", "2", "version2"]);
const TRUE_VALUES = new Set(["true", "yes", "y", "1"]);
const FALSE_VALUES = new Set(["false", "no", "n", "0"]);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_LIKE = /[A-Za-z0-9+/_.-]{41,}={0,2}/g;

function describe(value: string): string {
  const redacted = value.replace(TOKEN_LIKE, "[REDACTED]");
  const shown = redacted.length > ECHO_MAX ? `${redacted.slice(0, 40)}… (${value.length} characters)` : redacted;
  return JSON.stringify(shown);
}

const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

function looksLikeJson(text: string): boolean {
  return /^\uFEFF?\s*[[{]/.test(text);
}

function failure(format: SiteExportFormat, message: string): SiteExportResult {
  return { sites: [], errors: [{ row: 0, message }], warnings: [], detectedFormat: format };
}

type Loaded = { format: SiteExportFormat; error: string } | { format: SiteExportFormat; table: Table };

function load(text: string, options: SiteExportOptions): Loaded {
  const requested = options.format ?? "auto";
  if (typeof text !== "string") return { format: "json", error: "The export must be text." };
  const format: SiteExportFormat = requested === "auto" ? (looksLikeJson(text) ? "json" : "csv") : requested;
  if (text.length > SITE_EXPORT_MAX_BYTES || new TextEncoder().encode(text).byteLength > SITE_EXPORT_MAX_BYTES) {
    return { format, error: `The export is larger than ${SITE_EXPORT_MAX_BYTES / (1024 * 1024)} MB.` };
  }
  const body = text.replace(/^\uFEFF/, "");
  if (body.trim() === "") return { format, error: "The export is empty." };

  const table = format === "json" ? readJson(body) : readCsv(body);
  return "error" in table ? { format, error: table.error } : { format, table };
}

export function parseSiteExport(text: string, options: SiteExportOptions = {}): SiteExportResult {
  const loaded = load(text, options);
  if ("error" in loaded) return failure(loaded.format, loaded.error);
  return mapRows(loaded.table.rows, loaded.table.headers, loaded.format, options.idColumn?.trim() || undefined);
}

/** Column or key names found in an export (at most 50, each cut to 60 characters) so a UI can offer `idColumn`. */
export function describeExportColumns(text: string, options: SiteExportOptions = {}): string[] {
  const loaded = load(text, options);
  if ("error" in loaded) return [];
  return loaded.table.headers.slice(0, COLUMN_LIST_MAX)
    .map(header => header.replace(TOKEN_LIKE, "[REDACTED]").slice(0, COLUMN_NAME_MAX));
}

interface Table {
  /** Original column or key names, in first-seen order. */
  headers: string[];
  rows: Map<string, unknown>[];
}

// Sentinels contain a NUL, which normalizeKey can never produce.
const NOT_AN_OBJECT = "\u0000not-an-object";
const OVERFLOW = "\u0000overflow";
const rowLimitError = `The export has more than ${SITE_EXPORT_MAX_ROWS} rows.`;

function addCell(cells: Map<string, unknown>, header: string, value: unknown): void {
  const key = normalizeKey(header);
  if (!cells.has(key) || isEmpty(cells.get(key))) cells.set(key, value);
}

function readJson(body: string): Table | { error: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(body); }
  catch (error) {
    // The engine's message can quote the input, so only the position is surfaced.
    const position = /position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1];
    return { error: `The export is not valid JSON${position ? ` (near character ${position})` : ""}.` };
  }
  let list: unknown = parsed;
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed);
    const wrapper = WRAPPER_KEYS.map(name => entries.find(([key]) => normalizeKey(key) === name)?.[1])
      .find(candidate => Array.isArray(candidate));
    if (!wrapper) return { error: "The JSON object has no array under value, sites, or items." };
    list = wrapper;
  }
  if (!Array.isArray(list)) return { error: "The JSON export must be an array of sites." };
  if (list.length > SITE_EXPORT_MAX_ROWS) return { error: rowLimitError };

  const headers = new Map<string, string>();
  const rows = list.map(item => {
    const cells = new Map<string, unknown>();
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      cells.set(NOT_AN_OBJECT, true);
      return cells;
    }
    for (const [key, value] of Object.entries(item)) {
      if (!headers.has(normalizeKey(key))) headers.set(normalizeKey(key), key);
      addCell(cells, key, value);
    }
    return cells;
  });
  return { headers: [...headers.values()], rows };
}

function sniffDelimiter(body: string): string {
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of body) {
    if (ch === "\"") quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch in counts) counts[ch] = (counts[ch] ?? 0) + 1;
  }
  return [";", "\t"].reduce((best, ch) => (counts[ch] ?? 0) > (counts[best] ?? 0) ? ch : best, ",");
}

// RFC 4180 records; a quote is only special at the start of a cell.
function splitCsv(body: string, delimiter: string): string[][] | { error: string } {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  let atStart = true;
  let tooMany = false;

  const endRecord = () => {
    record.push(field);
    field = "";
    atStart = true;
    if (record.some(cell => cell.trim() !== "")) {
      records.push(record);
      tooMany = records.length > SITE_EXPORT_MAX_ROWS + 1;
    }
    record = [];
  };

  for (let index = 0; index < body.length && !tooMany; index++) {
    const ch = body[index]!;
    if (quoted) {
      if (ch !== "\"") field += ch;
      else if (body[index + 1] === "\"") { field += "\""; index++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (closed && ch !== delimiter && ch !== "\n" && ch !== "\r") {
      return { error: `Unexpected text after a closing quote in data row ${records.length}.` };
    }
    closed = false;
    if (ch === "\"" && atStart) { quoted = true; atStart = false; }
    else if (ch === delimiter) { record.push(field); field = ""; atStart = true; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[index + 1] === "\n") index++;
      endRecord();
    } else { field += ch; atStart = false; }
  }
  if (tooMany) return { error: rowLimitError };
  if (quoted) return { error: `A quoted cell is never closed (data row ${records.length}).` };
  endRecord();
  if (records.length > SITE_EXPORT_MAX_ROWS + 1) return { error: rowLimitError };
  return records;
}

function readCsv(body: string): Table | { error: string } {
  const records = splitCsv(body, sniffDelimiter(body));
  if ("error" in records) return records;
  const [header, ...data] = records;
  if (!header) return { error: "The CSV export has no header row." };
  const headers = header.map(cell => cell.trim());
  const rows: Map<string, unknown>[] = [];
  for (const record of data) {
    const cells = new Map<string, unknown>();
    headers.forEach((name, index) => { if (name) addCell(cells, name, record[index] ?? ""); });
    // Extra non-empty cells mean an unquoted delimiter shifted the columns.
    if (record.slice(headers.length).some(cell => cell.trim() !== "")) cells.set(OVERFLOW, true);
    rows.push(cells);
  }
  return { headers: headers.filter(Boolean), rows };
}

function mapRows(rows: Map<string, unknown>[], headers: string[], format: SiteExportFormat, idColumn?: string): SiteExportResult {
  const warnings: string[] = [];
  const present = new Set(headers.map(normalizeKey));
  const idCandidates = headers.filter((header, index) =>
    ALIASES.id.includes(normalizeKey(header)) && headers.findIndex(other => normalizeKey(other) === normalizeKey(header)) === index);

  // Which id column equals the Dataverse website record ID is unverified, so competing columns are never ranked.
  let idKeys: readonly string[] = ALIASES.id;
  if (idColumn !== undefined) {
    const key = normalizeKey(idColumn);
    if (!key || !present.has(key)) {
      return failure(format, `idColumn ${describe(idColumn)} is not a column of this export.`);
    }
    if (KNOWN_KEYS.has(key) && !ALIASES.id.includes(key)) {
      return failure(format, `idColumn ${describe(idColumn)} is a column for another field, not the site ID.`);
    }
    idKeys = [key];
    const others = idCandidates.filter(header => normalizeKey(header) !== key);
    if (others.length) warnings.push(`The site ID is read only from ${describe(idColumn)}; other possible id columns (${others.map(describe).join(", ")}) were ignored.`);
  } else if (idCandidates.length > 1) {
    return failure(format, `The export has ${COMPETING_ID_COLUMNS_MARKER}: ${idCandidates.map(describe).join(", ")}. ` +
      "Which one equals the Dataverse website record ID is not verified, so none was chosen automatically; choose one with the idColumn option.");
  }

  const missing = (Object.keys(ALIASES) as Field[])
    .filter(field => field !== "siteUrl" && !(field === "id" ? idKeys : ALIASES[field]).some(alias => present.has(alias)));
  if (missing.length) {
    return failure(format, `The export has no column for: ${missing.map(field =>
      `${field} (accepted: ${SITE_EXPORT_ALIASES[field].join(", ")})`).join("; ")}.`);
  }
  if (!rows.length) return failure(format, "The export contains no site rows.");

  for (const field of Object.keys(ALIASES) as Field[]) {
    const matching = headers.filter(header => (field === "id" ? idKeys : ALIASES[field]).includes(normalizeKey(header)));
    if (matching.length > 1) {
      warnings.push(`Several columns map to ${field} (${matching.map(describe).join(", ")}); the first non-empty one is used.`);
    }
  }
  const ignored = headers.filter(header => !KNOWN_KEYS.has(normalizeKey(header)) && !idKeys.includes(normalizeKey(header)));
  if (ignored.length) {
    const listed = ignored.slice(0, 10).map(describe).join(", ");
    warnings.push(`Ignored columns: ${listed}${ignored.length > 10 ? ` and ${ignored.length - 10} more` : ""}.`);
  }

  const sites: SiteExportSite[] = [];
  const errors: SiteExportError[] = [];
  const seen = new Map<string, number[]>();
  rows.forEach((cells, index) => {
    const row = index + 1;
    const site = mapRow(cells, row, idKeys, errors, warnings);
    if (!site) return;
    sites.push(site);
    const key = `${site.dataModel}:${site.id}`;
    seen.set(key, [...(seen.get(key) ?? []), row]);
  });

  for (const [key, list] of seen) {
    if (list.length < 2) continue;
    const [dataModel, id] = key.split(":");
    const shown = list.slice(0, 10).join(", ") + (list.length > 10 ? ", …" : "");
    warnings.push(`Rows ${shown} describe the same ${dataModel} site ${id}; all were kept so reconciliation can flag the duplicate.`);
  }
  return { sites, errors, warnings, detectedFormat: format };
}

type Picked = { alias: string; value: string } | { alias: string; invalid: true } | undefined;

function pick(cells: Map<string, unknown>, keys: readonly string[]): Picked {
  for (const alias of keys) {
    const raw = cells.get(alias);
    if (isEmpty(raw)) continue;
    if (typeof raw === "object") return { alias, invalid: true };
    return { alias, value: String(raw).trim() };
  }
  return undefined;
}

function mapRow(cells: Map<string, unknown>, row: number, idKeys: readonly string[], errors: SiteExportError[], warnings: string[]): SiteExportSite | undefined {
  if (cells.has(NOT_AN_OBJECT)) {
    errors.push({ row, message: `Row ${row}: the entry is not an object with named values.` });
    return undefined;
  }
  const problems: string[] = [];
  const reject = (message: string) => problems.push(message);
  if (cells.has(OVERFLOW)) reject("the row has more cells than the header; quote any cell that contains a comma");

  const idCell = pick(cells, idKeys);
  let id: string | undefined;
  if (!idCell) reject("id is missing");
  else if ("invalid" in idCell) reject("id must be a single value");
  else {
    const candidate = idCell.value.replace(/^\{(.*)\}$/, "$1").trim().toLowerCase();
    if (GUID.test(candidate)) id = candidate;
    else reject(`id ${describe(idCell.value)} is not a GUID`);
  }

  const nameCell = pick(cells, ALIASES.name);
  let name: string | undefined;
  if (!nameCell) reject("name is missing");
  else if ("invalid" in nameCell) reject("name must be a single value");
  else if (nameCell.value.length > NAME_MAX) {
    reject(`name is ${nameCell.value.length} characters; the limit is ${NAME_MAX} and names are never truncated`);
  } else if (/^[=+@]/.test(nameCell.value) || /^-\S/.test(nameCell.value)) {
    reject(`name ${describe(nameCell.value)} starts with a formula character (= + - @) and was rejected to prevent spreadsheet formula injection`);
  } else name = nameCell.value;

  const modelCell = pick(cells, ALIASES.dataModel);
  let dataModel: SiteExportDataModel | undefined;
  if (!modelCell) reject("dataModel is missing; it is never guessed");
  else if ("invalid" in modelCell) reject("dataModel must be a single value");
  else {
    dataModel = parseDataModel(modelCell.value, BOOLEAN_DATA_MODEL_COLUMNS.has(modelCell.alias));
    if (!dataModel) reject(`dataModel ${describe(modelCell.value)} is not recognised (use standard or enhanced)`);
  }

  for (const message of problems) errors.push({ row, message: `Row ${row}: ${message}.` });
  if (problems.length || !id || !name || !dataModel) return undefined;

  const site: SiteExportSite = { id, name, dataModel };
  const urlCell = pick(cells, ALIASES.siteUrl);
  if (urlCell && "invalid" in urlCell) warnings.push(`Row ${row}: siteUrl was dropped because it is not a single value.`);
  else if (urlCell) {
    const url = normalizeSiteUrl(urlCell.value);
    if ("url" in url) site.siteUrl = url.url;
    else warnings.push(`Row ${row}: siteUrl ${describe(urlCell.value)} was dropped because ${url.reason}.`);
  }
  return site;
}

function parseDataModel(value: string, boolean: boolean): SiteExportDataModel | undefined {
  const normalized = normalizeKey(value);
  if (boolean) {
    if (TRUE_VALUES.has(normalized)) return "enhanced";
    return FALSE_VALUES.has(normalized) ? "standard" : undefined;
  }
  if (STANDARD_VALUES.has(normalized)) return "standard";
  return ENHANCED_VALUES.has(normalized) ? "enhanced" : undefined;
}

function normalizeSiteUrl(raw: string): { url: string } | { reason: string } {
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try { url = new URL(candidate); }
  catch { return { reason: "it is not a valid URL" }; }
  if (url.protocol !== "https:") return { reason: "it is not HTTPS" };
  if (url.username || url.password) return { reason: "it contains credentials" };
  if (url.port) return { reason: "it contains a port" };
  if (url.search || url.hash || !["", "/"].includes(url.pathname)) return { reason: "it is not an origin (it has a path, query, or fragment)" };
  const host = url.hostname;
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || /\.(localhost|local|internal)$/.test(host)) {
    return { reason: "it is not a public Power Pages HTTPS hostname" };
  }
  return { url: url.origin };
}
