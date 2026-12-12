# PortalScope — Power Pages Column Inspector

![PortalScope logo](./assets/portalscope-logo.svg)

PortalScope uses the violet-to-indigo accent colors in [Microsoft's official Power Pages icon](https://learn.microsoft.com/en-us/power-platform/guidance/icons); the PortalScope logo artwork itself is original.

> **Disclaimer:** Use at your own risk. This is an independent project, not an official or Microsoft-supported product. It is provided "AS IS" without warranties. Read the [full disclaimer](./DISCLAIMER.md) before use or distribution.

A local browser cockpit for investigating Power Pages Web API column allow lists. It combines website-scoped Dataverse inventory, source analysis, proposed changes, and scoped verification. Live changes require an external, authorized process.

No customer or tenant is preconfigured. For live analysis, select your own Dataverse organization and Power Pages site. Training uses synthetic data and does not connect to a tenant.

Use the [Windows quick start](#windows-quick-start) to launch the cockpit, or see the [contributor guide](./CONTRIBUTING.md) for development.

The [informational microsite](./docs/index.html) is a static page, separate from the local cockpit. To publish it with GitHub Pages, push the `docs` folder, then select **Settings > Pages > Deploy from a branch** and choose the desired branch and `/docs` folder. GitHub Pages is public and does not host the cockpit backend; do not publish private state or evidence.

## Current status

The cockpit runs on loopback only. No Azure hosting or infrastructure provisioning is required.

- [Inventory helpers](./inventory/index.ts), the [Dataverse reader](./inventory/client.ts), and the [AST source scanner](./scanner/index.ts) are implemented.
- The [mission engine](./cockpit/engine.ts) collects a selected website's metadata, analyzes source, and generates a source-bound, settings-only plan.
- Direct live settings writes are disabled at the backend for both models. Synthetic approval only simulates application.
- Read-back and [runtime checks](./cockpit/runtime.ts) are scoped and cannot establish complete live sign-off; source/release identity and column-security coverage remain unverified.
- Synthetic training, mocked transport tests, and live evidence are explicitly distinguished. This implementation has not been validated against your tenant.

No live model or acquisition path has been qualified. Incomplete discovery, metadata, source or authorization evidence must not be interpreted as clean. ETags do not establish a supported write contract.

## Getting started

### Windows quick start

1. If you downloaded a ZIP, right-click it and choose **Extract All**. Open the extracted folder containing [Start PortalScope.cmd](<./Start PortalScope.cmd>). If you cloned the project, open the clone folder instead.
2. Install [Node.js 24 LTS](https://nodejs.org/en/download) if you don't have a supported version. Use your organization's approved software portal if required. Node.js includes npm.
3. Double-click **Start PortalScope.cmd**. Keep the window open. The launcher installs dependencies when needed, builds the app, attempts to set up Chromium for browser verification, and opens the cockpit in your default browser on an available local port. Initial setup needs access to the configured npm registry and, for Chromium, the Playwright download service.
4. Choose **Try synthetic mission** for a first run. You don't need Git, Azure CLI, or a Power Platform sign-in for training.

If the browser doesn't open, paste the **complete private URL** printed in the launcher window into your browser. Don't share it: the URL contains your local access key. If Chromium can't be downloaded, you can still use synthetic training; rerun the launcher when the download is available to enable browser verification. If setup fails, the window stays open with the error. To reopen an existing instance, use the recovery instructions below. Close the original server with `Ctrl+C` when finished.

### Recover a locked tab

You do not need to memorize the access key. For an instance started by the Windows launcher, reopen **Start PortalScope.cmd** from the same checkout. It verifies and reopens the existing instance without starting a second server.

From a terminal in the project folder, use:

```powershell
npm run kit -- open
```

For a custom state directory, supply the same directory shown in the original server terminal:

```powershell
npm run kit -- open --data-dir "C:\private\power-pages-state"
```

This opens a new tab using the private launch URL. The key stays in that tab's session storage, not permanent browser storage. If automatic browser opening fails, the command prints the full private URL to paste instead. Keep it private.

Instances started before recovery support was added need a one-time stop/restart with the same state directory. If no instance is running, start the launcher; if one is still starting, wait and retry.

### Manual setup

#### Prerequisites

- Node.js matching the [package engines](./package.json): `^22.18.0 || >=24.0.0`. This means Node 22.18.0 or newer within 22.x, or Node 24.0.0 or newer; Node 23 is outside the declared range.
- npm, included with Node.js.
- A copy of this project. A Git commit is recommended for source-control provenance; source hashes are also retained.
- For live collection: Azure CLI sign-in or a configured default Azure credential with Dataverse read access.
- Independently acquired, dedicated website/application source. Automatic PAC download is disabled until site-type selection is supported.
- For external application: an authorized operator and the organization's approved configuration or ALM process.

Synthetic training and unit tests need no Azure credentials or Power Pages site. Browser verification needs Chromium; install it with the command below. Dependency installation requires access to the configured npm registry.

#### Start the cockpit

These are the manual PowerShell commands for contributors or users who prefer a terminal. Replace the example path with your checkout location and run all commands from the project root.

```powershell
Set-Location "C:\path\to\power-pages-wildcard-column-names"
node --version
npm ci
npm run browsers:install
npm start
```

Open the complete loopback URL printed in the terminal. It includes a private access key in the URL fragment; the frontend removes the fragment and keeps the key in that browser tab's session storage. Do not share the launch URL or expose the server through a tunnel/reverse proxy.

The cockpit uses a [Fluent Design 2](https://fluent2.microsoft.design/) visual style. It starts in your system's light or dark theme; the header lets you switch themes on both the unlock screen and the dashboard.

A compact disclaimer remains visible below every tool screen and inside dialogs without covering controls. **Full disclaimer** opens the repository's complete notice in a separate tab, including before unlocking.

The footer also shows a **Build** identifier. It is a fingerprint of the source and dependency manifest used when the UI was built: unchanged inputs produce the same identifier across rebuilds. Compare it with the identifier from a trusted current build; it does not check for updates automatically. After updating source, rebuild and restart the server, then refresh the page. The identifier describes the built UI's source snapshot, not a separately verified running backend.

`npm start` builds the frontend and starts the server at `http://127.0.0.1:4173`. Choose **Try synthetic mission** to run the real workflow against fabricated inputs without contacting an environment. Review its before/after plan, approve the simulation, and inspect verification and downloadable evidence.

Use **Connections & sessions** to check prerequisites. **Sign in to Azure CLI** uses a private local CLI profile by default; it does not change your environment. If you provide `AZURE_CONFIG_DIR`, that explicit profile is used instead.

`npm ci` installs [locked dependencies](./package-lock.json). Node runs the TypeScript backend directly; no additional loader is needed.

### Validate the implementation

```powershell
npm run typecheck
npm test
npm run runtime
```

The suites exercise audits, scanning, synthetic approvals, safety guards, API access, and evidence handling. Browser tests use an in-memory fixture. They are not live-environment evidence.

### Run a synthetic audit

Paste this PowerShell example from the project root:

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

This optional library example uses fabricated inventory and scan data from the [fixture factory](./fixtures/factory.ts). It makes no live requests. For a complete persisted synthetic mission, use the cockpit or `npm run dry-run`.

After the synthetic-fixture notice, the result is:

```json
[
  { "id": "G1", "passed": true, "failures": [] },
  { "id": "G2", "passed": true, "failures": [] },
  { "id": "G3", "passed": true, "failures": [] }
]
```

The gates cover different concerns:

| Gate | Check |
| --- | --- |
| G1 | Reject wildcard fields, duplicate settings, incomplete inventory, and enabled tables without an eligible allow list. View-based columns require a supported site version and an active public view named `Power Pages Web API Columns`. |
| G2 | Validate exact setting casing, table logical names, and column logical names; reject unknown or duplicate columns. Entity-set names are not table or attribute logical names. |
| G3 | Check supplied call sites against enabled tables and allowed columns, including related-table columns and lookup-property normalization; reject unresolved calls and incomplete scans. |

Each audit returns a `Gate` with an ID, a `passed` boolean, and structured `failures`. The [shared types](./core/types.ts) define the contracts. G4-G8 are reserved type identifiers; approval, application, and runtime verification are separately reported phases, not invented passing gates.

## Live analysis and manual remediation

**Production release: NO-GO pending authorized qualification.** Start in nonproduction; no local result proves complete environment mitigation.

1. Independently inventory every in-scope site and wildcard, including disabled-table settings. Record inaccessible, excluded and unknown sites explicitly; cockpit discovery is not independently reconciled.
2. Select **Connect website**, discover and confirm the organization, website record, hostname and environment classification. Labels are operator declarations.
3. Acquire source separately using the appropriate traditional or SPA process. For SPA use original application source; local hashes identify scanned content, not the deployed release. Independently bind source to the deployed release.
4. Analyze the selected site, inspect errors and exceptions, and review each proposed column against actual callers and metadata. Independently assess web roles, table permissions and applicable column controls; the current security snapshot is incomplete.
5. Obtain explicit organizational approval and apply the reviewed settings externally through a supported, narrowly scoped process. No cockpit live approval applies a setting. Do not upload a whole website, edit permissions, or automatically restore `*`.
6. On the plan, **Reconcile an external change** records an operator declaration and requests read-only checks. It is not proof of approval or application. Production requires the additional displayed confirmation. Reconcile actual values independently and exercise appropriate role/column and feature journeys. Missing evidence remains unverified.
7. Download evidence and repeat for each site. A report hash is an integrity check, not a signature, deployment attestation, or environment-wide sign-off.

If application or verification fails, preserve the outcome, independently inspect actual state, recollect, and seek fresh approval before retrying. Production, drift watch, and automatic retries are read-only; normal cockpit missions do not approve interactive mutations.

### Nonproduction qualification checklist

- Assign authorized operator and reviewers; document permissions and obtain an independent administrative site/wildcard inventory.
- Pilot each claimed standard/enhanced and traditional/SPA combination with isolated test data; reconcile every site, model, hostname, pagination and denied/partial collection.
- Compare original source, build artifact and actual release on each site; investigate unsupported callers and dynamic paths.
- Verify the supported change and recovery mechanism, solution layers and concurrent drift behavior; read back the exact values after propagation.
- Test effective allow and deny access for relevant roles, tables and applicable column controls, and assert response shapes across feature journeys.
- Record missing sessions, records or journeys as unverified. Keep production verification read-only and independently approve any production change.

Official references: [enhanced data model](https://learn.microsoft.com/en-us/power-pages/admin/enhanced-data-model), [virtual table considerations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/virtual-entities/api-considerations-ve), [Power Pages ALM](https://learn.microsoft.com/en-us/power-platform/alm/power-pages/power-pages-solutions), [SPA tools](https://learn.microsoft.com/en-us/power-platform/alm/power-pages/spa-developer-tools), [column permissions](https://learn.microsoft.com/en-us/power-pages/security/column-permissions), and [wildcard migration](https://learn.microsoft.com/en-us/troubleshoot/power-platform/power-pages/migrate-web-api-wildcard).

### Local readiness scorecard

These are conservative engineering assessments, not live qualification results. No category meets the 90-point target.

| Category | Weight | Score | Evidence and remaining gate |
| --- | ---: | ---: | --- |
| Discovery | 20% | 60/100 | [Collection tests](./tests/inventory-scanner.test.ts) exercise pagination and denial; [environment assessment tests](./tests/environment.test.ts) exercise incomplete outcomes. An independent, integrated environment-wide inventory and column-control collection are missing. |
| Analysis | 20% | 65/100 | [Scanner tests](./tests/inventory-scanner.test.ts) cover known callers and unsupported cases. Deployed-release binding and complete source coverage are not established. |
| Safe application | 25% | 40/100 | [Mission tests](./tests/cockpit.test.ts) confirm live writes are blocked and external reconciliation is separate. There is no qualified approval-bound delivery mechanism or full external drift protection. |
| Verification | 25% | 40/100 | [Browser tests](./runtime/portal-verification.spec.ts) exercise read-only and ambiguous-mutation guards. Live roles, column controls, journeys and site scope remain unqualified. |
| Documentation | 10% | 75/100 | This runbook and [contributor guide](./CONTRIBUTING.md) describe local limits and a pilot; the procedures have not been validated by an authorized pilot. |

Weighted readiness: **52.5/100**. Synthetic and mocked checks do not earn live-evidence credit.

**Optional drift watch:** enable **Watch every 30 min** per target in **Connections & sessions**. While the server runs, this performs read-only collection/planning and read-only verification of unchanged configurations. It never approves a plan or runs interactive mutation journeys. Pending changes, exceptions, failures, and cancelled missions pause that target's watch until a new analysis runs.

### Local storage and credentials

History, downloaded sources, and private browser sessions live outside the workspace, under your user-local `PowerPagesCockpit` directory. The server prints the exact per-workspace directory.

- The private `server.lock` contains the running instance identity and access key for local reopen recovery. Never share it. It is removed on normal shutdown; stale records are replaced on the next start. Local recovery verifies the key and instance identity before opening a URL and never publishes the key through an HTTP endpoint.
- Cookies/tokens are excluded from the state API and downloaded evidence.
- Evidence can contain organization URLs, setting values, logical names, role metadata, and source paths. Review and sanitize before sharing.
- Store no credentials in journey steps or target fields; use private sign-in/session capture.
- A single server owns each data directory. Interrupted missions are retained as failed and must be recollected before writing.
- Keep state private. Windows uses the inherited user-directory ACL; the HTTP access key does not replace OS access controls.

| Optional variable | Purpose |
| --- | --- |
| `PORT` | Loopback port; default `4173`. |
| `COCKPIT_DATA_DIR` | Dedicated private state directory, never a drive/home root. |
| `COCKPIT_ACCESS_KEY` | Private key of at least 24 characters; otherwise generated per process. |
| `PAC_PATH` | Full path to official `pac.exe` when it is not on PATH. |
| `AZURE_CONFIG_DIR` | Explicit CLI profile directory; otherwise the cockpit creates a private profile. |
| `COCKPIT_DEV=1` | Allow the local Vite development frontend. |

## Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check TypeScript without emitting files. |
| `npm start` | Build and start the private local browser cockpit on port 4173 by default. |
| `npm run kit -- serve --port 0 --open` | Start a built cockpit on an available loopback port and open the default browser on Windows. |
| `npm run kit -- open [--data-dir <directory>]` | Verify and reopen the running private instance without memorizing a key or restarting the server. |
| `npm run build` | Emit backend modules/declarations and build the React frontend under `dist`. |
| `npm test` | Run Node unit/integration tests; no real environment required. |
| `npm run runtime` | Run Chromium cockpit and in-memory portal tests; no tenant required. |
| `npm run browsers:install` | Install Chromium for role capture and browser verification. |
| `npm run dry-run` | Persist an isolated synthetic mission through planning, simulated approval/application, and verification. |
| `npm run verify-evidence -- <report.json>` | Check report content integrity, not the current environment or deployment approval. |
| `node --test tests\audit.test.ts` | Run only the implemented audit tests. |
| `npm run tdd -- <stage> <red\|green> <test-file> ...` | Record a selected test run as local TDD evidence. See the [TDD workflow](./CONTRIBUTING.md#recording-tdd-evidence). |

For another port/directory, use `npm run kit -- serve --port 4175 --data-dir "C:\private\power-pages-state"` after building. For frontend development, start the backend with `COCKPIT_DEV=1` and run `npm run dev` in a separate terminal.

## Project layout

| Location | Responsibility |
| --- | --- |
| [core/types.ts](./core/types.ts) | Inventory, scan, call-site, finding, and gate contracts; shared helpers. |
| [audit/](./audit/) | Implemented configuration, naming, and coverage audits. |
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

## Troubleshooting

- **TypeScript fails to run directly:** check `node --version` against the declared engine range and rerun `npm ci` if dependencies are missing.
- **Tab locked or access key lost:** use the [local reopen command](#recover-a-locked-tab) with the same state directory; do not delete or edit the lock file to bypass access checks.
- **Collection cannot authenticate:** sign in to the cockpit's Azure CLI profile and confirm Dataverse access in the selected tenant.
- **Automatic source download unavailable:** acquire the correct site/application source independently and select its local directory.
- **View configuration blocks:** supply observed version evidence and confirm an active public `Power Pages Web API Columns` view on site version 9.8.8.x or later.
- **Live update unavailable:** direct updates are deliberately disabled. Follow the approved external process; do not bypass the guard.
- **Application verification incomplete:** add role sessions, feature journeys, and suitable test records, then verify again.
- **Source/setting changed after approval:** recollect; do not transfer approvals/reviews to changed inputs.
- **Port occupied:** choose another port; never terminate an unrelated process.
- **TDD says evidence is append-only:** choose a new stage identifier rather than overwriting an existing log.

For implementation conventions, test selection, evidence handling, and pull-request expectations, see [CONTRIBUTING.md](./CONTRIBUTING.md).
