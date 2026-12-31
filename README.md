# PortalScope — Power Pages Column Inspector

![PortalScope logo](./assets/portalscope-logo.svg)

> **Disclaimer:** Use at your own risk. This is an independent project, not an official or Microsoft-supported product. It is provided "AS IS" without warranties. Read the [full disclaimer](./DISCLAIMER.md) before use or distribution.

PortalScope helps you investigate Power Pages Web API wildcard column settings (`Webapi/<table-logical-name>/fields = *`). Its local browser cockpit combines website-scoped Dataverse inventory, source analysis, proposed explicit-column settings, and scoped verification. Live changes require an external, authorized process.

No customer or tenant is preconfigured. For live analysis, select your own Dataverse organization and Power Pages site. Training uses synthetic data and does not connect to a tenant.

Choose [local Windows setup](#windows-quick-start) if you can run the launcher, or see the [invite-only Azure pilot](./docs/hosted-pilot.md) for managed, browser-only access from a restricted VDI. Start with a synthetic mission before using any [live analysis and manual remediation](#live-analysis-and-manual-remediation) workflow.

The [informational microsite](https://chadhage.github.io/portal-scope/) is separate from the local cockpit; it does not host the cockpit or its backend.

## Current status

The local cockpit remains loopback-only and needs no Azure infrastructure. The separate hosted build is a pilot candidate and has not been deployed or qualified against a live tenant. Do not expose the local cockpit through a reverse proxy.

- It collects a selected website's metadata, analyzes supplied source, and generates a source-bound, settings-only plan.
- Guided mode can review column selections, edit matching exported settings in a local working tree, and optionally commit and push those files.
- Direct live settings writes are disabled at the backend for both models. Synthetic approval only simulates application.
- Read-back and [runtime checks](./cockpit/runtime.ts) are scoped and cannot establish complete live sign-off; source/release identity and column-security coverage remain unverified.
- Synthetic training, mocked transport tests, and live evidence are explicitly distinguished. This implementation has not been validated against your tenant.

No live model or acquisition path has been qualified. Incomplete discovery, metadata, source or authorization evidence must not be interpreted as clean. ETags do not establish a supported write contract.

**Production remains NO-GO; no score is raised by local remediation.** Consult the [capability/support matrix](./docs/support-matrix.md) for the separate data-model, site/acquisition, authorization-preview and version boundaries. The cockpit's registered-target register is not independent environment discovery; it requests all stored mission summaries, but only selected mission details expose detailed evidence, and deleted or unregistered scope remains unknown.

For role separation, least-privilege intake, manual external handoff, explicit-config recovery and [private-state retention/session cleanup](./docs/operator-runbook.md#private-state-retention-and-session-expiry), follow the [operator runbook](./docs/operator-runbook.md). It does not grant tenant permissions or authorize deployment.

The [independent pilot checklist](./docs/pilot-checklist.md) is an unexecuted protocol for clean-machine operators, mixed-site denominators, actual release/role/column/behavior evidence and measured manual touches. Independent installation, owner license decision, real pilot metrics and independent re-score remain open gates. See [security reporting](./SECURITY.md) before sharing sensitive information; no license grant is currently specified.

## Getting started

| Mode | Where it runs | Who sets it up |
| --- | --- | --- |
| [Local cockpit](#windows-quick-start) | On your machine | Operator with an approved Node.js and PowerShell setup |
| [Invite-only hosted pilot](./docs/hosted-pilot.md) | Azure Static Web Apps and a linked API | Azure administrators deploy it; invited users need only an approved browser |

### Windows quick start

#### Before you download

- Windows, Windows PowerShell, a browser, and a writable local folder. Windows PowerShell must be available as `powershell.exe` on PATH.
- 64-bit Windows (x64 or ARM64). No manual Node.js installation is needed: the launcher reuses supported Node.js/npm or downloads Node.js 24 LTS into your user-local `PortalScope\runtimes` directory. It verifies the official SHA-256 checksum, needs no administrator rights, and does not change your system Node.js installation or permanent PATH.
- Access to `nodejs.org` if Node.js/npm is missing or unsupported. If no PowerShell execution policy is configured, the launcher enables `RemoteSigned` only for its child process. Configured policies are not overridden; downloaded unsigned scripts may still be blocked. Follow your organization's approved route for blocked scripts or downloads.
- Access to your configured npm registry when installing dependencies. Access to Playwright's download service is only needed to install Chromium for optional browser verification. Follow your organization's software and network policies.
- The Windows launcher requires Azure CLI and an interactive work or school account sign-in. Direct manual startup can still run synthetic training without Azure CLI or a tenant.

#### Download and launch

1. **Get the project and launch it.** Review the [disclaimer](./DISCLAIMER.md) and license status. On GitHub, select **Code > Download ZIP**, then **Extract All** (or use your existing clone). Double-click [Start PortalScope.cmd](<./Start PortalScope.cmd>). It checks Node.js/npm and installs them privately if needed. Complete the Azure CLI work or school sign-in when prompted. The launcher checks for a user session and an Azure Resource Manager token, then installs and verifies locked dependencies, builds the app, attempts to install optional Chromium, and opens the cockpit. Website and Dataverse access are checked later. Keep the server window open.
2. **Try the tool.** Select **Try synthetic mission**. If the browser doesn't open, paste the **complete private URL** from the launcher into your browser. Do not share it: it contains your local access key. Use [local recovery](#recover-a-locked-tab) if you lock the tab, and press `Ctrl+C` in the original server window when finished.

For an optional inspection without installing, building, starting the cockpit or contacting a tenant, run `& ".\Start PortalScope.cmd" --check` in PowerShell. Under `RemoteSigned`, the launcher first removes the downloaded-file mark from its bootstrap script, including in `--check` mode. Only run a copy you trust and are permitted to unblock. Missing core prerequisites return a nonzero exit; reopen without `--check` for automatic setup. Chromium is optional for synthetic training. Live credentials, source acquisition, tenant permissions and organizational approval are not installed or granted by the launcher.

### Recover a locked tab

**You do not need to find, remember, or type the key.** If the screen says **Unlock your local cockpit**:

1. Leave the PortalScope window that opened when you first started the tool open. If it is already closed, that is OK.
2. Open **File Explorer** and go to the folder where you extracted or cloned PortalScope. Use the same folder you used to start it.
3. Double-click **Start PortalScope.cmd** again. Complete sign-in and wait for it to finish checking the tool.
4. Look for a **new browser tab** with PortalScope open. Use that tab; you can close the old locked tab. If the original PortalScope window was closed, the launcher starts the tool again; keep its new window open.

If no new tab opens, look in the PortalScope server window (the original window, or the new one if it was closed) for the complete address printed when the tool started. It begins with `http://127.0.0.1:` and includes `#key=`. Copy the **whole address**, including everything after `#key=`, and paste it into your browser's **address bar**, not the key box on the unlock screen. The address and key are private: don't email, message, or share them. If you cannot find the address, leave the server window open, wait a moment, and try the launcher again; do not delete the tool's data or lock files.

**Used a terminal or a custom data folder to start PortalScope?** If Node.js/npm is on your terminal's PATH, open a terminal in the project folder and run `npm run kit -- open`. For a custom data folder, use the same path shown in the original server window:

```powershell
npm run kit -- open --data-dir "C:\private\power-pages-state"
```

Replace the example path with your own. The command prints a private address if the browser does not open; paste it into the address bar. If Node.js was installed privately by the launcher, npm may not be available in a separate terminal; use the launcher for its default data folder. An instance started before recovery support was added needs a one-time stop and restart with the same data folder.

### Manual setup

#### Prerequisites

- Node.js matching the [package engines](./package.json): `^22.18.0 || >=24.0.0`. This means Node 22.18.0 or newer within 22.x, or Node 24.0.0 or newer; Node 23 is outside the declared range.
- npm, included with Node.js.
- A copy of this project. A Git commit is recommended for source-control provenance; source hashes are also retained.
- For live collection: Azure CLI sign-in or a configured default Azure credential with Dataverse read access.
- A dedicated website/application source directory, a Git remote, or Power Platform CLI for site-type-specific downloads. Downloaded content is not necessarily complete source.
- For external application: an authorized operator and the organization's approved configuration or ALM process.

Synthetic training and unit tests need no Azure credentials or Power Pages site. Dependency installation requires access to the configured npm registry.

#### Start the cockpit

These are the manual PowerShell commands for contributors or users who prefer a terminal. Replace the example path with your checkout location and run all commands from the project root.

```powershell
Set-Location "C:\path\to\power-pages-wildcard-column-names"
node --version
npm --version
npm ci
npm start
```

For role capture, browser verification, or Playwright tests, also run `npm run browsers:install` after `npm ci`. This is not required for synthetic training.

Open the complete loopback URL printed in the terminal. It includes a private access key in the URL fragment; the frontend removes the fragment and keeps the key in that browser tab's session storage. Do not share the launch URL or expose the server through a tunnel/reverse proxy.

The cockpit starts in your system's light or dark theme; the header lets you switch themes on both the unlock screen and the dashboard.

A compact disclaimer remains visible below every tool screen and inside dialogs without covering controls. **Full disclaimer** opens the repository's complete notice in a separate tab, including before unlocking.

The footer also shows a **Build** identifier. It is a fingerprint of the source and dependency manifest used when the UI was built: unchanged inputs produce the same identifier across rebuilds. Compare it with the identifier from a trusted current build; it does not check for updates automatically. After updating source, rebuild and restart the server, then refresh the page. The identifier describes the built UI's source snapshot, not a separately verified running backend.

Text inputs, including the PowerShell bootstrap script, are normalized from CRLF to LF before fingerprinting so Windows checkout line endings do not change the identifier. Older builds missed PowerShell normalization and could show different identifiers for the same source. If two machines disagree, update both to the same revision containing this fix, stop each machine's own server with Ctrl+C, rerun the launcher, and refresh the browser. If they still disagree, compare the commit, local edits, dependency lockfile, and extra files under the build-input directories (`assets`, `audit`, `cockpit`, `core`, `fixtures`, `inventory`, `scanner`, `tools`). Matching identifiers are not proof of byte-identical compiled output or installed runtimes.

`npm start` builds the frontend and starts the server at `http://127.0.0.1:4173`. Choose **Try synthetic mission** to run the real workflow against fabricated inputs without contacting an environment. Review its before/after plan, approve the simulation, and inspect verification and downloadable evidence.

### Guided mode and Advanced mode

The cockpit opens in **Advanced mode**, with the command center, change plans, call sites, verification, history and connections. Choose **Guided mode** or **Launch guided mode** to prepare a working directory, connect a site, review caller and column evidence, and apply an eligible settings-only batch locally.

- Choose an existing repository root, clone into a new directory, or download a traditional website or code site into a new directory. PAC sign-in is separate from Azure CLI and can change PAC's active profile.
- The guided connection dialog walks through environment sign-in, website selection, working-directory preparation, and review. Use **Back** to revisit a step; analysis reads configuration but does not deploy changes.
- Review every proposed setting and select the needed metadata-backed columns. Recommendations are evidence, not proof: omitting an observed column can break a caller, and external or dynamic callers may require other columns. Unresolved scan findings block local apply.
- Apply edits only to uniquely identified exported YAML site settings whose IDs, names, original values and source hashes match. A failed or interrupted batch can be partial; inspect the working directory. File checks reduce but cannot eliminate races with other processes editing the same files.
- Verify local file hashes, optionally commit the changed setting files, optionally push the current branch to a chosen remote, and declare local completion. Each action requires explicit confirmation. Untracked files are committed in full, existing staged changes block the commit, and a tracked setting with pre-existing edits must be committed manually.
- Local verification and completion do not deploy changes, establish complete caller coverage, validate permissions, or prove runtime behavior. The optional decision guide remains available; the [hosted pilot](./docs/hosted-pilot.md) has no local workspace workflow.

Use **Connections & sessions** to check prerequisites and manage registered targets. You can edit or delete a target only before any associated mission reaches **Review**; an active mission also temporarily blocks changes. Editing changes only the target configuration, not existing mission snapshots. Deleting permanently removes the target, its missions, role profiles and saved sessions, and journeys. PortalScope-owned source copies are removed only when no remaining record uses them; external source directories are never deleted. Incomplete mission history blocks target changes. PortalScope uses the current user's existing Azure CLI session by default, including when started with **Start PortalScope.cmd**. An explicitly supplied `AZURE_CONFIG_DIR` selects that profile instead. **Sign in to Azure CLI** opens a separate Windows console; signing in may change the active account in the shared CLI profile. Complete sign-in in the console and account windows; if the request times out, finish or close the console before retrying.

`npm ci` installs [locked dependencies](./package-lock.json). For implementation tests and a programmatic synthetic audit, see the [contributor guide](./CONTRIBUTING.md#testing-changes).

## Live analysis and manual remediation

**Production release: NO-GO pending authorized qualification.** Start in nonproduction; no local result proves complete environment mitigation.

1. Independently inventory every in-scope site and wildcard, including disabled-table settings. Record inaccessible, excluded and unknown sites explicitly; cockpit discovery is not independently reconciled. The cockpit's **Scope reconciliation** tab compares an administrator-supplied list with a read-only discovery snapshot and registered targets and records a self-declared sign-off; see the [scope sign-off procedure](./docs/scope-signoff-procedure.md) and [administrator request](./docs/administrator-scope-request.md).
2. Select **Connect website**, discover and confirm the organization, website record, hostname and environment classification. Labels are operator declarations.
3. In **Connect and analyze a website**, prepare a dedicated working directory: use an existing repository root or directory, clone a Git remote into a new directory, or download a traditional site or code site into a new directory. Enter an absolute local path; existing source without a repository is initialized with Git. Git clone and PAC downloads never overwrite an existing destination; a failed operation leaves its new directory for inspection. PAC downloads require Power Platform CLI and its own authenticated profile; use the dialog's **Sign in to Power Platform CLI** button or run `pac auth create --environment <organization-url>` separately. Azure CLI sign-in does not sign in PAC. Downloads do not prove all callers or original SPA source are present. Alternatively, select **Upload a private copy** and browse to a source folder; those files are copied into private cockpit state rather than analyzed in place and cannot be locally modified by the wizard. Local hashes identify scanned content, not the deployed release. Independently bind source to the deployed release.
4. Analyze the selected site, inspect errors and exceptions, and review each proposed column against actual callers and metadata. Independently assess web roles, table permissions and applicable column controls; the current security snapshot is incomplete.
5. In Guided mode, review each proposed setting and, if the batch is unblocked, apply it to the matching local export, verify the files, and optionally commit or push. Use a dedicated external working tree, not the uploaded private copy. Obtain explicit organizational approval and promote changes separately through a supported process; no cockpit approval applies live settings. Traditional cross-environment PAC uploads can be full uploads and deletion manifests can delete records; code sites require their approved build and solution pipeline. Do not edit permissions or automatically restore `*`.
6. On the plan, **Reconcile an external change** records an operator declaration and requests read-only checks. It is not proof of approval or application. Production requires the additional displayed confirmation. Reconcile actual values independently and exercise appropriate role/column and feature journeys. Missing evidence remains unverified.
7. Download the evidence JSON and **printable CAB report** for each site. Open the HTML report locally in a browser and use Print to save a PDF if needed. Its decision guide groups common recorded findings and describes conditional workload impacts. Review the full findings, warnings and gates too, as the guide does not cover every issue. The report includes a redacted JSON snapshot; compare its evidence SHA-256 with the separately downloaded JSON's `integrity.sha256` (download again if the mission changed between exports). The hash is an integrity check, not a signature, deployment attestation, or environment-wide sign-off. Review both files for sensitive information before sharing.

If application or verification fails, preserve the outcome, independently inspect actual state, recollect, and seek fresh approval before retrying. Production, drift watch, and automatic retries are read-only; normal cockpit missions do not approve interactive mutations.

### Nonproduction qualification checklist

- Assign authorized operator and reviewers; document permissions and obtain an independent administrative site/wildcard inventory.
- Pilot each claimed standard/enhanced and traditional/SPA combination with isolated test data; reconcile every site, model, hostname, pagination and denied/partial collection.
- Compare original source, build artifact and actual release on each site; investigate unsupported callers and dynamic paths.
- Verify the supported change and recovery mechanism, solution layers and concurrent drift behavior; read back the exact values after propagation.
- Test effective allow and deny access for relevant roles, tables and applicable column controls, and assert response shapes across feature journeys.
- Record missing sessions, records or journeys as unverified. Keep production verification read-only and independently approve any production change.

Official references: [enhanced data model](https://learn.microsoft.com/en-us/power-pages/admin/enhanced-data-model), [virtual table considerations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/virtual-entities/api-considerations-ve), [Power Pages ALM](https://learn.microsoft.com/en-us/power-platform/alm/power-pages/power-pages-solutions), [SPA tools](https://learn.microsoft.com/en-us/power-platform/alm/power-pages/spa-developer-tools), [column permissions](https://learn.microsoft.com/en-us/power-pages/security/column-permissions), and [wildcard migration](https://learn.microsoft.com/en-us/troubleshoot/power-platform/power-pages/migrate-web-api-wildcard).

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
| `AZURE_CONFIG_DIR` | Explicit CLI profile directory; otherwise Azure CLI uses the current user's normal profile. |

## Commands

Terminal `npm` commands below require Node.js/npm on that terminal's PATH. The Windows launcher manages its private runtime automatically.

| Command | Purpose |
| --- | --- |
| `& ".\Start PortalScope.cmd" --check` | Check Windows setup without installing, building, or starting the cockpit. |
| `& ".\Start PortalScope.cmd"` | Verify prerequisites, install missing or mismatched dependencies, build, authenticate, and start or reopen the local cockpit. |
| `npm start` | Build and start the private local browser cockpit on port 4173 by default. |
| `npm run kit -- serve --port 0 --open` | Start a built cockpit on an available loopback port and open the default browser on Windows. |
| `npm run kit -- open [--data-dir <directory>]` | Verify and reopen the running private instance without memorizing a key or restarting the server. |
| `npm run browsers:install` | Install Chromium for role capture and browser verification. |
| `npm run dry-run` | Persist an isolated synthetic mission through planning, simulated approval/application, and verification. |
| `npm run verify-evidence -- <report.json>` | Check report content integrity, not the current environment or deployment approval. |

For another port/directory, use `npm run kit -- serve --port 4175 --data-dir "C:\private\power-pages-state"` after building.

## Troubleshooting

- **PowerShell says `bootstrap.ps1` is not digitally signed:** run `Get-ExecutionPolicy -List` in Windows PowerShell. The launcher unblocks its bootstrap script under `RemoteSigned` (including when all scopes are `Undefined` and it uses `RemoteSigned` for its child process). If the effective policy is `AllSigned`, or your organization does not permit unblocking, ask IT for an approved signed distribution or installation method; unblocking does not satisfy `AllSigned`. See [Microsoft's execution policy documentation](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-5.1).
- **Preflight reports `[SETUP NEEDED]`:** run the [Windows launcher](<./Start PortalScope.cmd>) without `--check`. If installation fails, check access to the configured npm registry and read the reported error before retrying.
- **npm reports `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`:** npm could not validate the certificate for a package download. The lockfile uses Azure Artifacts, which may redirect downloads to `*.vsassets.io`. If your organization's CA is already trusted by Windows, open PowerShell in the extracted PortalScope folder and paste this as **one line**, then press Enter (requires Node.js 24.6+ or 22.19+):

  ```powershell
  $env:NODE_USE_SYSTEM_CA = '1'; & ".\Start PortalScope.cmd"
  ```

  Keep both the `;` and the `&`: `;` separates the two statements, and `&` runs the launcher. If PowerShell only prints `.\Start PortalScope.cmd`, it treated the path as text. A running launcher prints preflight output rather than just the path.

  This uses the Windows certificate store without disabling TLS verification. If it still fails, ask IT to verify the certificate chain, proxy settings, and approved access to the package feed and its download host. Don't share signed download URLs or unredacted npm logs.
- **npm reports `EPERM` while cleaning `node_modules`:** if a separate install error follows, address that first. If cleanup still fails, close any active PortalScope windows or editors using that checkout, then retry from a freshly extracted ZIP in a writable local folder.
- **Preflight reports `[OPTIONAL]` for Chromium:** synthetic training does not need it. Resolve the reported network or browser issue, then reopen the launcher to retry installation. With Node.js/npm on your terminal's PATH, you can also use `npm run browsers:install`.
- **TypeScript fails to run directly:** check `node --version` against the declared engine range and rerun `npm ci` if dependencies are missing.
- **Tab locked or access key lost:** use the [local reopen command](#recover-a-locked-tab) with the same state directory; do not delete or edit the lock file to bypass access checks.
- **Discovery or collection reports `credential acquisition failed`:** with **Azure CLI session** selected, install Azure CLI and sign in to an account with access to the Dataverse organization. The normal CLI session is reused automatically unless `AZURE_CONFIG_DIR` selects a different profile for PortalScope or the terminal. If the organization is in another tenant, sign in to that tenant and enter its tenant ID; verify the Dataverse organization URL and retry. For **Configured default Azure credential**, check that credential's configuration and tenant instead. The error happens before the Dataverse read and does not identify why token acquisition failed; an administrator may need to review Entra sign-in logs and policy. Keep tokens, local access keys, and unredacted sign-in errors private.
  To sign in to a specific tenant, use the same Windows account and CLI profile used by PortalScope and replace the placeholder:

  ```powershell
  az login --allow-no-subscriptions --tenant '<tenant ID>' --output none
  ```
- **Collection reports `expected string, received undefined`:** a required field is missing from a returned Dataverse record. Current builds identify it with `Dataverse field '<field>' failed validation`; older builds report an empty validation path without the field name. Update and rebuild to obtain the field name before investigating the record or read permissions. Do not supply placeholder values or change tenant records merely to suppress the error.
- **Collection reports a missing `adx_name` or `mspp_name` on a role or permission:** current builds retain the unnamed record with an explicit diagnostic label and an incomplete-inventory error instead of aborting collection. The plan remains blocked. Review the identified record and applicable read permissions with the environment owner; missing display text does not prove that the role or permission is absent.
- **Discovery or administrative inventory intake reports `Invalid UUID` at a site ID:** older builds incorrectly required website record IDs to follow UUID version/variant rules. Dataverse GUIDs need not follow those rules. Update to a build with GUID validation, rebuild and restart PortalScope, then refresh the page. Manual Website ID entry requires the same fix; do not alter the actual record ID.
- **Site download unavailable:** install Power Platform CLI, sign in with its separate authentication profile, verify the website type and data model, and choose a new destination. Alternatively, acquire the source independently and select its local directory.
- **View configuration blocks:** supply observed version evidence and confirm an active public `Power Pages Web API Columns` view on site version 9.8.8.x or later.
- **Live update unavailable:** direct updates are deliberately disabled. Follow the approved external process; do not bypass the guard.
- **Application verification incomplete:** add role sessions, feature journeys, and suitable test records, then verify again.
- **Source/setting changed after approval:** recollect; do not transfer approvals/reviews to changed inputs.
- **Port occupied:** choose another port; never terminate an unrelated process.

## Contributing and project status

See the [contributor guide](./CONTRIBUTING.md) for development, design, tests and the remediation work board. The [local evidence API guide](./docs/local-evidence-api.md) documents administrative comparison, scope reconciliation (snapshots, dispositions, sign-off), external handoff and source/observation validation; these do not establish live qualification.
