# Negative-test heatmap

## Scope and interpretation

Baseline: commit `cbf86b8`, before the tests in this change. After: the tests accompanying this report, run on Windows with Node 22.24.0. The comparison uses the **same 41 manually selected scenarios** below. These are representative failure modes and known gaps, not an inventory of every possible input, code path, deployment configuration, or failure combination.

Each scenario counts once if its linked test explicitly asserts the stated outcome. `-` means no qualifying evidence was established for this inventory; it does not prove that no related test exists. Actual cloud/VDI scenarios are marked `?`: not exercised or qualified here. A mocked failure counts only for the described local behavior, not as evidence of real infrastructure behavior. Existing cases were identified from the baseline test source; new cases were run locally. Recheck the links and rerun the commands below to reproduce the assessment.

Heat colors represent the proportion of **this selected inventory** demonstrated in each area: red 0-24%, orange 25-49%, yellow 50-74%, green 75-100%. The proportions are not branch coverage, risk ratings, test counts, production readiness, or a measure of how completely the entire subsystem is tested. The selection was informed by the earlier audit and is not statistically representative. Areas with more scenarios are not necessarily riskier, and 100% in a row does **not** mean exhaustive testing.

| Area | Before | After | Change |
|---|---:|---:|---:|
| Hosted mission timeout and cleanup | red 0/4 | green 4/4 | +4 |
| Hosted upload and server lifecycle | orange 1/4 | green 3/4 | +2 |
| Persistent storage failure handling | orange 2/5 | green 5/5 | +3 |
| Windows setup | yellow 2/4 | green 4/4 | +2 |
| TDD evidence runner | red 0/4 | green 4/4 | +4 |
| Inventory and source analysis | green 4/4 | green 4/4 | 0 |
| API identity and input boundaries | green 4/4 | green 4/4 | 0 |
| Handoff and verification safeguards | green 4/4 | green 4/4 | 0 |
| Hosted browser interface | green 3/4 | green 3/4 | 0 |
| Live Azure and VDI integration | red 0/4 | red 0/4 | 0 |
| **Selected total** | **20/41 (48.8%)** | **35/41 (85.4%)** | **+15** |

Within this inventory, live integration remains the least demonstrated area after the change. Several rows score 100% only against their listed scenarios; none establishes that negative tests are exhausted.

## Scenario evidence

`B` and `A` are before and after: `Y` means the linked assertion was present; `-` means not demonstrated; `?` means an external qualification was not attempted. Links point to the current source; baseline cases were already present at `cbf86b8`.

| Area | Scenario and qualifying evidence | B | A |
|---|---|:---:|:---:|
| Hosted timeout | Cancellation throws on timeout; error is reported without sensitive details ([test][hosted-api]) | - | Y |
| Hosted timeout | Browser close rejects on timeout; error is reported ([test][hosted-api]) | - | Y |
| Hosted timeout | Mission wait rejects; persistence failure is reported ([test][hosted-api]) | - | Y |
| Hosted timeout | Engine shutdown rejects; error is reported and the workspace accepts a later mission ([test][hosted-api]) | - | Y |
| Hosted lifecycle | Invalid retention metadata fails explicitly, then a later sweep succeeds ([test][hosted-api]) | Y | Y |
| Hosted lifecycle | Failed live mission startup removes uploaded source and releases the workspace ([test][hosted-api]) | - | Y |
| Hosted lifecycle | Server shutdown failure logs a sanitized message and sets a nonzero exit status ([test][hosted-entrypoint]) | - | Y |
| Hosted lifecycle | Response fails after headers have already been sent | - | - |
| Storage | Corrupt history is diagnosed without changing original records ([test][store-resilience]) | Y | Y |
| Storage | Failed target save does not poison later queued saves ([test][store-resilience]) | Y | Y |
| Storage | Transient Windows sharing violations retry and eventually save ([test][store-write]) | - | Y |
| Storage | Persistent sharing violation stops after five attempts on Windows and preserves existing data ([test][store-write]) | - | Y |
| Storage | Rename plus temporary-file cleanup failure reports both errors; later writes still work ([test][store-write]) | - | Y |
| Windows setup | Failed npm installation prevents a build ([test][setup]) | Y | Y |
| Windows setup | Certificate failure is reported without leaking a URL signature ([test][setup]) | Y | Y |
| Windows setup | Post-install metadata verification fails and prevents a build ([test][setup]) | - | Y |
| Windows setup | Failed build reports failure rather than setup success ([test][setup]) | - | Y |
| TDD runner | Missing arguments or invalid phase/stage are rejected ([test][tdd]) | - | Y |
| TDD runner | Existing evidence cannot be overwritten ([test][tdd]) | - | Y |
| TDD runner | Unexpected passing red run fails while retaining evidence ([test][tdd]) | - | Y |
| TDD runner | Unexpected failing green run fails while retaining evidence ([test][tdd]) | - | Y |
| Analysis | Repeated, denied or off-origin pagination does not become an empty successful result ([test][inventory-reader]) | Y | Y |
| Analysis | Credential, network and malformed response errors are surfaced ([test][inventory-reader]) | Y | Y |
| Analysis | Malformed routes and incomplete expressions remain unresolved ([test][scanner]) | Y | Y |
| Analysis | Unclosed or non-executable HTML scripts are explicit source gaps ([test][scanner]) | Y | Y |
| API boundaries | Local API rejects invalid host, key, origin, JSON and route input ([test][local-server]) | Y | Y |
| API boundaries | Hosted API rejects missing invitations, missing target role and cross-origin writes ([test][hosted-api]) | Y | Y |
| API boundaries | Hosted API rejects malformed and oversized uploads and unsafe paths ([test][hosted-api]) | Y | Y |
| API boundaries | Hosted config rejects ambiguous target bindings and invalid origins ([test][hosted-boundaries]) | Y | Y |
| Handoff | Stale or tampered manifest is rejected ([test][delivery]) | Y | Y |
| Handoff | Wrong-target, expired or revoked approval is rejected ([test][delivery]) | Y | Y |
| Handoff | Settings, view, security or source provenance drift blocks preflight ([test][delivery]) | Y | Y |
| Handoff | Unknown or conflicting read-back is not promoted to corroboration ([test][delivery]) | Y | Y |
| Hosted UI | Unapproved authorization URL is rejected without navigation ([test][hosted-ui]) | Y | Y |
| Hosted UI | Denied sign-in and transient polling errors are shown ([test][hosted-ui]) | Y | Y |
| Hosted UI | Oversized input, stale review and wrong production confirmation are rejected ([test][hosted-ui]) | Y | Y |
| Hosted UI | Equivalent negative workflows in Firefox, WebKit and the actual restricted VDI browser | ? | ? |
| Live integration | Azure invitation, denial, revocation and linked ingress enforcement in a deployed tenant | ? | ? |
| Live integration | Real Dataverse consent, expiry, revoked access and tenant isolation | ? | ? |
| Live integration | Real storage interruption, restart and concurrent replica behavior | ? | ? |
| Live integration | VDI firewall, proxy, browser and Microsoft endpoint allowlist failure/recovery | ? | ? |

## Verification and remaining work

Run `npm run typecheck`, `npm run coverage:node`, and `npm run coverage:ui`. The Windows-only setup test is skipped on other operating systems; the storage sharing-violation retry assertions are Windows-specific. The storage test injects filesystem errors into isolated test-process bindings; it does not prove behavior with actual locked files, antivirus software, network filesystems, or power loss. The hosted timeout tests inject failures and advance a fake timer; they do not wait 20 real minutes.

On the stated Windows run, typecheck passed; the core Node coverage gate passed 290 tests (98.86% lines, 96.19% branches, 97.24% functions), and the hosted Node gate passed 22 tests (97.94%, 95.96%, 95.51%). These suites overlap and must not be added as unique tests. The UI gate passed both Chromium tests: local UI 99.26% and hosted UI 98.94% mapped lines. These are execution coverage measures, not negative-test coverage; the Node metric excludes unloaded modules and the mapped-line UI metric does not establish branch or function coverage.

Additional high-priority work includes actual response-stream failure testing, upload cleanup failures and combined failures, real locked-file and restart/recovery experiments, additional browsers, setup failures on restricted VDI images, and all four live integration cases above. Other code, tools, infrastructure, input combinations, and operational failures have not been comprehensively inventoried. Absolute exhaustion of negative testing is not demonstrated or practically provable by a finite test suite. Hosted deployment and cross-tenant access remain unqualified; see [hosted pilot limitations](hosted-pilot.md).

[hosted-api]: https://github.com/chadhage/portal-scope/blob/main/tests/hosted-api.test.ts
[hosted-entrypoint]: https://github.com/chadhage/portal-scope/blob/main/tests/hosted-server-entrypoint.test.ts
[store-resilience]: https://github.com/chadhage/portal-scope/blob/main/tests/store-resilience.test.ts
[store-write]: https://github.com/chadhage/portal-scope/blob/main/tests/store-write-negative.test.ts
[setup]: https://github.com/chadhage/portal-scope/blob/main/tests/setup.test.ts
[tdd]: https://github.com/chadhage/portal-scope/blob/main/tests/tdd-negative.test.ts
[inventory-reader]: https://github.com/chadhage/portal-scope/blob/main/tests/inventory-reader.test.ts
[scanner]: https://github.com/chadhage/portal-scope/blob/main/tests/scanner-edge-coverage.test.ts
[local-server]: https://github.com/chadhage/portal-scope/blob/main/tests/server.test.ts
[hosted-boundaries]: https://github.com/chadhage/portal-scope/blob/main/tests/hosted-backend-boundaries.test.ts
[delivery]: https://github.com/chadhage/portal-scope/blob/main/tests/delivery.test.ts
[hosted-ui]: https://github.com/chadhage/portal-scope/blob/main/runtime/hosted-ui-coverage.test.ts
