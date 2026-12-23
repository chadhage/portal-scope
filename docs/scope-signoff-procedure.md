# Scope sign-off procedure

This procedure records which Power Pages sites are in scope for an organization and environment, using an administrator-supplied site list, and records a named approver's sign-off on it. The contract is `cockpit\scope-contract.ts`; the readiness rules are `cockpit\scope-readiness.ts`. Use **scope sign-off** for this record. It is not the independent release sign-off described in the [operator runbook](./operator-runbook.md) and it is not environment or production approval.

PortalScope does not authenticate the administrator or the approver and does not independently verify the administrator's list. A sign-off is a recorded human attestation bound to a digest of the stored lists and decisions. It is not proof, and PortalScope's output is never authoritative. Read [What sign-off does and does not prove](#what-sign-off-does-and-does-not-prove) before relying on one.

Everything happens in the **local** cockpit: open the **Scope reconciliation** tab. The tab has four panels, in this order: **Administrative site scope** (saved lists and the comparison), **Import administrator site list**, **Fresh read-only discovery** and **Site scope review and sign-off**. Snapshots, dispositions and sign-offs are not available in hosted mode: the hosted API (`cockpit\hosted-api.ts`) exposes none of those routes (see the [hosted pilot](./hosted-pilot.md)). The same operations are available as local API routes; see the [local evidence API](./local-evidence-api.md#scope-reconciliation-snapshots-dispositions-and-sign-off).

## The three lists

The review compares three sets of sites for one organization URL and environment:

| Set | Name | Source |
| --- | --- | --- |
| A | Administrative list | The list the administrator supplied, imported from CSV or JSON. |
| D | Discovery snapshot | An optional, fresh, read-only read of the organization's website tables (`adx_website` for the standard model, `mspp_website` for the enhanced model) taken by PortalScope. |
| R | Registered targets | The targets registered in the cockpit whose organization URL and environment equal the list's. A target whose data model is `auto` takes the model of its latest live mission's inventory; with no such mission it is unresolved. |

A site is identified by its website ID and data model together. IDs are compared after trimming and case-folding. When no snapshot is selected, D is not a separate source: the registered targets stand in for it, and `missing-from-discovery` is not computed.

The six difference kinds:

| Difference | Site is in | Site is not in |
| --- | --- | --- |
| `missing-from-registration` | A or D | R |
| `missing-from-discovery` | A | D (only when a snapshot is selected) |
| `extra-to-administrative-list` | D or R | A |
| `duplicate-identity` | The same identity (website ID and data model) is listed more than once in A or in D, or two registered targets exist for one site identity in R | |
| `hostname-difference` | A site on both A and D whose host name in A differs from D's, or D has none (only when A supplies a host name) | |
| `excluded-outcome` | A site whose collection outcome is an operator exclusion | |

`excluded-outcome` is evaluated from stored collection outcomes. The cockpit's own review builds only `collected` and `failed` outcomes from registered targets' latest missions, so you should not expect to see it from the screens described here.

None of the three lists is authenticated by PortalScope.

## Identifier rules

Several kinds of identifier appear; they are validated differently.

| Identifier | Rule |
| --- | --- |
| Website (site) ID in an administrative list | GUID syntax (`8-4-4-4-12` hexadecimal digits). Version and variant digits are not restricted, so a Dataverse GUID that is not a "real" UUID is accepted. The importer strips surrounding braces and lowercases it; the API itself does not accept braces. |
| Registered target `siteId` | Same GUID syntax. |
| Site ID in a discovery snapshot | Whatever the website table's primary ID attribute holds: any non-empty string of at most 256 characters. It is not GUID-checked. |
| Site ID in a disposition (`site`, `duplicateOf`) | Any non-empty string of at most 256 characters, plus a data model. The server replaces `site` with the matching current difference's identity before storing. |
| Record IDs (`administrativeInventoryId`, `discoverySnapshotId`, `reviewedAssessmentId`, and the `id` of each stored record) | RFC UUID syntax with version and variant digits enforced. The server generates them with `randomUUID()`. Copy them from a response; do not invent them (an all-zero-except-the-last-digits value is not accepted). |

## Roles

| Role | Does |
| --- | --- |
| Administrator | Supplies the site list for each organization and environment. Use the [administrator request](./administrator-scope-request.md). |
| Operator | Runs the cockpit: imports the list, compares, optionally runs discovery, records a decision for each difference. |
| Approver | A named person who reads the result and records the sign-off. PortalScope does not require the approver to differ from the operator or the administrator; apply your organization's separation-of-duties policy yourself. |

Names and roles are self-declared typed text. PortalScope does not authenticate them. Record real people through your organization's process, privately. Do not put them in this repository.

## Before you start

- The administrator's reply and file are received and retained outside the repository. You have the private evidence reference.
- The reply gives organization URL, capture date/time, source, list owner name and role, and evidence reference for each environment.
- Targets for the organization and environment are registered in the cockpit, or you know which are missing.
- You are using the local cockpit, not a hosted deployment, and can open its loopback origin with its private access key.
- For the optional discovery snapshot, you have approved read access to that organization through an Azure credential the cockpit can use. If not, skip step 4. Do not elevate privileges to fill a gap.

## Procedure

### 1. Check what you received

1. Confirm the file is for one organization URL and one environment, and that the reply states each of the fields above.
2. Count the rows and compare with the count in the reply.
3. Read the reply's limitations: role used, environments not visible, site states included. A list produced with a narrower view than the whole environment is a reason to ask again before continuing.
4. Work from a copy. Do not change the original.

### 2. Import the list

In **Import administrator site list**:

1. Choose the file (**Site export file**, `.csv`, `.json` or `.txt`) or paste the text into **Or paste the export**. The text is parsed in your browser by `parseSiteExport` (`cockpit\admin-export.ts`) and shown as a count, a preview of the first 20 rows, **errors** and **warnings**. See [Import rules](#import-rules).
2. If the export has more than one column that could hold the site ID, a **Site id column** selector appears. Choose the column that holds the Dataverse website record ID. PortalScope never ranks competing id columns, because which one equals that ID is not verified. When you choose one, the others are ignored with a warning.
3. Enter the **Dataverse organization URL**, **Environment**, **Administrative source** (`power-platform-admin-center`, `pac` or `other-administrative-source`), **List captured** and **Private evidence reference** from the reply.
4. Read every error and warning. **Any row error blocks the import** (the **Import administrator site list** button stays disabled): you cannot import the good rows and leave the rest. Fix the cause by asking the administrator for a corrected file, or record what you changed and why. Do not guess a value, in particular a data model.
5. Duplicate rows are kept, not removed, so the review can flag them as `duplicate-identity`. Warnings about ignored columns, dropped site URLs and duplicates are not errors, but read them: a dropped site URL means that site has no host name to compare.
6. Select **Import administrator site list**. This stores an immutable administrative declaration marked `independentVerification: "UNVERIFIED"` and immediately runs a comparison with no snapshot (step 3). A correction is a new import, not an edit. See [step 10](#10-if-something-changes).

#### Import rules

| Topic | Rule |
| --- | --- |
| Formats | CSV or JSON. The format is detected from the content. Size limit 5 MB; at most 10,000 rows. The local API accepts up to 8 MiB for storing an administrative list (1 MB for every other route), so a list that passes the importer fits (see the [local evidence API](./local-evidence-api.md)). |
| CSV delimiters | Comma, semicolon or tab, detected from the header row. A UTF-8 byte order mark is accepted. Quote any cell that contains the delimiter. |
| JSON shape | A bare array of site objects, or an object holding that array under `value`, `sites` or `items`. |
| Header matching | Case-insensitive, ignoring spaces, underscores and other punctuation: `Website Id`, `website_id` and `WebsiteId` are the same header. |
| `id` (required) | Headers: `id`, `siteId`, `websiteId`, `websiteRecordId`, `powerPagesSiteId`, `adx_websiteid`, `mspp_websiteid`. Must be a GUID (surrounding braces are removed; case is folded). If more than one of these headers is present the import fails until you choose one in **Site id column** (API users: the `idColumn` option of `parseSiteExport`). |
| `name` (required) | Headers: `name`, `siteName`, `friendlyName`, `adx_name`, `mspp_name`. At most 256 characters and never truncated. A name starting with `=`, `+`, `@`, or `-` followed by a non-space is rejected to prevent spreadsheet formula injection. |
| `siteUrl` (optional) | Headers: `siteUrl`, `url`, `websiteUrl`, `primaryDomain`, `domain`. A bare host name gets `https://`. A value that is not a public HTTPS origin (path, query, port, credentials, non-HTTPS, local or IP host) is dropped with a warning, not rejected. |
| `dataModel` (required) | Headers: `dataModel`, `siteDataModel`, `dataModelVersion`, `modelVersion`, `enhancedDataModel`, `isEnhancedDataModel`, `model`. Values `standard`, `std`, `v1`, `1`, `version1` mean standard; `enhanced`, `v2`, `2`, `version2` mean enhanced (a trailing "data model" is also accepted, as in `enhanced data model`). For the two boolean headers, `true`, `yes`, `y`, `1` mean enhanced and `false`, `no`, `n`, `0` mean standard. A missing or unrecognised value is a row error. It is never guessed. |
| Several columns for one non-id field | The first non-empty one, in the order listed above, is used, with a warning. |
| Other columns | Ignored, with a warning that names them. They are not stored. |
| Missing column | If the file has no column at all for `id`, `name` or `dataModel`, the whole import fails. |

Which column of a given export is the Dataverse website record ID, and whether an export contains a data model column at all, cannot be verified offline: **verify in your tenant**. An export with no data model column, such as one taken from the inventory view, cannot be imported until the administrator adds one. Do not fill it in yourself from assumptions.

### 3. Compare with registered targets

1. In **Administrative site scope**, pick the list in **Saved administrative list** and, in **Fresh read-only discovery**, the **Discovery snapshot** you want bound (the default is **No snapshot (do not bind discovery)**).
2. Select **Compare saved list**. This creates a new immutable environment assessment that compares the administrative list (A) with the registered targets (R) and, if selected, the snapshot (D), using the latest stored live mission of each registered target. The panel shows **Supplied-evidence comparison**, counts and lists of the differences it finds. If the list already has a sign-off that is no longer current, the comparison reports it as **STALE**; a comparison created while a sign-off is current and applies is marked signed. A stored comparison whose own record carries no sign-off is later read back with no sign-off, even if you sign afterwards (see [How sign-off affects the assessment](#how-sign-off-affects-the-assessment)). If collections it references have since changed, been removed or been superseded by a newer collection, the panel shows a warning naming them (`laterCollections`): that comparison does not reflect the current state.
3. Do not read an empty difference list as completeness. It means these lists agree, nothing more.
4. The panel **Site scope review and sign-off** shows the per-site differences that need a decision (step 5). It refreshes whenever you change the list or snapshot selection.

Registered targets whose data model is `auto` and unresolved (no collection has told PortalScope the model) are shown separately and block sign-off until you collect them or set their data model.

### 4. Optional: run read-only discovery

A discovery snapshot (D) is PortalScope's own read-only read of the two website tables in the organization, taken as a second list. It can show sites the administrator's list omitted, and it adds the `missing-from-discovery` check for sites on the administrator's list that the read identity cannot see.

1. In **Fresh read-only discovery**, choose a **Credential strategy** (**Private Azure CLI profile** or **Configured default Azure credential**), optionally a **Tenant ID**, and select **Run read-only discovery**. It reads the organization of the selected list and writes nothing to the tenant. The snapshot is stored locally and is selected automatically. If neither `adx_website` nor `mspp_website` metadata can be read, the request is refused with `422` and no snapshot is stored; any other discovery failure (for example a credential error) is a `500`, also storing nothing.
2. Read its `status`:
   - `complete`: **both** website models were read and every page was followed.
   - `incomplete`: at least one model was not fully read: its metadata was unavailable, a read failed, or paging did not finish. `reasons` says which.
   - `unknown`: no model could be read.
3. A model whose metadata is unavailable makes the snapshot `incomplete`, even if the organization simply has no sites on that model. The assessment treats such a snapshot as complete **only** when every model that was not fully read had unavailable metadata and the administrative list has no site of that model. Partial pagination, failed reads and `unknown` snapshots are never accepted. If the administrative list does have sites of an unread model, expect `missing-from-discovery` differences for them.
4. Never treat an `incomplete` or `unknown` snapshot as a second confirmation. A snapshot lists only what the read identity can see.
5. The panel lists the models queried, records read, pagination, sites per model and the reasons. Select the snapshot in **Discovery snapshot** to bind it to the review. A snapshot for a different organization or environment than the list is refused.
6. After selecting a snapshot, select **Compare saved list** again so the assessment includes D, and handle the new differences in step 5.
7. Only the newest snapshot for the organization and environment can be signed over. Once a newer snapshot exists than the one you have selected (including when you have none selected), sign-off is blocked and any existing sign-off is stale. Select the newest snapshot and review again. Old snapshots remain stored.

A snapshot is not authenticated by PortalScope and is not independent of the cockpit. It does not replace the administrator's list.

### 5. Record a decision for each difference

In **Site scope review and sign-off**, every difference is a row of the **Per-site differences** table. Each needs a disposition: a decision with a reason and an author.

1. Use only the decisions offered for that kind (see the [table](#difference-kinds-and-allowed-dispositions)). The **Decision** list shows only the allowed ones.
2. **Reason** is 10 to 1000 characters. Say what was checked, by whom, when, and where the evidence is kept. Do not include credentials, tokens or customer data.
3. **Decided by** is the person who made the decision, 1 to 256 characters. It is typed, not authenticated.
4. For `duplicate`, choose **Duplicate of**. It is required for that decision and rejected for any other. It must name a **different** site from the one being decided, and that other site must itself have a current difference; the select lists only such sites. The server refuses anything else with `422`.
5. Select **Record decision**. Records are append-only. To change a decision, record a new one for the same site and difference. The server assigns each record a sequence number, and the higher sequence supersedes the lower. The timestamp is set by the server; the sequence, not any timestamp, decides which wins. Superseded records stay in history but do not count.
6. A decision that matches no current difference, for example after a list or registration change, is **orphaned**: it is counted, shown as informational, ignored, and not part of the sign-off digest. It resolves nothing.
7. Decisions belong to the evidence they were recorded against. Each is stamped with the snapshot bound in the review you were looking at (or with no snapshot) and is effective only while that same snapshot is bound. After you run discovery again, or select a different snapshot, earlier decisions do not apply: the review shows "N decisions were recorded against a different snapshot; informational only, not effective for this review" and the differences are open again. Re-record each decision against the new snapshot (re-reading its reason), and the digest changes. In practice: **re-run discovery, re-decide, re-sign**.
8. Recording a decision annotates the review. It does not rewrite the assessment's counts or turn a difference into a match.

The server refuses a decision for a site and difference that is not a current difference (`422`; refresh the review) and a kind that is not allowed for the difference (`422`).

Suggested order: duplicates, host name differences, sites missing from registration, sites missing from discovery, extra sites.

Example reasons (synthetic):

| Disposition | Example reason |
| --- | --- |
| `register-and-collect` | Site is in scope and not yet registered; registration and read-only collection tracked in WORK-0001. |
| `inaccessible` (missing from registration) | Read identity was denied on the website table for this organization on 2026-12-12; administrator asked to grant read access or collect separately, TICKET-0002. |
| `inaccessible` (missing from discovery) | Site is on the administrator's list but did not appear in the snapshot; the read identity's access to this site is unconfirmed, TICKET-0007. |
| `excluded` (missing) | Site is retired and scheduled for deletion under CHANGE-0003; not assessed in this cycle. |
| `excluded` (extra) | Operator excluded this site from collection because it belongs to a separate review, recorded in WORK-0004. |
| `extra-confirmed` | Administrator confirmed in reply TICKET-0005 that this site was created after the list was captured; corrected list requested. |
| `duplicate` | Same website listed twice in the export; the administrator confirmed in reply TICKET-0006 that it is one site. |
| `hostname-accepted` | List shows the default host name; the registered target uses the custom domain shown in Site Details, checked by the operator on 2026-12-12. |

Prefer asking the administrator for a corrected list over recording `extra-confirmed`. A confirmed extra site means the supplied list was not the complete set when captured, and the approver should weigh that before signing.

`missing-from-discovery` cannot be answered with `register-and-collect`. The site is on the administrator's list but PortalScope's read could not see it. Record that it is inaccessible or excluded, with the reason.

### 6. Deal with `register-and-collect`

`register-and-collect` is a pending action. It never resolves a difference, so it blocks sign-off: the row shows **UNRESOLVED (pending registration)** until the site is registered and the difference disappears.

1. With authorization, register the target (organization, site, environment, data model) and run a read-only collection.
2. Select **Compare saved list** again (or let the review refresh). The site is now registered, so the difference no longer appears and the earlier `register-and-collect` record becomes orphaned.
3. If a site cannot be collected, record `inaccessible` or `excluded` with the reason instead.

`inaccessible` and `excluded` resolve the difference, but the site is then listed under **Unassessed sites** and stays unassessed: it is never reported as wildcard-absent. The same section also lists registered sites whose latest collection failed or was cancelled, or that have no finished collection yet, with the reason. A registered target with no resolvable data model is not listed there; it blocks sign-off (step 7).

Complete all registration before sign-off. The digest binds each registered target's target ID, site ID and data model, so adding, removing or re-pointing a target after sign-off makes it stale (step 9).

### 7. Check readiness

Readiness is shown in **Site scope review and sign-off**: the counts (differences, unresolved, resolved, unassessed sites, orphaned decisions, discovery status) and the **Not ready for sign-off** section. It is computed from current evidence each time the review loads.

Sign-off is blocked, and the section lists why, when any of these holds:

- A difference has no effective decision, or its decision is not allowed for the difference, or is `register-and-collect`, or lacks a reason of at least 10 characters or an author.
- A `duplicate` decision has no `duplicateOf`, names the site itself, or names a site that is not among the sites with a current difference.
- The administrative list has no sites.
- A registered target in this organization and environment has no resolvable data model.
- A newer discovery snapshot exists for this organization and environment than the one selected (see step 4 of the discovery section).
- Mission history is damaged or missing (the review cannot be loaded; `409`).

Readiness only says every difference has a recorded decision. It says nothing about whether the decisions are right or whether any site has been collected. An incomplete discovery snapshot does **not** block sign-off; it is shown as a warning, and it prevents any environment-wide wildcard-absent conclusion (see [How sign-off affects the assessment](#how-sign-off-affects-the-assessment)).

### 8. Record the sign-off

The approver does this, not the operator on the approver's behalf.

1. Review before signing:
   - The reply: owner, role, capture time, source, evidence reference, stated limitations.
   - The imported list and the counts compared with the reply.
   - Every effective decision, its reason and its author, especially `inaccessible`, `excluded` and `extra-confirmed`.
   - The discovery snapshot's status and reasons, if one is selected. If none is selected, say so in your private record: the comparison was between the administrative list and the registered targets only, although the statement below still mentions "the discovery snapshot".
2. In the **Scope sign-off** section, enter **Approver name** and **Approver role**. The fields are enabled only when the state is ready or stale.
3. Tick the checkbox that carries this statement exactly. It cannot be edited:

> I confirm that the administrative site list is the complete set of Power Pages sites for this organization and environment, and that every difference between the administrative list, the discovery snapshot and PortalScope's registered scope has a recorded disposition.

4. Select **Record scope sign-off**. The cockpit sends the digest of the review you are looking at (`expectedDigest`). If anything changed since that review loaded, the server refuses with `409` ("The scope changed since this review was loaded; reload and review again.") and records nothing; reload, re-read the review and sign again. Otherwise PortalScope stores the sign-off against the administrative declaration, with the selected snapshot ID (if any), the newest stored assessment ID for the list as `reviewedAssessmentId` (if any, and only accepted when that assessment was created with the same snapshot choice; otherwise `422`), the signing time and the SHA-256 scope digest. The sign-off cannot be edited or deleted through the interface or API. Earlier sign-offs are shown under **Scope sign-off history**.
5. If you cannot truthfully confirm the statement, do not sign. Ask the administrator for a corrected list or resolve the open points, then start again from the affected step.
6. Record the sign-off ID and digest in your own private record. The cockpit shows the first 12 characters of the digest.
7. To make an assessment carry the sign-off, select **Compare saved list** again **after** signing, with the same snapshot selected. An assessment created before the sign-off is not retroactively marked signed. See [How sign-off affects the assessment](#how-sign-off-affects-the-assessment).

A sign-off applies to one list and one snapshot choice. A sign-off recorded with no snapshot does not apply when a snapshot is selected, and the reverse.

### 9. Stale sign-offs

A sign-off is **stale** when the digest recomputed from the current records no longer matches the one signed. The digest binds:

- The organization URL (origin) and environment.
- The administrative declaration (its ID and a digest of its manifest). A new import is a new declaration with its own review.
- The discovery snapshot (its ID and a digest of its whole content), if one was selected.
- The registered targets in the organization and environment: target ID, site ID, the declared data model (possibly `auto`) and the resolved data model actually used (unresolved targets have none).
- The current differences (site and kind).
- The effective decisions: ID, sequence, site, difference, kind and `duplicateOf`.

So any of these makes a sign-off stale: a target added, removed or changed in its site ID or declared data model; a target whose `auto` model becomes resolved or changes after a collection; any difference that appears or disappears (for example a host name change, or a second target registered for the same site, which adds a `duplicate-identity`); any new, superseding or newly orphaned decision (including decisions that stop applying because a different snapshot is bound). A **newer discovery snapshot** for the same organization and environment also makes it stale: the sign-off stops applying until the newest snapshot is selected, reviewed and signed.

These do **not** make it stale, and are **not** bound by the digest:

- Collecting again, or creating or re-running an environment assessment. Mission updates, results and statuses are not bound (except through the effects above). A latest mission that failed or was cancelled is nevertheless treated as a failed collection, never as collected.
- `reviewedAssessmentId`. It is stored for reference only.
- The wording of a reason or the author of a decision that is already effective. Re-recording a decision, even with identical text, creates a new ID and sequence and does change the digest.
- The approver's name, role and signing time.

A sign-off therefore says nothing about per-site collection freshness or results; the assessment reports those separately.

A stale sign-off stays on record, is shown as **STALE** in the review and in the comparison, and no longer applies. It cannot be refreshed or edited. A new sign-off is recorded the same way as the first one while the state is stale and nothing blocks it.

### 10. If something changes

1. Decide whether the change is real, for example a site was created, or an error was found in the list.
2. If the list changed, ask the administrator for a corrected list and repeat from step 1. A new import is a new declaration, and decisions belong to one declaration. Expect to record decisions again. Re-read each reason instead of copying it.
3. If only registration, the snapshot or a decision changed, record the changes, confirm the review is ready, and have the approver record a new sign-off.
4. Do not delete earlier records. The history shows what was believed at each time.

If you only collected again, the existing sign-off stays current unless the collection changed a target's resolved data model or a difference. Whether the lists still match reality is a separate question that sign-off does not answer.

## How sign-off affects the assessment

Each **Compare saved list** creates an immutable historical environment assessment of supplied evidence. It always reports `authoritative: false`. Its input marks the administrative list as `status: "unknown"`, provenance `independence: "declared"`, unless **all** of these hold when it is created:

- A discovery snapshot is selected.
- A sign-off exists for this list and this snapshot whose digest equals the current one.
- The review is ready and has no blockers.

Then the list is recorded as `status: "complete"` with `independence: "independent"` and the assessment stores the sign-off ID. Each time the assessment is read, the sign-off is checked again against current evidence; if it is stale, missing or no longer ready, the assessment is shown with the list downgraded to declared and unverified, and `scopeSignOff.state` is `stale`. States are `none`, `signed` and `stale`.

Two details of `stale`. First, if a newer discovery snapshot exists when the assessment is created, the assessment is recorded as declared, with discovery downgraded to `incomplete` and the reason naming the newer snapshot. Second, when **Compare saved list** (`POST /api/environment-assessments`) is run while an earlier sign-off for this list and snapshot choice exists but is no longer current, the response reports `stale`. That stored assessment carries no sign-off ID, so reading it back later reports `none`; `stale` on a later read applies only to an assessment that was created signed and has since gone stale.

Assessments also report `laterCollections`: the missions they reference that were updated, removed or superseded by a newer live collection for the same target since the assessment was recorded. Their notice then says the view does not reflect the current state. A latest mission that failed or was cancelled is a failed collection, never a collected one, so that site stays unassessed.

The word **independent** here means only that a sign-off over the current evidence was recorded in this cockpit. It does not mean that the list was independently verified, that the approver is who they claim, or that the platform was queried.

The assessment's `wildcardStatus` is `absent` only when all of the following hold. A sign-off alone never makes it so.

1. No site has a wildcard present.
2. Every site in the denominator is individually `absent`: complete site-settings coverage with no interpretation issues. Sites that are inaccessible, excluded, uncollected, failed or in the denominator without a collection stay `unknown`.
3. The reconciliation status is `matched`: the list is `complete` and `independent` (sign-off and snapshot as above) **and** there are no differences at all. A difference that has a recorded decision is still a difference, so it keeps the status at `mismatch`. Duplicate registered targets are a difference, so they prevent `absent` as well.
4. Discovery is `complete` (a complete snapshot, or an incomplete one accepted under the rule in step 4), and no newer snapshot exists.

Overall assessment `status: "complete"` additionally requires every site to have a complete inventory. Even then, "absent" means no wildcard was found in the supplied evidence; it is not proof of absence and not an environment sign-off.

## Difference kinds and allowed dispositions

The allowed dispositions are the contract's `ALLOWED_DISPOSITIONS`. A disposition that is not in a row's allowed list is rejected.

| Difference kind | Meaning | Allowed dispositions | Resolves it | Effect on assessment |
| --- | --- | --- | --- | --- |
| `missing-from-registration` | In the administrative list (A) or the discovery snapshot (D), with no registered target (R) for that site and data model in this organization and environment. | `register-and-collect`, `inaccessible`, `excluded` | `inaccessible` and `excluded`: yes. `register-and-collect`: no. | Unassessed until collected. `inaccessible` and `excluded` stay unassessed and are never reported as wildcard-absent. |
| `missing-from-discovery` | In A but not in D. Raised only when a discovery snapshot is selected. | `inaccessible`, `excluded` | Yes | Stays unassessed unless it is also registered and collected. Never reported as wildcard-absent. |
| `extra-to-administrative-list` | In D or R but not in A. | `extra-confirmed`, `excluded` | Yes | Stays in the denominator. The list may have been incomplete; consider a corrected list. |
| `duplicate-identity` | The same site identity appears more than once in A or in D, or two registered targets exist for one site identity. | `duplicate` (requires `duplicateOf`) | Yes | Duplicates do not increase collected counts. The reconciliation is a mismatch, so `wildcardStatus` cannot be `absent`. |
| `hostname-difference` | The host name differs between A and D, or is missing from D. | `hostname-accepted` | Yes | Does not bind or verify the host name. |
| `excluded-outcome` | A site's collection outcome is an operator exclusion. | `excluded` | Yes | Stays in the denominator as excluded and unassessed; never wildcard-absent. |

A site can have more than one difference, and each needs its own disposition. A later record for the same declaration, site and difference supersedes the earlier one by sequence. The `duplicateOf` identity must be a **different** site from the one decided, and that other site must itself currently have a difference.

## What sign-off does and does not prove

A sign-off proves only that:

- At the recorded signing time, someone entered the recorded approver name and role in PortalScope and confirmed the statement.
- At that time, every difference had an effective decision with a reason and an author.
- It was bound by digest to the exact administrative declaration, optional snapshot, registered targets, differences and effective decisions, so a later change to any of them is detectable by PortalScope.

It does not prove that:

- The approver or administrator is who they say, holds the role they entered, or had authority to approve. The approver identity is self-declared. PortalScope does not authenticate either person.
- The administrative list is complete or correct. It was supplied by a person, is marked `UNVERIFIED`, and was compared with other lists, not with the platform.
- The discovery snapshot, if used, is complete. It shows only what the read identity could see, and an `incomplete` snapshot may omit a whole data model. A sign-off can be recorded over an incomplete snapshot.
- Any site is free of the wildcard. Inaccessible and excluded sites stay unassessed. A signed scope is not a wildcard-absent result for any site.
- Any site has been collected, or that collection is recent. Collecting again does not change the sign-off, so it carries no information about collection results or freshness.
- The reasons in the decisions are true. They are the author's statements.
- The scope is still current. The list was captured at one time. Sites created later are not covered, and nothing watches for them.
- The record is tamper-evident. The local file store has no tamper evidence beyond the digest binding. The digest detects a change only when PortalScope recomputes it, and someone with access to the local state files could alter or fabricate records. The digest is not a cryptographic signature of a person.
- The environment is approved for release or production, or that column security, runtime behavior or deployed source has been checked.

## Design decisions and limits

- **An incomplete snapshot can be accepted as complete only in one case.** Every website model not fully read must have been `metadata-unavailable`, and the administrative list must contain no site of that model. `metadata-unavailable` is recorded only when the `EntityDefinitions` lookup for `adx_website` or `mspp_website` returned HTTP 404, meaning that table does not exist in the organization; 403, 5xx and empty responses fail the read instead. The reason for the acceptance is stored in the assessment's `discovery.reason` and shown in the UI. Partial paging, failed reads and `unknown` results are never accepted.
- **The sign-off attests the site scope only**, that is, which sites exist. It does not attest that collections succeeded. A failed, cancelled, missing, inaccessible or excluded collection is reported separately as unassessed and blocks an `absent` wildcard conclusion regardless of the sign-off. A later failed mission does not change whether a sign-off is current, but it does change the assessment.
- **The approver's identity is self-declared** and not authenticated.
- `excluded-outcome` cannot arise from the cockpit's own review, and a sign-off can be recorded without a snapshot or over an incomplete one; in those cases no independent assessment results.

## Checklist

Operator:

- [ ] Administrator reply received with organization URL, capture date/time, source, list owner name and role, and evidence reference, for each environment.
- [ ] Original file and reply stored outside the repository; private evidence reference recorded.
- [ ] Row count matches the reply; limitations in the reply read and accepted or escalated.
- [ ] List imported from a copy; the correct **Site id column** chosen where several existed; no row errors left unexplained, and warnings (dropped site URLs, ignored columns, duplicates) read.
- [ ] **Compare saved list** run; every difference listed.
- [ ] Optional discovery run with approved read access; status and reasons recorded. If it is `incomplete`, the unread data model checked against the administrative list.
- [ ] Every difference has an allowed decision, a reason of at least 10 characters, and an author.
- [ ] Superseded and orphaned decisions understood; nothing relies on a record that no longer applies.
- [ ] No `register-and-collect` left pending; registered targets in place; no target with an unresolved data model.
- [ ] **Not ready for sign-off** is empty.

Approver:

- [ ] Reviewed the reply, the imported list, the counts, and every effective decision and reason.
- [ ] Looked specifically at `inaccessible`, `excluded` and `extra-confirmed` decisions.
- [ ] Understand that the sign-off is a recorded attestation, not proof, that the approver identity is self-declared, and that it does not make any site wildcard-absent.
- [ ] Can truthfully confirm the exact statement.
- [ ] Recorded name and role; sign-off ID and digest kept in a private record.

After a change:

- [ ] Sign-off shown as stale, or checked for staleness. Collecting again alone does not normally make it stale.
- [ ] Corrected list requested if the list was wrong; otherwise registration, snapshot or decisions updated.
- [ ] Review ready again, a new sign-off recorded by the approver, and **Compare saved list** run again.

## API equivalents

The routes, request bodies, responses and status codes behind these screens are in the [local evidence API](./local-evidence-api.md#scope-reconciliation-snapshots-dispositions-and-sign-off).

See also the [administrator request](./administrator-scope-request.md), the [inventory runbook](./inventory-runbook.md) and the [local evidence API](./local-evidence-api.md).
