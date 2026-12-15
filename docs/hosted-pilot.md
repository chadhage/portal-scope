# Invite-only hosted pilot

PortalScope has two deployment targets. The [local cockpit](../README.md#windows-quick-start) runs on loopback. The hosted build is for restricted Windows VDIs that cannot run installers, npm, or PowerShell scripts. An administrator builds and deploys it from an approved release environment; the user only visits the app and signs in. Hosted mode is a nonproduction pilot candidate, not a deployed or supported service.

## Deployment choices

Choose the subscription, resource group, region, Entra sign-in tenant, approved targets, and retention when you deploy. The resource subscription's tenant, the invited user's home tenant, and the Dataverse tenant do not have to match. The hosted authentication configuration targets the Azure public cloud. No customer tenant or subscription is shipped in the source.

| Setting | Options |
| --- | --- |
| `PORTALSCOPE_PROFILE` | `analysis`: source analysis, planning and read-only configuration verification. `browser-verification`: adds bounded read-only Playwright verification for one approved Power Pages origin. |
| `PORTALSCOPE_AUTHORIZATION` | `delegated`: users sign in separately to the Dataverse tenant. `application`: use an administrator-approved Dataverse application user with least-privilege read roles in each approved environment. |
| `PORTALSCOPE_RETENTION_DAYS` | Whole days from workspace creation, 1–90, default 10. The API removes an expired workspace after active work finishes; restrict and expire storage backups separately. |

Both modes can run synthetic missions. Neither hosted profile applies settings to Dataverse. Apply reviewed changes through an independently authorized process and verify them read-only. Browser results do not establish release sign-off.

From a mission, download the evidence JSON and printable CAB report. Open the HTML locally and print or save it as PDF. The report embeds the redacted JSON snapshot used to generate it; compare its evidence SHA-256 with the separately downloaded JSON's `integrity.sha256`, as an active or subsequently updated mission can produce a different snapshot. Review both exports for sensitive information and handle downloads under the approved retention policy. The report is not an approval or independent attestation.

## Build and link the application

1. On the release builder, qualify a clean `npm ci --include=dev --no-audit --no-fund` with access to the lockfile's Azure Artifacts tarballs and an approved TLS trust chain. Do not disable certificate validation.
2. Set `PORTALSCOPE_SIGNIN_TENANT` to the UUID of the Entra tenant that manages invitations, then run `npm run build:hosted`. Upload only `dist/swa` to Azure Static Web Apps **Standard**, with the generated `staticwebapp.config.json` at its root. Do not set a navigation fallback or substitute the local build.
3. In that sign-in tenant, register the Static Web Apps Entra provider and configure its web redirect URI: `https://<app-host>/.auth/login/aad/callback`. Configure `PORTALSCOPE_SIGNIN_CLIENT_ID` and `PORTALSCOPE_SIGNIN_CLIENT_SECRET` as Static Web Apps settings, not build variables. Use the same canonical hostname for users, invitations and OAuth callbacks.
4. Deploy the Node backend to one App Service instance with a dedicated persistent, private data directory. Use a supported Node runtime matching the build platform and [package engines](../package.json); package the server source and production dependencies for that platform on the release builder. Configure the start command `npm run start:hosted`. Do not share its workspace volume with other apps or run concurrent replicas against it. Interrupted jobs are recorded as failed on recovery, not replayed. Persistent mission data and job execution are separate; this pilot does not provide a durable job queue or automatic resume.
5. [Link the App Service backend](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-app-service) to the production Static Web Apps environment. Keep the `Azure Static Web Apps (Linked)` provider configured to require authentication and accept requests **only** through the linked instance; do not permit direct backend access or anonymous requests. An environment variable is not proof of this isolation. Confirm it through the release checks below before enabling live access.
6. Ask VDI administrators to approve the app hostname and Entra sign-in endpoints. If using a [Static Web Apps private endpoint](https://learn.microsoft.com/en-us/azure/static-web-apps/private-endpoint), verify VDI routing and private DNS; the linked API still has its own ingress and network requirements.

### Set backend configuration

| Setting | Value |
| --- | --- |
| `PORTALSCOPE_ORIGIN` | Exact public or private HTTPS app origin, with no trailing slash. |
| `PORTALSCOPE_LINKED_INGRESS` | Set to `required` only after verifying the linked authentication described above. |
| `PORTALSCOPE_DATA_DIR` | An existing absolute path on dedicated persistent storage, protected at rest and inaccessible to other apps. |
| `PORTALSCOPE_PROFILE`, `PORTALSCOPE_AUTHORIZATION`, `PORTALSCOPE_RETENTION_DAYS` | Values from the deployment choices above. |
| `PORTALSCOPE_TARGETS` | JSON list (1–10) of administrator-approved site entries such as the one below. Each ID and target role must be unique. |
| `PORTALSCOPE_DATAVERSE_CLIENT_ID`, `PORTALSCOPE_DATAVERSE_CLIENT_SECRET` | Credentials for the Dataverse registration. Resolve secrets through the host's approved secret store. Never pass secrets in build arguments. |
| `PORTALSCOPE_BROWSER_PROXY` | Required only for `browser-verification`: `https://proxy.example:8443` or `http://proxy.example:8080`. Use a dedicated egress proxy policy for the single approved site, enforce destination DNS/IP and port at the proxy, and block direct browser egress. Install Chromium with its OS prerequisites and sandbox support on the backend, not the VDI. |

Example target (replace every placeholder):

```json
[
  {
    "id": "<stable target UUID>",
    "tenantId": "<Dataverse environment tenant UUID>",
    "name": "Contoso nonproduction site",
    "environment": "uat",
    "orgUrl": "https://contoso.crm.dynamics.com",
    "siteUrl": "https://contoso.powerappsportals.com",
    "siteId": "<website record UUID>",
    "dataModel": "auto",
    "role": "portalscope_target_contoso"
  }
]
```

For delegated access, register the Dataverse client's web redirect URI as `https://<app-host>/api/hosted/authorization/callback`, configure the Dynamics CRM delegated permission and obtain any required target-tenant consent. The app uses a tenant-specific authorization code flow with PKCE; it does not forward the Static Web Apps login token or save refresh tokens. Access tokens expire or are dropped when the backend restarts. Conditional Access and Dataverse user permissions still apply.

For application access, have each Dataverse administrator register and restrict the application user in their environment. An invitee with a target role acts through that application's read privileges for that target, not their personal Dataverse privileges. Only assign target roles to users authorized for that disclosure. Never share the developer's Azure CLI profile.

## Invite users and qualify access

- In the sign-in tenant, invite approved users from other tenants as [Microsoft Entra B2B guests](https://learn.microsoft.com/en-us/entra/external-id/what-is-b2b), subject to cross-tenant access and Conditional Access rules. After redemption, use the guest's actual sign-in identity when issuing the app invitation. Do not assume an email alias or a forwarded invitation is equivalent to the intended account.
- In the Static Web Apps resource, use [Role Management](https://learn.microsoft.com/en-us/azure/static-web-apps/authentication-custom#manage-roles) to issue and email a Microsoft Entra invitation for `portalscope_invited` and any explicit `portalscope_target_*` roles. A signed-in user without `portalscope_invited` cannot use the app. Revoke roles in Role Management when access ends; confirm guest redemption, revocation and target access in the live deployment.
- Validate on the target VDI that an invited user from a different home tenant can sign in and finish a synthetic mission without a local install. Confirm anonymous and signed-in uninvited users are denied UI and API access. Confirm direct App Service traffic is denied even if it supplies an `x-ms-client-principal` header. Verify users with the same email in different identities cannot read each other's missions or evidence and cannot access a target without its role.
- Qualify delegated and application access against a nonproduction target separately, including denied Dataverse access. Check start, read-back, restart recovery and expiry with non-sensitive inputs. Get approval for data residency, backups, expiry, log redaction (including OAuth callback query parameters) and source uploads before allowing tenant data.
- For the browser profile, use anonymous checks or a permitted, host-scoped Playwright session exported by an authorized operator on a separate approved machine. The hosted browser does not offer interactive sign-in; if session export is prohibited, use anonymous checks or the local mode for authenticated verification. Uploaded sessions are kept in process memory for one run, never on the workspace volume. Use a read-only journey with `name` and `steps` (`goto`, `visible`, `text`); no clicks or fills. Test the proxy, sandbox and blocked off-site navigation on the actual backend before enabling this profile.

Azure service capacity, builder access, linked ingress, cross-tenant invitations, Dataverse consent, VDI reachability and hosted Chromium have not been qualified by local tests. Do not treat the generated UI as ready to handle live tenant data until these checks pass.
