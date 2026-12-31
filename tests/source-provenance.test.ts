import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyAcquisition, validateSourceProvenance, validateSupplementalObservation } from "../cockpit/provenance.ts";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { readSource, sourceUnchanged } from "../cockpit/source.ts";

const binding = {
  sourceHash: "a".repeat(64), orgUrl: "https://org.example.invalid", siteId: "site-1",
  releaseId: "release-1", artifactHash: "b".repeat(64), buildId: "build-1",
};
const declaration = {
  contractVersion: 1, ...binding, acquisition: "operator-local", status: "LINKED",
  evidenceReferences: ["review/one"], recordedAt: "2026-12-12T00:00:00.000Z",
};
const observationBinding = { sourceHash: binding.sourceHash, behaviorHash: "c".repeat(64), behaviorId: "behavior-1" };
const observation = {
  contractVersion: 1, ...observationBinding, method: "GET", entitySet: "fixture_orders",
  columns: { fixture_order: ["fixture_name"] }, responseStatus: 200,
  evidenceReference: "observations/review-one", observedAt: "2026-12-12T00:00:00.000Z",
};

test("G08 sanitized observations bind reviewed source and behavior without proving unvisited branches", () => {
  const result = validateSupplementalObservation(observation, observationBinding);
  assert.equal(result.coverage, "visited-behavior-only");
  assert.equal(result.unvisitedBranches, "UNPROVEN");
  assert.equal(result.platformAttestation, false);
  for (const key of ["sourceHash", "behaviorHash", "behaviorId"] as const) {
    assert.throws(() => validateSupplementalObservation({
      ...observation, [key]: key.endsWith("Hash") ? "d".repeat(64) : "wrong-behavior",
    }, observationBinding), /does not match/);
  }
});

test("G08 observations reject raw requests, credentials, response values and elevation claims", () => {
  for (const changed of [
    { headers: { authorization: "secret" } }, { requestBody: "secret" }, { responseBody: "secret" },
    { url: "https://example.invalid/?token=secret" }, { platformAttestation: true },
    { unvisitedBranches: "PROVEN" }, { columns: { fixture_order: ["private value"] } },
    { evidenceReference: "https://example.invalid/?token=secret" },
    { evidenceReference: "../secrets" }, { observedAt: "yesterday" }, { responseStatus: 999 },
  ]) assert.throws(() => validateSupplementalObservation({ ...observation, ...changed }, observationBinding));
});

test("G03 imported LINKED and self-references are declarations, not corroboration", () => {
  assert.equal(validateSourceProvenance(undefined, binding), undefined);
  assert.equal(validateSourceProvenance(declaration, binding)?.status, "DECLARED");
  assert.equal(validateSourceProvenance(declaration, binding, [{ reference: "review/one", binding }])?.status, "LINKED");
  assert.equal(validateSourceProvenance({ ...declaration, acquisition: "unknown" }, binding)?.status, "UNKNOWN");
  for (const key of ["sourceHash", "orgUrl", "siteId", "releaseId", "artifactHash", "buildId"] as const) {
    const wrong = key.endsWith("Hash") ? "c".repeat(64) : key === "orgUrl" ? "https://wrong.example.invalid" : "wrong";
    assert.equal(validateSourceProvenance({ ...declaration, [key]: wrong }, binding)?.status, "MISMATCH", key);
    assert.equal(validateSourceProvenance(declaration, binding, [{
      reference: "review/one", binding: { ...binding, [key]: wrong },
    }])?.status, "MISMATCH", key);
  }
});

test("G03 strict linkage intake rejects malformed, secret-bearing or extra fields", () => {
  for (const changed of [
    { sourceHash: "not-a-hash" }, { siteId: " " }, { releaseId: "" }, { buildId: "" },
    { recordedAt: "yesterday" }, { token: "secret" }, { orgUrl: "http://org.example.invalid" },
    { orgUrl: "https://user:password@org.example.invalid" }, { orgUrl: "https://org.example.invalid/path" },
  ]) assert.throws(() => validateSourceProvenance({ ...declaration, ...changed }, binding));
  assert.equal(validateSourceProvenance({ ...declaration, orgUrl: `${binding.orgUrl}/` }, binding)?.status, "DECLARED");
});

test("G01 acquisition path hints never trigger downloads or assert deployment", () => {
  for (const [paths, expected] of [
    [["site.website.yml"], "traditional-export"],
    [["package.json", "src\\app.tsx"], "spa-project"],
    [["dist\\app.js"], "compiled-only"],
    [["notes.txt"], "unknown"],
    [["site.website.yml", "package.json", "src\\app.tsx"], "unknown"],
  ] as const) {
    const result = classifyAcquisition(paths);
    assert.equal(result.kind, expected);
    assert.equal(result.automaticDownload, false);
    assert.ok(result.guidance.length > 30);
  }
});

test("G02 manifest fingerprints unsupported additions, edits and removals without exposing content", async () => {
  const root = await mkdtemp(join(process.cwd(), ".gold-source-"));
  try {
    await writeFile(join(root, "site.js"), 'fetch("/_api/fixture_orders?$select=fixture_name")');
    const first = await readSource(root, []);
    assert.equal(await sourceUnchanged(first), true);
    await writeFile(join(root, "component.vue"), "<template>private-source-value</template>");
    assert.equal(await sourceUnchanged(first), false);
    const second = await readSource(root, []);
    assert.ok(second.manifest.some(item => item.path === "component.vue" && item.disposition === "unsupported"));
    assert.ok(!JSON.stringify(second).includes("private-source-value"));
    await writeFile(join(root, "component.vue"), "<template>changed</template>");
    assert.notEqual((await readSource(root, [])).sourceHash, second.sourceHash);
    await rm(join(root, "component.vue"));
    assert.equal((await readSource(root, [])).sourceHash, first.sourceHash);
    await writeFile(join(root, "new.unsupported"), "unknown material");
    assert.notEqual((await readSource(root, [])).sourceHash, first.sourceHash);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("ordinary static files are fingerprinted while suspicious non-script content remains blocked", async () => {
  const root = await mkdtemp(join(process.cwd(), ".gold-source-"));
  try {
    for (const [name, content] of Object.entries({
      "theme.css": "body { color: red }", "logo.png": "fixture",
      "README.md": "Documentation", ".gitignore": "node_modules", "web.json": '{"title":"fixture"}',
    })) await writeFile(join(root, name), content);
    const scan = await readSource(root, []);
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.manifest.length, 5);
    await writeFile(join(root, `.portalscope-${randomUUID()}.tmp`), "interrupted temporary write");
    assert.equal(await sourceUnchanged(scan), true);
    await writeFile(join(root, "web.json"), '{"url":"/_api/fixture_orders"}');
    assert.equal(await sourceUnchanged(scan), false);
    assert.match((await readSource(root, [])).errors[0]!, /possible executable or API content/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("G02 manifest lists boundaries and fingerprints excluded secret metadata and oversized material", async () => {
  const root = await mkdtemp(join(process.cwd(), ".gold-source-"));
  try {
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "node_modules", "ignored.js"), "not traversed");
    await writeFile(join(root, ".env"), "SECRET=never-serialize");
    await writeFile(join(root, "huge.js"), Buffer.alloc(5 * 1024 * 1024 + 1));
    const scan = await readSource(root, []);
    assert.deepEqual(scan.manifest.map(item => item.disposition).sort(), ["excluded-file", "excluded-tree", "oversized"]);
    assert.ok(!JSON.stringify(scan).includes("never-serialize"));
    await writeFile(join(root, ".env"), "SECRET=changed-length");
    assert.notEqual((await readSource(root, [])).sourceHash, scan.sourceHash);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("G02 secret directories and dependency junctions are never traversed", async () => {
  const root = await mkdtemp(join(process.cwd(), ".gold-source-"));
  try {
    await mkdir(join(root, "build"));
    await mkdir(join(root, ".env.private"));
    await writeFile(join(root, "build", "ignored.js"), "const broken = ;");
    await writeFile(join(root, ".env.private", "secret.js"), "never-read-secret-content");
    await symlink(join(root, "build"), join(root, "node_modules"), "junction");
    const scan = await readSource(root, []);
    assert.equal(scan.errors.length, 0);
    assert.equal(scan.files.length, 0);
    assert.deepEqual(scan.manifest.map(item => item.disposition), ["excluded-tree", "excluded-tree", "excluded-tree"]);
    assert.ok(!JSON.stringify(scan).includes("secret.js"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
