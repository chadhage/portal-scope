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
| `POST /api/environment-assessments` | Compare an administrative declaration to latest stored missions for the registered targets in its declared organization/environment, optionally with a discovery snapshot. |
| `GET /api/environment-assessments` | Retrieve immutable historical comparisons, not current environment sign-off. Each record reports its scope sign-off as `none`, `signed` or `stale`, revalidated on every read. |

Administrative intake requires `contractVersion: 1`, `orgUrl`, `environment`, `source`,
`capturedAt`, `evidenceReference`, and `sites` (at most 10,000). `orgUrl` is an HTTPS Dataverse
organization origin (for example `*.dynamics.com`) with no path, port or credentials. Source is
`power-platform-admin-center`, `pac`, or `other-administrative-source`. Each site supplies `id`,
`name` (1 to 256 characters), `dataModel` (`standard` or `enhanced`), and optionally `siteUrl`
(a public HTTPS origin; unlike the CSV/JSON importer, the API rejects an invalid one rather than dropping it).
Site `id` values must be GUIDs (`8-4-4-4-12` hexadecimal digits, any version or variant, no braces);
timestamps are ISO UTC date-times.
Record IDs (`administrativeInventoryId`, `discoverySnapshotId`, `reviewedAssessmentId` and the `id` of every
stored record) are different: they are server-generated RFC UUIDs with version and variant digits enforced,
so copy them from a response. See [identifier rules](./scope-signoff-procedure.md#identifier-rules).

An assessment POST supplies `{ "administrativeInventoryId": "<saved-record-uuid>" }` and, optionally,
`"discoverySnapshotId"`.
The server derives the comparison from stored records; callers cannot upload a passing verdict.
Missing or failed latest missions are not replaced with older successful missions.
Unresolved data-model identities remain visible in `unresolvedTargets`.

All imported administrative records have `independentVerification: "UNVERIFIED"`.
Comparisons have `authoritative: false`; matching supplied lists is not independent proof of
complete discovery. The cockpit's **Scope reconciliation** tab wraps these endpoints and the routes
below. See the [inventory runbook](./inventory-runbook.md). To request the list
from an administrator, see the [administrator scope request](./administrator-scope-request.md); for
dispositions and sign-off, see the [scope sign-off procedure](./scope-signoff-procedure.md).

## Scope reconciliation: snapshots, dispositions and sign-off

These routes are implemented in `cockpit/server.ts`; records follow `cockpit/scope-contract.ts`
(`contractVersion: 1`). They exist only in the local cockpit. The hosted API (`cockpit/hosted-api.ts`)
exposes none of them, nor the administrative-inventory and environment-assessment routes. All are
authenticated with the cockpit's bearer access key, and every response from the scope routes carries a
`notice` stating that the evidence is operator-supplied, the approver identity is self-declared, and
PortalScope's result is never authoritative. Operator-facing steps are in the
[scope sign-off procedure](./scope-signoff-procedure.md).

| Method and path | Purpose |
| --- | --- |
| `POST /api/discovery-snapshots` | Run the read-only site discovery for an organization and environment and persist the result. |
| `GET /api/discovery-snapshots` | Retrieve stored snapshots; optional query `orgUrl` and `environment` filter them. |
| `GET /api/scope-review` | Recompute the three-way review for `administrativeInventoryId` and optional `discoverySnapshotId`. |
| `POST /api/scope-dispositions` | Append a disposition for one current difference. |
| `GET /api/scope-dispositions` | Retrieve every disposition record for an inventory (`administrativeInventoryId`), including superseded and orphaned ones. |
| `POST /api/scope-signoffs` | Record an immutable scope sign-off. |
| `GET /api/scope-signoffs` | Retrieve the sign-off records for an inventory (`administrativeInventoryId`). Use `GET /api/scope-review` to learn whether the newest applicable one is current. |

Status codes: `401` missing or wrong access key; `403` bad host or origin; `404` inventory or snapshot
not found; `409` mission history incomplete, the sign-off's `expectedDigest` no longer matches the freshly
computed digest, or the scope is not ready for sign-off; `413` body over 1 MB (8 MiB for
`POST /api/administrative-inventories` only); `415` not `application/json`; `422` a strict-schema failure
(including unknown fields and query parameters, and a missing or malformed `expectedDigest`), a snapshot for
a different organization or environment, a disposition that is not valid for the current review, an invalid
`reviewedAssessmentId`, or discovery when neither `adx_website` nor `mspp_website` metadata can be read;
`400` malformed JSON; `500` anything else (for example a credential or other discovery failure; messages are
redacted). Nothing here writes to the tenant.

The comparison uses three sets: the administrative list (A), a discovery snapshot (D) and registered
targets (R). When no snapshot is supplied, the registered targets stand in for D and
`missing-from-discovery` is not raised. Difference kinds and their allowed dispositions:

| Difference | Allowed dispositions |
| --- | --- |
| `missing-from-registration` (in A or D, not in R) | `register-and-collect`, `inaccessible`, `excluded` |
| `missing-from-discovery` (in A, not in D; only with a snapshot) | `inaccessible`, `excluded` |
| `extra-to-administrative-list` (in D or R, not in A) | `extra-confirmed`, `excluded` |
| `duplicate-identity` (the same identity listed more than once in A or D, or two registered targets for one site identity) | `duplicate` (requires `duplicateOf`) |
| `hostname-difference` | `hostname-accepted` |
| `excluded-outcome` | `excluded` |

`register-and-collect` never resolves a difference. Inaccessible and excluded sites stay unassessed
and are never reported as wildcard-absent.

### Records

- **Discovery snapshot:** `source` is `portalscope-read-only-discovery`; `status` is `complete`,
  `incomplete` or `unknown`. `complete` requires both website data models to be fully read
  (`modelsQueried` entries with status `read` and `paginationComplete`). A model with unavailable
  metadata or a failed read makes the snapshot `incomplete`, and `reasons` must say why. The assessment
  accepts an incomplete snapshot as complete only when every model not fully read had unavailable
  metadata and the administrative list has no site of that model. A snapshot is a second list that
  PortalScope does not authenticate. Snapshot site IDs are any non-empty string up to 256 characters
  (the website table's primary ID), not GUID-checked.
- **Disposition record:** the request body is `administrativeInventoryId`, optional `discoverySnapshotId`
  (selects the review that decides which differences are current) and
  `disposition`: `site` (`id`, `dataModel`), `difference`, `kind`, `reason` (10 to 1000 characters),
  `recordedBy` (1 to 256) and, only for `duplicate`, `duplicateOf` (`id`, `dataModel`). `duplicateOf` must
  name a site in the administrative list, the snapshot or the registered targets, must be a **different**
  site identity from the disposition's own site, and that other site must itself have a current
  difference; otherwise the POST returns `422`. Do not send `recordedAt`; the
  server sets it and rejects unknown fields. The store assigns the record `id` and a `sequence`. The server
  stamps the stored record with the snapshot bound in the review it loaded (a request body cannot choose a
  different stamp). Decisions are evidence-scoped: a record is effective only for the same snapshot it was
  recorded against, and a record with no snapshot is effective only when no snapshot is bound. For the
  same inventory, snapshot, site and difference, the higher `sequence` supersedes the lower one; timestamps
  are not used. A disposition that matches no current difference is orphaned: it stays in the record list
  but is ignored. Records recorded against a different snapshot are not effective; the review lists them in
  `otherSnapshotDispositions` (informational) and they must be re-recorded, which also changes the digest.
  `GET /api/scope-dispositions` returns all records for the inventory, each with its `discoverySnapshotId`
  when it has one.
- **Sign-off:** `administrativeInventoryId`, optional `discoverySnapshotId`, `expectedDigest`, optional
  `reviewedAssessmentId`, `approverName` and `approverRole` (1 to 256 each) and the exact statement below.
  `expectedDigest` is required: the 64-character lower-case hexadecimal `digest` of the `GET /api/scope-review`
  the approver saw. Missing or malformed gives `422`. The server recomputes the review; if the digest differs
  it answers `409` with "The scope changed since this review was loaded; reload and review again." and
  records nothing. `reviewedAssessmentId`, when given, must be an existing assessment of the same inventory
  and must have been created with the same `discoverySnapshotId` this sign-off binds (including both
  having none); otherwise `422`. The server adds `id`, `contractVersion`, `signedAt` and `scopeDigest` (the
  digest the server computed, equal to `expectedDigest`). `expectedDigest` is not stored. The approver
  identity is self-declared and is not authenticated. Checks run in this order: request schema (`422`),
  reviewed assessment (`422`), digest (`409`), then readiness (`409`).
  Sign-off is refused with `409` while the review has blockers or any difference lacks a resolving
  disposition. Blockers are: an empty administrative list, an unresolved registered target, and a newer
  discovery snapshot (see below). An incomplete snapshot does not block it, and neither does having no
  snapshot, but only a sign-off over a snapshot can ever yield an independent assessment.
- **Newer snapshot:** if any stored snapshot for the same organization and environment is newer (by
  `capturedAt`) than the one bound by the request, or the request binds none while one exists, the review
  has the blocker "A newer discovery snapshot exists for this organization and environment; select it and
  review again before signing off." `signOffState` is then `stale` when a sign-off exists for that
  inventory and snapshot choice, otherwise `not-ready`. An assessment created in this state records
  `independence: "declared"`, no sign-off, and discovery downgraded to `incomplete` (`unknown` stays
  `unknown`) with the blocker text appended to the reason.
- **Digest binding:** the digest covers the organization origin, environment, the administrative
  inventory (ID and a digest of its manifest), the discovery snapshot (ID and a digest of its content),
  the registered targets (`targetId`, `siteId`, the declared `dataModel`, which may be `auto`, and the
  `resolvedDataModel` actually used), the current differences (site and kind) and the effective
  dispositions (ID, sequence, site, difference, kind, `duplicateOf`). A change to any of them makes the
  sign-off stale, so changing a registered target's data model does, as does a newer snapshot. Mission
  updates and `reviewedAssessmentId` are not bound, so collecting again does not by itself make it stale,
  and the sign-off says nothing about collection freshness or results. Collecting can still change a
  target's resolved data model or a difference, which does. A target whose latest live mission is `FAILED`
  or `CANCELLED` counts as a failed collection even if that mission retained an inventory; it is never
  counted as collected.
- **Duplicate registered targets:** two registered targets for one site identity (same site ID and
  resolved data model) are a `duplicate-identity` difference, the reconciliation is a mismatch, and
  `wildcardStatus` can never be `absent` while it exists.
- **Tamper evidence:** the local file store has none beyond the digest binding.

Sign-off statement (exact text):

> I confirm that the administrative site list is the complete set of Power Pages sites for this organization and environment, and that every difference between the administrative list, the discovery snapshot and PortalScope's registered scope has a recorded disposition.

A sign-off is a recorded human attestation, not proof that the list is complete or that any site is
free of the wildcard. See [what sign-off does and does not prove](./scope-signoff-procedure.md#what-sign-off-does-and-does-not-prove).
A sign-off turns an assessment's administrative list into `status: "complete"` with provenance
`independence: "independent"` only when the assessment is created with a snapshot, after a sign-off whose
digest is current; "independent" means only that. See
[how sign-off affects the assessment](./scope-signoff-procedure.md#how-sign-off-affects-the-assessment).

### Examples (synthetic)

Site IDs may be any GUID; record IDs below are placeholders in valid UUID form and the host is reserved.
Responses are abbreviated with `...`.

Run discovery (`credential` is `azure-cli` or `default`; `tenantId` is optional):

```http
POST /api/discovery-snapshots
{ "orgUrl": "https://org.crm.dynamics.com", "environment": "uat", "credential": "azure-cli" }
```

`201`:

```json
{
  "contractVersion": 1, "id": "8e2d5c7a-1f4b-4a96-b3d0-6a9c1e7f2b22",
  "capturedAt": "2026-12-12T15:00:00.000Z", "orgUrl": "https://org.crm.dynamics.com", "environment": "uat",
  "source": "portalscope-read-only-discovery", "status": "incomplete",
  "modelsQueried": [
    { "dataModel": "standard", "status": "read", "recordsRead": 1, "paginationComplete": true },
    { "dataModel": "enhanced", "status": "metadata-unavailable", "recordsRead": 0, "paginationComplete": false }
  ],
  "reasons": ["The enhanced website model (mspp_website) was not readable, so no enhanced sites were discovered."],
  "sites": [{ "id": "00000000-0000-0000-0000-000000000001", "name": "Synthetic website", "dataModel": "standard" }]
}
```

Review (`GET /api/scope-review?administrativeInventoryId=4b1f2a6e-7c3d-4e58-9a10-2d6c8f0b1e11&discoverySnapshotId=8e2d5c7a-1f4b-4a96-b3d0-6a9c1e7f2b22`), `200`, abbreviated:

```json
{
  "administrativeInventoryId": "4b1f2a6e-7c3d-4e58-9a10-2d6c8f0b1e11",
  "discoverySnapshotId": "8e2d5c7a-1f4b-4a96-b3d0-6a9c1e7f2b22",
  "differences": [{ "site": { "id": "00000000-0000-0000-0000-000000000002", "dataModel": "enhanced" }, "difference": "missing-from-discovery" }],
  "registeredTargets": [], "unresolvedTargets": [],
  "effectiveDispositions": [], "orphaned": 0,
  "readiness": { "ready": false, "reasons": ["Site \"00000000-0000-0000-0000-000000000002\" (enhanced data model) is on the administrative list but was not found by the discovery snapshot and has no recorded disposition."], "unresolved": ["..."], "differences": ["..."] },
  "blockers": [], "unassessedSiteKeys": [], "unassessedSites": [], "otherSnapshotDispositions": [],
  "discovery": { "status": "incomplete", "reason": "The enhanced website model (mspp_website) was not readable, so no enhanced sites were discovered." },
  "digest": "<64 hexadecimal characters>", "signOffState": "not-ready",
  "signOffs": [], "notice": "Operator-supplied evidence: ..."
}
```

`signOffState` is `none`, `ready`, `not-ready`, `signed` or `stale`; `latestSignOff` is added when a
sign-off applies to this inventory and snapshot choice. `unassessedSiteKeys` holds `["<dataModel>", "<lower-case id>"]`
JSON-encoded keys of sites whose resolving disposition is `inaccessible` or `excluded`. `unassessedSites`
(`[{ "site": { "id", "dataModel" }, "reason" }]`) lists registered sites whose latest collection failed or was
cancelled, or that have no finished collection yet; the cockpit's **Unassessed sites** section shows it
together with the keys. A target with no resolvable data model is not listed there: it stays in
`unresolvedTargets` and is a blocker. `otherSnapshotDispositions` holds decision records made against a
different snapshot (or none); they are informational and not effective for this review.

Record a disposition:

```http
POST /api/scope-dispositions
{
  "administrativeInventoryId": "4b1f2a6e-7c3d-4e58-9a10-2d6c8f0b1e11",
  "discoverySnapshotId": "8e2d5c7a-1f4b-4a96-b3d0-6a9c1e7f2b22",
  "disposition": {
    "site": { "id": "00000000-0000-0000-0000-000000000002", "dataModel": "enhanced" },
    "difference": "missing-from-discovery",
    "kind": "inaccessible",
    "reason": "Read identity was denied on the enhanced website table on 2026-12-12; TICKET-0002.",
    "recordedBy": "Example Operator"
  }
}
```

`201`:

```json
{
  "contractVersion": 1, "id": "1d6f8b2c-9a4e-4f37-a5c1-7e3b0d9a4f44", "sequence": 1,
  "administrativeInventoryId": "4b1f2a6e-7c3d-4e58-9a10-2d6c8f0b1e11",
  "disposition": {
    "site": { "id": "00000000-0000-0000-0000-000000000002", "dataModel": "enhanced" },
    "difference": "missing-from-discovery", "kind": "inaccessible",
    "reason": "Read identity was denied on the enhanced website table on 2026-12-12; TICKET-0002.",
    "recordedBy": "Example Operator", "recordedAt": "2026-12-12T15:05:00.000Z"
  }
}
```

`422` for a site and difference that is not a current difference ("refresh the review"), a kind not
allowed for the difference, or a `duplicate` whose `duplicateOf` is unknown, is the site itself, or names a
site that has no current difference.

Record a sign-off:

```http
POST /api/scope-signoffs
{
  "administrativeInventoryId": "4b1f2a6e-7c3d-4e58-9a10-2d6c8f0b1e11",
  "discoverySnapshotId": "8e2d5c7a-1f4b-4a96-b3d0-6a9c1e7f2b22",
  "reviewedAssessmentId": "c7a9e3d1-5b2f-4c68-8e14-0f3a6b9d2c33",
  "approverName": "Example Approver",
  "approverRole": "Example environment owner",
  "expectedDigest": "<the 64-character digest from GET /api/scope-review>",
  "statement": "I confirm that the administrative site list is the complete set of Power Pages sites for this organization and environment, and that every difference between the administrative list, the discovery snapshot and PortalScope's registered scope has a recorded disposition."
}
```

`201`: the stored record, `{ "contractVersion": 1, "id": "5a0c7e9b-2d1f-4b83-9c6e-3f8a1d4b7e55", "signedAt": "...", "scopeDigest": "<64 hexadecimal characters>", ...the request fields except expectedDigest }`.
`409` with `The scope changed since this review was loaded; reload and review again.` when `expectedDigest`
is not the freshly computed digest; `409` with `The site scope is not ready for sign-off: ...` while anything
blocks it; `422` if `expectedDigest` is missing or not 64 lower-case hexadecimal characters, if
`reviewedAssessmentId` does not exist, belongs to another inventory, or was created with a different
`discoverySnapshotId`, or if the statement differs from the text above.

Create an assessment that carries the sign-off (create it after signing, with the same snapshot):

```http
POST /api/environment-assessments
{ "administrativeInventoryId": "4b1f2a6e-7c3d-4e58-9a10-2d6c8f0b1e11", "discoverySnapshotId": "8e2d5c7a-1f4b-4a96-b3d0-6a9c1e7f2b22" }
```

`201` returns the stored assessment plus `historicalSnapshot: true`, the computed `assessment`
(`authoritative: false`, `status`, `wildcardStatus`, `reconciliation`, per-site results),
`scopeSignOff` (`{ "state": "none" | "signed" | "stale", "signOffId", "approverName", "approverRole", "signedAt" }`),
`laterCollections` and a `notice`. `404` if the inventory or snapshot is unknown; `409` if mission history is damaged.

`scopeSignOff.state` in the POST response is `stale` when an earlier sign-off exists for that inventory and
snapshot choice but is no longer current (digest changed, or a newer snapshot exists). The stored record then
has no sign-off ID (it was created declared), so a later `GET /api/environment-assessments` reports `none`
for it; `stale` on GET appears only for a record that was created signed and has since gone stale, whose
administrative list is then shown as declared and unverified. `laterCollections` lists the mission IDs
referenced by the assessment that have since been updated, removed or superseded by a newer live mission for
the same target, and the `notice` then says the view does not reflect the current state. It is empty
(and not an error) otherwise.

### Import

The administrative list can be imported from CSV or JSON by the converter in `cockpit/admin-export.ts`
(`parseSiteExport`), which maps the accepted column aliases to `id`, `name`, `siteUrl` and `dataModel`,
requires an explicit `idColumn` when several id columns are present, and treats any row error as blocking
the import. It runs in the browser; the API receives only the resulting `sites` array. Accepted headers
and rules are listed in the [scope sign-off procedure](./scope-signoff-procedure.md#import-rules).
The importer accepts up to 5 MB and 10,000 rows; `POST /api/administrative-inventories` accepts a body of up
to 8 MiB (every other route 1 MB), so a list that passes the importer fits.

### Design decisions and limits

- **Incomplete snapshot accepted as complete.** A snapshot with status `incomplete` is accepted as complete
  only when every website model not fully read had `metadata-unavailable` and the administrative list has no
  site of that model. `metadata-unavailable` is recorded only when the `EntityDefinitions` lookup for
  `adx_website` or `mspp_website` returned HTTP 404 (the read-only client returns no result only for 404;
  403, 5xx and empty bodies throw), meaning that table does not exist in the organization. The acceptance
  reason is stored in the assessment's `discovery.reason` and shown in the UI. Partial paging, failures and
  `unknown` results are never accepted.
- **Scope sign-off attests site scope only.** It says which sites exist, not that collections succeeded. A
  failed, cancelled, missing, inaccessible or excluded collection is reported separately as unassessed and
  prevents an `absent` wildcard conclusion whatever the sign-off. A later failed mission does not change a
  sign-off's currency, but it does change the assessment.
- **Approver identity** is self-declared and not authenticated.
- **Ordering.** Snapshot `capturedAt` is strictly increasing per organization origin and environment (the
  store adds 1 ms when needed), so the newest snapshot is unambiguous. Timestamps are compared as instants,
  not as strings. The store keeps no insertion order, so when two live missions for one target have the
  same `createdAt` instant, a failed or cancelled one is treated as the latest (a success never masks a
  failure), then the later `updatedAt`, then the mission id.
- **Concurrency.** Within the cockpit process, snapshot persistence, dispositions, sign-offs, assessments,
  list imports and target registration each run their load, validate and persist steps one at a time. A
  sign-off whose `expectedDigest` was overtaken by a concurrent change gets `409`. Collection progress is
    not serialized with them. A mission that finishes later does not change a sign-off's currency (it attests
    site scope only; see above) except when it resolves an `auto` data model, which the digest covers, and
    then the sign-off shows as stale. Request
  bodies over the limit,
  including chunked ones, get `413`. This does not coordinate separate processes sharing one state
  directory.

### Known limitations

- `excluded-outcome` cannot arise from the cockpit's own review, because its collection outcomes are only
  collected or failed; the difference kind and its `excluded` disposition exist for evidence from elsewhere.
- Sign-off is possible without a snapshot or over an incomplete one, but then no assessment can be
  recorded as `independent`, and `wildcardStatus` cannot be `absent`.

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
