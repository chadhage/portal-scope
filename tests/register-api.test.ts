import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { startCockpit } from "../cockpit/server.ts";
import { administrativeInventoryRecordSchema } from "../cockpit/register.ts";
import { Store } from "../cockpit/store.ts";

test("administrative intake persists immutable operator declarations, not authenticated discovery or sign-off", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-register-"));
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
  try {
    const endpoint = `${cockpit.origin}/api/administrative-inventories`;
    const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
    const manifest = {
      contractVersion: 1, orgUrl: "https://fixture.crm.dynamics.com", environment: "uat",
      source: "power-platform-admin-center", capturedAt: "2026-12-12T00:00:00.000Z",
      evidenceReference: "Synthetic administrative inventory fixture; not tenant evidence",
      sites: [{ id: "12345678-1234-e123-b123-123456789abc", name: "Synthetic site", dataModel: "enhanced",
        siteUrl: "https://fixture.powerappsportals.com" }],
    };
    const created = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(manifest) });
    assert.equal(created.status, 201);
    const record = administrativeInventoryRecordSchema.parse(await created.json());
    assert.equal(record.independentVerification, "UNVERIFIED");
    assert.equal(record.manifest.sites[0]?.id, manifest.sites[0]?.id);
    const reopened = new Store(directory);
    assert.deepEqual(await reopened.administrativeInventories(), [record]);
    await assert.rejects(reopened.saveAdministrativeInventory(record), /cannot be overwritten/);
    assert.equal((await fetch(endpoint, { method: "POST", headers,
      body: JSON.stringify({ ...manifest, independentVerification: "PASS" }) })).status, 422);
    assert.equal((await fetch(endpoint, { method: "POST", headers,
      body: JSON.stringify({ ...manifest, orgUrl: "http://localhost" }) })).status, 422);
    for (const id of ["not-a-guid", "12345678-1234-e123-b123-123456789abg"]) {
      assert.equal((await fetch(endpoint, { method: "POST", headers,
        body: JSON.stringify({ ...manifest, sites: [{ ...manifest.sites[0], id }] }) })).status, 422);
    }
    assert.equal((await fetch(endpoint)).status, 401);
    const concurrent = await Promise.all([1, 2].map(index => fetch(endpoint, { method: "POST", headers,
      body: JSON.stringify({ ...manifest, evidenceReference: `Synthetic parallel administrative snapshot ${index}` }) })));
    assert.deepEqual(concurrent.map(response => response.status), [201, 201]);
    const result = await fetch(endpoint, { headers });
    assert.equal(result.status, 200);
    const value = await result.json() as { records: unknown[]; notice: string };
    assert.equal(value.records.length, 3);
    assert.match(value.notice, /not independently authenticated/);
  } finally {
    await cockpit.close();
    await rm(directory, { recursive: true, force: true });
  }
});
