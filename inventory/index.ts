import { XMLParser, XMLValidator } from "fast-xml-parser";

export async function chooseDataModel(
  requested: "standard" | "enhanced" | undefined,
  probe: (logicalName: string) => Promise<boolean>,
): Promise<"standard" | "enhanced"> {
  if (requested) {
    if (!await probe(requested === "standard" ? "adx_website" : "mspp_website")) {
      throw new Error(`The requested ${requested} website record was not found.`);
    }
    return requested;
  }
  const [standard, enhanced] = await Promise.all([probe("adx_website"), probe("mspp_website")]);
  if (standard && enhanced) throw new Error("Website data model is ambiguous: both website records are present.");
  if (!standard && !enhanced) throw new Error("Website data model is unavailable: neither website record is present.");
  return standard ? "standard" : "enhanced";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseViewColumns(layoutXml: string): string[] {
  if (/<!\s*DOCTYPE\b/i.test(layoutXml)) throw new Error("DOCTYPE is not permitted in layout XML.");
  const validation = XMLValidator.validate(layoutXml);
  if (validation !== true) throw new Error(`Invalid layout XML: ${validation.err.msg}`);
  const parsed: unknown = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    processEntities: false,
  }).parse(layoutXml);
  const columns = new Set<string>();
  const related = (attributes: Record<string, unknown>, primary: string | undefined, checkEntity: boolean): boolean =>
    Object.entries(attributes).some(([key, value]) => {
      const name = key.replace(/^@_/, "").toLowerCase();
      if (["alias", "relationship", "link-entity", "linkentity"].includes(name)) {
        return typeof value === "string" && value.trim().length > 0;
      }
      if (checkEntity && ["entityname", "entity"].includes(name)) {
        return typeof value === "string" && value.trim().length > 0 && value !== primary;
      }
      return ["related", "isrelated"].includes(name) && !["", "0", "false"].includes(String(value).trim().toLowerCase());
    });
  const visit = (nodes: unknown, inGrid: boolean, inRow: boolean, primary?: string): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!isRecord(node)) continue;
      const attributes = isRecord(node[":@"]) ? node[":@"] : {};
      for (const [tag, children] of Object.entries(node)) {
        const name = tag.toLowerCase();
        if ([":@", "#text", "filter", "order", "sort", "link-entity", "linkentity"].includes(name)) continue;
        if (related(attributes, primary, name !== "grid")) continue;
        if (name === "cell" && inGrid && inRow) {
          const column = attributes["@_name"];
          if (typeof column === "string" && /^[a-z_][a-z\d_]*$/i.test(column)) columns.add(column);
        } else {
          const entity = attributes["@_entityname"] ?? attributes["@_entity"];
          visit(children, inGrid || name === "grid", inRow || (inGrid && name === "row"),
            name === "grid" && typeof entity === "string" ? entity : primary);
        }
      }
    }
  };
  visit(parsed, false, false);
  return [...columns];
}
