# PortalScope remediation Kanban

Columns: **To do -> In progress -> Done**. WIP limit: **one card per owner**. There is no blocked bucket.

Done requires focused empirical evidence and integration acceptance. Live claims also require actual authorized qualification.
External prerequisites remain To do with an explicit next action. A test fixture is never tenant evidence.
No score increase or production sign-off follows automatically from card counts.

Totals: 15 To do; 0 In progress; 37 Done.

Regenerate: `node tools/remediation-board.mjs`. Move cards in the owning lane's JSON report; include evidence before Done. Integration acceptance is recorded separately.

## Agent Purple

| To do | In progress | Done |
| --- | --- | --- |
| P10: Qualify authoritative tenant/environment and hostname bindings |  | P01: Reject cross-organization inventory outcomes |
| P11: Qualify complete site and wildcard discovery for each claimed model |  | P02: Check supplied website hostname identity |
| P12: Qualify applicable column-control collection and effective mappings |  | P03: Reconcile an independent administrative site list |
|  |  | P04: Publish truthful environment denominators |
|  |  | P05: Account for disabled and malformed wildcard settings |
|  |  | P06: Represent column-control collection explicitly |
|  |  | P07: Make snapshot digests deterministic without erasing order |
|  |  | P08: Exercise paginated, denied and partial discovery locally |
|  |  | P09: Document identity and administrative reconciliation intake |

### P01: Reject cross-organization inventory outcomes

- Status: **Done**; evidence class: **local**.
- Done Done: Wrong organization cannot produce complete or wildcard-absent assessment.
- Evidence:
  - Regression rejects same environment/site in another org and missing/invalid org scope; normalized same HTTPS origin accepted.

### P02: Check supplied website hostname identity

- Status: **Done**; evidence class: **local**.
- Done Done: Mismatched or missing required hostname produces explicit unknown identity, not clean scope.
- Evidence:
  - Optional supplied site HTTPS origin binds host; missing, different and path-bearing origins produce explicit unknown site identity.

### P03: Reconcile an independent administrative site list

- Status: **Done**; evidence class: **local**.
- Done Done: Missing, extra, duplicate, excluded and empty site sets retain differences and prevent authoritative completeness.
- Evidence:
  - Pure reconciliation plus strict runtime intake validator preserve missing/extra/duplicate/excluded/empty and hostname differences; provenance/scope downgrade; output never independently attests.

### P04: Publish truthful environment denominators

- Status: **Done**; evidence class: **local**.
- Done Done: Counts distinguish collected, failed, unassessed, excluded and wildcard-present sites; duplicate outcomes cannot inflate completion.
- Evidence:
  - Administrative/discovered listed vs unique counts, union denominator, collected/complete/failed/unassessed/excluded/wildcard-present counts and duplicate/orphan outcome details; no duplicate inflation.

### P05: Account for disabled and malformed wildcard settings

- Status: **Done**; evidence class: **local**.
- Done Done: Fixtures cover disabled tables, duplicate/malformed names and incomplete metadata without hiding observed wildcards.
- Evidence:
  - Collector retains malformed Web API names; shared inspection preserves disabled/duplicate/malformed wildcard observations and incomplete metadata, reports diagnostics rather than suppressing findings.

### P06: Represent column-control collection explicitly

- Status: **Done**; evidence class: **local**.
- Done Done: Missing legacy snapshots stay unknown; known-empty, denied and unsupported controls are distinguishable.
- Evidence:
  - Actual collect emits v1 UNKNOWN authorization/control snapshot; per-site assessment distinguishes legacy, reported-empty, denied and unsupported; imported PASS is UNVERIFIED, never independent attestation.

### P07: Make snapshot digests deterministic without erasing order

- Status: **Done**; evidence class: **local**.
- Done Done: Declared set reordering is stable; meaningful ordered arrays and material security changes alter digests.
- Evidence:
  - securityHash normalizes role/permission/control record membership and declared string sets; preserves opaque nested arrays/reason order and duplicate record multiplicity; excludes observation time, includes material column security. Valid per-site assessments include digest; Yellow/coordinator must import into plan.

### P08: Exercise paginated, denied and partial discovery locally

- Status: **Done**; evidence class: **local**.
- Done Done: Mock transport proves pagination and access failures cannot become no findings; no real endpoints.
- Evidence:
  - Injected credential/fetch discovery and actual collection tested entirely in-process: mixed models, pagination, denied later pages, redirects, malformed/repeated/off-origin links, unavailable metadata and unnamed settings all fail closed. No endpoints/ports/helpers/files used.

### P09: Document identity and administrative reconciliation intake

- Status: **Done**; evidence class: **local**.
- Done Done: Operator can supply evidence with provenance and see that declarations are not independent attestation.
- Evidence:
  - docs\inventory-runbook.md includes strict JSON intake, scope/host identity rules, independent administrative acquisition vs attestation, union denominators, explicit column-control states, digest semantics, coordinator register mapping, and remaining authorized pilot requirements.

### P10: Qualify authoritative tenant/environment and hostname bindings

- Status: **To do**; evidence class: **live**.
- Done Done: Authorized administrator reconciles actual org/environment/site identities and production classification in a pilot.
- Next action: Authorized administrator must reconcile actual organization, environment classification and website hostname bindings in a pilot. No live access authorized in this lane.

### P11: Qualify complete site and wildcard discovery for each claimed model

- Status: **To do**; evidence class: **live**.
- Done Done: Independent admin inventory exactly reconciles paginated standard/enhanced mixed-site results, including inaccessible sites.
- Next action: Authorized administrator must independently reconcile paginated standard/enhanced mixed-site discovery, including inaccessible sites, against an administrative inventory.

### P12: Qualify applicable column-control collection and effective mappings

- Status: **To do**; evidence class: **live**.
- Done Done: Actual Power Pages column profiles or enhanced-authorization column security and role mappings reconcile independently.
- Next action: Establish documented applicable authorization model and supported column/profile/role mappings, then independently reconcile actual controls with authorized read-only collection. No speculative queries.

## Agent Gold

| To do | In progress | Done |
| --- | --- | --- |
| G10: Qualify traditional-site acquisition against deployed source |  | G01: Describe acquisition paths by site type |
| G11: Qualify SPA source/build/artifact/release linkage |  | G02: Record source-manifest omissions and unsupported files |
| G12: Review every real unsupported or no-caller case |  | G03: Validate source-to-release linkage intake |
|  |  | G04: Add a labeled supported-transport scanner corpus |
|  |  | G05: Add a labeled payload and response scanner corpus |
|  |  | G06: Add a labeled OData and dynamic-case corpus |
|  |  | G07: Prove unsupported source cannot look fully analyzed |
|  |  | G08: Bind supplemental observations to reviewed source |
|  |  | G09: Publish supported source and provenance evidence matrix |

### G01: Describe acquisition paths by site type

- Status: **Done**; evidence class: **local**.
- Done Done: Traditional export, SPA original project, compiled-only and unknown inputs are classified without automatic downloads.
- Evidence:
  - tests/source-provenance.test.ts G01

### G02: Record source-manifest omissions and unsupported files

- Status: **Done**; evidence class: **local**.
- Done Done: Manifest exposes excluded/unsupported inputs and changed omissions invalidate freshness rather than silently passing.
- Evidence:
  - tests/source-provenance.test.ts G02
  - tests/cockpit.test.ts source acquisition and collection cases

### G03: Validate source-to-release linkage intake

- Status: **Done**; evidence class: **local**.
- Done Done: Wrong source hash/org/site/release input is rejected or mismatched; local linkage never becomes platform attestation.
- Evidence:
  - tests/source-provenance.test.ts G03

### G04: Add a labeled supported-transport scanner corpus

- Status: **Done**; evidence class: **local**.
- Done Done: Expected calls and columns asserted for common fetch/ajax/safeAjax/SDK and supported wrappers.
- Evidence:
  - tests/scanner-corpus.test.ts G04

### G05: Add a labeled payload and response scanner corpus

- Status: **Done**; evidence class: **local**.
- Done Done: Expected payload/response/lookup/relationship evidence asserted; unsupported consumers remain unresolved.
- Evidence:
  - tests/scanner-corpus.test.ts G05

### G06: Add a labeled OData and dynamic-case corpus

- Status: **Done**; evidence class: **local**.
- Done Done: Select/filter/orderby/expand cases find correct columns; unsupported dynamic constructs remain explicit.
- Evidence:
  - tests/scanner-corpus.test.ts G06

### G07: Prove unsupported source cannot look fully analyzed

- Status: **Done**; evidence class: **local**.
- Done Done: Framework, external, generated and parse-failure examples expose gaps and cannot earn resolved status by omission.
- Evidence:
  - tests/scanner-corpus.test.ts G07

### G08: Bind supplemental observations to reviewed source

- Status: **Done**; evidence class: **local**.
- Done Done: Sanitized observations validate shape and source/behavior binding; unvisited branches are explicitly unproven.
- Evidence:
  - tests/source-provenance.test.ts G08

### G09: Publish supported source and provenance evidence matrix

- Status: **Done**; evidence class: **local**.
- Done Done: Each claimed shape links to corpus and limitations; no framework or acquisition support exceeds actual tests.
- Evidence:
  - docs/source-support.md
  - tests/source-provenance.test.ts G01/G02/G03/G08
  - tests/scanner-corpus.test.ts G04-G07

### G10: Qualify traditional-site acquisition against deployed source

- Status: **To do**; evidence class: **live**.
- Done Done: Authorized pilot links acquired source and configuration to actual target release with independent evidence.
- Next action: Authorized operator must acquire traditional export and independent target configuration/release evidence; no live access attempted.

### G11: Qualify SPA source/build/artifact/release linkage

- Status: **To do**; evidence class: **live**.
- Done Done: Authorized pilot links original project, build, deployed assets, managed solution and deployment run where applicable.
- Next action: Authorized operator must link original SPA project, build, deployed asset digests, solution and deployment run independently; no live access attempted.

### G12: Review every real unsupported or no-caller case

- Status: **To do**; evidence class: **live**.
- Done Done: Release-scoped human review resolves mappings or retirement with evidence; unresolved cases remain unverified.
- Next action: Release owner must review every actual unsupported/no-caller case and supply mappings or retirement evidence; local examples do not qualify real cases.

## Agent Yellow

| To do | In progress | Done |
| --- | --- | --- |
| Y11: Qualify supported standard-site external delivery and recovery |  | Y01: Allow read-only external reconciliation without ETags |
| Y12: Qualify enhanced/SPA approved promotion and effective layers |  | Y02: Preserve release/security warnings through cache retries |
| Y13: Execute real role/record/column/behavior coverage |  | Y03: Include column controls and provenance in plan bindings |
| Y14: Perform authorized production read-only validation |  | Y04: Generate a narrow external change manifest |
|  |  | Y05: Bind external approval to target, artifact and expiry |
|  |  | Y06: Check the relevant snapshot before handoff |
|  |  | Y07: Represent partial and unknown external outcomes truthfully |
|  |  | Y08: Separate verification dimensions and preserve legacy meaning |
|  |  | Y09: Make runtime caller attribution and deny results conservative |
|  |  | Y10: Export versioned redacted evidence and invalidate drifted claims |

### Y01: Allow read-only external reconciliation without ETags

- Status: **Done**; evidence class: **local**.
- Done Done: No-ETag live plan can reconcile externally while every direct live write remains disabled.
- Evidence:
  - node --test --test-name-pattern='no-ETag|writer is disabled' tests\cockpit.test.ts: 2/2 pass; mock reconciliation without ETag, both direct writer paths disabled; coordinator acceptance pending

### Y02: Preserve release/security warnings through cache retries

- Status: **Done**; evidence class: **local**.
- Done Done: Retry/reload/export cannot lose required unverified checks and cannot upgrade live completion.
- Evidence:
  - node --test tests\verification.test.ts: initial cache helper test 1/1 PASS; three cache retries retain mandatory UNVERIFIED warning and mutation attribution
  - Final owned Node suite 29/29 PASS includes 'engine cache retry retains unverified release/security coverage through reload and export': real engine retry loop exercised via mock Runtime and injected no-wait retry clock; exactly two probes, one mandatory warning, complete=false; coordinator acceptance pending

### Y03: Include column controls and provenance in plan bindings

- Status: **Done**; evidence class: **local**.
- Done Done: Material security/release/source changes alter plan bindings; legacy absence never implies qualification.
- Evidence:
  - node --test --test-name-pattern='plan bindings' tests\cockpit.test.ts: 1/1 PASS; 'plan bindings preserve optional qualification, normalize sets, and retain ordered views'
  - Final owned suite 29/29 PASS also covers strict optional Gold source manifest round-trip and material fingerprint binding; optional qualification schemas round-trip, security/release changes invalidate, set reorder stable and view order significant; npm run typecheck PASS; coordinator acceptance pending

### Y04: Generate a narrow external change manifest

- Status: **Done**; evidence class: **local**.
- Done Done: Versioned settings-only handoff contains exact target, values, evidence and artifact digest; no broad upload or permissions edits.
- Evidence:
  - node --test tests\delivery.test.ts: 1/1 pass; strict settings-only manifest exact target/value/evidence and digest; broad properties/wildcard after/tamper/stale plan rejected; typecheck pass; coordinator acceptance pending

### Y05: Bind external approval to target, artifact and expiry

- Status: **Done**; evidence class: **local**.
- Done Done: Wrong target/plan/artifact, stale or revoked approval and missing production confirmation fail locally.
- Evidence:
  - node --test tests\delivery.test.ts: initial 2/2 PASS; 'approval is short-lived exact-target plan artifact scoped and revocable' rejects wrong target/plan/artifact, expired/overlong/revoked approval and missing production HANDOFF confirmation
  - Final owned suite 29/29 PASS includes actual engine draft/approve/revoke/prepare persistence; typecheck PASS; coordinator acceptance pending

### Y06: Check the relevant snapshot before handoff

- Status: **Done**; evidence class: **local**.
- Done Done: Sibling setting/view/security/provenance drift rejects the handoff; residual manual race and non-atomicity are explicit.
- Evidence:
  - node --test --test-name-pattern='handoff' tests\delivery.test.ts tests\cockpit.test.ts: 2/2 pass; fresh sibling drift rejects; views/security/provenance drift rejects; persisted approval and read-only preflight; typecheck pass; coordinator acceptance pending

### Y07: Represent partial and unknown external outcomes truthfully

- Status: **Done**; evidence class: **local**.
- Done Done: Declared, corroborated, partial/conflict/unknown outcomes persist and never auto-retry or claim automated application.
- Evidence:
  - node --test --test-name-pattern='external|handoff' tests\cockpit.test.ts tests\delivery.test.ts: 6/6 pass; actual engine declaration/persistence/restart/read-only partial reconciliation; unknown on interrupted recovery, idempotent exact duplicate, replacement rejected, zero writes; typecheck pass; coordinator acceptance pending

### Y08: Separate verification dimensions and preserve legacy meaning

- Status: **Done**; evidence class: **local**.
- Done Done: Read-back, provenance, security, runtime and sign-off do not collapse into full verified; legacy records downgrade conservatively.
- Evidence:
  - node --test tests\verification.test.ts: initial 2/2 PASS; 'configuration PASS cannot collapse unknown legacy security release runtime or sign-off dimensions'
  - node --test --test-name-pattern='synthetic missions|no-ETag' tests\cockpit.test.ts: 2/2 PASS; legacy missing dimensions downgrade, imported PASS/LINKED never attest platform and live complete=false; typecheck PASS; coordinator acceptance pending

### Y09: Make runtime caller attribution and deny results conservative

- Status: **Done**; evidence class: **local**.
- Done Done: One shared-route POST cannot prove two callers; generic errors/expired sessions are not column-policy passes.
- Evidence:
  - typecheck pass; verification Node tests 3/3; fresh npm run build pass after browser-safe schema split; targeted portal-verification.spec.ts 4/4 pass using in-memory route transport, including two shared-route callers and generic/expired denials; initial build exposed and fixed Node import in browser schema path; coordinator acceptance pending

### Y10: Export versioned redacted evidence and invalidate drifted claims

- Status: **Done**; evidence class: **local**.
- Done Done: Report includes missing dimensions and integrity semantics; fresh material drift cannot reuse affected evidence.
- Evidence:
  - node --test --test-name-pattern='fresh metadata|v1 export|synthetic missions' tests\cockpit.test.ts: 3/3 PASS after correcting URL/path redaction and nested attribute handling
  - 'fresh metadata drift invalidates prior runtime claims even when approved values still match' proves registered-target and fresh metadata drift invalidate old probes despite matched setting values
  - 'v1 export redacts secrets local paths unrelated values and declares integrity scope' covers nested credentials, unrelated setting values, URL/query credentials, paths, source roots, original object preservation and existing CLI v1 integrity verification
  - Final npm run typecheck PASS; node --test tests\cockpit.test.ts tests\delivery.test.ts tests\verification.test.ts 29/29 PASS; fresh npm run build PASS; targeted mocked browser suite 4/4 PASS; coordinator acceptance pending

### Y11: Qualify supported standard-site external delivery and recovery

- Status: **To do**; evidence class: **live**.
- Done Done: Authorized pilot applies only approved changes and rehearses conflict/partial/recovery without wildcard rollback.
- Next action: Authorized isolated nonproduction standard-site pilot must apply exact reviewed settings and rehearse conflict, partial and explicit-config recovery without wildcard rollback.

### Y12: Qualify enhanced/SPA approved promotion and effective layers

- Status: **To do**; evidence class: **live**.
- Done Done: Authorized pilot verifies approved managed artifact, dependencies, target layers and exact effective read-back.
- Next action: Authorized enhanced/SPA pilot must independently verify approved managed artifact, dependencies, effective layers and exact read-back.

### Y13: Execute real role/record/column/behavior coverage

- Status: **To do**; evidence class: **live**.
- Done Done: Authorized isolated nonproduction CRUD, allow/deny and feature journeys satisfy a release-bound matrix with identity corroboration.
- Next action: Authorized isolated nonproduction pilot must corroborate identities and execute release-bound role/record/column/behavior CRUD allow/deny matrix.

### Y14: Perform authorized production read-only validation

- Status: **To do**; evidence class: **live**.
- Done Done: Actual approved production release is reconciled read-only; nonproduction mutations are linked but never called production execution.
- Next action: Authorized production operator must reconcile actual approved release read-only and link separately approved nonproduction mutation evidence.

## Agent Cyan

| To do | In progress | Done |
| --- | --- | --- |
| C07: Add repeatable clean-checkout release validation CI |  | C01: Show a registered-target environment register |
| C11: Validate business-user clone and ZIP installation on clean Windows |  | C02: Separate configuration, release, security and runtime outcomes in UI |
| C12: Obtain the repository owner's license decision |  | C03: Explain manual-only handoff and recovery at point of use |
| C13: Measure pilot manual touches and independent usability |  | C04: Publish a model/site/auth/version support matrix |
| C14: Independently re-score the exact qualified release |  | C05: Publish operator permissions and role-separated runbooks |
|  |  | C06: Publish privacy, retention and recovery procedures |
|  |  | C08: Test keyboard and responsive critical workflows |
|  |  | C09: Publish independent pilot and evidence checklist |
|  |  | C10: Publish maintenance and private security-reporting guidance |

### C01: Show a registered-target environment register

- Status: **Done**; evidence class: **local**.
- Done Done: UI shows declared target denominators and missing/failed/unsupported/unverified scope without claiming admin discovery.
- Evidence:
  - cockpit/ui/App.tsx: registered-only denominator from state.targets, latest live summary per registered target, explicit missing/failed/unsupported-known/detail-unknown/independent-unverified counts; /state?history=all requested; only selected latest details inspected; synthetic excluded.
  - npm run typecheck PASS; npm run build PASS; npm run runtime -- cockpit.spec.ts --grep registered-only PASS (1/1). Local dynamic-port fixture only; optional v1 unsupported snapshot supplied by mocked detail response because snapshot backend schema drops it.
  - Initial validation caught nonexistent Scan.complete and a fixture validity issue; fixed. First Playwright Windows path selector found no tests; basename selector used successfully.

### C02: Separate configuration, release, security and runtime outcomes in UI

- Status: **Done**; evidence class: **local**.
- Done Done: Live CONFIG_VERIFIED is scoped and all absent evidence remains visibly unverified.
- Evidence:
  - cockpit/ui/App.tsx: five visible dimensions separate scoped configuration read-back, source/release intake, role/table comparison plus column-control collection, runtime denominator, and independent sign-off. Missing legacy evidence stays unknown; LINKED intake and collected PASS never confer independent coverage; synthetic panel says simulation.
  - npm run typecheck PASS; fresh npm run build PASS; npm run runtime -- cockpit.spec.ts --grep "legacy live CONFIG_VERIFIED" PASS (1/1). Tests exercise legacy downgrade and mock v1 LINKED/PASS intake without upgrade. Initial expected runtime denominator corrected to include existing conservative legacy UNVERIFIED check.

### C03: Explain manual-only handoff and recovery at point of use

- Status: **Done**; evidence class: **local**.
- Done Done: Operator sees what external declaration proves and next steps for partial/unknown results; no live-approval implication.
- Evidence:
  - cockpit/ui/App.tsx: live Change plans contains always-visible manual handoff/recovery guidance, independent reviewer/deployer separation, exact target/hash/values, drift recollection, non-atomic residual race, no broad upload, and explicit partial/conflict/unknown stop with no automatic retry or wildcard rollback. Declaration explains statement-only semantics.
  - npm run typecheck PASS; fresh npm run build PASS; npm run runtime -- cockpit.spec.ts --grep "live plans expose" PASS (1/1). Browser verifies manual guidance and existing external-verify planHash/confirmed request; POST intercepted locally, no live application.

### C04: Publish a model/site/auth/version support matrix

- Status: **Done**; evidence class: **local**.
- Done Done: Documented current capability distinguishes local tests, unsupported and unqualified live paths, including preview authorization.
- Evidence:
  - docs/support-matrix.md adds independent data-model/site-acquisition/authorization axes, explicitly separates enhanced authorization preview from enhanced data model, distinguishes traditional/original SPA/compiled-only scope, documents engine and view-version boundaries, local evidence entry points versus live unknown, registered-only/selected-detail limits and production NO-GO.
  - README.md links matrix and registered-scope limits while preserving existing user content. Documentation reviewed against package engines, audit rules, optional core v1 schemas and current local runtime fixtures; no tenant/version certification claimed. Node v22.24.0, npm 10.9.9 observed locally. Documentation-only; no additional runtime validation needed.

### C05: Publish operator permissions and role-separated runbooks

- Status: **Done**; evidence class: **local**.
- Done Done: Named operator/reviewer/deployer roles and steps cover source intake through external delivery and sign-off.
- Evidence:
  - docs/operator-runbook.md: actor/least-privilege matrix without invented exact tenant grants; separate administrator, collection operator/source custodian, reviewer, deployer/approver, runtime business verifier and sign-off authority. Steps cover source intake, independent denominator, optional declared admin-intake semantics, caller review, manual model-specific delivery, scoped read-back and independent sign-off.
  - README.md and CONTRIBUTING.md link guidance without reverting existing setup/disclaimer content. Documentation reviewed against existing UI actions, target credential/source inputs and external-verify declaration; no tenant login/change, grant, contact or live acceptance claimed.
  - Reopened after coordinator update, then documented authenticated immutable /api/environment-assessments comparison with authoritative:false and historical GET; local provenance-check/observation-check expected/candidate syntax, imported LINKED-to-DECLARED downgrade and nonzero mismatch semantics. Reviewed against coordinator-supplied integration contract; those new backend/CLI commands were not executed in Cyan's older isolated snapshot.

### C06: Publish privacy, retention and recovery procedures

- Status: **Done**; evidence class: **local**.
- Done Done: Private state, evidence sanitization, safe deletion, session expiry and approved explicit-config recovery are explained.
- Evidence:
  - docs/operator-runbook.md: actual default/custom state locations, stored source/mission/session/CLI/recovery-key sensitivity, no application encryption/automatic retention/expiry guarantee, least retention and sanitized-copy digest rules, explicit session-expiry handling, safe stop-and-delete only owned state, external credential-cache caveats and locked-tab reopen recovery.
  - Manual explicit-config forward recovery forbids wildcard rollback and automated retry. README/CONTRIBUTING link lifecycle guidance; narrow public evidence/remediation JSON exception is distinguished from private tenant evidence. Documentation reviewed against Store, server key/CLI handling and runtime storage paths; no credentials or private tenant evidence recorded.

### C07: Add repeatable clean-checkout release validation CI

- Status: **To do**; evidence class: **local**.
- Done Done: CI runs typecheck, Node suite, fresh build and isolated Chromium using pinned install and records results.
- Evidence:
  - .github/workflows/local-validation.yml configures fresh Windows checkout with Node 24 stable (supported engine), npm ci, typecheck, Node suite, fresh dist build, Chromium install and full isolated Playwright run, logs/JUnit/HTML/failure artifacts with 14-day retention. Read-only contents permission; checkout credentials not persisted; no tenant secrets.
  - Local Node/YAML structural check PASS: unique-key parsing, contents:read, Windows runner, Node24, complete command sequence and always-upload artifact step. CONTRIBUTING explains exact-revision run inspection and limits. External CI and dependency/browser installation were NOT executed locally.
- Next action: Configuration and local structure checks exist, but Done requires an actual exact-revision CI run with clean installation, Node/browser validation, and retained artifacts. No remote CI run is authorized or claimed in this local session.

### C08: Test keyboard and responsive critical workflows

- Status: **Done**; evidence class: **local**.
- Done Done: Isolated browser tests cover new register/status/manual flow without horizontal overflow or hidden controls.
- Evidence:
  - runtime/cockpit.spec.ts adds keyboard Tab/Enter/Space traversal through register inspection, conservative dimensions, manual-plan guidance, external note/confirmation and mocked declaration submit at 1280px and 320px. Checks focus reachability, submit viewport/footer separation, no document horizontal overflow, no live approval button and only expected intercepted external-verify POSTs.
  - Test state now uses a unique project-local .cyan-cockpit-ui-* directory and dynamic port 0; afterAll closes owned server and removes state. cockpit/ui/style.css adds responsive denominator list spacing without branding redesign.
  - npm run typecheck PASS; fresh npm run build PASS; npm run runtime -- cockpit.spec.ts PASS 9/9 including existing synthetic, source review, theme, footer, lock/reopen and new status/register/keyboard tests. Rollup emitted existing dependency annotation warnings only. No live endpoint, independent operator or real pilot evidence.

### C09: Publish independent pilot and evidence checklist

- Status: **Done**; evidence class: **local**.
- Done Done: Pilot scripts specify denominator reconciliation, release binding, delivery/read-back, role/column journeys and missing-evidence dispositions.
- Evidence:
  - docs/pilot-checklist.md is explicitly an unexecuted protocol: independent clean-Windows clone/ZIP script; unique administrative denominator reconciliation and missing/extra/duplicate/excluded/inaccessible states; traditional/SPA source-build-artifact-release chain; approved manual delivery/read-back/partial recovery; role/record/column/behavior allow-deny matrix; production read-only; blank actual-touch/time/approval/intervention measurement table; owner license decision and independent exact-release re-score gates.
  - README/CONTRIBUTING link the checklist. Documentation review confirms every example metric is Unmeasured/Not run and no actual operator/pilot result or score increase is asserted. C11-C14 remain To do with explicit next actions.

### C10: Publish maintenance and private security-reporting guidance

- Status: **Done**; evidence class: **local**.
- Done Done: Support limitations, responsible reporting route without invented contacts and reproducible release evidence are documented.
- Evidence:
  - SECURITY.md documents conditional GitHub private reporting only when enabled; otherwise owner must configure/publish an approved private route before details are shared. No invented contact, license grant, SLA or platform support. Maintenance requires exact revision/lock/build evidence and actual CI results; owner/legal license decision stays open.
  - Existing README.md, CONTRIBUTING.md and docs/index.html preserve user content and link matrix/runbook/pilot/security guidance. Microsite retains existing branding, disclaimer and no-license statement; new guidance is tested at 320px/light and 1280px/dark, including keyboard skip behavior and no document overflow.
  - Final npm run typecheck PASS; fresh npm run build PASS; npm run runtime -- cockpit.spec.ts microsite.spec.ts PASS 10/10 (19.5s), local dynamic-port/mock/file-only evidence. An earlier typecheck caught an optional tuple destructuring type in the new link test; fixed with readonly tuple inference. Workflow local YAML/structure check PASS; external CI not run.

### C11: Validate business-user clone and ZIP installation on clean Windows

- Status: **To do**; evidence class: **external**.
- Done Done: Independent first-time operator completes prerequisites, launch/reopen, synthetic export and recovery without maintainer intervention.
- Next action: Coordinator recruits an independent first-time Windows operator on a clean machine to test clone and ZIP prerequisites, launch/reopen, synthetic export and recovery without maintainer assistance.

### C12: Obtain the repository owner's license decision

- Status: **To do**; evidence class: **external**.
- Done Done: Owner/legal approves use and distribution terms; approved license and notices are published without an agent inventing rights.
- Next action: Repository OWNER/legal decides and publishes approved license and notices; no license grant is inferred or invented.

### C13: Measure pilot manual touches and independent usability

- Status: **To do**; evidence class: **live**.
- Done Done: Independent operator completes a mixed-site pilot; timed touches and critical approvals are recorded with no bypasses.
- Next action: Authorized independent pilot operator records actual timed manual touches, critical approvals and mixed-site usability outcomes; mocks cannot satisfy this card.

### C14: Independently re-score the exact qualified release

- Status: **To do**; evidence class: **external**.
- Done Done: Independent reviewer reviews evidence for every category and hard gate; 95+ never awarded from mock evidence or documentation alone.
- Next action: Independent reviewer re-scores the exact qualified release against every category and hard gate after missing live evidence and owner decisions are resolved; keep production NO-GO and score unchanged.
