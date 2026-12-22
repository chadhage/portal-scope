import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory, scan, setFields } from "../fixtures/factory.ts";
import {
  GUIDED_NODES, START, back, choose, describeStep, guidedEvidence, initialState, nodeById, proceed, suggest,
} from "../cockpit/ui/guided.ts";
import type { EvidenceInput, GuidedState } from "../cockpit/ui/guided.ts";

const mission = (overrides: Partial<EvidenceInput> = {}): EvidenceInput => ({
  mode: "live", target: { name: "Contoso portal", environment: "uat" }, inventory: inventory(), scan: scan(), ...overrides,
});
const withWildcard = () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "*");
  return inv;
};

test("every guided node is reachable and every route leads somewhere that exists", () => {
  const reached = new Set<string>();
  const queue = [START];
  while (queue.length) {
    const id = queue.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    const node = nodeById(id);
    assert.ok(node, `${id} must exist`);
    if (node.kind === "question") {
      assert.ok(node.choices.length >= 2, `${id} needs at least two choices`);
      queue.push(...node.choices.map(choice => choice.next));
    } else if (node.continueTo) queue.push(node.continueTo);
  }
  assert.deepEqual([...reached].sort(), GUIDED_NODES.map(node => node.id).sort());
  assert.equal(new Set(GUIDED_NODES.map(node => node.id)).size, GUIDED_NODES.length);
  const terminals = GUIDED_NODES.filter(node => node.kind === "result" && !node.continueTo).map(node => node.id);
  assert.deepEqual(terminals.sort(), ["migrated", "not-affected", "troubleshoot"]);
});

test("situations state both options and nothing else, without scores or a third option", () => {
  for (const node of GUIDED_NODES) {
    if (node.kind === "result" && (node.stayAsIs || node.recommended)) {
      if (node.stayAsIs) assert.ok(node.stayAsIs.length > 20, `${node.id} stay-as-is`);
      if (node.recommended) assert.ok(node.recommended.length > 20, `${node.id} recommended`);
    }
    assert.ok(node.sources.length > 0, `${node.id} cites a source`);
    for (const source of node.sources) assert.match(source.url, /^https:\/\/learn\.microsoft\.com\/en-us\//);
  }
  for (const id of ["failing-now", "extension", "not-established"]) {
    const node = nodeById(id);
    assert.ok(node?.kind === "result" && node.stayAsIs && node.recommended, `${id} states both options`);
  }
  assert.doesNotMatch(JSON.stringify(GUIDED_NODES), /\bRPN\b|FMEA|3\. Alternative/);
  const failing = nodeById("failing-now");
  assert.ok(failing?.kind === "result");
  assert.match(failing.recommended ?? "", /one-time, short-term extension.*only delays enforcement.*still available/);
});

test("choosing, proceeding and going back walk the tree and stay put on invalid input", () => {
  let state: GuidedState = initialState();
  assert.equal(back(state), state);
  assert.equal(proceed(state), state);
  assert.equal(choose(state, "maybe"), state);
  state = choose(state, "yes");
  assert.deepEqual(state, { current: "failing", trail: [{ node: "wildcard", answer: "yes" }] });
  assert.equal(proceed(state), state);
  state = proceed(choose(state, "failing"));
  assert.equal(state.current, "callers");
  assert.equal(choose(state, "no").current, "observe-requests");
  assert.equal(choose({ current: "nowhere", trail: [] }, "yes").current, "nowhere");
  assert.equal(proceed({ current: "nowhere", trail: [] }).current, "nowhere");
  assert.equal(proceed({ current: "migrated", trail: [] }).current, "migrated");
  assert.deepEqual(back(state), { current: "failing-now", trail: [{ node: "wildcard", answer: "yes" }, { node: "failing", answer: "failing" }] });
});

test("the whole migration can be walked, including the add-a-column loop", () => {
  let state = initialState();
  for (const answer of ["yes", "unknown"]) state = proceed(choose(state, answer));
  state = choose(state, "yes");
  state = proceed(state);
  state = proceed(choose(state, "view"));
  assert.equal(state.current, "test");
  state = proceed(state);
  assert.equal(state.current, "missing-column");
  state = proceed(choose(state, "yes"));
  assert.equal(state.current, "test");
  state = proceed(proceed(state));
  assert.equal(state.current, "missing-column");
  state = proceed(choose(state, "no"));
  assert.equal(state.current, "still-failing");
  assert.equal(choose(state, "yes").current, "troubleshoot");
  assert.equal(choose(state, "no").current, "migrated");
});

test("the answer trail is described in plain words", () => {
  const state = proceed(choose(choose(initialState(), "yes"), "failing"));
  assert.deepEqual(state.trail.map(describeStep), [
    { label: "Q1. Wildcard configured?", answer: "Yes, at least one setting is *" },
    { label: "Q2. Requests failing?", answer: "Yes, requests fail now" },
    { label: "Failing now", answer: "" },
  ]);
  assert.deepEqual(describeStep({ node: "wildcard", answer: "other" }), { label: "Q1. Wildcard configured?", answer: "" });
  assert.deepEqual(describeStep({ node: "gone" }), { label: "gone", answer: "" });
});

test("evidence reports what was recorded and never invents it", () => {
  assert.deepEqual(guidedEvidence(), {
    recorded: false, synthetic: false, site: "", environment: "", collectedAt: "", inventoryRecorded: false,
    fieldsSettings: 0, wildcardTables: [], scanRecorded: false, sourceFiles: 0, callSites: 0,
  });
  const inv = withWildcard();
  const found = guidedEvidence(mission({ mode: "synthetic", inventory: inv }));
  assert.equal(found.synthetic, true);
  assert.equal(found.site, "Contoso portal");
  assert.equal(found.collectedAt, inv.collectedAt);
  assert.deepEqual(found.wildcardTables, ["fixture_order"]);
  assert.ok(found.fieldsSettings >= 1);
  assert.ok(found.sourceFiles >= 1 && found.callSites >= 1);
  const bare = guidedEvidence(mission({ inventory: undefined, scan: undefined }));
  assert.equal(bare.recorded, true);
  assert.equal(bare.inventoryRecorded, false);
  assert.equal(bare.scanRecorded, false);
});

test("suggestions answer only what the recorded evidence can support", () => {
  assert.equal(suggest("wildcard", guidedEvidence()), undefined);
  assert.equal(suggest("callers", guidedEvidence()), undefined);
  assert.equal(suggest("failing", guidedEvidence(mission())), undefined);

  const yes = suggest("wildcard", guidedEvidence(mission({ inventory: withWildcard() })));
  assert.equal(yes?.choice, "yes");
  assert.match(yes?.reason ?? "", /fixture_order/);

  const clean = inventory();
  setFields(clean, "fixture_order", "id,name");
  const no = suggest("wildcard", guidedEvidence(mission({ inventory: clean })));
  assert.equal(no?.choice, "no");
  assert.match(no?.reason ?? "", /only the site and environment that were collected/);

  const empty = suggest("wildcard", guidedEvidence(mission({ inventory: { ...inventory(), settings: [] } })));
  assert.equal(empty?.choice, undefined);
  assert.match(empty?.reason ?? "", /Confirm that the collection was complete/);

  const none = suggest("callers", guidedEvidence(mission({ scan: undefined })));
  assert.equal(none?.choice, "no");
  const noFiles = suggest("callers", guidedEvidence(mission({ scan: { ...scan(), files: [] } })));
  assert.equal(noFiles?.choice, "no");
  const some = suggest("callers", guidedEvidence(mission()));
  assert.equal(some?.choice, undefined);
  assert.match(some?.reason ?? "", /cannot show that no other callers exist/);
});
