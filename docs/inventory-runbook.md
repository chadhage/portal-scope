# Inventory evidence intake

This model assesses supplied collection evidence, not platform qualification, tenant identity attestation, production classification, runtime behavior, or deployed-source identity. Every assessment returns `authoritative: false` and `assurance: "supplied-evidence-only"`. No score or production approval follows from a complete collection.

## Intake and persistence

Use the pure exports in `cockpit\environment.ts`:

```ts
parseEnvironmentAssessmentInput(value: unknown): EnvironmentAssessmentInput
assessEnvironment(input: EnvironmentAssessmentInput): EnvironmentAssessment
reconcileAdministrativeInventory(input: EnvironmentAssessmentInput): InventoryReconciliation
```

`environmentAssessmentInputSchema` is the exported strict runtime validator. Validate untrusted JSON before assessment or persistence. Persist the original validated intake alongside the computed assessment and its acquisition references; retain failed/excluded outcomes rather than deleting them.

The local cockpit's **Scope reconciliation** tab imports an administrator-provided site list (CSV or JSON, file or paste), saves the immutable declaration, and compares it with currently registered targets and their latest stored missions. Optionally it runs a fresh read-only discovery (**Run read-only discovery**) and stores the result as a local snapshot, then shows a three-way comparison of the administrative list, the snapshot and the registered targets in **Site scope review and sign-off**. It authenticates neither the administrative source nor the discovery identity. Treat a matching comparison as supplied evidence only; independently verify the upstream site list and account for every inaccessible or excluded site.

Example administrative portion (synthetic identities only):

```json
{
  "environment": "uat",
  "orgUrl": "https://org.example.invalid",
  "discovery": {
    "status": "complete",
    "sites": [{
      "id": "00000000-0000-0000-0000-000000000001",
      "name": "Synthetic website",
      "dataModel": "standard",
      "siteUrl": "https://site.example.invalid"
    }]
  },
  "administrativeInventory": {
    "environment": "uat",
    "orgUrl": "https://org.example.invalid",
    "status": "complete",
    "sites": [{
      "id": "00000000-0000-0000-0000-000000000001",
      "name": "Synthetic website",
      "dataModel": "standard",
      "siteUrl": "https://site.example.invalid"
    }],
    "provenance": {
      "source": "Administrative export acquired separately from discovery",
      "recordedAt": "2026-12-12T00:00:00.000Z",
      "evidenceReferences": ["local-evidence:administrative-export"],
      "independence": "declared"
    }
  },
  "outcomes": []
}
```

This example intentionally assesses incomplete: its administrative source is only declared and no outcomes are supplied. Supply one outcome per discovered `(dataModel, siteId)`:

- `{siteId,dataModel,status:"collected",inventory}`: full `Inventory` including scope, settings, metadata, roles, permissions, errors and optional v1 `columnSecurity`.
- `{siteId,dataModel,status:"failed",reason}`: denied, unavailable or unsuccessful collection.
- `{siteId,dataModel,status:"excluded",reason}`: operator exclusion; this does **not** remove a site from the denominator.

Identity comparison trims/case-folds site IDs and retains website data model. Organization and supplied website URLs must be HTTPS origins without credentials, paths, query, fragment or ports. Equivalent origin casing/trailing slash is accepted. Missing/invalid requested organization or mismatched inventory organization prevents clean results even when environment labels and site IDs match. Supplied discovered hostnames bind collected inventory; supplied administrative hostnames must also match discovered hostnames. Labels and supplied URLs remain declarations, not authoritative bindings.

## Independent administrative reconciliation

1. An authorized administrator independently exports the relevant organization/environment site list and retains the original artifact, capture time, source and reference. Do not copy the collector's results and call them independent.
2. Record **all** relevant standard/enhanced sites, including inaccessible and intentionally excluded sites. Site data model is not the authorization model.
3. Use provenance `independence: "declared"` or `"unknown"` until separately acquired administrative evidence has been established. `"independent"` describes supplied acquisition provenance only; it is not cryptographic or independent platform attestation. Do not infer this value from an imported PASS or a source label.
4. Compare `reconciliation.missing`, `extra`, `duplicateAdministrativeSites`, `duplicateDiscoveredSites`, `excluded`, and `hostnameDifferences`. Empty sets do not establish completeness. A matching list alone does not establish completeness of its upstream source.
5. Resolve every difference and collection failure using retained evidence; do not omit inconvenient sites. Live pilot identity, discovery and control qualification remain separate work requiring authorization.

Coordinator's persisted administrative register maps `capturedAt` to `provenance.recordedAt`, `evidenceReference` to the one-element `evidenceReferences` array and `source` to the provenance source. Its `independentVerification: "UNVERIFIED"` is not independent attestation; do not automatically upgrade acquisition independence. Preserve original register ID and artifact reference with the assessment record.

To request the site list from the administrator, use the [administrator scope request](./administrator-scope-request.md). To record dispositions for each difference and a named approver's scope sign-off, follow the [scope sign-off procedure](./scope-signoff-procedure.md).

## Scope reconciliation, dispositions and sign-off

The local cockpit compares three site sets for one organization and environment: the administrative list (A), an optional persisted read-only discovery snapshot (D) and the registered targets (R). It reports six difference kinds (`missing-from-registration`, `missing-from-discovery`, `extra-to-administrative-list`, `duplicate-identity`, `hostname-difference`, `excluded-outcome`). Each needs a recorded disposition (author and reason) before a named approver can record a scope sign-off bound by digest to the lists, registered targets, differences and decisions.

- Disposition and sign-off recording, and snapshots, are local-cockpit only. The hosted API exposes none of these routes.
- Decisions apply only to the snapshot they were recorded against. A new or different snapshot means re-deciding and re-signing; earlier decisions show as informational (`otherSnapshotDispositions`). A target with no resolvable data model blocks sign-off; sites with failed, missing, inaccessible or excluded collections are listed as unassessed (`unassessedSites`) and keep `wildcardStatus` from being `absent`.
- `register-and-collect` never resolves a difference. `inaccessible` and `excluded` resolve it but keep the site unassessed, never wildcard-absent.
- The approver identity is self-declared, not authenticated. The local file store has no tamper evidence beyond the digest. A sign-off is a recorded attestation, not proof of completeness, and PortalScope's output is never authoritative.
- A sign-off changes an assessment's administrative list to `complete` with `independence: "independent"` only when the assessment is created with a discovery snapshot after a sign-off whose digest is current; it goes back to declared/unverified when the sign-off is stale. A newer discovery snapshot for the same organization and environment blocks sign-off, makes an existing sign-off stale, and makes a new assessment `declared` with discovery downgraded to `incomplete`. "Independent" here means only that a sign-off was recorded over current evidence. `wildcardStatus: "absent"` additionally requires zero differences (duplicate registered targets are a `duplicate-identity` difference), complete discovery and every site individually absent. A latest mission that failed or was cancelled counts as a failed collection. Assessment views carry `laterCollections` for collections changed or superseded since they were recorded. See [how sign-off affects the assessment](./scope-signoff-procedure.md#how-sign-off-affects-the-assessment).

Operator steps: [scope sign-off procedure](./scope-signoff-procedure.md). Routes and examples: [local evidence API](./local-evidence-api.md#scope-reconciliation-snapshots-dispositions-and-sign-off).

## Reading the denominator

`counts` separates administrative/discovered **listed rows** from unique identities. `denominator` is the union of administrative and discovered identities; missing administrative sites remain unassessed. `collected`, `failed`, `excluded`, and `unassessed` partition that denominator. `complete` counts collected sites without inventory/configuration diagnostics; settings collection completeness is reported separately. An environment can therefore have `status: "incomplete"` and `wildcardStatus: "absent"` when the site denominator and settings collections reconcile but unrelated access metadata is incomplete.

`wildcardPresent`, `wildcardAbsent`, and `wildcardUnknown` partition the unique-site denominator. Absence requires complete settings pagination, count consistency, valid setting interpretation, complete discovery, and a matched nonempty administrative reconciliation. A missing permission display name makes access metadata incomplete, but does not by itself invalidate independently complete Web API settings. Legacy snapshots without coverage remain unknown. Duplicate discoveries or outcomes never increase successful collection counts. `duplicateOutcomes` and `undiscoveredOutcomes` retain identity and row counts; orphan outcomes do not inflate the denominator. A present wildcard remains present despite incomplete metadata. No findings is never substituted for denied/partial discovery.

Each collected inventory records `coverage.siteSettings` (records read, Web API records, and pagination completion), `coverage.tableMetadata` (collected versus expected tables), and `coverage.accessMetadata` separately. `configurationIssues` identifies settings/view interpretation issues; `errors` remains the combined legacy warning list and can include unrelated metadata warnings. Reports and the cockpit display these dimensions separately. Do not treat a complete settings read as proof of complete source, effective authorization, or workload behavior.

Malformed and duplicate Web API settings are retained and diagnosed. Wildcard output retains original setting names/values and exposes `enabled` (`enabled`, `disabled`, `unknown`) and `nameStatus` (`valid`, `malformed`). Do not interpret disabled or malformed settings as remediated wildcard absence.

## Dataverse intake and collection boundaries

Website IDs in discovery, target registration and administrative inventory intake use Dataverse GUID syntax (`8-4-4-4-12` hexadecimal digits), without UUID version/variant restrictions. Two places are looser or stricter: site IDs inside stored discovery snapshots and scope dispositions are any non-empty string up to 256 characters (compared trimmed and case-folded), and record IDs generated by PortalScope (missions, inventories, snapshots, assessments, dispositions, sign-offs) retain strict UUID validation.

Collection rejects missing, blank or non-text site-setting names rather than silently discarding rows that might contain wildcard evidence. Attribute metadata requires both `LogicalName` and `AttributeType`; missing or malformed types cannot be treated as evidence that a column is not a lookup. Missing required text and related-role fields are reported by field name without including the record contents.

Missing, null or blank web-role and table-permission display names do not discard the records or abort all collection. The collector retains their IDs and memberships, uses an explicit `[Unnamed <record>]` diagnostic label, and adds a record-specific access-metadata warning. Web API settings coverage is reported independently; these warnings still block a proposed change until reviewed. Non-text names, missing IDs and missing permission table names still fail validation. No tenant records are changed. Microsoft's [web-role schema](https://learn.microsoft.com/common-data-model/schema/core/applicationcommon/foundationcommon/crmcommon/solutions/portals/webrole#name) documents the name as nullable.

For table-permission role membership, a single-level `$expand` collection link identifies the full related collection, not its next page. The collector reads that collection through the paginated Dataverse reader, replacing rather than appending the expanded rows. Denied, malformed or looping pages fail collection instead of returning partial membership. See [Microsoft's collection expansion and paging semantics](https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/join-tables#expand-collection-valued-navigation-properties).

## Column controls and drift

`collect()` explicitly records v1 `columnSecurity` as `UNKNOWN`, `authorizationModel: "unknown"` until a documented supported mapping is established. It does not issue speculative column/profile queries. Missing legacy snapshots remain unknown.

`assessColumnSecurity(snapshot?: ColumnSecuritySnapshot): ColumnSecurityAssessment` distinguishes missing/unknown, reported-empty, reported-controls, denied and unsupported coverage. A reported empty collection requires evidence references. Imported PASS becomes UNVERIFIED and `independentlyAttested` is always false. Denial uses FAIL with an `ACCESS_DENIED:` reason, never an empty-success claim. Unknown authorization must not be inferred from standard/enhanced site storage models.

`columnSecurityCollectionOutcome(input: ColumnSecurityCollectionInput): ColumnSecuritySnapshot` produces contract-v1 outcomes for future supported collectors/importers. It does not establish effective authorization.

`securityHash(inv: Inventory): string` binds role/permission/control content to the assessment. It deliberately normalizes record membership order, role IDs, privilege sets and evidence-reference sets. Opaque attribute arrays and reason arrays retain order. Duplicate entity records remain material. Observation timestamps are excluded; statuses, authorization model, mappings, privileges and missing snapshots affect the hash. Digest equality is not attestation.

## Local verification and remaining pilot work

From the project directory:

```powershell
node --test tests\environment.test.ts tests\inventory-reader.test.ts tests\column-security.test.ts
npm run typecheck
```

Tests use injected credentials/mock transport only; no tenant sign-in, network endpoints, ports or live modifications. Separate authorized pilot work must still qualify actual organization/environment/hostname bindings (P10), complete administrative/discovery reconciliation for claimed models (P11), and applicable real column/profile/role mappings (P12). Keep those cards To do until their actual acceptance evidence exists.
