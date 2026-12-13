# Local evidence and external handoff API

These are local, authenticated interfaces, not qualified Power Pages deployment adapters.
They never apply live settings. Use a separate authorized session for tenant reads or external
changes. The development evidence for these interfaces uses synthetic records and mock transport.

Use the running cockpit's loopback origin and private bearer access key. Do not copy the key,
browser sessions, tenant exports, or unredacted responses into an issue or a public report.
All POST bodies are strict JSON; unknown fields are rejected. Normal API origin checks still apply.

## Administrative comparison

| Method and path | Purpose |
| --- | --- |
| `GET /api/state?history=all` | Registered targets and all stored mission summaries; unlike the default state response, not the latest-50 window. This is not complete administrative discovery. |
| `POST /api/administrative-inventories` | Store an immutable operator-supplied administrative inventory declaration. |
| `GET /api/administrative-inventories` | Retrieve the recorded declarations and their trust limitation. |
| `POST /api/environment-assessments` | Compare an administrative declaration to latest stored missions for the registered targets in its declared organization/environment. |
| `GET /api/environment-assessments` | Retrieve immutable historical comparisons, not current environment sign-off. |

Administrative intake requires `contractVersion: 1`, `orgUrl`, `environment`, `source`,
`capturedAt`, `evidenceReference`, and `sites`. Source is `power-platform-admin-center`,
`pac`, or `other-administrative-source`. Each site supplies `id`, `name`, `dataModel`,
and optionally `siteUrl`. IDs must be UUIDs and timestamps ISO UTC date-times.

An assessment POST supplies only `{ "administrativeInventoryId": "<saved-record-uuid>" }`.
The server derives the comparison from stored records; callers cannot upload a passing verdict.
Missing or failed latest missions are not replaced with older successful missions.
Unresolved data-model identities remain visible in `unresolvedTargets`.

All imported administrative records have `independentVerification: "UNVERIFIED"`.
Comparisons have `authoritative: false`; matching supplied lists is not independent proof of
complete discovery. See the [inventory runbook](./inventory-runbook.md).

## Structured external handoff

For a live mission, append the following actions to `/api/missions/<mission-uuid>/handoff/`:

| POST action | Body / result |
| --- | --- |
| `draft` | `{ "confirmed": true }`; creates or retains a private, settings-only manifest for an unblocked READY plan. |
| `approve` | Exact manifest target, `planHash`, `artifactDigest`, `confirmed: true`, reviewer, note and `expiresAt`; creates a local approval record. |
| `prepare` | `approvalId` and `confirmed: true`; read-only source/target/snapshot preflight, then a `preparedAt` receipt. |
| `revoke` | `approvalId` and `confirmed: true`; revokes the local approval and clears its receipt. |
| `declare` | `declarationId`, `artifactDigest`, `planHash`, `declaredStatus`, note and `confirmed: true`; records the declared external outcome without applying or verifying anything. |

Approval target fields are `id`, `orgUrl`, `siteUrl`, `siteId`, `environment`, and resolved
`dataModel`. Approval expires within 30 minutes. Production additionally requires
`productionConfirmation: "HANDOFF PROD <siteId>"`. Notes require at least 12 characters.
Declaring an external outcome uses `APPLIED`, `PARTIAL`, `NOT_APPLIED`, or `UNKNOWN`.

1. Review the private draft, evidence, exact target, method, and actual artifact with the authorized reviewers.
2. Obtain organizational approval as well as the local, expiring record. These are not interchangeable.
3. Prepare immediately before the external process. Reject material drift and obtain a fresh review when needed.
4. Execute only through a separately approved, model-appropriate external mechanism. There is no cockpit apply step.
5. Record what the external operator actually knows; an uncertain result is `UNKNOWN`, not success.
6. Request read-only reconciliation through the existing mission `verify` action and inspect every dimension.

The local record does not enforce an external platform's approval, freeze configuration, eliminate a
manual race, or cancel an external job after revocation. Coordinate the real change window and
reconcile uncertain outcomes before a new attempt. Exact duplicate declarations return the original
record; differing submissions must not be used as automatic retries. Never restore `*` automatically.

Legacy **Reconcile an external change** remains a declaration plus read-only checks, not the structured
approval workflow or proof of external approval. Even corroborated settings read-back is not full
security, runtime, release or environment sign-off. Live verification remains incomplete.

## Local provenance and observation validation

```powershell
npm run kit -- provenance-check expected-binding.json candidate-provenance.json
npm run kit -- observation-check expected-behavior.json candidate-observation.json
```

Provide separately reviewed expected bindings as described in the
[source support matrix](./source-support.md). These commands validate local files, not a tenant.
Imported `LINKED` provenance cannot authenticate itself; without separately reviewed records it
remains declared. Mismatches fail with a nonzero exit code. Observations cover only their bound
visited behavior and never resolve static unknowns or prove unvisited branches.

Downloaded v1 evidence is redacted and labeled recorded-only. Its hash verifies file content, not
an approver's identity or a deployment. Redacted manifests are not deployable artifacts; use the
reviewed private handoff and approved external process instead.
