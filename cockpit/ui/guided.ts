import { webApiFieldSettings, wildcardFieldSettings } from "../../core/types.ts";
import type { Setting } from "../../core/types.ts";

export type Tone = "good" | "warn" | "bad" | "neutral";
export type HandoffKind = "calls" | "plan" | "setup" | "recollect";

export interface Source { label: string; url: string }
export interface Choice { id: string; label: string; next: string }
export interface QuestionNode {
  kind: "question";
  id: string;
  step: string;
  short: string;
  title: string;
  detail: string;
  choices: Choice[];
  sources: Source[];
}
export interface ResultNode {
  kind: "result";
  id: string;
  tone: Tone;
  title: string;
  summary?: string;
  stayAsIs?: string;
  recommended?: string;
  steps?: string[];
  handoff?: { kind: HandoffKind; label: string };
  continueTo?: string;
  continueLabel?: string;
  sources: Source[];
}
export type GuidedNode = QuestionNode | ResultNode;

const LEARN = "https://learn.microsoft.com/en-us";
const MIGRATE = `${LEARN}/troubleshoot/power-platform/power-pages/migrate-web-api-wildcard`;
const article = (label: string, anchor = ""): Source => ({ label, url: `${MIGRATE}${anchor}` });
const EXEMPTIONS: Source = { label: "Manage exemptions for Power Pages sites", url: `${LEARN}/power-pages/admin/manage-exemptions` };
const DEPRECATION = article("Web API requests fail after wildcard column deprecation");
const CALLERS = article("Determine which columns the site requires", "#2-determine-which-columns-the-site-requires");
const ALLOW_LIST = article("Configure the column allow list", "#3-configure-the-column-allow-list");
const TEST = article("Test the updated configuration", "#4-test-the-updated-configuration");
const DEPLOY = article("Deploy and validate", "#5-deploy-and-validate");
const TROUBLESHOOT = article("Troubleshoot Web API failures after migration", "#troubleshoot-web-api-failures-after-migration");
const TOOLS = article("Use migration tools", "#option-2-use-migration-tools");

export const START = "wildcard";

const nodes: GuidedNode[] = [
  {
    kind: "question", id: START, step: "Q1", short: "Wildcard configured?",
    title: "Does any Webapi/<table>/fields site setting have the value *?",
    detail: "Check every site and every environment, not only the one PortalScope collected.",
    choices: [
      { id: "yes", label: "Yes, at least one setting is *", next: "failing" },
      { id: "no", label: "No, none contains *", next: "not-affected" },
    ],
    sources: [DEPRECATION, article("Identify affected tables", "#1-identify-affected-tables")],
  },
  {
    kind: "result", id: "not-affected", tone: "good", title: "Not affected by this deprecation",
    summary: "This applies to the sites and environments you checked, on the date they were checked. Other sites and environments, including production, are not covered by this answer.",
    stayAsIs: "No impact from the wildcard removal for the sites and environments you checked.",
    recommended: "Nothing to migrate. Check again after any site-settings import or new site deployment.",
    steps: ["Other findings (invalid column names, custom activity, missing display names) are separate. Act on them only when they tie to a failing request."],
    sources: [DEPRECATION],
  },
  {
    kind: "question", id: "failing", step: "Q2", short: "Requests failing?",
    title: "Are Web API requests to those tables failing now?",
    detail: "Microsoft documents that enforcement began on September 14, 2026 and that the wildcard is not supported on any site. PortalScope collects settings and source; it does not observe live requests, so you answer this one.",
    choices: [
      { id: "failing", label: "Yes, requests fail now", next: "failing-now" },
      { id: "extension", label: "They work only because of an extension", next: "extension" },
      { id: "unknown", label: "No failure that I know of, and no extension", next: "not-established" },
    ],
    sources: [DEPRECATION, EXEMPTIONS],
  },
  {
    kind: "result", id: "failing-now", tone: "bad", title: "Failing now", continueTo: "callers", continueLabel: "Plan the migration",
    stayAsIs: "Requests to those tables keep failing, and the features that create, read, update or delete those records stay broken.",
    recommended: "Migrate now. Microsoft documents a one-time, short-term extension on the Manage exemptions page; it only delays enforcement. Check whether it is still available to you.",
    sources: [DEPRECATION, EXEMPTIONS],
  },
  {
    kind: "result", id: "extension", tone: "warn", title: "Working only under an extension", continueTo: "callers", continueLabel: "Plan the migration",
    stayAsIs: "Works until the extension ends, then enforcement applies. The extension does not remove the migration requirement.",
    recommended: "Migrate during the extension.",
    sources: [EXEMPTIONS],
  },
  {
    kind: "result", id: "not-established", tone: "warn", title: "No failure and no extension: not established", continueTo: "callers", continueLabel: "Plan the migration",
    stayAsIs: "Not established. The documented behavior is failure for tables that still use the wildcard, so do not assume it keeps working.",
    recommended: "Confirm that the setting names the table your calls use, check Manage exemptions, test the feature in non-production, then migrate.",
    sources: [DEPRECATION, EXEMPTIONS],
  },
  {
    kind: "question", id: "callers", step: "Q3", short: "Callers known?",
    title: "Do you have the source for every caller of those tables?",
    detail: "That means client-side code and other site components that call the Web API. A scan shows only the files it was given.",
    choices: [
      { id: "yes", label: "Yes, I have all of it", next: "analyze-callers" },
      { id: "no", label: "No, or only some of it", next: "observe-requests" },
    ],
    sources: [CALLERS],
  },
  {
    kind: "result", id: "analyze-callers", tone: "neutral", title: "Analyze the callers", continueTo: "allowlist",
    summary: "List the columns that each caller uses.",
    steps: [
      "Look in response properties, create and update payloads, $select, $filter, $orderby and $expand.",
      "Speed it up with the Power Pages plugin skill /migrate-webapi-selectall or the Security Agent's Data Security prompt, then review the output.",
    ],
    handoff: { kind: "calls", label: "Open call sites in Advanced mode" },
    sources: [CALLERS, TOOLS],
  },
  {
    kind: "result", id: "observe-requests", tone: "neutral", title: "Observe real requests", continueTo: "allowlist",
    summary: "Without all of the source, the requests themselves are the evidence.",
    steps: [
      "In non-production, exercise each feature as each web role (and anonymous, if the site supports it) with the browser developer tools open.",
      "Add only the columns you see used. Never add every column to compensate.",
    ],
    handoff: { kind: "setup", label: "Open connections and sessions in Advanced mode" },
    sources: [CALLERS],
  },
  {
    kind: "question", id: "allowlist", step: "Q4", short: "Allow-list method",
    title: "How will you manage the column allow list?",
    detail: "Choose the method that fits how stable the required columns are.",
    choices: [
      { id: "explicit", label: "An explicit list in the site setting", next: "explicit-list" },
      { id: "view", label: "A system view", next: "system-view" },
      { id: "both", label: "Both", next: "both-methods" },
    ],
    sources: [ALLOW_LIST],
  },
  {
    kind: "result", id: "explicit-list", tone: "neutral", title: "Explicit list", continueTo: "test",
    summary: "Webapi/<table>/fields = col1,col2",
    steps: ["Use column logical names, and the table logical name (account), not the entity set name (accounts)."],
    handoff: { kind: "plan", label: "Review the proposed settings in Advanced mode" },
    sources: [ALLOW_LIST],
  },
  {
    kind: "result", id: "system-view", tone: "neutral", title: "System view", continueTo: "test",
    summary: "A public view named Power Pages Web API Columns, plus Webapi/<table>/UseFieldsFromView = True.",
    steps: [
      "Needs Power Pages site version 9.8.8.x or later.",
      "Related-table columns are not included; lookups use _<column>_value.",
      "View changes can take up to five minutes to reach the Web API.",
    ],
    sources: [ALLOW_LIST],
  },
  {
    kind: "result", id: "both-methods", tone: "neutral", title: "Both methods", continueTo: "test",
    summary: "The Web API uses the columns in the fields setting plus eligible columns from the view. Duplicates count once.",
    sources: [ALLOW_LIST],
  },
  {
    kind: "result", id: "test", tone: "neutral", title: "Test in non-production", continueTo: "missing-column",
    steps: [
      "Create, read, update and delete on every affected feature.",
      "Each relevant web role, and anonymous access if the site supports it.",
      "Inspect failed requests in the browser developer tools.",
      "Confirm that table and column permissions still give the intended access.",
    ],
    sources: [TEST],
  },
  {
    kind: "question", id: "missing-column", step: "Q5", short: "Column missing?",
    title: "Did any request fail because a column is missing?",
    detail: "Use the failed network requests from the test.",
    choices: [
      { id: "yes", label: "Yes, a column is missing", next: "add-column" },
      { id: "no", label: "No", next: "deploy" },
    ],
    sources: [TEST],
  },
  {
    kind: "result", id: "add-column", tone: "neutral", title: "Add only that column", continueTo: "test", continueLabel: "Repeat the test",
    summary: "Add the column to the list or the view, then test again.",
    sources: [TEST],
  },
  {
    kind: "result", id: "deploy", tone: "neutral", title: "Deploy and validate", continueTo: "still-failing",
    steps: [
      "Deploy the site settings (and system views) to each affected environment.",
      "Wait up to five minutes for view changes, then repeat the tests on the deployed site.",
      "Collect again with PortalScope and confirm that no fields setting is *.",
    ],
    handoff: { kind: "recollect", label: "Collect fresh evidence" },
    sources: [DEPLOY],
  },
  {
    kind: "question", id: "still-failing", step: "Q6", short: "Still failing?",
    title: "Are requests still failing after deployment?",
    detail: "Answer from the deployed site, not from a test environment.",
    choices: [
      { id: "yes", label: "Yes, still failing", next: "troubleshoot" },
      { id: "no", label: "No, requests succeed", next: "migrated" },
    ],
    sources: [TROUBLESHOOT],
  },
  {
    kind: "result", id: "troubleshoot", tone: "bad", title: "Troubleshoot",
    steps: [
      "No fields setting still equals *.",
      "Names use the table logical name, not the entity set name.",
      "The allow list covers payloads, responses, $select, $filter, $orderby and $expand.",
      "Webapi/<table>/enabled is True.",
      "The user has the table permissions, web role and column permissions.",
      "On the view path: site 9.8.8.x or later, UseFieldsFromView is True, the view name is exact, and the columns are displayed in the view.",
      "If it persists, capture the failed request and response, the table, the site settings and the repro steps for escalation.",
    ],
    sources: [TROUBLESHOOT],
  },
  {
    kind: "result", id: "migrated", tone: "good", title: "Migrated",
    summary: "The wildcard is gone and an explicit allow list is in place for the tables you migrated.",
    steps: ["Check again after any site-settings import or new site deployment."],
    sources: [DEPLOY],
  },
];

export const GUIDED_NODES: readonly GuidedNode[] = nodes;
const byId = new Map(nodes.map(node => [node.id, node]));
export const nodeById = (id: string): GuidedNode | undefined => byId.get(id);

export interface GuidedStep { node: string; answer?: string }
export interface GuidedState { current: string; trail: GuidedStep[] }
export interface GuidedFlow { state: GuidedState; manual: boolean }
export const initialState = (): GuidedState => ({ current: START, trail: [] });
export const initialFlow = (): GuidedFlow => ({ state: initialState(), manual: false });

export function describeStep(step: GuidedStep): { label: string; answer: string } {
  const node = nodeById(step.node);
  if (node?.kind === "question") {
    return { label: `${node.step}. ${node.short}`, answer: node.choices.find(choice => choice.id === step.answer)?.label ?? "" };
  }
  return { label: node?.title ?? step.node, answer: "" };
}

export function choose(state: GuidedState, choiceId: string): GuidedState {
  const node = nodeById(state.current);
  if (node?.kind !== "question") return state;
  const choice = node.choices.find(item => item.id === choiceId);
  return choice ? { current: choice.next, trail: [...state.trail, { node: node.id, answer: choice.id }] } : state;
}

export function proceed(state: GuidedState): GuidedState {
  const node = nodeById(state.current);
  if (node?.kind !== "result" || !node.continueTo) return state;
  return { current: node.continueTo, trail: [...state.trail, { node: node.id }] };
}

export function back(state: GuidedState): GuidedState {
  const previous = state.trail.at(-1);
  return previous ? { current: previous.node, trail: state.trail.slice(0, -1) } : state;
}

export interface GuidedEvidence {
  recorded: boolean;
  synthetic: boolean;
  site: string;
  environment: string;
  collectedAt: string;
  inventoryRecorded: boolean;
  fieldsSettings: number;
  wildcardTables: string[];
  scanRecorded: boolean;
  sourceFiles: number;
  callSites: number;
}
export interface EvidenceInput {
  mode: "live" | "synthetic";
  target: { name: string; environment: string };
  inventory?: { collectedAt: string; settings: readonly Setting[] } | undefined;
  scan?: { files: readonly unknown[]; calls: readonly unknown[] } | undefined;
}

export function guidedEvidence(mission?: EvidenceInput): GuidedEvidence {
  const fields = webApiFieldSettings(mission?.inventory?.settings ?? []);
  const wildcards = wildcardFieldSettings(fields);
  return {
    recorded: !!mission,
    synthetic: mission?.mode === "synthetic",
    site: mission?.target.name ?? "",
    environment: mission?.target.environment ?? "",
    collectedAt: mission?.inventory?.collectedAt ?? "",
    inventoryRecorded: !!mission?.inventory,
    fieldsSettings: fields.length,
    wildcardTables: wildcards.map(setting => setting.name.split("/")[1] ?? setting.name),
    scanRecorded: !!mission?.scan,
    sourceFiles: mission?.scan?.files.length ?? 0,
    callSites: mission?.scan?.calls.length ?? 0,
  };
}

export interface Suggestion { choice?: string; reason: string }

export function suggest(nodeId: string, evidence: GuidedEvidence): Suggestion | undefined {
  if (!evidence.recorded) return undefined;
  if (nodeId === START) {
    if (!evidence.inventoryRecorded) return undefined;
    if (evidence.wildcardTables.length) return {
      choice: "yes",
      reason: `The recorded inventory has ${evidence.wildcardTables.length} fields setting(s) that contain *: ${evidence.wildcardTables.join(", ")}.`,
    };
    if (!evidence.fieldsSettings) return {
      reason: "The recorded inventory contains no Webapi fields settings. Confirm that the collection was complete before you answer No.",
    };
    return {
      choice: "no",
      reason: `None of the ${evidence.fieldsSettings} recorded fields setting(s) contains *. This covers only the site and environment that were collected.`,
    };
  }
  if (nodeId === "callers") {
    if (!evidence.scanRecorded || !evidence.sourceFiles) return {
      choice: "no",
      reason: "No source files are recorded for this run, so PortalScope cannot show that you have every caller.",
    };
    return {
      reason: `PortalScope scanned ${evidence.sourceFiles} source file(s) and found ${evidence.callSites} Web API call site(s). A scan cannot show that no other callers exist, so answer Yes only if you know this is all of them.`,
    };
  }
  return undefined;
}
