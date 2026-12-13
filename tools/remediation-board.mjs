import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = resolve(root, "evidence", "remediation");
const owners = ["purple", "gold", "yellow", "cyan"];

async function optionalJson(filename) {
  try { return JSON.parse(await readFile(filename, "utf8")); }
  catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function renderBoard(base = root) {
  const data = resolve(base, "evidence", "remediation");
  const catalog = JSON.parse(await readFile(resolve(data, "cards.json"), "utf8"));
  if (catalog.policy.wipLimitPerOwner !== 1) throw new Error("The board requires a one-card WIP limit.");
  for (const card of catalog.cards) {
    if (!owners.includes(card.owner)) throw new Error(`Unknown card owner: ${card.id}`);
    if (!["local", "live", "external"].includes(card.kind)) throw new Error(`Unknown evidence class: ${card.id}`);
  }
  const acceptance = await optionalJson(resolve(data, "integration.json"));
  const activity = await optionalJson(resolve(data, "activity.json"));
  const accepted = new Set(acceptance?.accepted ?? []);
  const seen = new Set();
  const cards = [];
  for (const owner of owners) {
    const report = await optionalJson(resolve(data, `${owner}.json`)) ?? activity?.[owner];
    const updates = new Map((report?.cards ?? []).map(card => [card.id, card]));
    if (updates.size !== (report?.cards ?? []).length) throw new Error(`Duplicate card update: ${owner}`);
    let active = 0;
    for (const card of catalog.cards.filter(item => item.owner === owner)) {
      if (seen.has(card.id)) throw new Error(`Duplicate card: ${card.id}`);
      seen.add(card.id);
      const update = updates.get(card.id);
      if (update && !catalog.columns.includes(update.status)) throw new Error(`Invalid status: ${card.id}`);
      if (update?.status === "Done" && (!Array.isArray(update.evidence) || !update.evidence.length)) {
        throw new Error(`Done requires evidence: ${card.id}`);
      }
      if (card.kind !== "local" && update?.status === "Done" && !update.qualificationReference) {
        throw new Error(`External qualification requires a reference: ${card.id}`);
      }
      let status = update?.status ?? "To do";
      if (status === "Done" && !accepted.has(card.id)) status = "To do";
      if (status === "In progress") active++;
      cards.push({
        ...card, status, evidence: update?.evidence ?? [],
        nextAction: status === "Done" ? "" : acceptance?.pending?.[card.id] ?? update?.nextAction ??
          (update?.status === "Done" ? "Review and verify the submitted increment on the integration baseline." :
            card.kind === "local" ? "Take this card when the owner has no active card." :
              "Schedule the authorized external qualification or owner decision; do not simulate its completion."),
      });
    }
    if (active > catalog.policy.wipLimitPerOwner) throw new Error(`WIP limit exceeded: ${owner}`);
    for (const id of updates.keys()) if (!catalog.cards.some(card => card.id === id && card.owner === owner)) {
      throw new Error(`Report contains an unowned card: ${owner}/${id}`);
    }
  }
  for (const id of accepted) if (!cards.some(card => card.id === id && card.status === "Done")) {
    throw new Error(`Accepted card is not evidenced Done: ${id}`);
  }
  const lines = [
    "# PortalScope remediation Kanban", "",
    "Columns: **To do -> In progress -> Done**. WIP limit: **one card per owner**. There is no blocked bucket.", "",
    "Done requires focused empirical evidence and integration acceptance. Live claims also require actual authorized qualification.",
    "External prerequisites remain To do with an explicit next action. A test fixture is never tenant evidence.",
    "No score increase or production sign-off follows automatically from card counts.", "",
    `Totals: ${cards.filter(card => card.status === "To do").length} To do; ${cards.filter(card => card.status === "In progress").length} In progress; ${cards.filter(card => card.status === "Done").length} Done.`, "",
    "Regenerate: `node tools/remediation-board.mjs`. Move cards in the owning lane's JSON report; include evidence before Done. Integration acceptance is recorded separately.", "",
  ];
  for (const owner of owners) {
    const lane = cards.filter(card => card.owner === owner);
    lines.push(`## Agent ${owner[0].toUpperCase()}${owner.slice(1)}`, "", "| To do | In progress | Done |", "| --- | --- | --- |");
    const buckets = catalog.columns.map(column => lane.filter(card => card.status === column));
    for (let index = 0; index < Math.max(...buckets.map(bucket => bucket.length)); index++) {
      lines.push(`| ${buckets.map(bucket => bucket[index] ? `${bucket[index].id}: ${bucket[index].title}` : "").join(" | ")} |`);
    }
    lines.push("");
    for (const card of lane) {
      lines.push(`### ${card.id}: ${card.title}`, "", `- Status: **${card.status}**; evidence class: **${card.kind}**.`,
        `- Done Done: ${card.acceptance}`);
      if (card.evidence.length) {
        lines.push("- Evidence:");
        for (const entry of card.evidence) lines.push(`  - ${typeof entry === "string" ? entry : JSON.stringify(entry)}`);
      }
      if (card.nextAction) lines.push(`- Next action: ${card.nextAction}`);
      lines.push("");
    }
  }
  await writeFile(resolve(base, "docs", "remediation-kanban.md"), lines.join("\n").trimEnd() + "\n");
  await writeFile(resolve(data, "board.json"), JSON.stringify({
    contractVersion: 1, columns: catalog.columns, wipLimitPerOwner: 1, cards,
  }, null, 2) + "\n");
  return { cards };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { cards } = await renderBoard();
  console.log(`Rendered ${cards.length} cards from ${directory}.`);
}
