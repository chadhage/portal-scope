import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ZodError } from "zod";
import { Store } from "../cockpit/store.ts";
import type { AdministrativeInventoryRecord } from "../cockpit/register.ts";
import { DISCOVERY_SOURCE, SCOPE_CONTRACT_VERSION, SIGN_OFF_STATEMENT } from "../cockpit/scope-contract.ts";
import type { DiscoverySnapshot, DispositionRecord, ScopeSignOff } from "../cockpit/scope-contract.ts";

const now = "2026-12-23T12:00:00.000Z";
const orgUrl = "https://fixture.crm.dynamics.com";
type DispositionInput = Omit<DispositionRecord, "sequence" | "contractVersion">;

const inventory = (): AdministrativeInventoryRecord => ({
  id: randomUUID(), receivedAt: now, independentVerification: "UNVERIFIED",
  manifest: {
    contractVersion: 1, orgUrl, environment: "uat",
    source: "power-platform-admin-center", capturedAt: now, evidenceReference: "Synthetic fixture; not tenant evidence",
    sites: [{ id: "12345678-1234-e123-b123-123456789abc", name: "Synthetic site", dataModel: "enhanced" }],
  },
});
const snapshot = (overrides: Partial<DiscoverySnapshot> = {}): DiscoverySnapshot => ({
  contractVersion: SCOPE_CONTRACT_VERSION, id: randomUUID(), capturedAt: now, orgUrl, environment: "uat",
  source: DISCOVERY_SOURCE, status: "complete",
  modelsQueried: [
    { dataModel: "standard", status: "read", recordsRead: 1, paginationComplete: true },
    { dataModel: "enhanced", status: "read", recordsRead: 1, paginationComplete: true },
  ],
  reasons: [],
  sites: [{ id: "site-one", name: "One", dataModel: "standard" }, { id: "site-two", name: "Two", dataModel: "enhanced" }],
  ...overrides,
});
const disposition = (administrativeInventoryId: string): DispositionInput => ({
  id: randomUUID(), administrativeInventoryId,
  disposition: {
    site: { id: "site-one", dataModel: "standard" }, difference: "missing-from-registration", kind: "inaccessible",
    reason: "The owning team has not granted access yet.", recordedBy: "operator", recordedAt: now,
  },
});
const signOff = (administrativeInventoryId: string, discoverySnapshotId?: string): ScopeSignOff => ({
  contractVersion: SCOPE_CONTRACT_VERSION, id: randomUUID(), administrativeInventoryId,
  ...(discoverySnapshotId ? { discoverySnapshotId } : {}),
  approverName: "Approver", approverRole: "Owner", statement: SIGN_OFF_STATEMENT, signedAt: now, scopeDigest: "a".repeat(64),
});

async function workspace(t: { after(callback: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-scope-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new Store(directory);
  await store.initialize();
  return { directory, store };
}
const noTemporaryFiles = async (directory: string) =>
  assert.deepEqual((await readdir(directory)).filter(name => name.endsWith(".tmp")), []);

test("snapshots saved with the same capturedAt become strictly increasing per organization and environment", async t => {
  const { directory, store } = await workspace(t);
  const [a, b, c] = [snapshot(), snapshot(), snapshot()];
  const other = snapshot({ environment: "prod" });
  const storedA = await store.saveDiscoverySnapshot(a);
  const storedB = await store.saveDiscoverySnapshot(b);
  const storedOther = await store.saveDiscoverySnapshot(other);
  const storedC = await store.saveDiscoverySnapshot({ ...c, capturedAt: "2026-12-23T11:00:00.000Z" });
  assert.equal(storedA.capturedAt, now);
  assert.equal(storedB.capturedAt, "2026-12-23T12:00:00.001Z");
  assert.equal(storedC.capturedAt, "2026-12-23T12:00:00.002Z");
  assert.equal(storedOther.capturedAt, now);
  // The same ordering the server uses: capturedAt, then id.
  const newest = (await new Store(directory).discoverySnapshots()).filter(row => row.environment === "uat")
    .sort((x, y) => y.capturedAt.localeCompare(x.capturedAt) || y.id.localeCompare(x.id))[0]!;
  assert.equal(newest.id, c.id);
});

test("snapshots saved concurrently with one capturedAt are all distinct and ordered", async t => {
  const { store } = await workspace(t);
  await Promise.all(Array.from({ length: 6 }, () => store.saveDiscoverySnapshot(snapshot())));
  const times = (await store.discoverySnapshots()).map(row => row.capturedAt);
  assert.equal(new Set(times).size, 6);
});

test("a disposition may record its snapshot, which must exist", async t => {
  const { store } = await workspace(t);
  const administrative = inventory();
  await store.saveAdministrativeInventory(administrative);
  const saved = snapshot();
  await store.saveDiscoverySnapshot(saved);
  const stored = await store.appendDisposition({ ...disposition(administrative.id), discoverySnapshotId: saved.id });
  assert.equal(stored.discoverySnapshotId, saved.id);
  await assert.rejects(store.appendDisposition({ ...disposition(administrative.id), discoverySnapshotId: randomUUID() }),
    /referenced discovery snapshot does not exist/);
});

test("discovery snapshots are append-only, serialized and validated on write and read", async t => {
  const { directory, store } = await workspace(t);
  assert.deepEqual(await store.discoverySnapshots(), []);
  const records = Array.from({ length: 12 }, () => snapshot());
  await Promise.all(records.map(record => store.saveDiscoverySnapshot(record)));
  const saved = await new Store(directory).discoverySnapshots();
  assert.deepEqual(saved.map(row => row.id).sort(), records.map(row => row.id).sort());

  await assert.rejects(store.saveDiscoverySnapshot({ ...records[0]! }), /cannot be overwritten/);
  await assert.rejects(store.saveDiscoverySnapshot({ ...snapshot(), id: "not-a-uuid" }), ZodError);
  assert.equal((await store.discoverySnapshots()).length, records.length);
  await noTemporaryFiles(directory);

  const file = join(directory, "discovery-snapshots.json");
  const stored = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>[];
  await writeFile(file, JSON.stringify([...stored, { ...stored[0], id: "tampered" }]));
  await assert.rejects(store.discoverySnapshots(), ZodError);
  await assert.rejects(store.saveDiscoverySnapshot(snapshot()), ZodError);
});

test("a discovery snapshot cannot claim more than was read", async t => {
  const { store } = await workspace(t);
  const standardOnly = [{ dataModel: "standard" as const, status: "read" as const, recordsRead: 1, paginationComplete: true }];
  const unavailable = [
    ...standardOnly, { dataModel: "enhanced" as const, status: "metadata-unavailable" as const, recordsRead: 0, paginationComplete: false },
  ];
  const onlyStandardSite = [{ id: "site-one", name: "One", dataModel: "standard" as const }];
  await assert.rejects(store.saveDiscoverySnapshot(snapshot({ modelsQueried: standardOnly, sites: onlyStandardSite })), /fully read/);
  await assert.rejects(store.saveDiscoverySnapshot(snapshot({ modelsQueried: unavailable, sites: onlyStandardSite })), /fully read/);
  await assert.rejects(store.saveDiscoverySnapshot(snapshot({
    modelsQueried: [
      { dataModel: "standard", status: "read", recordsRead: 1, paginationComplete: true },
      { dataModel: "enhanced", status: "read", recordsRead: 1, paginationComplete: false },
    ],
  })), /fully read/);
  await assert.rejects(store.saveDiscoverySnapshot(snapshot({ sites: onlyStandardSite })), /recordsRead does not match/);
  await assert.rejects(store.saveDiscoverySnapshot(
    snapshot({ status: "incomplete", modelsQueried: unavailable, sites: onlyStandardSite, reasons: [] })), /must state why/);
  await assert.rejects(store.saveDiscoverySnapshot({ ...snapshot(), contractVersion: undefined } as unknown as DiscoverySnapshot), ZodError);
  await assert.rejects(store.saveDiscoverySnapshot({ ...snapshot(), status: "verified" } as unknown as DiscoverySnapshot), ZodError);
  await assert.rejects(store.saveDiscoverySnapshot({ ...snapshot(), source: "pac-admin" } as unknown as DiscoverySnapshot), ZodError);
  await assert.rejects(store.saveDiscoverySnapshot({ ...snapshot(), authoritative: true } as unknown as DiscoverySnapshot), ZodError);
  assert.deepEqual(await store.discoverySnapshots(), []);

  const honest = snapshot({
    status: "incomplete", modelsQueried: unavailable, sites: onlyStandardSite,
    reasons: ["The enhanced website model (mspp_website) was not readable, so no enhanced sites were discovered."],
  });
  await store.saveDiscoverySnapshot(honest);
  assert.deepEqual(await store.discoverySnapshots(), [honest]);
});

test("appendDisposition assigns unique contiguous sequences under 20 parallel appends", async t => {
  const { directory, store } = await workspace(t);
  const administrative = inventory();
  await store.saveAdministrativeInventory(administrative);
  const inputs = Array.from({ length: 20 }, () => disposition(administrative.id));
  const returned = await Promise.all(inputs.map(input => store.appendDisposition(input)));

  const expected = Array.from({ length: 20 }, (_, index) => index + 1);
  assert.deepEqual(returned.map(row => row.sequence).sort((a, b) => a - b), expected);
  assert.ok(returned.every(row => row.contractVersion === SCOPE_CONTRACT_VERSION));
  const persisted = await new Store(directory).dispositions();
  assert.deepEqual(persisted.map(row => row.sequence), expected);
  assert.deepEqual(new Set(persisted.map(row => row.id)), new Set(inputs.map(row => row.id)));
  for (const row of returned) assert.deepEqual(persisted.find(stored => stored.id === row.id), row);
  await noTemporaryFiles(directory);
});

test("appendDisposition continues from the highest sequence anywhere in the file", async t => {
  const { directory, store } = await workspace(t);
  const administrative = inventory();
  await store.saveAdministrativeInventory(administrative);
  const first = await store.appendDisposition(disposition(administrative.id));
  const second = await store.appendDisposition(disposition(administrative.id));
  assert.deepEqual([first.sequence, second.sequence], [1, 2]);

  await writeFile(join(directory, "scope-dispositions.json"), JSON.stringify([{ ...second, sequence: 7 }, first]));
  assert.equal((await new Store(directory).appendDisposition(disposition(administrative.id))).sequence, 8);
});

test("appendDisposition rejects overwrites, unknown inventories, caller-assigned fields and invalid records", async t => {
  const { directory, store } = await workspace(t);
  const administrative = inventory();
  await store.saveAdministrativeInventory(administrative);
  const input = disposition(administrative.id);
  await store.appendDisposition(input);

  await assert.rejects(store.appendDisposition({ ...input }), /cannot be overwritten/);
  await assert.rejects(store.appendDisposition(disposition(randomUUID())), /administrative inventory does not exist/);
  await assert.rejects(store.appendDisposition({ ...disposition(administrative.id), sequence: 99 } as unknown as DispositionInput), ZodError);
  await assert.rejects(store.appendDisposition({ ...disposition(administrative.id), contractVersion: 1 } as unknown as DispositionInput), ZodError);
  const invalid = disposition(administrative.id);
  await assert.rejects(store.appendDisposition({ ...invalid, disposition: { ...invalid.disposition, kind: "duplicate" } }), ZodError);
  await assert.rejects(store.appendDisposition({ ...disposition(administrative.id), id: "not-a-uuid" }), ZodError);
  assert.equal((await store.dispositions()).length, 1);

  const unreferenced = await workspace(t);
  await assert.rejects(unreferenced.store.appendDisposition(disposition(randomUUID())), /does not exist/);
  assert.deepEqual(await unreferenced.store.dispositions(), []);

  const file = join(directory, "scope-dispositions.json");
  const stored = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>[];
  await writeFile(file, JSON.stringify([{ ...stored[0], sequence: 0 }]));
  await assert.rejects(store.dispositions(), ZodError);
  await assert.rejects(store.appendDisposition(disposition(administrative.id)), ZodError);
});

test("scope sign-offs are append-only and must reference stored evidence", async t => {
  const { directory, store } = await workspace(t);
  const administrative = inventory();
  const discovery = snapshot();
  await store.saveAdministrativeInventory(administrative);
  await store.saveDiscoverySnapshot(discovery);

  const records = Array.from({ length: 10 }, (_, index) => signOff(administrative.id, index % 2 ? discovery.id : undefined));
  await Promise.all(records.map(record => store.saveScopeSignOff(record)));
  assert.deepEqual((await new Store(directory).scopeSignOffs()).map(row => row.id).sort(), records.map(row => row.id).sort());

  await assert.rejects(store.saveScopeSignOff({ ...records[0]! }), /cannot be overwritten/);
  await assert.rejects(store.saveScopeSignOff(signOff(randomUUID())), /administrative inventory does not exist/);
  await assert.rejects(store.saveScopeSignOff(signOff(administrative.id, randomUUID())), /discovery snapshot does not exist/);
  await assert.rejects(store.saveScopeSignOff({ ...signOff(administrative.id), id: "not-a-uuid" }), ZodError);
  await assert.rejects(store.saveScopeSignOff({ ...signOff(administrative.id), scopeDigest: "short" }), ZodError);
  assert.equal((await store.scopeSignOffs()).length, records.length);

  const file = join(directory, "scope-signoffs.json");
  const stored = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>[];
  await writeFile(file, JSON.stringify([...stored, { ...stored[0], id: "tampered" }]));
  await assert.rejects(store.scopeSignOffs(), ZodError);
});

test("scope records share one write queue with administrative inventories", async t => {
  const { store } = await workspace(t);
  const administrative = inventory();
  const discovery = snapshot();
  const [, , decision] = await Promise.all([
    store.saveAdministrativeInventory(administrative), store.saveDiscoverySnapshot(discovery),
    store.appendDisposition(disposition(administrative.id)), store.saveScopeSignOff(signOff(administrative.id, discovery.id)),
  ]);
  assert.equal(decision.sequence, 1);
  assert.deepEqual((await store.administrativeInventories()).map(row => row.id), [administrative.id]);
  assert.deepEqual((await store.discoverySnapshots()).map(row => row.id), [discovery.id]);
  assert.equal((await store.dispositions()).length, 1);
  assert.equal((await store.scopeSignOffs()).length, 1);
});

test("scopeEvidence gathers only the records for one inventory and its organization", async t => {
  const { store } = await workspace(t);
  assert.equal(await store.scopeEvidence(randomUUID()), undefined);

  const administrative = inventory();
  const other = inventory();
  await store.saveAdministrativeInventory(administrative);
  await store.saveAdministrativeInventory(other);
  const matching = snapshot();
  const sameOrigin = snapshot({ orgUrl: `${orgUrl}/` });
  const otherEnvironment = snapshot({ environment: "prod" });
  const otherOrg = snapshot({ orgUrl: "https://other.crm.dynamics.com" });
  for (const record of [matching, sameOrigin, otherEnvironment, otherOrg]) await store.saveDiscoverySnapshot(record);
  const mine = await store.appendDisposition(disposition(administrative.id));
  await store.appendDisposition(disposition(other.id));
  const approval = signOff(administrative.id, matching.id);
  await store.saveScopeSignOff(approval);
  await store.saveScopeSignOff(signOff(other.id));

  const evidence = await store.scopeEvidence(administrative.id);
  assert.deepEqual(evidence?.inventory, administrative);
  assert.deepEqual(evidence?.discoverySnapshots.map(row => row.id), [matching.id, sameOrigin.id]);
  assert.deepEqual(evidence?.dispositions, [mine]);
  assert.deepEqual(evidence?.signOffs, [approval]);
});
