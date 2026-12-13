import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";

const execute = promisify(execFile);
const moduleUrl = pathToFileURL(resolve("tools", "remediation-board.mjs")).href;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "portalscope-board-"));
  const data = join(root, "evidence", "remediation");
  await mkdir(data, { recursive: true });
  await mkdir(join(root, "docs"));
  const cards = [
    { id: "P01", owner: "purple", title: "Bind identity", kind: "local", acceptance: "Wrong org fails." },
    { id: "P02", owner: "purple", title: "Reconcile sites", kind: "local", acceptance: "Omitted site fails." },
    { id: "P03", owner: "purple", title: "Qualify live", kind: "live", acceptance: "Actual pilot record." },
  ];
  await writeFile(join(data, "cards.json"), JSON.stringify({
    columns: ["To do", "In progress", "Done"], policy: { wipLimitPerOwner: 1 }, cards,
  }));
  const run = () => execute(process.execPath, ["--input-type=module", "--eval",
    `import { renderBoard } from ${JSON.stringify(moduleUrl)}; await renderBoard(process.argv[1]);`, root]);
  const write = (name: string, value: unknown) => writeFile(join(data, `${name}.json`), JSON.stringify(value));
  return { root, run, write };
}

test("Kanban Done requires empirical evidence and independent integration acceptance", async () => {
  const { root, run, write } = await fixture();
  try {
    await write("purple", { cards: [{ id: "P01", status: "Done", evidence: ["mock wrong-org regression passed"] }] });
    await run();
    assert.match(await readFile(join(root, "docs", "remediation-kanban.md"), "utf8"), /3 To do; 0 In progress; 0 Done/);
    await write("integration", { accepted: ["P01"] });
    await run();
    const board = await readFile(join(root, "docs", "remediation-kanban.md"), "utf8");
    assert.match(board, /2 To do; 0 In progress; 1 Done/);
    assert.match(board, /mock wrong-org regression passed/);
    const exported = JSON.parse(await readFile(join(root, "evidence", "remediation", "board.json"), "utf8")) as {
      columns: string[]; cards: { id: string; status: string }[];
    };
    assert.deepEqual(exported.columns, ["To do", "In progress", "Done"]);
    assert.equal(exported.cards.find(card => card.id === "P01")?.status, "Done");
    assert.equal(exported.cards.find(card => card.id === "P03")?.status, "To do");
    await write("purple", { cards: [{ id: "P01", status: "Done", evidence: [] }] });
    await assert.rejects(run(), /Done requires evidence: P01/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Kanban enforces one-piece WIP, ownership and real external qualification", async () => {
  const { root, run, write } = await fixture();
  try {
    await write("purple", { cards: [{ id: "P01", status: "In progress" }, { id: "P02", status: "In progress" }] });
    await assert.rejects(run(), /WIP limit exceeded: purple/);
    await write("purple", { cards: [{ id: "G99", status: "To do" }] });
    await assert.rejects(run(), /unowned card/);
    await write("purple", { cards: [{ id: "P01", status: "In progress" }, { id: "P01", status: "To do" }] });
    await assert.rejects(run(), /Duplicate card update/);
    await write("purple", { cards: [{ id: "P03", status: "Done", evidence: ["mock success"] }] });
    await assert.rejects(run(), /External qualification requires a reference/);
    await write("purple", { cards: [{ id: "P01", status: "Blocked" }] });
    await assert.rejects(run(), /Invalid status: P01/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
