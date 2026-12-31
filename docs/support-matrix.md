# Capability and support matrix

**Production: NO-GO. No live path is qualified.** This is an independent, AS-IS local tool, not Microsoft-supported software. “Implemented” below is not tenant certification, an authorization recommendation, or a release approval. Local card completion does not raise an assessment score.

## Independent axes: do not infer one from another

The **standard/enhanced data model** selects website/configuration representation (`adx` / `mspp`). **Traditional site versus SPA** determines source acquisition and deployment. **Power Pages authorization versus enhanced authorization (preview)** determines applicable role/record/column controls. Enhanced authorization preview is **not** the enhanced data model. Record all three axes and the actual site version independently; “auto” data-model detection cannot identify or qualify the other axes.

| Data model | Site / acquisition | Authorization model | Current local capability | Live qualification |
| --- | --- | --- | --- | --- |
| Standard | Traditional site; independently acquired dedicated export/source | Power Pages web roles, table permissions and applicable column profiles | Website-scoped inventory, AST source analysis and settings-only proposals; applicable column-control evidence must be separately inspected | Unknown; no actual export-to-release or effective-control proof |
| Enhanced | Traditional site; independently acquired dedicated export/source | Power Pages authorization | Model detection and collection code; same conservative plan/reconciliation boundaries | Unknown; effective managed layers, dependencies and promotion require independent proof |
| Either, if applicable to the actual site | SPA; original project and release/build artifacts supplied separately | Power Pages authorization | Local readable source can be scanned only within supported syntax; original-project acquisition and deployment linkage are not automatic | Unknown; framework/bundler coverage and source/build/assets/solution/deployment chain require pilot evidence |
| Either, if applicable | Any site; operator-local source | Enhanced authorization **preview** | Contract can represent column-control collection status; missing/denied/unsupported or legacy snapshots must remain unknown/unverified, not known-empty | Unqualified preview path; require effective Dataverse column-security/profile/role mappings and actual behavior evidence; do not infer compatibility from model detection |
| Either / unknown | Compiled-only bundle, missing source, external/generated code, unknown acquisition | Any / unknown | May expose unresolved findings; not a supported complete source analysis or safe “no callers” verdict | Unsupported as a complete-proof path; obtain original project or record unresolved exclusion with independent disposition |

These are analytical combinations, **not claims that every combination is offered or supported by Power Pages**. Confirm platform availability and preview terms for the actual target through official documentation and an authorized administrator.

The connection dialog can invoke site-type-specific PAC downloads into a new local directory; PAC authentication is separate from Azure CLI. Live download behavior has not been qualified for every site type or tenant. This tool does not discover original SPA projects, recover authored source from bundles, upload broad site exports, edit permissions, or apply live settings. Traditional export, SPA original project, and compiled-only evidence are not interchangeable. Use the [source evidence matrix](./source-support.md) and [inventory intake guidance](./inventory-runbook.md) for implemented transport/scanner details and limitations.

Custom activity tables need separate manual migration and verification. Power Pages requires at least one directly defined column, not just inherited `activitypointer` columns, in the column configuration and in `$select` when used. PortalScope identifies custom activity tables from live metadata but does not establish column origin, so it blocks their proposed changes rather than presenting an inherited-only list as valid. See [Microsoft's Web API limitations](https://learn.microsoft.com/en-us/power-pages/configure/web-api-overview#limitations).

## Versions and validation boundaries

| Component / feature | Declared or implemented boundary | What is actually evidenced |
| --- | --- | --- |
| Node.js | Package engine `^22.18.0 \|\| >=24.0.0`; Node 23 excluded; Node 24 LTS recommended for clean validation | Cyan local checks used Node **22.24.0**, npm **10.9.9**. This does not certify every engine-admitted version |
| npm dependencies | `npm ci` with committed `package-lock.json`; do not infer support from floating registry versions | Local validation reused the existing dependency tree; no clean install was performed for Cyan |
| Power Pages explicit fields | Logical table/column validation, related-table coverage and unresolved-input guards | Synthetic fixtures and mocked reads, not a live site-version certification range |
| View-derived columns | Active public view exactly named `Power Pages Web API Columns`; implemented eligibility requires site version at least **9.8.8.x**, nonempty valid primary-table columns and supplied version evidence | Local gate/view parser tests only; version threshold is not a claim that the target is running it or that a live release is supported |
| Browser | Playwright Chromium with the locked dependency version; responsive/keyboard checks in runtime specs | Headless local Chromium only; no Safari/Firefox, assistive-technology, independent operator or real tenant certification |
| Windows launcher | PowerShell and supported Node/npm; documented clone/ZIP workflows | Maintainer/local tests are not the independent clean-Windows operator test; that gate remains open |

## Evidence is dimension-specific

| Dimension | Local evidence entry point | Missing evidence / limitation |
| --- | --- | --- |
| Registered-target denominator | Cockpit register uses registered `state.targets` and all stored summaries requested with `/api/state?history=all`; latest live run per target, selected detail only | Not independent admin discovery. Deleted/unregistered/inaccessible sites are not proven absent; summaries do not expose all detailed unsupported-input states |
| Inventory and identity | [Inventory/scanner tests](../tests/inventory-scanner.test.ts), [environment tests](../tests/environment.test.ts) | Actual org/environment/hostname binding and independent administrative denominator remain pilot requirements |
| Source analysis | [Scanner tests](../tests/inventory-scanner.test.ts), [source matrix](./source-support.md) | No blanket framework support; unsupported/dynamic/parse failures need source-bound review |
| Configuration read-back | [Mission tests](../tests/cockpit.test.ts), [cockpit browser spec](../runtime/cockpit.spec.ts) | `CONFIG_VERIFIED` is scoped; a match does not establish a supported write route, deployed source identity or effective security |
| Release/provenance | Optional versioned source-provenance intake; UI shows UNKNOWN/DECLARED/LINKED/MISMATCH separately | A supplied reference or local LINKED status is not independently authenticated deployment proof |
| Security / column controls | Optional versioned collection snapshot; role/table comparison is shown separately from column controls | Legacy absence, denied reads and unsupported controls are not successful collection; known-empty collection is not effective authorization proof |
| Runtime | [Portal verification spec](../runtime/portal-verification.spec.ts), cockpit recorded checks/journeys | Empty data, generic errors, expired sessions, unvisited branches, unconfigured roles and incomplete CRUD/deny coverage remain unverified |
| Delivery and approval | Manual settings-only external process plus scoped reconciliation | Local declaration is neither approval nor proof of application; live changes and recovery have not been qualified |

See the [operator runbook](./operator-runbook.md) and [independent pilot checklist](./pilot-checklist.md). Test names and source links describe where local checks live; only an actual recorded command/result can establish that a specific snapshot passed. CI configuration is not evidence that CI ran.
