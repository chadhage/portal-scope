# Security and maintenance

PortalScope is an independent AS-IS local investigation tool. No security assurance, response SLA, tenant certification, Microsoft support or production approval is provided. **Production remains NO-GO.** No live model/acquisition/auth path has been qualified. See the [support matrix](./docs/support-matrix.md), [disclaimer](./DISCLAIMER.md) and [operator runbook](./docs/operator-runbook.md).

## Report privately, if the owner has enabled a route

Do **not** put credentials, authenticated browser storage, access-key URLs, customer records, private source, tenant inventories or exploitable details in public issues, discussions, pull requests, CI logs or GitHub Pages.

On the repository's **Security** tab, use GitHub's **Report a vulnerability** private-reporting workflow **only if that option is enabled and visible**. This document does not establish that it is enabled. Confirm the repository identity and reporting privacy before submitting. Provide the affected revision, impact, prerequisites, minimal synthetic reproduction and sanitized relevant evidence; do not attach live secrets or broad tenant exports.

If no private reporting option is available, the **repository owner must enable GitHub private vulnerability reporting or configure and publish an approved private reporting channel**. No alternative mailbox/contact is supplied or implied here. Until that is configured, withhold sensitive details; a public request to configure a private route must contain no vulnerability/exploit or customer information. Do not invent a contact, send data to an unrelated service, or assume a public issue is private.

If a credential may be exposed, stop the owned instance and follow the credential owner's approved revocation/incident process. A cockpit lock or deleting a local file does not revoke a tenant/site token. Preserve minimum required incident evidence privately under applicable retention requirements.

## Scope and safe reproduction

Local authorization/key/origin checks, loopback binding, source/state handling, evidence redaction/integrity and dependency behavior are relevant. Use only owned, authorized local synthetic fixtures for reproductions; do not probe a tenant, another user's process or a production site without separate explicit authorization. A reported issue is not permission to exploit it.

Never expose the cockpit through a public interface, tunnel or reverse proxy. Do not put real login credentials in source reviews or journey steps. Browser session files and the instance recovery record contain secrets. Read [private-state retention and session expiry](./docs/operator-runbook.md#private-state-retention-and-session-expiry) before collection, export, backup or cleanup.

Generated tenant evidence stays private. The narrow public exception for sanitized local remediation metadata is `evidence/remediation/{cards,activity,integration,board,purple,gold,yellow,cyan}.json`; it must never contain tenant data or private state. Ignore rules, hashes and a successful test are not confidentiality/authenticity guarantees.

## Maintenance and reproducible release evidence

There is no promised long-term supported release series or automatic update/security-patch service. The [matrix](./docs/support-matrix.md) lists implemented boundaries, package engines and actual local-versus-live evidence. A declared engine range is not proof every admitted runtime/browser/platform combination was tested.

For a candidate release, the maintainer should:

1. Select the exact source revision and lockfile, review changes and dependency advisories through approved tools, and record relevant dispositions without exposing private data.
2. Use a clean checkout and supported stable Node (the validation workflow uses Node 24), install with `npm ci`, run typecheck and the Node suite, make a **fresh** build, install Playwright Chromium and run isolated browser tests. Retain actual command exit codes, versions and artifact digests.
3. Inspect the [local validation CI](./.github/workflows/local-validation.yml) run for that exact revision. A workflow file or another revision's green badge is not release evidence. CI artifacts are configured for 14 days; retain approved evidence separately if policy requires longer.
4. Report failed/missing checks and unsupported patterns. Refresh the matrix, runbook, pilot requirements and changelog/release notes as appropriate; never convert absent live evidence into a passing claim.
5. Rebuild/restart the owned local instance and compare UI build identity with trusted inputs. Invalidate affected source/security/release evidence after material drift. Do not assume a cached report remains fresh.
6. Require the independent clean-machine operator, actual pilot/role/column/behavior evidence, owner license decision and independent release re-score before changing the current NO-GO decision. Local remediation is not authoritative sign-off.

Do not silently remove failing tests, broaden engine support or suppress collection failures to make a release appear qualified. Dependency updates require manifest/lockfile review and rerunning affected validation; they are not made by this documentation.

## License decision remains with the owner

No license is granted by this security policy or the disclaimer. The repository owner/legal must decide and publish approved use/distribution terms and required notices. Do not infer redistribution rights, vendor support or permission to operate on someone else's environment from repository availability.
