# Independent pilot and release evidence checklist

**Unexecuted protocol, not pilot results. Production NO-GO; score unchanged.** Local synthetic/mock tests and documentation cannot satisfy the independent operator, actual pilot, license-owner or independent re-score gates. Complete this checklist privately through an authorized pilot; publish only approved sanitized summaries.

Use the [support matrix](./support-matrix.md), [operator runbook](./operator-runbook.md) and [security guidance](../SECURITY.md). Do not collect customer records, tokens or passwords in this checklist. “Unknown”, “unsupported”, “excluded” and “not run” are legitimate recorded outcomes, not successful qualification.

## Record the release and independent actors

- [ ] Record exact repository revision or archived-source digest, lockfile digest, UI build ID, backend snapshot, Node/npm/browser versions, validation date, command exit codes and CI run/artifact references. A build ID alone does not bind a running backend.
- [ ] Identify actual authorized administrator, collection operator, independent reviewer, change approver/deployer, business verifier and final sign-off authority in the private record. Record their independence/relationships and actual authority, without inventing contacts.
- [ ] Record pilot environment and org/site IDs, hostnames, data model, traditional/SPA type, acquisition path, authorization model (including preview status), actual supported site version and production classification. Labels supplied by the operator are declarations requiring corroboration.
- [ ] Define separately approved nonproduction mutation scope, isolated records and cleanup; production validation is read-only. Exclude no site silently.

### Before pulling live MUST DO cards

For DIS-02, the owner must approve a dated scope record identifying the organization/environment, named authorized administrator and independent reviewer, supported site/model/acquisition/authorization combinations, inclusion rules and exclusions. Keep that record and its approval reference in the approved private evidence location. A local implementation agent cannot approve the scope or infer tenant access from repository access.

DIS-03 and ANA-01 need that approved scope and authorized access to administrative inventory and actual site source respectively. DEL-01 and VER-04 additionally need a nonproduction target and approved test identities. Any delivery or mutation needs its own organizational approval; production qualification remains read-only. A missing permission, identity, source or approval keeps the dependent card **To do**, with the next owner action recorded.

OPS-03 separately requires the owner's actual license/distribution decision and a confirmed private reporting route. Do not invent terms or contacts. OPS-04 needs a frozen candidate revision and its own clean Windows CI evidence; a green run on an earlier revision does not accept new changes.

## Script A — independent clean-Windows operator (C11)

Use a first-time business operator on a clean Windows machine without the maintainer's Node packages, CLI profiles, browser sessions, state, build or undocumented assistance. Run both a Git clone and **Download ZIP → Extract All** path. Record which prerequisite setup required approved internet/software distribution.

- [ ] Operator follows README prerequisites, verifies Node/npm and runs launcher `--check`; captures each missing/optional dependency disposition.
- [ ] Operator sets up and launches, records time/errors/help required, and opens the complete private URL without sharing it.
- [ ] Operator runs and reviews a synthetic mission, approves **simulation only**, exports evidence and correctly identifies its non-live scope.
- [ ] Operator locks and reopens via launcher/`npm run kit -- open`, including the original custom data directory if tested, without bypassing access checks.
- [ ] Operator stops/restarts only their instance, follows retention/cleanup, and rehearses a failed/unknown outcome without deleting history to manufacture success or restoring wildcards.
- [ ] Record completion, failures, prerequisite interventions and independent observer disposition. Maintainer assistance means the “without intervention” acceptance has not passed; record it rather than smoothing it over.

No current local browser test constitutes completion of Script A.

## Script B — independent site denominator and collection

- [ ] Administrator supplies dated authoritative org/environment/site/hostname inventory and source reference independently of cockpit registration. Persisting a declaration is not authenticating its administrative origin.
- [ ] Reconcile exact unique site IDs with registered targets and collected outcomes. List missing, extra, duplicate, excluded and inaccessible sites. Explain a truly empty administrative site set with evidence; an empty supplied array is insufficient.
- [ ] For each administrative site, assign exactly one collection disposition: collected-complete, failed, unassessed or explicitly excluded. Their **unique-site counts must sum to the administrative denominator**, without duplicates inflating completion. Failed/unsupported metadata must not become collected-complete.
- [ ] Separately record wildcard-present, wildcard-absent-with-complete-evidence and wildcard-unknown counts against that same denominator. Unsupported source, unknown security and release gaps are additional dimensions, not “no wildcard” evidence.
- [ ] Include mixed standard/enhanced sites and inaccessible/unsupported cases in the claimed scope. Reconcile all pages and relevant enabled/disabled/malformed settings. Preserve failures and all excluded scope.

| Private site reference | Admin identity / hostname corroborated | Collection disposition | Wildcard outcome | Source/acquisition gaps | Column-control collection / effective mappings | Missing-evidence disposition |
| --- | --- | --- | --- | --- | --- | --- |
| Fill during actual pilot | Not run | Unassessed | Unknown | Not reviewed | Unknown | Next authorized action required |

The registered-only cockpit table cannot prove completeness against an administrative denominator. Inspect detailed records; all-history summaries still omit detailed unsupported/provenance/security states for unselected missions.

## Script C — source/build/artifact/release linkage

- [ ] Traditional site: obtain approved export/source and prove it corresponds to the actual selected release/configuration, not an unrelated directory or later checkout.
- [ ] SPA: obtain original project, dependency/build inputs, generated assets/artifact hashes, managed solution/version where applicable, deployment-run reference and effective target layers. Confirm the full chain against deployed assets.
- [ ] Enumerate omitted/generated/external/framework/compiled-only source. Label corpus-supported calls versus unsupported/dynamic/no-caller cases; obtain source-bound human review of **every actual gap**, not a blanket exception.
- [ ] Compare org/site/sourceHash/releaseId/buildId/artifactHash bindings and capture mismatches. Local DECLARED/LINKED status is not independent release attestation.
- [ ] Bind sanitized supplemental observations to reviewed source and actual visited behavior. Record unvisited branches and potential callers explicitly as unproven.

## Script D — narrow external delivery and recovery

- [ ] Reviewer approves exact target, settings-only before/after values, source/security/release evidence, plan/artifact digest, expiry and production classification through the organization's approval system.
- [ ] Immediately before handoff, recheck settings/siblings, views, roles/table permissions, applicable column controls and provenance. Any material drift requires a new plan/review; record the remaining manual race/non-atomicity.
- [ ] Authorized deployer uses the supported site-specific configuration/ALM process. No broad export upload, permission bypass, direct live cockpit write or unsupported managed-layer edit.
- [ ] Record per-setting actual outcome and external references, then fresh effective read-back. “Operator declared applied” and “read-back matches” are distinct observations, neither an independent approval.
- [ ] Rehearse conflict, partial and unknown outcomes in approved nonproduction scope. Stop rather than replay automatically. Preserve actual outcomes and obtain a reviewed explicit-config/release-specific forward recovery; never restore `*`.
- [ ] Enhanced/SPA promotion: independently inspect approved artifact, dependencies, target layers, promotion outcome and exact effective settings.
- [ ] Independently compare production release/configuration **read-only** with the approved release. Link authorized nonproduction mutation evidence without describing it as production execution.

## Script E — actual role / record / column / behavior matrix

Create one row for every relevant role/record-scope/column-policy/feature combination and each actual caller requiring coverage. Include anonymous and relevant authenticated identities, allowed and denied record/column cases, GET/POST/PATCH/DELETE where applicable, payload/response/lookup/relationship paths, and user journeys. Do not equate one response on a shared route with all callers.

| Actual identity / role evidence reference | Record scope / isolated data | Column operation and expected allow/deny | Caller / feature / source-release binding | Actual result / sanitized evidence | Status / gap / cleanup |
| --- | --- | --- | --- | --- | --- |
| Fill during actual pilot | Not run | Not run | Unbound | No observation | Unverified |

- [ ] Corroborate identities and effective web-role/table-permission/column-profile or enhanced-authorization mappings, rather than trusting typed profile names.
- [ ] Confirm authentication health before interpreting denial. Generic errors, expired sessions, redirects and 401/403 alone do not prove a specific column-policy deny.
- [ ] Validate nonempty meaningful allow results and actual excluded-column behavior. A structurally valid but empty response cannot prove access or application correctness.
- [ ] Exercise feature-specific assertions and actual caller attribution. Record unvisited branches, unsupported cases, failed assertions, absent sessions and cleanup failures as gaps.
- [ ] Production uses read-only probes/navigation/assertions only. Obtain separate approved isolated nonproduction mutation evidence and cleanup for claimed CRUD paths; a normal mission does not authorize mutation.

## Script F — actual manual-touch and independent-usability metrics (C13)

The following is a **blank measurement protocol**, not estimated savings or simulated business-user evidence. Have the independent operator and observer record actual start/finish timestamps, active minutes and waiting minutes for each task. Define one “manual touch” as one intentional operator action or decision; use that definition consistently. Count approvals explicitly, not as avoidable waste.

| Task | Start / finish | Active / wait minutes | Touches | Critical approvals | Retries / interventions / bypass attempts | Outcome / evidence reference |
| --- | --- | --- | --- | --- | --- | --- |
| Prerequisites and launch/reopen | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Not run |
| Independent denominator and acquisition | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Not run |
| Review and unsupported-case resolution | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Not run |
| External approval, delivery and read-back | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Not run |
| Role/column/feature verification and recovery | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Not run |
| Evidence export, retention and sign-off | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Not run |

Record task completion rate, errors, requests for help, misunderstood statuses, keyboard/mobile obstacles and whether any safety control was bypassed. Report totals and denominator definitions, failed/abandoned tasks and critical approvals. Compare with a baseline only if the same real scope was measured; do not infer savings from test duration.

## Final independent disposition (C12 / C14)

- [ ] Repository **owner/legal** makes and publishes the license/use/distribution decision and required notices. No license grant is inferred from this checklist or the disclaimer.
- [ ] Independent reviewer checks exact-release evidence for every category and hard gate, including denominator, release linkage, effective controls, behavior, delivery/recovery, privacy, clean operator setup and owner decisions.
- [ ] Every missing item has an owner-role, next action, scope and explicit unknown/unsupported/excluded/fail disposition. Do not place waiting work in a fictional “blocked” completion bucket.
- [ ] Record an independent re-score of the exact release using the rubric below. Synthetic evidence and local Done cards cannot satisfy live acceptance. Until qualification is complete, **production stays NO-GO**.

### Scoring an exact release

Agree on the supported combinations and in-scope sites **before** collecting evidence. For each checkpoint below, award its points only when the acceptance evidence is complete for the agreed scope. Record the evidence reference, release, date, independent reviewer and disposition for each checkpoint. A missing, failed, unsupported or unapproved checkpoint earns zero; narrowing scope after a failure does not turn it into a pass. A deliberately unsupported combination can be outside a **predeclared** support boundary, but sites running it cannot be counted as mitigated by PortalScope.

| Dimension | Points | Evidence to earn them |
| --- | ---: | --- |
| Discovery and scope | 8 + 8 + 4 | **8:** Independently reconcile every unique site, environment and host against the administrative inventory. **8:** Independently cross-check collected enabled/disabled wildcard settings for every site and supported model; reconcile differences. **4:** Demonstrate denied, partial, duplicate and genuinely empty cases with explicit outcomes that do not inflate the completion count. |
| Analysis and source coverage | 8 + 8 + 4 | **8:** Prove scanned source, build and deployment identity for every supported acquisition path in scope. **8:** Independently reconcile every caller and required column against the proposed explicit configuration, including unsupported/no-caller dispositions and activity-table restrictions. **4:** Preserve repeatable manifests, findings and drift detection for the exact release. |
| Delivery and controls | 8 + 10 + 7 | **8:** Bind organizational approval to the target, artifact, scope and expiry and prove drift invalidates stale approval. **10:** Deliver the exact settings delta using each supported external configuration/ALM path with per-setting receipts. **7:** Rehearse partial, conflict and unknown outcomes and prove reviewed recovery without restoring `*`. |
| Verification | 8 + 12 + 5 | **8:** Independently reconcile effective settings and views after propagation, with no unresolved in-scope wildcards. **12:** Demonstrate actual identity, role, record, column and feature allow/deny outcomes, with approved isolated nonproduction mutations as applicable. **5:** Independently validate the production release read-only and bind sign-off to the precise release, scope and nonproduction evidence. |
| Operator and release readiness | 4 + 4 + 2 | **4:** Exact-revision clean install, typecheck, Node tests, fresh build and browser CI pass. **4:** Independent Windows clone and ZIP operator completes the workflow and records actual touches and interventions. **2:** Owner resolves license/distribution and confirms private support, retention and reporting routes. |

For an **above-90** release, the awarded total must be **at least 91/100**, and independent scope, deployed-source binding, approved delivery and recovery, effective read-back, actual behavior and production sign-off must all pass. Passing the numerical threshold does not waive any of those conditions. Report a nonproduction pilot as such; it cannot earn production sign-off points.
