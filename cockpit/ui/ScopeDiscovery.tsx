import { useState } from "react";
import { discoverySnapshotSchema } from "../scope-contract.ts";
import type { DiscoverySnapshot } from "../scope-contract.ts";
import type { AdministrativeRecord } from "./scope-api.ts";
import { api, Icon, Panel } from "./shared.tsx";
import type { OperationRunner } from "./shared.tsx";

export interface ScopeDiscoveryProps {
  busy: string;
  run: OperationRunner;
  // The selected administrative list; its orgUrl and environment scope the discovery. Undefined = nothing selected.
  inventory: AdministrativeRecord | undefined;
  // Persisted snapshots for that org and environment, newest first.
  snapshots: DiscoverySnapshot[];
  // "" = no snapshot bound to the review.
  selectedSnapshotId: string;
  onSelect: (snapshotId: string) => void;
  // Called after POST /api/discovery-snapshots returned the persisted snapshot.
  onCaptured: (snapshot: DiscoverySnapshot) => Promise<void>;
}

const statusText = (status: string) => status.toUpperCase();

export function ScopeDiscovery({ busy, run, inventory, snapshots, selectedSnapshotId, onSelect, onCaptured }: ScopeDiscoveryProps) {
  const [credential, setCredential] = useState<"azure-cli" | "default">("azure-cli");
  const [tenantId, setTenantId] = useState("");
  const selected = snapshots.find(snapshot => snapshot.id === selectedSnapshotId);
  const trimmedTenant = tenantId.trim();

  return <Panel title="Fresh read-only discovery" subtitle="Compare the administrative list with what the organization reports.">
    <p>
      Running discovery reads website metadata from the selected list's Dataverse organization using your Azure credential.
      It writes nothing to the tenant. The result is stored as a local snapshot that is operator-run and not authenticated by PortalScope.
    </p>
    {inventory
      ? <p>Target: <strong>{inventory.manifest.orgUrl}</strong> ({inventory.manifest.environment})</p>
      : <div className="banner"><Icon name="alert" /><p>Select an administrative site list first; discovery runs against that list's organization and environment.</p></div>}
    <div className="form-grid">
      <label className="field">Credential strategy
        <select aria-label="Discovery credential strategy" value={credential} onChange={event => setCredential(event.target.value === "default" ? "default" : "azure-cli")}>
          <option value="azure-cli">Private Azure CLI profile</option>
          <option value="default">Configured default Azure credential</option>
        </select>
      </label>
      <label className="field">Tenant ID (optional)
        <input aria-label="Discovery tenant ID" value={tenantId} onChange={event => setTenantId(event.target.value)} />
        <small>Use for an explicit Azure CLI tenant.</small>
      </label>
    </div>
    <p>
      <button type="button" disabled={!!busy || !inventory} onClick={() => {
        if (!inventory) return;
        void run("Running read-only site discovery (this can take a while)", async () => {
          const snapshot = await api("/discovery-snapshots", discoverySnapshotSchema, {
            orgUrl: inventory.manifest.orgUrl, environment: inventory.manifest.environment, credential,
            ...(trimmedTenant ? { tenantId: trimmedTenant } : {}),
          });
          await onCaptured(snapshot);
        });
      }}><Icon name="radar" />Run read-only discovery</button>
    </p>
    <label className="field">Discovery snapshot
      <select aria-label="Discovery snapshot" value={selectedSnapshotId} onChange={event => onSelect(event.target.value)}>
        <option value="">No snapshot (do not bind discovery)</option>
        {snapshots.map(snapshot => <option key={snapshot.id} value={snapshot.id}>
          {statusText(snapshot.status)} / {snapshot.sites.length} sites / {snapshot.capturedAt}
        </option>)}
      </select>
    </label>
    {selected && <div aria-label="Selected discovery snapshot details">
      <p>
        <span className={`badge ${selected.status === "complete" ? "good" : "warn"}`}>{statusText(selected.status)}</span>{" "}
        captured {selected.capturedAt}
      </p>
      <h3>Models queried</h3>
      <ul>
        {selected.modelsQueried.length === 0 && <li>No data model was queried.</li>}
        {selected.modelsQueried.map(model => <li key={model.dataModel}>
          {model.dataModel}: {model.status}, {model.recordsRead} records read, pagination {model.paginationComplete ? "complete" : "incomplete"}
        </li>)}
      </ul>
      <h3>Sites by data model</h3>
      <ul>
        {(["standard", "enhanced"] as const).map(model => <li key={model}>
          {model}: {selected.sites.filter(site => site.dataModel === model).length}
        </li>)}
      </ul>
      {selected.reasons.length > 0 && <>
        <h3>Reasons</h3>
        <ul>{selected.reasons.map((reason, index) => <li key={`${index}:${reason}`}>{reason}</li>)}</ul>
      </>}
      {selected.status !== "complete" && <div className="banner"><Icon name="alert" />
        <p>An incomplete snapshot cannot support a "no sites missing" result. Run discovery again once every data model can be fully read.</p></div>}
    </div>}
  </Panel>;
}
