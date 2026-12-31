# Contributor guide

Use the [manual setup instructions](./README.md#manual-setup) before changing code. For local use on Windows, follow the [Windows quick start](./README.md#windows-quick-start): double-click the launcher for automatic prerequisite setup and launch. `& ".\Start PortalScope.cmd" --check` is an optional inspection-only mode. Playwright Chromium is optional for synthetic training, but required for browser tests.

Review the [disclaimer](./DISCLAIMER.md) before using or distributing this project.

Keep the [support matrix](./docs/support-matrix.md) and [operator runbook](./docs/operator-runbook.md) aligned with implementation. Enhanced data model, SPA acquisition and enhanced authorization preview are independent axes. Do not replace missing live qualification with a local test or an operator declaration.

Use the [independent pilot checklist](./docs/pilot-checklist.md) for evidence requirements, not as a claim that a pilot ran. Preserve independent clean-Windows setup, owner license decision, actual manual-touch metrics and independent exact-release re-score as open gates until their real acceptance evidence exists.

## Pick a focused change

1. Read the [project status](./README.md#current-status) and [shared contracts](./core/types.ts).
2. Work on a branch in a Git checkout when available. A source snapshot without Git can run tests, but cannot record a commit in TDD history.
3. Find the relevant tests:

   | Area | Starting point |
   | --- | --- |
   | Configuration, naming, and coverage gates | [audit.test.ts](./tests/audit.test.ts) |
   | Source scanning, website data-model detection, view parsing, and Dataverse reads | [inventory-scanner.test.ts](./tests/inventory-scanner.test.ts) |
   | Collection, synthetic approval, live-write guards, cancellation, evidence, and local API | [cockpit.test.ts](./tests/cockpit.test.ts) |
   | React command center and in-browser portal verification | [runtime/](./runtime/) |
   | Windows preflight and dependency setup | [setup.test.ts](./tests/setup.test.ts) |

4. Keep changes scoped. Do not bundle unrelated fixes or claim unsupported source patterns are resolved.

The scanner, inventory helpers, local mission workflow, and browser cockpit are implemented. Synthetic and mocked tests do not establish support for every live tenant or customization.

## Remediation work board

The [atomic Kanban](./docs/remediation-kanban.md) tracks four ownership groups: Purple (inventory), Gold (analysis), Yellow (delivery and verification), and Cyan (operator experience). The [importable cards](./evidence/remediation/board.json) use **To do -> In progress -> Done**, with one active card per owner and no blocked bucket. Done requires per-card empirical evidence and integration acceptance; platform claims also require authorized qualification. Regenerate the board with `node tools/remediation-board.mjs`.

The historical pre-remediation self-assessment below is not a score earned by current work. A subsequent independent audit assessed 50.5/100 (51 rounded). Neither score rises automatically with local card completion; an independent evidence-based re-score remains a separate card.

| Category | Weight | Historical score | Evidence and remaining gate at assessment |
| --- | ---: | ---: | --- |
| Discovery | 20% | 60/100 | Collection and environment assessment tests exercise pagination, denial, and incomplete outcomes; independent environment-wide inventory and column-control collection were missing. |
| Analysis | 20% | 65/100 | Scanner tests cover known callers and unsupported cases; deployed-release binding and complete source coverage were not established. |
| Safe application | 25% | 40/100 | Mission tests confirm live writes are blocked and external reconciliation is separate; delivery and external drift protection were not fully qualified. |
| Verification | 25% | 40/100 | Browser tests exercise read-only and ambiguous-mutation guards; live roles, column controls, journeys and site scope were unqualified. |
| Documentation | 10% | 75/100 | User and contributor guidance described local limits and a pilot; an authorized pilot had not validated the procedures. |

The historical weighted self-assessment was **52.5/100**. Synthetic and mocked checks do not earn live-evidence credit. Consult the board for current work and evidence rather than treating historical scores as current qualification.

## Project layout

| Location | Responsibility |
| --- | --- |
| [core/types.ts](./core/types.ts) | Inventory, scan, call-site, finding, and gate contracts; shared helpers. |
| [audit/](./audit/) | Configuration, naming, and coverage audits. |
| [inventory/](./inventory/) | Website-model detection, view parsing, and read-only Dataverse client. |
| [scanner/](./scanner/) | AST source-to-call-site analysis and explicit unresolved findings. |
| [cockpit/](./cockpit/) | Mission orchestration, collection/planning, synthetic application, private state, runtime checks, and server. |
| [cockpit/ui/](./cockpit/ui/) | React dashboard, source review, approvals, sessions, journeys, and evidence downloads. |
| [runtime/](./runtime/) | Playwright configuration, UI tests, and isolated portal verification fixtures. |
| [cli.ts](./cli.ts) | Server, synthetic mission, and evidence-verification commands. |
| [fixtures/factory.ts](./fixtures/factory.ts) | Isolated synthetic inventories and call sites. |
| [tests/](./tests/) | Node suites and mocked Dataverse integration tests. |
| [tools/tdd.mjs](./tools/tdd.mjs) | Red/green runner with log hashes and run history. |
| [evidence/tdd/](./evidence/tdd/) | Local generated TDD logs and history; ignored by Git. |

## Implementation conventions

- Follow the existing ESM style: relative imports include `.ts`, and type-only imports use `import type`.
- Keep code compatible with native TypeScript stripping and the [compiler configuration](./tsconfig.json), including `erasableSyntaxOnly`, strict checking, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`.
- Reuse [shared types and helpers](./core/types.ts) and the [fixture factory](./fixtures/factory.ts) rather than duplicating contracts or inventing production-looking test metadata.
- Use guards and proper types instead of weakening type checking with `any` or unsafe casts.
- Keep changes small, preserve intended behavior, and update directly affected documentation.
- Surface read failures and unresolved analysis explicitly. Do not turn missing data or unsupported input into a successful audit.

### Themes, stylesheets, and branding

The cockpit follows [Fluent Design 2](https://fluent2.microsoft.design/). Its violet-to-indigo accents reference [Microsoft's Power Pages icon](https://learn.microsoft.com/en-us/power-platform/guidance/icons); the [PortalScope logo](./assets/portalscope-logo.svg) is original artwork.

- [style.css](./cockpit/ui/style.css) contains the cockpit styles and light/dark theme variables. [index.html](./cockpit/ui/index.html) selects the initial theme, and [App.tsx](./cockpit/ui/App.tsx) implements the user-facing toggle on the unlock screen and dashboard.
- Keep the disclaimer visible below screens and inside dialogs without covering controls. Test keyboard access and desktop/mobile layouts when changing the interface.
- The [informational microsite](./docs/index.html) is a separate static page, published from `main:/docs`; it does not host the cockpit or backend. Keep private state and evidence out of the published site.
- After changing UI source, rebuild and restart the cockpit before refreshing. Its Build identifier fingerprints the UI source and dependency manifest; it is not an update check or independent verification of the running backend.

### Preserve the audit behavior

When changing [audit logic](./audit/index.ts), retain these distinctions:

- Wildcard fields are rejected even on disabled tables.
- Table logical names, entity-set names, attribute logical names, and OData lookup properties are not interchangeable.
- Explicit fields and eligible view columns are combined. Eligible views must be active and public, have the exact name `Power Pages Web API Columns`, contain columns, and be used on a site version at least `9.8.8.x`.
- Coverage includes referenced related tables, not just the primary request table.
- Incomplete inventories/scans, missing call sites, and unresolved calls must not become passing evidence.

### Preserve collection and scanner behavior

The contracts in [inventory-scanner.test.ts](./tests/inventory-scanner.test.ts) require:

- Website-record-based data-model detection, with explicit errors for ambiguity or an unavailable requested website.
- View parsing that includes displayed primary-table columns, excludes related columns, and rejects malformed XML and DOCTYPE declarations.
- Read-only, paginated Dataverse requests that keep authenticated requests on the configured origin and surface access failures such as HTTP 403.
- Scanning of query columns, related-table expands, payload keys, lookup bindings, response access, and SDK calls.
- Explicit unresolved call sites for dynamic URLs, computed response access, unparsed Liquid, and unsupported API/OData constructs instead of silently dropping them.

Newly supported source shapes need focused cases; unsupported shapes remain explicit exceptions. The scanner uses the installed TypeScript package's bundled AST API behind an isolated in-memory file boundary; account for this when changing TypeScript dependencies.

### Preserve mission safety boundaries

- The [engine](./cockpit/engine.ts) owns orchestration, cancellation, read-back, and evidence. Direct live writes are disabled for both models; synthetic application remains available.
- The [writer](./cockpit/write.ts) must not issue live updates. ETags alone do not prove a supported concurrency contract. External reconciliation records a declaration, not approval or proof of application.
- A rejected source review leaves persisted state unchanged. Exclusions require source-bound non-Power-Pages evidence and ambiguous provenance, never an explicit API/SDK caller.
- Runtime mutations require separately approved nonproduction scope and isolated records; normal missions do not expose that approval. Production, drift watch, and retries stay read-only.
- Keep live verification incomplete until source-to-release identity and applicable column security are established. Empty results, missing profiles/journeys, and unexercised paths are not passing evidence.
- The standalone environment assessment consumes caller-supplied outcomes; it does not independently prove site discovery or identity and is not an environment sign-off API.
- Environment and role labels are declarations, not identity attestation. Show the organization, website, and selected verification scope.
- The [server](./cockpit/server.ts) binds to loopback, enforces an access key and origin checks, and excludes browser state from APIs/evidence. Do not enable public hosting by changing its listen address.
- Keep local reopen recovery behind the private state directory and authenticated instance verification. Never expose the access key through an unauthenticated HTTP endpoint or permanent browser storage. The public disclaimer route contains only the repository notice.
- Preserve the discreet disclaimer on locked/unlocked screens and dialogs; reserve layout space so it never covers controls.
- Keep private per-workspace state outside source control. Preserve partial/interrupted outcomes; never manufacture green history or restore `*`.

## Testing changes

Tests use `node:test` and strict assertions from `node:assert/strict`. Add focused regression cases in the existing test file where practical, using synthetic data. Test observable behavior and relevant edge cases, not trivial implementation details.

For an audit-only change:

```powershell
npm run typecheck
node --test tests\audit.test.ts
```

For inventory/scanner changes, select `tests\inventory-scanner.test.ts`. For mission/API changes, select `tests\cockpit.test.ts`. Combine related selectors in one run:

```powershell
node --test tests\audit.test.ts tests\inventory-scanner.test.ts
```

Use `npm test` for a full baseline. All included suites are expected to pass. Dataverse integration tests inject an in-memory transport, not real credentials. Report failures explicitly; never describe a nonzero run as passing.

Run `npm run build` for backend/frontend changes; it type-checks, emits modules/declarations, and builds React. Output under `dist` should not be committed.

For frontend or live-verification changes:

```powershell
npm run browsers:install
npm run build
npm run runtime
```

Browser tests use isolated state and in-memory portal responses. They cover React interactions, approval, source review, evidence, responsive layout, response-path assertions, excluded columns, and mutation guards. They do not operate a real Power Pages environment.

For coverage, install Chromium first and run:

```powershell
npm run coverage:node
npm run coverage:ui
```

Coverage must reach **95% in each facet**, not just in a combined total:

| Facet | Gate |
| --- | --- |
| Core and local backend (`coverage:node:core`) | At least 95% each for Node lines, branches and functions |
| Hosted backend (`coverage:node:hosted`) | At least 95% each for Node lines, branches and functions in the hosted modules and server entry point |
| Local cockpit (`coverage:ui`) | At least 95% of mapped browser source lines in the local app and UI entry point |
| Hosted cockpit (`coverage:ui`) | At least 95% of mapped browser source lines in the hosted app and UI entry point |

Node V8 coverage counts loaded modules, not every file on disk. Dependencies, tests, fixtures and build configuration are excluded. Browser coverage counts an original source line when at least one of its generated segments ran; it does not measure unmapped lines or UI branches and functions. Installer scripts, HTML and CSS are not included in these percentages. These tests use fixtures: passing coverage does not establish live Azure, VDI or tenant behavior.

The full Node coverage run limits test-file concurrency to two because the Windows PowerShell and Chromium integration fixtures can time out under heavier parallel load.

For Windows setup changes, run `node --test tests\setup.test.ts` for isolated setup scenarios and `& ".\Start PortalScope.cmd" --check` to check the actual checkout. The latter does not verify live-environment access or start the server.

For runtime bootstrap changes, include `tests\bootstrap.test.ts` in the same Node test run. [bootstrap.ps1](./tools/bootstrap.ps1) runs before Node is available, verifies official archive hashes, installs only into per-user storage, and changes PATH only inside its child process. The launcher uses process-only `RemoteSigned` only when every policy scope is undefined and unblocks only its bootstrap script under `RemoteSigned`, including in `--check` mode. It must not override configured policies. Tests use synthetic archives and mocked downloads, never install a system runtime or contact a tenant. Preserve inspection-only behavior apart from unblocking the bootstrap script.

For Vite development, set `$env:COCKPIT_DEV="1"` and run `npm run kit -- serve` in one PowerShell terminal. Run `npm run dev` in another. Open Vite and enter the backend's key. Never weaken origin/key checks for convenience.

Documentation-only changes do not need a runtime test run unless they introduce runnable examples or change tooling instructions. Check links, script names, prerequisites, and status claims against the project.

### Run a synthetic audit programmatically

From the project root, run:

```powershell
@'
import { auditConfig, auditNames, auditCoverage } from "./audit/index.ts";
import { FIXTURE_NOTICE, inventory, scan } from "./fixtures/factory.ts";

const inv = inventory();
const gates = [
  auditConfig(inv),
  auditNames(inv),
  auditCoverage(inv, scan()),
];

console.log(FIXTURE_NOTICE);
console.log(JSON.stringify(gates, null, 2));
if (gates.some(gate => !gate.passed)) process.exitCode = 1;
'@ | node --input-type=module
```

This uses fabricated inventory and scan data from the [fixture factory](./fixtures/factory.ts) and makes no live requests. After the fixture notice, the expected result is:

```json
[
  { "id": "G1", "passed": true, "failures": [] },
  { "id": "G2", "passed": true, "failures": [] },
  { "id": "G3", "passed": true, "failures": [] }
]
```

G1 checks wildcard settings, inventory completeness, and eligible allow lists. G2 validates setting casing and table/column logical names. G3 checks supplied call sites against enabled tables and allowed columns, including related columns and lookup-property normalization. Each returns a `Gate` with an ID, `passed`, and structured `failures`. G4-G8 are reserved type identifiers; approval, application, and runtime verification are separately reported phases, not invented passing gates.

### Clean-checkout release validation

[Local release validation CI](./.github/workflows/local-validation.yml) is configured for a fresh Windows checkout on stable Node 24 (within the package engine range). It runs `npm ci`, typecheck, a fresh build, Chromium installation, the isolated Playwright suite and the coverage gates, including the full Node test suite. It has read-only repository permissions, does not persist checkout credentials or use tenant secrets, and uploads command logs, browser reports and failure traces for 14 days. The npm lockfile pins installed packages; Node's stable 24.x line receives updates.

Workflow configuration is not a successful CI run. A release reviewer must inspect the **actual run for the exact revision**, all step exit codes and artifacts; failed/missing jobs remain failures/gaps. Local mock results are not live qualification, independent business-user usability, clean-machine installation evidence or a production approval. Inspect artifacts before sharing and do not add tenant credentials or live endpoints to these tests.

### Mixed-configuration scenario regressions

The default synthetic mission is deliberately a small happy-path exercise, not a representative live workload. The fabricated scenario cases in [cockpit.test.ts](./tests/cockpit.test.ts) exercise collection through the mission engine, empty-source scanning, blocking plans, persistence/reload, Guided mode suggestions, report generation and exported-evidence integrity verification:

```powershell
node --test --test-name-pattern="fabricated mixed-configuration|fabricated recovery" tests\cockpit.test.ts
```

The cases combine wildcard-present or explicit-only settings with many unnamed permission records, lookup response properties in fields settings, custom activity, duplicate/empty settings, missing metadata and unrecognized options. Identifiers, values and counts are fabricated; no private snapshot is loaded by the tests. Dataverse transport and runtime probes are mocked, so this is local collection-to-report integration coverage, not live tenant or browser-to-tenant qualification. The hypothetical recovery case supplies missing source and named metadata, simulates an external settings change, and must stop at `CONFIG_VERIFIED` with live sign-off still unknown. It is not evidence that these steps were performed on an actual workload. The browser suite separately exercises the empty-source Guided mode route.

## Recording TDD evidence

The [TDD runner](./tools/tdd.mjs) records selected test runs. It does not collect live Power Pages evidence.

For an audit regression, first add a test that fails for the intended reason, then run:

```powershell
npm run tdd -- contributor-change-01 red tests\audit.test.ts
```

Implement the change, then run:

```powershell
npm run tdd -- contributor-change-01 green tests\audit.test.ts
```

Replace `contributor-change-01` with a fresh stage for your change. Stage identifiers must match `[a-z0-9-]+`; each stage/phase log can be written only once. The existing `g1-g3` logs cannot be overwritten.

- A **red** run expects the selected tests to fail. The wrapper exits successfully when that expected failure occurs.
- A **green** run expects the selected tests to pass.
- An unexpected outcome makes the wrapper exit nonzero, but the evidence is retained.
- Inspect the red log to confirm the failure is the intended assertion, not a pending baseline failure, missing dependency, or runtime error.
- Use relevant tests; an unrelated baseline failure is not meaningful red evidence.

The runner writes a log for each phase and appends an entry to [history.json](./evidence/tdd/history.json), recording timestamps, the test command and exit code, Node version, log/test SHA-256 hashes, and the Git commit when available. It replaces absolute checkout paths in test output with `<workspace>` before hashing. An entry with `originalSha256` identifies an older log that was redacted after capture; `sha256` verifies the redacted copy.

Run evidence commands serially because they share the history file. Do not edit or delete earlier logs to manufacture a green history; choose a new stage when a run needs to be repeated.

Without a Git repository and commit, the runner records a null commit and a warning that a live verdict must remain **NO-GO**. Passing synthetic tests alone never establishes live deployment readiness.

## Evidence and sensitive data

- Keep fixtures synthetic. Do not replace `fixture_*` names, `.example.invalid` URLs, or fabricated credentials with real customer or site data.
- Use generic examples. If an example needs a named organization, use Contoso.
- Never commit credentials, tokens, authenticated browser state, or unsanitized inventory/evidence exports.
- Keep original live-validation files in an approved private, non-synced local folder **outside every Git checkout**. Verify hashes before removing a working copy, restrict filesystem access, and retain a private manifest. Do not retain valuable evidence in `test-results/`: Playwright clears its output directory on each run. Use `--output <disposable-directory>` when an alternate output location is needed.
- Inspect private evidence only with authorized local tooling; do not upload it to hosted tools or CI. Derive regression cases from general scenario categories, then author unrelated fabricated identifiers, values and counts. Do not copy records or perform simple identifier substitution and call the result synthetic.
- [The ignore rules](./.gitignore) exclude private/generated evidence, dependencies, build output, local environment/configuration files, and runtime authentication/results. The narrow public exception is sanitized local remediation metadata in `evidence/remediation/{cards,activity,integration,board,purple,gold,yellow,cyan}.json`; never place tenant evidence or private state in those files. Do not force-add other ignored output as part of routine contributions.
- Follow the [state/retention procedure](./docs/operator-runbook.md#private-state-retention-and-session-expiry): locking a tab is not credential revocation; reports and traces need sanitization and approved retention. No automatic expiry/cleanup or secure erase is promised.
- If review evidence is needed, share only sanitized, relevant output through an approved channel and clearly identify synthetic versus live results.
- When changing dependencies, update [package.json](./package.json) and [package-lock.json](./package-lock.json) together using npm. Do not hand-edit the lockfile.

Follow [SECURITY.md](./SECURITY.md) for private reporting and reproducible release maintenance. Use GitHub private vulnerability reporting only if the owner enabled it; otherwise the owner must configure an approved private route before sensitive details are shared. Do not invent contacts or publish exploitable details in issues. License/use/distribution terms remain an owner/legal decision, not a contributor or agent grant.

## Pull-request checklist

- [ ] Explain the behavior changed and why; identify any intentionally incomplete work.
- [ ] Keep unrelated changes out of the contribution.
- [ ] Include focused tests for new or fixed behavior, or explain why tests are not applicable.
- [ ] Report exact validation commands and outcomes, separating pending baseline failures from new failures.
- [ ] Update affected setup, API, or contributor documentation.
- [ ] Exclude secrets, real-site fixture data, and generated output.
- [ ] If TDD evidence is included for review, identify the stage and ensure its red failure was meaningful.

Include a short reproduction or synthetic example when it helps reviewers understand the change. Do not claim a full green suite, live inventory, or deployment approval unless that exact outcome has been verified.
