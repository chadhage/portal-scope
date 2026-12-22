import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Mission, MissionSummary, Target } from "../types.ts";
import { back, choose, describeStep, guidedEvidence, initialFlow, initialState, nodeById, proceed, suggest } from "./guided.ts";
import type { GuidedFlow, GuidedState, HandoffKind, QuestionNode, ResultNode, Tone } from "./guided.ts";

export type AdvancedTab = "calls" | "plan" | "setup";

export interface GuidedModeProps {
  targets: Target[];
  missions: MissionSummary[];
  mission: Mission | null;
  selectedId: string;
  busy: string;
  flow: GuidedFlow;
  onFlow: (flow: GuidedFlow) => void;
  onSelect: (id: string) => void;
  onCollect: (target: Target) => void;
  onSynthetic: () => void;
  onConnect: () => void;
  onAdvanced: (tab: AdvancedTab) => void;
}

const running = ["QUEUED", "COLLECTING", "SCANNING", "PLANNING", "APPLYING", "VERIFYING"];
const toneLabel: Record<Tone, string> = { good: "Outcome", warn: "Needs attention", bad: "Needs attention now", neutral: "Step" };
const dateText = (value: string) => value ? new Date(value).toLocaleDateString() : "not recorded";
const Pill = ({ tone = "", children }: { tone?: string; children: string }) => <span className={`badge ${tone}`}>{children}</span>;

export function GuidedMode({ targets, missions, mission, selectedId, busy, flow, onFlow, onSelect, onCollect, onSynthetic, onConnect, onAdvanced }: GuidedModeProps) {
  const guided = flow.state;
  const manual = flow.manual;
  const setGuided = (state: GuidedState) => onFlow({ state, manual });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  const stage = manual || selectedId ? "questions" : "start";
  useEffect(() => {
    if (mounted.current) headingRef.current?.focus();
    else mounted.current = true;
  }, [guided.current, stage]);

  const fresh = !manual && mission?.id === selectedId ? mission : null;
  const loading = !manual && !!selectedId && !fresh;
  const evidence = guidedEvidence(fresh ?? undefined);
  const node = nodeById(guided.current);

  function chooseRun(id: string) {
    onFlow(initialFlow()); onSelect(id);
  }
  function changeEvidence() {
    onFlow(initialFlow()); onSelect("");
  }
  function handoff(kind: HandoffKind) {
    if (kind !== "recollect") { onAdvanced(kind); return; }
    setGuided(initialState());
    if (fresh?.mode === "synthetic") onSynthetic();
    else if (fresh) onCollect(fresh.target);
  }

  const heading = <div className="page-heading"><div><p className="eyebrow">Guided mode</p>
    <h1 ref={stage === "start" ? headingRef : undefined} tabIndex={-1}>Is your site affected by the Web API wildcard change?</h1>
    <p>Answer a few questions. PortalScope pre-selects the answers its collected evidence supports, and you confirm each one. Every outcome shows what happens if you do nothing and what is recommended.</p></div></div>;

  if (stage === "start") return <div className="guided">{heading}
    <section className="panel" aria-label="Use collected evidence"><div className="panel-header"><div><h2>Start from a connected website</h2>
      <p>Use the latest run, or collect fresh read-only evidence first.</p></div></div>
      <div className="panel-body guided-list">
        {targets.map(target => {
          const latest = missions.find(row => row.mode === "live" && row.target.id === target.id);
          return <div className="guided-row" key={target.id}>
            <div><strong>{target.name}</strong> <Pill tone={target.environment === "prod" ? "bad" : ""}>{target.environment}</Pill>
              <p className="small muted">{latest ? `Latest run ${dateText(latest.updatedAt)}: ${latest.status.replaceAll("_", " ")}, ${latest.wildcards} wildcard setting(s) flagged, ${latest.calls} call site(s) found.` : "No run recorded yet."}</p></div>
            <div className="actions">
              {latest && <button className="primary" disabled={!!busy} onClick={() => chooseRun(latest.id)}>Use latest run</button>}
              <button disabled={!!busy} onClick={() => onCollect(target)}>Collect fresh evidence</button></div></div>;
        })}
        {!targets.length && <p className="muted">No website is connected yet.</p>}
        <div className="actions"><button disabled={!!busy} onClick={onConnect}>Connect a website</button>
          <button className="ghost" disabled={!!busy} onClick={onSynthetic}>Try the synthetic example</button></div>
      </div></section>
    <section className="panel" aria-label="Answer without evidence"><div className="panel-header"><div><h2>Or answer from what you already know</h2>
      <p>No PortalScope evidence is used and nothing is pre-selected.</p></div>
      <button onClick={() => onFlow({ state: initialState(), manual: true })}>Start the questions</button></div></section>
  </div>;

  return <div className="guided">{heading}
    <div className="guided-evidence" role="region" aria-label="Evidence in use">
      {manual ? <p>Answering without PortalScope evidence.</p> : loading ? <p role="status">Loading the selected run...</p> : <div>
        <strong>{evidence.site}</strong> <Pill tone={evidence.environment === "prod" ? "bad" : ""}>{evidence.environment}</Pill>
        {evidence.synthetic && <> <Pill tone="accent">SYNTHETIC</Pill></>}
        <p className="small muted">Collected {dateText(evidence.collectedAt)}. {evidence.inventoryRecorded
          ? `${evidence.fieldsSettings} Web API fields setting(s), ${evidence.wildcardTables.length} with *.` : "No inventory recorded yet."} {evidence.scanRecorded
          ? `${evidence.sourceFiles} source file(s), ${evidence.callSites} call site(s) scanned.` : "No source scan recorded yet."}</p></div>}
      <button className="ghost" onClick={changeEvidence}>{manual ? "Add evidence" : "Change evidence"}</button>
    </div>
    {evidence.synthetic && <div className="banner info"><div><strong>SYNTHETIC TRAINING / NOT LIVE EVIDENCE</strong>
      <p>This run uses fabricated metadata and code. Nothing here describes a real website.</p></div></div>}
    {fresh && running.includes(fresh.status) && <div className="banner" role="status"><p>Collection is still running ({fresh.status}). Suggestions appear as evidence is recorded.</p></div>}
    <div className="guided-body">
      <nav aria-label="Your answers so far"><h2 className="eyebrow">Your path</h2>
        <ol className="guided-trail">{guided.trail.map((step, index) => {
          const done = describeStep(step);
          return <li key={index}><span>{done.label}</span>{done.answer && <strong>{done.answer}</strong>}</li>;
        })}<li className="current" aria-current="step"><span>{node?.kind === "question" ? `${node.step}. ${node.short}` : node?.title}</span></li></ol>
      </nav>
      <section className={`panel guided-card${node?.kind === "result" ? ` tone-${node.tone}` : ""}`}>
        {node?.kind === "question" && <Question node={node} suggestion={suggest(node.id, evidence)} headingRef={headingRef}
          pick={id => setGuided(choose(guided, id))} />}
        {node?.kind === "result" && <Result node={node} headingRef={headingRef} hasRun={!!fresh} busy={!!busy}
          go={() => setGuided(proceed(guided))} handoff={handoff} restart={() => setGuided(initialState())} />}
        <div className="guided-footer"><button className="ghost" disabled={!guided.trail.length} onClick={() => setGuided(back(guided))}>Back</button>
          <button className="ghost" disabled={!guided.trail.length} onClick={() => setGuided(initialState())}>Start over</button></div>
      </section>
    </div>
  </div>;
}

function Sources({ node }: { node: QuestionNode | ResultNode }) {
  return <p className="small guided-sources">Microsoft Learn: {node.sources.map((source, index) => <span key={source.url}>
    {index > 0 && " / "}<a href={source.url} target="_blank" rel="noreferrer">{source.label}</a></span>)}</p>;
}

function Question({ node, suggestion, headingRef, pick }: {
  node: QuestionNode; suggestion: ReturnType<typeof suggest>; headingRef: RefObject<HTMLHeadingElement | null>; pick: (id: string) => void;
}) {
  return <div className="panel-body"><p className="eyebrow">Question {node.step.slice(1)}</p>
    <h2 ref={headingRef} tabIndex={-1}>{node.title}</h2><p className="muted">{node.detail}</p>
    {suggestion && <p className="guided-reason"><strong>What PortalScope found: </strong>{suggestion.reason}</p>}
    <div className="guided-choices" role="group" aria-label="Choose an answer">{node.choices.map(choice => <button key={choice.id}
      className={`choice${suggestion?.choice === choice.id ? " suggested" : ""}`} onClick={() => pick(choice.id)}>
      <span>{choice.label}</span>{suggestion?.choice === choice.id && <Pill tone="accent">Suggested by PortalScope evidence</Pill>}</button>)}</div>
    <Sources node={node} /></div>;
}

function Result({ node, headingRef, hasRun, busy, go, handoff, restart }: {
  node: ResultNode; headingRef: RefObject<HTMLHeadingElement | null>; hasRun: boolean; busy: boolean;
  go: () => void; handoff: (kind: HandoffKind) => void; restart: () => void;
}) {
  const bridge = node.handoff && (node.handoff.kind === "setup" || hasRun) ? node.handoff : undefined;
  return <div className="panel-body"><p className="eyebrow">{toneLabel[node.tone]}</p>
    <h2 ref={headingRef} tabIndex={-1}>{node.title}</h2>
    {node.summary && <p className="muted">{node.summary}</p>}
    {node.stayAsIs && node.recommended && <div className="guided-options">
      <section><h3>1. Staying as-is and doing nothing</h3><p>{node.stayAsIs}</p></section>
      <section><h3>2. Recommended action</h3><p>{node.recommended}</p></section></div>}
    {node.steps && <ul className="guided-steps">{node.steps.map(step => <li key={step}>{step}</li>)}</ul>}
    <div className="actions">
      {node.continueTo && <button className="primary" onClick={go}>{node.continueLabel ?? "Continue"}</button>}
      {!node.continueTo && <button className="primary" onClick={restart}>Start over</button>}
      {bridge && <button disabled={busy} onClick={() => handoff(bridge.kind)}>{bridge.label}</button>}
    </div>
    <Sources node={node} /></div>;
}
