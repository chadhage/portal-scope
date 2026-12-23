# Administrator request: Power Pages site list

This is a request packet for the tenant or environment administrator who can list the Power Pages sites in each Dataverse organization and environment in scope. Copy the **Request** section into your own mail or ticket. Keep the filled-in copy, the administrator's reply and the file outside this repository.

The list is used as PortalScope's administrative site list, which PortalScope compares with its registered targets and, optionally, with a fresh read-only discovery snapshot. See the [scope sign-off procedure](./scope-signoff-procedure.md) for what the operator does with it. PortalScope does not authenticate the administrator and does not independently verify the list.

## Operator: before you send

1. Fill every `<placeholder>` in the Request. Do not commit real organization URLs, site names, host names, people or ticket numbers to this repository.
2. Request one list per organization URL and environment. Use the PortalScope environment labels `dev`, `test`, `uat`, `preprod` or `prod`.
3. Choose the private channel for the reply and the file. Choose where the original file will be retained (for example, an access-controlled document library) and the private reference you will record as the evidence reference.
4. Decide who the named approver will be and whether that person is the administrator. PortalScope does not require them to be different people; your organization's policy may.
5. Work from a copy of the returned file. Leave the original untouched as evidence.

---

## Request

**To:** `<administrator name and role>`
**From:** `<operator name and role>`
**Reply by:** `<date>`

### Purpose

We are assessing Power Pages sites for a wildcard (`*`) site-setting value that affects column access. To say which sites were assessed, we need an independent list of every Power Pages site that exists in each environment below. We will compare your list with the sites we have registered and record a disposition for every difference. A named approver will then record a scope sign-off against your list. The list is the denominator; a site that is not on it cannot be shown to be in scope.

### What we are asking for

For each organization and environment in the table, the complete list of Power Pages sites:

| Environment label | Organization URL |
| --- | --- |
| `<dev, test, uat, preprod or prod>` | `https://<organization>.crm.dynamics.com` |

- Include **every** site, whatever its state: active, inactive, stopped, suspended, not configured, trial, developer, preview or otherwise unused. Do not leave a site out because it looks abandoned or is not expected to be assessed. We record exclusions ourselves.
- Include sites on **both** data models, standard and enhanced, and say which model each site uses.
- One list per organization URL and environment. Do not merge environments into one file.
- If a view you used cannot show every site (see the cautions below), say so in your reply instead of sending a list that looks complete.

### Where to obtain it

Menu names and commands change. The paths below are taken from the Microsoft Learn pages listed under **Sources**. Anything not confirmed there is marked **verify in your tenant**.

| Method | Path or command | Notes |
| --- | --- | --- |
| Power Platform admin center, one environment | Sign in, select **Environments**, select the environment name, then under **Resources** select **Power Pages sites**. | Documented. Lists the websites installed in that environment. |
| Power Platform admin center, whole tenant | **Resources** > **Power Pages sites**. The page has an **Export to csv** button. | Documented. A system administrator sees only the environments they administer; a Dynamics 365 or Power Platform administrator sees all sites in the tenant. If the export covers several environments, split it by organization URL. Which columns the export contains is not documented: **verify in your tenant**. |
| New admin center (preview) | Learn describes the sites list on the **Manage** page under **Products**. A separate Learn page describes **Security** > **Power Pages** for the same tenant list. | The two Learn pages differ and the experience is in preview. **Verify in your tenant.** The classic admin center remains available. |
| Power Platform inventory (preview) | **Manage** > **Inventory**, filter **Item type** to Power Pages sites, then **Download** for a CSV of the inventory. | Documented as preview, rolling out by region, for Global administrator, Power Platform administrator or Dynamics 365 administrator. Its site fields include site ID, name, environment ID and URLs; a data model field is not listed. |
| Power Platform CLI | `pac auth create -u <organization URL>`, then `pac pages list -v` (to choose the organization explicitly: `pac pages list --environment <organization URL or environment GUID> -v`). | Documented. Lists the Power Pages websites in one Dataverse environment per run, so repeat per environment. `-v` also shows the data model. The CLI reference does not describe a file-export option; copy the output you see. The exact columns printed: **verify in your tenant**. Do not run `pac pages download` or `pac pages upload` for this request. |
| Power Platform API (optional) | `GET https://api.powerplatform.com/powerpages/environments/{environmentId}/websites?api-version=2024-10-01`; follow `@odata.nextLink` for further pages. | Documented. Returns `id`, `websiteRecordId`, `name`, `websiteUrl`, `dataverseInstanceUrl`, `environmentId`, `status` and `type`. The response definition has no data model field, so take the model from another source. |

Finding each site's data model:

- Admin center: open the site, select **Manage**, and read the **Data Model** field in **Site Details**.
- CLI: `pac pages list -v`. The Learn tutorial maps `--modelVersion 1` to standard and `2` to enhanced.

Which ID to send: PortalScope matches sites on the **Dataverse website record ID** together with the data model. Learn names this the website record (admin center site details, and `websiteRecordId` in the API). The CLI prints a `WebSiteId`, and the API also returns a separate `id`. Whether these are the same value for your sites is not stated in the sources reviewed: **verify in your tenant**. If your export has more than one identifier, send them all with their original headers and say which one you believe is the Dataverse website record ID. We will not guess. The importer recognises `websiteRecordId` and the other names listed under "Required fields". When a file has several of them (for example the API's `id` and `websiteRecordId`), the import stops and the operator chooses one in the **Site id column** selector of the **Import administrator site list** panel, using your reply; the other candidates are ignored with a warning. Braces around a GUID are stripped and the value is lower-cased. Any GUID shape is accepted; PortalScope does not require a particular UUID version.

Cautions about completeness:

- A list can be limited by the roles of the person who produced it. Learn says a system administrator sees only environments they administer. State in your reply the role you used and any environment you could not see.
- Whether each view shows stopped, suspended, not configured or developer sites is not fully described in the sources reviewed. **Verify in your tenant**, and say in your reply which states you saw.
- Learn lists site states Configured, Suspended and Not configured, and types Production and Trial. If a site appears without an organization, report it in your reply instead of in a list.

### Required fields

| Field | Required | Format | Notes |
| --- | --- | --- | --- |
| `id` | Yes | GUID, for example `00000000-0000-0000-0000-000000000001` | Dataverse website record ID. See "Which ID to send". Surrounding braces are accepted. |
| `name` | Yes | Text, 1 to 256 characters | The site name as your source shows it. A name that starts with `=`, `+`, `@` or `-` followed by a non-space is rejected to prevent spreadsheet formula injection; the operator will ask you about it rather than edit it. |
| `dataModel` | Yes | `standard` or `enhanced` | Per site. A row without a recognised data model is an error and the list cannot be imported as complete. We do not guess it. |
| `siteUrl` | Requested; optional | HTTPS host name or origin, for example `https://site.example.invalid` | Scheme and host name only: no path, port, query or credentials. A value that does not fit is dropped with a warning and that site is then compared without a host name. If a site has both a default and a custom host name, send the one you consider primary and say which kind it is in your reply. |

At most 10,000 sites per list and 5 MB per file.

The importer matches column names (or JSON keys) case-insensitively and ignores spaces, underscores and punctuation, so `Website Id`, `website_id` and `WebsiteId` are the same. It recognises these names:

| Field | Recognised column or key names |
| --- | --- |
| `id` | `id`, `siteId`, `websiteId`, `websiteRecordId`, `powerPagesSiteId`, `adx_websiteid`, `mspp_websiteid` |
| `name` | `name`, `siteName`, `friendlyName`, `adx_name`, `mspp_name` |
| `siteUrl` | `siteUrl`, `url`, `websiteUrl`, `primaryDomain`, `domain` (a bare host name is read as `https://<host name>`) |
| `dataModel` | `dataModel`, `siteDataModel`, `dataModelVersion`, `modelVersion`, `enhancedDataModel`, `isEnhancedDataModel`, `model` |

Data model values: `standard`, `v1` or `1` mean standard; `enhanced`, `v2` or `2` mean enhanced. For `enhancedDataModel` and `isEnhancedDataModel`, `true`, `yes`, `y` or `1` mean enhanced and `false`, `no`, `n` or `0` mean standard. Anything else is an error.

Other columns are ignored with a warning. If the file has no column at all for `id`, `name` or `dataModel`, it cannot be imported.

Many exports do not include the data model. The inventory view and the Power Platform API do not list one (see the table above), and the admin center export's columns are not documented. If your export has no data model column, add one named `dataModel`, fill it from the site details or `pac pages list -v` for each site, and say in your reply that you added it and how you filled it.

### Accepted formats

- **CSV**, UTF-8, header row first, one site per row. Comma, semicolon or tab delimiters are accepted. Quote any cell that contains the delimiter.
- **JSON**, either an array of objects, or an object holding that array under `value`, `sites` or `items` (for example the Power Platform API response).

```csv
id,name,siteUrl,dataModel
00000000-0000-0000-0000-000000000001,Example site,https://site.example.invalid,enhanced
```

```json
[
  { "id": "00000000-0000-0000-0000-000000000001", "name": "Example site",
    "siteUrl": "https://site.example.invalid", "dataModel": "enhanced" }
]
```

A native admin center or CLI export is acceptable. Do not change, reorder or "clean up" values. Say what the file is and how it was produced. The only permitted edits are removing columns that identify people (see below) and adding a `dataModel` column when your source has none. State either edit in your reply.

Any row that fails these rules blocks the import as a complete inventory. The operator will come back to you with the row numbers rather than import the rest.

### What NOT to send

- Passwords, access tokens, client secrets, certificates, API keys, cookies, or `pac auth` profile or token files.
- Screenshots or logs that show tokens, keys or session identifiers.
- Customer, citizen or employee records, Dataverse table exports, or site content.
- Output of `pac pages download` or any site source.
- Extra columns that identify people, such as owners or creators. If your export includes them, remove those columns from the copy you send and keep your unedited original.

The list reveals which sites exist. Use the channel your organization approves for that kind of information.

### How the file will be handled

- The original file stays outside the PortalScope repository and is never committed to it.
- PortalScope is given only a private evidence reference (for example a ticket or document-library item identifier), not the file's location with credentials in it.
- The operator imports a copy. The imported fields (`id`, `name`, `dataModel`, `siteUrl`) are stored in the cockpit's private local state on the operator's machine. They are not published and are not shared outside the people working on this assessment. Unrecognised columns are not stored.

### What PortalScope will and will not do with it

PortalScope will:

- Parse the four fields (in the **Import administrator site list** panel of the **Scope reconciliation** tab) and record them as an immutable administrative declaration marked `independentVerification: "UNVERIFIED"`.
- Compare three site sets for the organization and environment: your list (A), a fresh read-only discovery snapshot that PortalScope takes itself (D, via **Run read-only discovery**) and the sites registered in PortalScope (R). The six difference kinds are: missing from registration, missing from discovery (on your list, not found by discovery), extra to the administrative list (found by discovery or registered, not on your list), duplicate identity (the same site and data model listed more than once, or registered twice), host name difference and excluded outcome.
- Record a reason and an author for each difference in **Site scope review and sign-off**.
- Record a scope sign-off (**Record scope sign-off**) by a named approver, bound by digest to the exact lists, snapshot, registered targets, differences and decisions.

PortalScope will not:

- Authenticate you, check your role, or confirm that you produced the list.
- Verify that the list is complete or correct. It compares your list with other lists; it does not query the admin center, the Power Platform API or any other source of its own to check yours.
- Use your list to gain access to any site, environment or tenant.
- Change any site, setting, role or record.
- Treat a site that is inaccessible or excluded as free of the wildcard. Such sites stay unassessed.
- Record disposition and sign-off decisions anywhere other than the operator's local cockpit. They are not available in hosted mode.

### Sign-off statement

After every difference has a recorded disposition, a named approver will be asked to record this exact statement:

> I confirm that the administrative site list is the complete set of Power Pages sites for this organization and environment, and that every difference between the administrative list, the discovery snapshot and PortalScope's registered scope has a recorded disposition.

Please tell us in your reply, for each environment, whether you can stand behind the first clause for the list you supplied: that it is the complete set of Power Pages sites for that organization and environment. If you cannot, say what is missing or uncertain. The sign-off is recorded in PortalScope by the named approver after the differences are dealt with. Your reply is evidence for it, not the sign-off itself. The approver's name and role are typed in, not authenticated. The sign-off is a recorded statement bound to a digest of the stored lists, snapshot, registered targets, differences and decisions. It is not proof that the list is complete, and any later change to those makes it stale. Mission updates and the reviewed assessment reference are not bound. A newer discovery snapshot taken later also makes it stale, and the approver signs the digest of the review they actually saw (a change in between is refused). PortalScope's output is never authoritative.

### Reply template

Send one block per environment.

```text
Environment label:           <dev | test | uat | preprod | prod>
Organization URL:            <https://<organization>.crm.dynamics.com>
Capture date/time (UTC):     <ISO 8601, for example 2026-12-12T14:30:00Z>
Source:                      <power-platform-admin-center | pac | other (describe: inventory, Power Platform API, ...)>
List owner (name, role):     <person who produced or vouches for the list>
Evidence reference:          <private reference to the retained original; not a link containing a token>
Role used to produce list:   <role, and any environment you could not see>
Site counts:                 <total; standard; enhanced>
Site states included:        <for example active, suspended, not configured, stopped>
First clause of statement:   <can confirm | cannot confirm: reason>
Notes:                       <ID column used, default or custom host names, columns added or removed, anything omitted>
```

Synthetic example only; do not copy these values:

```text
Environment label:           uat
Organization URL:            https://org.example.invalid
Capture date/time (UTC):     2026-12-12T14:30:00Z
Source:                      power-platform-admin-center
List owner (name, role):     Example Administrator, Power Platform administrator
Evidence reference:          TICKET-0001 (original CSV retained in the administrator's library)
Role used to produce list:   Power Platform administrator; all environments visible
Site counts:                 3 total; 1 standard; 2 enhanced
Site states included:        active, suspended
First clause of statement:   can confirm
Notes:                       id is the website record ID shown in Site Details; siteUrl is the default host name; dataModel column added from Site Details
```

### Sources

- [Manage websites from the Power Platform admin center](https://learn.microsoft.com/power-pages/admin/power-platform-admin-center)
- [Use the admin center (site details, org URL, site state)](https://learn.microsoft.com/power-pages/admin/admin-overview)
- [Use the new Power Platform admin center (preview)](https://learn.microsoft.com/power-pages/admin/new-admin-overview)
- [Power Pages sites in Power Platform inventory (preview)](https://learn.microsoft.com/power-pages/admin/power-pages-inventory)
- [Enhanced data model: determine which model a site uses](https://learn.microsoft.com/power-pages/admin/enhanced-data-model#determine-whether-your-site-uses-the-standard-or-enhanced-data-model)
- [pac pages](https://learn.microsoft.com/power-platform/developer/cli/reference/pages)
- [Tutorial: Use Microsoft Power Platform CLI with Power Pages](https://learn.microsoft.com/power-pages/configure/power-platform-cli-tutorial)
- [Websites - Get Websites (Power Platform API)](https://learn.microsoft.com/rest/api/power-platform/powerpages/websites/get-websites)
- [Roles required for website administration](https://learn.microsoft.com/power-pages/admin/admin-roles)
