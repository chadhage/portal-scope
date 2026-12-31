# Local source support and evidence boundaries

These are local synthetic tests, not platform qualification, completeness percentages, or proof of a deployed release. Local remediation Done remains proposed until coordinator integration acceptance.

## Acquisition

`classifyAcquisition(paths: readonly string[]): AcquisitionClassification` in `cockpit/provenance.ts` uses path hints only. It never reads credentials, signs in, downloads, authenticates an export, or proves completeness.

| Hint / classification | Required operator action | Local evidence |
|---|---|---|
| `site.website.yml` / traditional-export | Obtain the correct traditional export using an authorized PAC workflow, including the connection dialog's new-directory download; preserve configuration and release evidence | `tests/source-provenance.test.ts`, G01 |
| `package.json` plus `src/*.ts(x)` / spa-project | Obtain original project, dependency lockfile and reproducible build instructions; independently link assets/build/release, and solution/deployment run if applicable | G01 |
| `dist/*.js`, no original-project hints / compiled-only | Request original source; compiled assets are insufficient | G01 |
| Missing or conflicting hints / unknown | Identify site type with its owner; do not infer identity | G01 |

Classification of a SPA project does **not** mean framework/template/interprocedural analysis is supported. Download is deliberately disabled for every site type.

For the local cockpit, acquire the source independently, then use **Connect and analyze a website → Use an existing website source directory → Browse…** to select its dedicated local folder. The browser transfers selected files over the authenticated loopback connection into private cockpit state; the cockpit does not retrieve source from the Power Pages server. The connect action remains disabled until required connection fields are valid and a non-empty source selection is made. Hidden files/directories, known dependency/build/auth/test folders and test/spec files are skipped in the picker. Uploads are limited to 5 MiB per file, 5,000 files and 100 MiB total. These are intake bounds, not evidence that the submitted directory is complete; review exclusions and bind the acquired source independently to the deployed release.

Local imports accept parentheses within path components, including traditional export names such as `web-link-set(default)`. Path validation still rejects hidden names, traversal, reserved Windows names and other prohibited characters.

## Manifest and freshness

`readSource` returns `SourceScan extends Scan` with `manifest: SourceManifestEntry[]`. Each entry contains relative `path`, `disposition` and a hex SHA-256 `fingerprint`. The aggregate `sourceHash` covers the sorted manifest, not just supported script files. `files` remains the analyzed-file list.

* Ordinary files up to 5 MB are fingerprinted from their bytes; no file bodies enter the manifest. Common image, font and PDF assets, CSS, Markdown, JSON and `.gitignore` are fingerprinted as excluded files, not analyzed as program source. Text files in that group containing recognizable API, script or Liquid markers block analysis. This heuristic does not establish that configuration, CSS or JSON cannot influence runtime behavior; review such dependencies and external callers independently. Unknown extensions still block analysis.
* `.env*` and test/spec files are excluded with fingerprints of size, modification and change timestamps, not secret values. Oversized files use the same metadata strategy and produce an error. This detects ordinary changes, not malicious timestamp restoration or filesystem races.
* Dependency/build/auth/test trees (`node_modules`, `.git`, `dist`, `build`, `coverage`, `.auth`, `.cockpit`, `tests`, `__tests__`, `test-results`, `playwright-report`) and `.env*` directories are listed as `excluded-tree`, never traversed or content-hashed (including dependency junctions). **Changes inside these declared boundaries are not freshness-covered.** Acquire original source and independent artifact hashes; do not put custom production source in these directories.
* Symlinks are listed, never followed, and produce errors. Link-target contents are not covered. Review them separately.
* Files named exactly `.portalscope-<UUID>.tmp` are reserved for interrupted local writes and omitted from the source manifest. They are never automatically deleted; inspect and remove abandoned files after confirming no application is running. Do not store site source under this reserved name.
* Limits remain bounded: 5,000 analyzed files, 10,000 manifest entries, 5 MB per content-hashed file, 100 MB total content-hashed input.
* Script and YAML files over 256 KiB and source whose nesting exceeds the scanner's safe limit block completion as incomplete analysis. Split the source into smaller files or use another reviewed analysis process; these limits must not be resolved as individual caller reviews.
* `sourceUnchanged` requires equal aggregate hash **and zero current scan errors**. Existing unsupported input therefore cannot become fresh/accepted merely by staying unchanged. Scanner unresolved calls still require their own gates; freshness alone is not caller completeness.
* G02 in `tests/source-provenance.test.ts` exercises omission changes, secret exclusion, oversized input and dependency boundaries. Old supported-file-only hashes intentionally become stale on rescan.

## Scanner evidence matrix

All rows below refer to labeled cases in `tests/scanner-corpus.test.ts`; exact columns and conservative unresolved results are asserted. Existing `tests/inventory-scanner.test.ts` remains regression coverage.

| Shape | Supported local extraction / limitation | Labels |
|---|---|---|
| `fetch`, `window.fetch`, `globalThis.fetch` | Literal or constant URL, statically known supported request options | G04 |
| `$.ajax`, `jQuery.ajax`, `webapi.safeAjax`, `window.webapi.safeAjax` | Known transport names/wrappers only; no arbitrary helper inlining | G04 |
| `$pages.webAPI.retrieveMultipleRecords/retrieveRecord` | Metadata entity/column mapping; record retrieval includes primary key | G04 |
| Arbitrary custom wrapper | Remains unresolved when API reference is visible; no promise of discovering hidden generated URLs | G04 |
| JSON-stringified fetch body, ajax object body, SDK create | Literal payload keys; values are not mistaken for columns | G05 |
| Lookup `@odata.bind`, `_lookup_value`, expanded navigation | Lookup attribute and related-table response columns map through metadata | G05 |
| Fetch `.json().then`, ajax success iteration | Simple visited response properties extracted; no general consumer inference | G05 |
| Object escape, computed access, spread payload, relationship `$ref` mutation | Explicitly unresolved; no guessed all-column fallback | G05 |
| `$select`, `$filter`, `$orderby`, nested `$expand` options | Exact table-scoped columns; quoted filter values excluded | G06 |
| Dynamic URLs, runtime suffix, Liquid interpolation, mutated constants | Explicitly unresolved | G06 |
| `$apply`, unknown expand/columns, malformed filters, wildcard select | Explicitly unresolved; never all-column fallback | G06 |
| JSX/TSX, Vue-style templates | Explicit framework gap; recognized ordinary calls may coexist with that gap | G07 |
| Generated header, `.min.js`, `.bundle.js` names | Explicit original-source/build-linkage gap; heuristic is not exhaustive generated-code detection | G07 |
| HTML external scripts, imports/re-exports, dynamic import, CommonJS require | Dependency gap; no module graph linkage or third-party source acquisition | G07 |
| Parse failure, unsupported axios transport | Explicit unresolved gap | G07 |
| Type-only imports | No runtime dependency gap for the tested `import type` form | G07 |

HTML/YAML extraction and other SDK write forms retain pre-existing implementation/tests; the matrix does not expand framework or arbitrary-wrapper support. No observed call proves coverage of unvisited branches.

## Provenance intake API (contract v1)

Exports from `cockpit/provenance.ts`:

```ts
sourceProvenanceSchema // re-export of frozen core/qualification.ts schema
sourceBindingSchema   // strict {sourceHash, orgUrl, siteId, releaseId, artifactHash, buildId}
reviewedReferenceSchema // strict {reference: string, binding: SourceBinding}
validateSourceProvenance(
  input: unknown,
  expected: SourceBinding,
  reviewedReferences: readonly ReviewedReference[] = [],
): SourceProvenance | undefined
```

The frozen declaration requires `contractVersion: 1`, acquisition and status enums, both SHA-256 hex hashes, organization URL, nonempty site/release/build IDs, string evidence references and ISO `recordedAt`. Malformed or extra fields throw. Intake further requires an HTTPS organization origin without credentials/path/query/fragment. Root trailing slash is canonicalized for comparison; source/site/release/artifact/build identities must otherwise match exactly.

Missing input returns `undefined` (unknown). Different source/org/site/release/artifact/build becomes `MISMATCH`. Unknown acquisition/status remains `UNKNOWN`. Imported `LINKED` is downgraded to `DECLARED` by default, even with its own evidence references. A declaration reference can become `LINKED` only when matched to a **separately reviewed local reference binding supplied by the trusted caller**. Conflicting matched reviewed bindings produce `MISMATCH`.

**Public API/CLI handlers must obtain `expected` from persisted mission/source/release state, not from the upload. Never forward uploaded `reviewedReferences` into the trusted argument.** This pure function cannot establish that its caller reviewed evidence. Local LINKED is a tuple/reference match, never deployment identity, platform attestation, a read-only pilot result or live qualification. See G03.

## Supplemental observation intake API

```ts
observationBindingSchema // strict {sourceHash, behaviorHash, behaviorId}
supplementalObservationSchema
validateSupplementalObservation(
  input: unknown,
  expected: ObservationBinding,
): SupplementalObservation
```

Input is a strict object:

```json
{
  "contractVersion": 1,
  "sourceHash": "<64 lowercase hex>",
  "behaviorHash": "<64 lowercase hex>",
  "behaviorId": "behavior-1",
  "method": "GET",
  "entitySet": "fixture_orders",
  "columns": {"fixture_order": ["fixture_name"]},
  "responseStatus": 200,
  "evidenceReference": "observations/review-one",
  "observedAt": "2026-12-12T00:00:00.000Z"
}
```

Method is GET/POST/PATCH/DELETE; entity/table/column names must be identifiers, status is 100–599, evidence reference is a restricted relative identifier (no URLs/query/fragment/traversal). Raw URLs, cookies, headers, request/response bodies, arbitrary text and coverage/attestation claims are rejected as extra fields. Operators must still sanitize before intake: a shape validator cannot identify a secret disguised as a legal identifier. It is not a request capture tool.

The handler must compute/load `expected` source and behavior hashes/ID from reviewed persisted mission state. Any binding mismatch throws. Success adds `coverage: "visited-behavior-only"`, `unvisitedBranches: "UNPROVEN"` and `platformAttestation: false`. Observations are supplemental imported claims; they must never resolve static unknowns, prove unvisited branches, elevate declaration provenance or independently qualify live behavior. See G08.

## Coordinator integration and remaining qualification

API/CLI routing, observation persistence, optional `Scan.manifest` shared typing/persistence, plan hashing, and UI presentation belong to the coordinator/Yellow; these helpers do not implement those integrations. Bind provenance/observations to plan freshness and preserve manifest omissions in reporting. Require independent authoritative evidence before any live qualification claim.

G10–G12 stay To do: authorized traditional export-to-target review; original SPA/build/artifact/release linkage (including solution/deployment run where applicable); and release-scoped review of every actual unsupported/no-caller case. Synthetic local tests cannot complete those cards.
