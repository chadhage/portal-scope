import { useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { COMPETING_ID_COLUMNS_MARKER, describeExportColumns, parseSiteExport, SITE_EXPORT_ALIASES, SITE_EXPORT_MAX_BYTES } from "../admin-export.ts";
import { administrativeManifestSchema, administrativeRecordSchema, type AdministrativeRecord } from "./scope-api.ts";
import { api, Badge, Field, get, localDateTimeNow, Panel, type OperationRunner } from "./shared.tsx";

export interface ScopeImportProps {
  busy: string;
  run: OperationRunner;
  // Called after the administrative list was stored (POST /api/administrative-inventories succeeded).
  onImported: (record: AdministrativeRecord) => Promise<void>;
}

const ERROR_DISPLAY_MAX = 50;
const PREVIEW_MAX = 20;
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const ID_ALIASES = new Set(SITE_EXPORT_ALIASES.id.map(normalize));
const COMPETING_IDS = COMPETING_ID_COLUMNS_MARKER;

export function ScopeImport({ busy, run, onImported }: ScopeImportProps) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [idColumn, setIdColumn] = useState("");
  const [fileKey, setFileKey] = useState(0);

  const parsed = useMemo(() => {
    if (!text.trim()) return undefined;
    const result = parseSiteExport(text, idColumn ? { idColumn } : {});
    const competing = result.errors.some(error => error.row === 0 && error.message.includes(COMPETING_IDS)) || idColumn !== "";
    const columns = competing ? describeExportColumns(text).filter(column => ID_ALIASES.has(normalize(column))) : [];
    return { result, columns };
  }, [text, idColumn]);

  const result = parsed?.result;
  const enhanced = result?.sites.filter(site => site.dataModel === "enhanced").length ?? 0;
  const canImport = !!result && result.errors.length === 0 && result.sites.length > 0 && !busy;

  async function chooseFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.currentTarget;
    const file = input.files?.[0];
    setFileError("");
    if (!file) return;
    if (file.size > SITE_EXPORT_MAX_BYTES) {
      setFileError(`${file.name} is ${(file.size / (1024 * 1024)).toFixed(1)} MB; the limit is ${SITE_EXPORT_MAX_BYTES / (1024 * 1024)} MB. Nothing was read.`);
      input.value = "";
      return;
    }
    try {
      const content = await file.text();
      setText(content);
      setFileName(file.name);
      setIdColumn("");
    } catch {
      setFileError(`${file.name} could not be read.`);
    }
    input.value = "";
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!result || !canImport) return;
    void run("Importing administrative site list", async () => {
      const captured = new Date(get(form, "capturedAt"));
      if (!Number.isFinite(captured.getTime())) throw new Error("List captured date and time are invalid.");
      const checked = administrativeManifestSchema.safeParse({
        contractVersion: 1, orgUrl: get(form, "orgUrl"), environment: get(form, "environment"),
        source: get(form, "source"), capturedAt: captured.toISOString(),
        evidenceReference: get(form, "evidenceReference"), sites: result.sites,
      });
      if (!checked.success) {
        throw new Error(`The import is not valid: ${checked.error.issues.slice(0, 5)
          .map(issue => `${issue.path.map(String).join(".") || "manifest"}: ${issue.message}`).join("; ")}`);
      }
      const record = await api("/administrative-inventories", administrativeRecordSchema, checked.data);
      setText("");
      setFileName("");
      setIdColumn("");
      setFileError("");
      setFileKey(key => key + 1);
      await onImported(record);
    });
  }

  const shownErrors = result?.errors.slice(0, ERROR_DISPLAY_MAX) ?? [];
  const hiddenErrors = (result?.errors.length ?? 0) - shownErrors.length;

  return <Panel title="Import administrator site list" subtitle="Provide the site export from the Power Platform admin center or pac (CSV or JSON).">
    <form className="panel-body" onSubmit={submit}>
      <div className="banner warning"><div><strong>OPERATOR-SUPPLIED — UNVERIFIED</strong>
        <p>This list is not verified discovery. Include inaccessible or excluded sites rather than omitting them. The file is parsed locally in your browser and stored only in the local cockpit.</p></div></div>
      <div className="form-grid">
        <label className="field full">Site export file (.csv, .json, .txt)
          <input key={fileKey} type="file" accept=".csv,.json,.txt" aria-label="Administrator site export file" onChange={event => void chooseFile(event)} />
          {fileName && <small>Loaded {fileName}</small>}
        </label>
        {fileError && <p className="full" role="alert">{fileError}</p>}
        <label className="field full">Or paste the export
          <textarea aria-label="Administrator site export text" rows={6} spellCheck={false} value={text}
            onChange={event => { setText(event.target.value); setFileName(""); setIdColumn(""); }} />
          <small>CSV (comma, semicolon or tab) or a JSON array.</small>
        </label>
      </div>

      {parsed && parsed.columns.length > 0 && <label className="field">Site id column
        <select aria-label="Site id column" value={idColumn} onChange={event => setIdColumn(event.target.value)}>
          <option value="">Choose the column that holds the site ID…</option>
          {parsed.columns.map(column => <option key={column} value={column}>{column}</option>)}
        </select>
        <small>Which column equals the Dataverse website record ID is not verified; choose it explicitly.</small>
      </label>}

      {result && <div className="scope-counts" aria-live="polite">
        <Badge value={result.detectedFormat.toUpperCase()} />
        <span>{result.sites.length} sites</span>
        <span>{enhanced} enhanced</span>
        <span>{result.sites.length - enhanced} standard</span>
      </div>}

      {result && result.errors.length > 0 && <div role="alert">
        <strong>{result.errors.length} {result.errors.length === 1 ? "error" : "errors"} — fix the export before importing</strong>
        <ul>{shownErrors.map((error, index) => <li key={index}>{error.message}</li>)}</ul>
        {hiddenErrors > 0 && <p className="small muted">+{hiddenErrors} more</p>}
      </div>}
      {result && result.warnings.length > 0 && <div>
        <strong>Warnings</strong>
        <ul>{result.warnings.slice(0, ERROR_DISPLAY_MAX).map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        {result.warnings.length > ERROR_DISPLAY_MAX && <p className="small muted">+{result.warnings.length - ERROR_DISPLAY_MAX} more</p>}
      </div>}

      {result && result.sites.length > 0 && <div className="table-wrap">
        <table aria-label="Imported site preview">
          <thead><tr><th>Site ID</th><th>Name</th><th>Data model</th><th>URL</th></tr></thead>
          <tbody>{result.sites.slice(0, PREVIEW_MAX).map((site, index) => <tr key={index}>
            <td>{site.id}</td><td>{site.name}</td><td>{site.dataModel}</td><td>{site.siteUrl ?? ""}</td></tr>)}</tbody>
        </table>
        {result.sites.length > PREVIEW_MAX && <p className="small muted">Showing the first {PREVIEW_MAX} of {result.sites.length} sites.</p>}
      </div>}

      <div className="form-grid">
        <Field name="orgUrl" title="Dataverse organization URL" type="url" required full />
        <label className="field">Environment
          <select name="environment" defaultValue="uat">
            {["dev", "test", "uat", "preprod", "prod"].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="field">Administrative source
          <select name="source" defaultValue="power-platform-admin-center">
            {["power-platform-admin-center", "pac", "other-administrative-source"].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <Field name="capturedAt" title="List captured" type="datetime-local" value={localDateTimeNow()} required />
        <Field name="evidenceReference" title="Private evidence reference" required full
          help="A local reference or record ID only — never credentials or customer records." />
      </div>
      <div className="form-footer">
        <button className="primary" type="submit" disabled={!canImport}>Import administrator site list</button>
      </div>
    </form>
  </Panel>;
}
