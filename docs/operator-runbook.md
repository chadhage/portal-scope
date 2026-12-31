# Operator runbook

**Production NO-GO.** This is a local investigation tool. Direct live settings writes are disabled for standard and enhanced data models. “Approve” is synthetic simulation only. External declarations, local checks and integrity hashes do not authorize deployment or establish independent sign-off. Start with the [support matrix](./support-matrix.md) and [disclaimer](../DISCLAIMER.md).

## Actors and least privilege

Assign named people through the organization's approved process; no individual or contact is supplied by this repository. Separate reviewer and deployer from the person proposing a change where policy requires. Record actual identities and approval references privately, not in public fixtures.

| Actor | Responsibility | Least-privilege boundary |
| --- | --- | --- |
| Repository owner / release maintainer | Approves project releases, support policy and license/distribution terms | Repository access only; repository ownership is not tenant deployment authority |
| Authorized environment administrator | Supplies independent administrative site denominator, authoritative org/environment/hostname mapping, model/auth/version and production classification | Existing approved administrative read/export capability for the requested scope; do not grant broad tenant access to the cockpit merely to fill a gap |
| Collection operator / source custodian | Registers targets, acquires dedicated source, runs analysis, records omissions and exports sanitized evidence | Approved Dataverse **read** access to relevant website/configuration/settings, views/metadata, web-role/table-permission and applicable column-control records; read-only access to the source/release evidence. No settings/solution/permission write grants needed for collection |
| Independent reviewer / security reviewer | Reviews denominator differences, complete source coverage, proposed explicit values, release/security bindings and missing evidence | Read access to reviewed evidence and relevant effective security configuration; no deployment grant implied |
| Authorized deployer / change approver | Approves and executes supported external configuration/ALM delivery, and separately approves recovery | Only existing site/model-specific deployment privileges for the exact approved target/artifact/change; do not use a blanket admin grant or the collection identity for convenience |
| Runtime tester / business verifier | Exercises allowed and denied behavior with independently corroborated identities | Dedicated accounts with each actual least-privilege web role, record scope and applicable column restrictions; approved isolated nonproduction records for mutations |
| Independent release sign-off authority | Accepts or rejects each gate and exact release based on evidence | Organization-defined authority; no local UI checkbox or status confers it |

Exact tenant security-role names, table privileges, field access, service-principal grants, environment roles and preview availability vary by installation. Have the administrator determine and approve them. This runbook does **not** invent an exact grant set or recommend System Administrator. A denied read is a gap to disposition, not a reason to silently elevate privileges or report no findings. Role labels typed into a browser profile do not prove identity or effective privileges.

## 1. Prepare and rehearse without tenant access

1. Follow [Windows quick start](../README.md#windows-quick-start) or [manual setup](../README.md#manual-setup). Keep the checkout and private state under your control; do not expose loopback through a tunnel or reverse proxy.
2. Record the exact source snapshot/commit, lockfile, build identifier and validation command results. The UI build ID identifies built inputs, not an independently verified backend or deployed site.
3. Launch the local cockpit, run **Try synthetic mission**, inspect the plan, approve the **simulation**, and download synthetic evidence. Keep this labeled synthetic. It cannot satisfy a tenant, role or business-user pilot gate. **Guided mode** can prepare a local working directory and edit reviewed exported settings (see the [README](../README.md#guided-mode-and-advanced-mode)); it does not replace the independent scope, source and approval steps below or deploy changes.
4. Confirm the capability report; missing tools, browser installation or credentials must not cause synthetic fallback in a live workflow.

## 2. Establish independent scope before analysis

1. Obtain the administrator's site inventory with capture time, source, environment/org identifiers, site IDs, names, model, authoritative hostnames, exclusions and evidence reference. Distinguish “empty verified denominator” from missing evidence.
2. Reconcile this denominator against registered and collected targets. Record missing, extra, duplicate, excluded, inaccessible, failed and unsupported sites individually. Never count the same outcome twice. Unknown or excluded scope cannot be treated as wildcard-absent.
3. The cockpit **registered-target environment register** covers registered targets only and requests all stored mission summaries via `/api/state?history=all`. It shows latest stored live runs; only the selected latest mission's details are inspected. Synthetic runs are excluded. Deleted history and unregistered sites remain unavailable. This is not an authoritative tenant/environment census.
4. Administrative inventory intake, when available in the integrated backend, uses authenticated local `GET/POST /api/administrative-inventories`. Its version-1 input records `orgUrl`, `environment`, administrative `source`, ISO `capturedAt`, `evidenceReference`, and site entries. Accepted snapshots are operator-supplied declarations tagged `independentVerification: UNVERIFIED`; neither persistence nor a PAC/admin-center label independently authenticates the source. Keep authoritative reconciliation evidence separately. The registered-target panel does not itself reconcile this intake.
5. In the integrated backend, authenticated local `POST /api/environment-assessments` with `{ "administrativeInventoryId": "<stored-snapshot-id>" }` persists an immutable comparison of that administrative declaration against latest registered-target missions from **all stored history**. `GET /api/environment-assessments` lists historical comparison snapshots. These are point-in-time comparisons, not fresh platform collection, and always have `authoritative: false`; they do not fabricate independent discovery or authenticate the supplied denominator. Review every difference and collect actual independent evidence separately. The UI register is distinct from this persisted comparison.

## Target maintenance

In **Connections & sessions**, edit or delete a target only before any associated mission has reached **Review**. A mission reaching `BLOCKED` or `READY` locks the target permanently for management; active missions also temporarily block changes. Incomplete mission history blocks edits and deletion rather than risking an incorrect unlock. Editing changes the target's current configuration only; existing mission snapshots remain unchanged.

Deleting a target is permanent and cascades to its associated mission records, role profiles and saved browser sessions, and reusable journeys. PortalScope removes its own private source copies only when no retained target or mission still references them. It never deletes the external source directory selected by the operator. Deletion does not reverse any external configuration or deployment. Review the confirmation dialog and retain any required private evidence before proceeding.

## 3. Acquire and bind the actual source

1. Confirm data model, site type/acquisition and authorization model independently. See the [matrix](./support-matrix.md); enhanced authorization preview does not follow from enhanced data model.
2. Obtain traditional site exports through the approved platform process, or use the connection dialog's traditional PAC download into a new directory. PAC requires separate authentication. For an SPA, obtain the **original project**, build inputs/outputs and relevant release assets. A PAC code-site download or compiled-only bundle is not necessarily a complete substitute.
3. Use a dedicated source directory, not a whole repository, home directory, credential store or shared working tree. Inventory omitted/external/generated/framework/unsupported files before scanning.
4. Bind the source manifest/hash to the exact org/site/release, build/artifact hashes and deployment/promotion references. Independently compare actual deployed assets and effective managed layers. Local provenance intake can be UNKNOWN, DECLARED, LINKED or MISMATCH; even LINKED is not platform attestation.
5. Integrated local intake utilities are `npm run kit -- provenance-check <expected-binding.json> <candidate.json>` and `npm run kit -- observation-check <expected-behavior.json> <candidate.json>`. Replace placeholders with approved local JSON files following the [source intake contract](./source-support.md). These validate caller-supplied expected/candidate binding or behavior evidence only; they do not contact a tenant, acquire source or prove an observation occurred. Imported `LINKED` provenance downgrades to `DECLARED`; mismatches return nonzero. Record the actual result and do not treat a syntactically valid local intake as independent attestation.

## 4. Collect, inspect and review

1. Only with authorization, register the exact org/site/environment/hostname and select **Analyze now**. Use an approved read identity. Do not sign in or contact a tenant as part of synthetic/local release validation.
2. Review collection failures and every inventory/scan warning. Missing pages, denied metadata, unknown identity, unsupported column controls, scan errors and no callers require explicit dispositions, not a clean verdict.
3. Inspect source-bound caller evidence. Resolve dynamic calls only using actual source/release-bound evidence; do not guess columns. Excluding a caller requires supported out-of-scope evidence, not merely difficulty analyzing it.
4. Review the **settings-only** before/after delta, source hash, plan hash, existing columns, gates, views, roles/table permissions and applicable column controls. The tool does not approve permission edits.
5. Obtain separate review and deployment approvals bound to exact target, release, artifact, expiry and scope through the organization's system. Local state is not a substitute for that approval system.

## 5. Supported manual external delivery

1. Recollect and compare the relevant settings, views, security and release snapshot immediately before handoff. Drift invalidates the affected approval/evidence and requires a newly reviewed plan. Manual delivery has a residual race and is not atomic.
2. Have the authorized deployer apply **only** the approved explicit settings delta through the platform's supported site/model-specific configuration or ALM process. For managed enhanced/SPA delivery, verify the approved artifact, dependencies, target layers and actual promotion outcome. Do not edit managed layers blindly or upload a broad site export as a shortcut.
3. Record per-setting actual outcomes, time, target, external approval/deployment references and sanitized read-back. Stop on conflict, timeout, partial or unknown result; never auto-retry a whole batch.
4. Use **Change plans → Reconcile an external change** only if you can truthfully declare that exact batch applied externally. The declaration proves only that a statement was made, not who approved/deployed it or that it was applied. A production confirmation phrase, if requested, is an acknowledgement for read-only reconciliation, not a write authorization.
5. Compare fresh read-back to explicit planned values. `CONFIG_VERIFIED` covers scoped checks only. Provenance, security, runtime and independent sign-off remain separate; old VERIFIED records are not full live proof.

## 6. Verify behavior and disposition gaps

- Before a live verification verdict, the engine recollects settings and metadata and rescans the local source, including after cache retries. Material drift or failed final read-back invalidates the affected runtime claims; recollect and review again rather than trusting an earlier passing probe. This is a point-in-time read-only check, not an atomic guarantee or independent deployed-source attestation.
- Inspect all five **Verification dimensions**. Unchanged collected role/table metadata is not complete column-security or effective-access proof. Legacy missing snapshots remain unknown.
- Independently corroborate each actual role/identity and record/column scope. Record allow **and deny** evidence, successful feature-specific journeys, and all unvisited branches.
- Production verification is **read-only**. Normal mission flows do not authorize runtime mutations. Any nonproduction CRUD test requires separate approval, isolated records and cleanup; production navigation/assertions do not establish nonproduction CRUD coverage.
- Expired sessions, generic HTTP errors, empty results and skipped/unverified checks do not prove policy enforcement. A response on a shared route does not by itself identify every caller.
- Export only necessary sanitized evidence, retain original private evidence under approved controls, and obtain an independent release-bound disposition for every missing item. Follow the [pilot checklist](./pilot-checklist.md). Keep production NO-GO and the score unchanged until independently qualified.
- Download the printable CAB report alongside the evidence JSON; open the HTML locally and print or save as PDF. Compare the report's evidence SHA-256 to the JSON's `integrity.sha256`: separate downloads may differ if the mission changes. The report also embeds its exact redacted JSON snapshot. Inspect both files before sharing; neither records an independent CAB decision or authenticates the environment.

## 7. Manual recovery from partial, conflicting or unknown delivery

Stop further work; preserve actual state and sanitized error/read-back evidence. Do not declare the whole batch successful, replay automatically, delete failed history, widen permissions, or restore `*`.

Recollect every affected setting and relevant sibling/view/security/release evidence, compare intended and actual explicit values, and get a new narrow recovery approval. The deployer uses the supported configuration/ALM route to apply a reviewed **explicit configuration** or release-specific forward fix, accounting for managed layers. Reconcile again, re-run authorized scoped checks, and independently assess impact. Cache clearing or a later match cannot erase an earlier partial result or manufacture runtime/release proof.

If safe recovery cannot be established, leave the outcome unknown/failed and escalate through the existing organizational change process. No automatic wildcard rollback is supported.

## Private state, retention and session expiry

### What is stored

The default private directory is `%LOCALAPPDATA%\PowerPagesCockpit\<workspace-hash>` on Windows, derived from the resolved checkout path. The startup terminal identifies the actual directory; a custom `--data-dir` overrides it. Do not guess the hash or delete another checkout's state.

- `targets.json`, `missions`, source snapshots under `sources`, and profile/journey metadata can contain private hostnames, IDs, paths, source, settings, review notes and evidence references. Journey inputs can be sensitive even when not passwords.
- Choosing a source folder in the local connection dialog transfers its selected files over the authenticated loopback connection and copies them under the private `sources` directory for scanning and rescans. Source is not fetched from the Power Pages server. Select only source approved for local storage; a file may be at most 5 MiB and the selection is limited to 5,000 files / 100 MiB total. Incomplete staged imports expire after 30 minutes of inactivity while the cockpit is running and are removed on graceful shutdown; after target registration, source remains with private state for scanning and rescans.
- `sessions\<profile-id>.json` contains browser cookies/origin storage and must be treated as credentials. The normal API/evidence flow excludes authenticated browser state, but that is not a guarantee that every operator note or source file is safe to share.
- Azure CLI uses the current user's normal profile unless `AZURE_CONFIG_DIR` selects another profile. These profiles are separate from cockpit state; signing in may change the active CLI account, and deleting cockpit state does not sign out or erase them. Earlier PortalScope versions may have left an unused private profile under `azure-cli` in the cockpit directory; handle it as credential-bearing data under the retention policy.
- Instance recovery metadata includes the local access key. The complete launch URL and browser session-storage key are secrets. Locking a tab removes its key; it does not stop the server, invalidate another unlocked tab, log out Azure CLI or revoke captured site sessions.

Storage requests restrictive file modes, but this is **not application-level encryption** or proof of Windows ACL isolation. Use an approved private local directory, verified OS access controls and encrypted storage. Avoid synced/public folders, shared accounts and screen captures of private launch URLs. Do not place secrets in source reviews or journey fill steps.

### Retention and sanitization

Damaged historical mission JSON, schema-invalid records, identity mismatches and records lost during a history scan are reported as incomplete history. Valid missions remain available, while the cockpit displays a persistent warning and refuses new registered environment assessments until the damage is resolved. Original damaged bytes are not deleted or rewritten by recovery. Preserve and inspect the named files privately; only restore a record from trusted evidence, then refresh or restart to rescan. Filesystem access failures remain errors, not empty history. Do not delete evidence just to clear the warning or treat an older available run as the latest actual run.

If local application was interrupted, an unchanged working directory returns to review; otherwise the batch is marked partial. Inspect the working directory and Git diff, including changes that may not be recorded in the mission, before recollecting. A failed Git hook leaves the selected files staged; retry is allowed only if the index still contains exactly the verified batch. Inspect the index before changing it.

If a private register is damaged, stop PortalScope and restore it from a trusted backup after preserving the original. If `server.lock` is damaged or its PID belongs to another process, do not remove it while PortalScope is running: stop all instances, verify the recorded PID, preserve a private copy and then remove only that lock file. The lock can contain the local access key; do not share it.

Apart from cleanup of incomplete staged source imports described above, there is no automatic retention schedule or garbage collection for completed private state, and there is no secure erase guarantee or universal session-expiry indicator. The data owner must approve a retention period and owner, including downloaded reports, browser downloads, test traces/screenshots, terminal history, backups and any external approval system.

Before sharing, inspect the **actual exported file** and remove tokens, cookies, personal/record values, tenant/site identifiers, private paths, source excerpts and deployment references not needed for the audience. Keep only the minimum relevant evidence through an approved private channel. Sanitization changes bytes: preserve the original privately, record the sanitized copy's own digest and do not claim the original digest authenticates edited content. Integrity hashes are not signatures or authenticity attestations.

Generated tenant evidence is not for Git or GitHub Pages. There is a narrow repository exception for sanitized **local remediation metadata only**: `evidence/remediation/{cards,activity,integration,board,purple,gold,yellow,cyan}.json`. Those public/local-validation files must never contain tenant evidence, private state or credentials. Ignore rules are not a privacy control; inspect every staged/exported file.

### Expired or suspect sessions

READY/captured status is not a proof that a session remains valid. Check actual identity/role behavior and authentication freshness before runtime testing. An authentication redirect, expired cookie, 401/403 or generic error alone does not demonstrate a column-policy deny. Stop, record the gap as unverified, close the obsolete capture/context and create a fresh authorized role session; never paste credentials into journeys. Re-run only the approved scope and invalidate affected prior conclusions.

Lock the cockpit when unattended and close all private tabs after use. Restarting normally creates a new local key unless an explicit fixed access key was configured; revoking a local key does not revoke identity-provider/site credentials. Use the organization's approved sign-out/revocation process if credential exposure is suspected.

### Safe local cleanup

1. Confirm the exact dedicated data directory and ownership in the startup terminal. Preserve only required sanitized audit/recovery evidence and approved private originals before deletion. Obtain retention/legal approval where required.
2. Stop the **specific instance you own** using `Ctrl+C` in its original server window; close browser capture windows and private tabs. Stop read-only watches by stopping that instance. Do not kill processes by name, disturb another cockpit, or delete its running-instance lock files to force a restart.
3. After the instance is stopped, delete only its confirmed dedicated state directory using your organization's approved file-management procedure. Deleting it removes target/history/profile/journey/source/session records and its default CLI cache; it does not reverse any external change.
4. Separately handle exported evidence, browser downloads/traces and approved backups under their retention policy. Do not delete an externally supplied `AZURE_CONFIG_DIR` or shared identity cache; the credential owner must handle sign-out/revocation through its approved process.
5. Relaunch with a fresh dedicated state directory and re-register/recollect if needed. Old verification is not inherited. Cleanup is not secure erasure on all filesystems and is not tenant recovery.

For a merely **locked tab**, do not delete state: use the same checkout's launcher or `npm run kit -- open` with the original `--data-dir` if custom, as described in [README recovery](../README.md#recover-a-locked-tab). This verifies and reopens the existing private instance. Failure to reopen is not permission to bypass its key/origin checks.
