import { createHash, randomBytes } from "node:crypto";
import { ClientSecretCredential } from "@azure/identity";
import { z } from "zod";
import type { TokenSource } from "../inventory/client.ts";
import { inviteRole } from "./hosted-config.ts";
import type { HostedConfig, HostedTarget } from "./hosted-config.ts";
import { OperationError } from "./types.ts";

const principalSchema = z.object({
  identityProvider: z.literal("aad"),
  userId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  userRoles: z.array(z.string()),
});

// Only call on ingress authenticated by the matching Azure Static Web Apps (Linked) provider.
export function invitedPrincipal(header: string | undefined) {
  if (!header || header.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(header)) {
    throw new OperationError("Sign in with your invited Microsoft Entra account.", 401);
  }
  let record: unknown;
  try { record = JSON.parse(Buffer.from(header, "base64").toString("utf8")); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new OperationError("Invalid sign-in principal.", 401);
  }
  const result = principalSchema.safeParse(record);
  if (!result.success || !result.data.userRoles.includes(inviteRole)) throw new OperationError("A PortalScope invitation is required.", 403);
  return { owner: createHash("sha256").update(result.data.userId).digest("hex"), roles: new Set(result.data.userRoles) };
}

const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().int().positive() });
type Grant = { owner: string; target: HostedTarget; expiresAt: number; verifier: string };
type Token = { value: string; expiresAt: number };
const authority = (target: HostedTarget) => `https://login.microsoftonline.com/${target.tenantId}/oauth2/v2.0`;
const scopeFor = (target: HostedTarget) => `${target.orgUrl}/.default`;

export class HostedAuthorization {
  private readonly pending = new Map<string, Grant>();
  private readonly sessions = new Map<string, Token>();
  private readonly apps = new Map<string, ClientSecretCredential>();
  private readonly config: HostedConfig;
  private readonly fetcher: typeof fetch;
  constructor(config: HostedConfig, fetcher: typeof fetch = fetch) {
    this.config = config;
    this.fetcher = fetcher;
  }

  private key(owner: string, target: HostedTarget) { return `${owner}:${target.id}`; }

  sweep(now = Date.now()) {
    for (const [key, value] of this.pending) if (value.expiresAt <= now) this.pending.delete(key);
    for (const [key, value] of this.sessions) if (value.expiresAt <= now) this.sessions.delete(key);
  }

  begin(owner: string, target: HostedTarget): string {
    if (this.config.authorization !== "delegated") throw new OperationError("This deployment uses an administrator-approved application identity.", 409);
    this.sweep();
    for (const [state, grant] of this.pending) if (grant.owner === owner) this.pending.delete(state);
    if (this.pending.size >= 64) throw new OperationError("Too many sign-ins in progress. Try again shortly.", 429);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    this.pending.set(state, { owner, target, verifier, expiresAt: Date.now() + 5 * 60_000 });
    const query = new URLSearchParams({
      client_id: this.config.clientId, response_type: "code", redirect_uri: this.callback,
      response_mode: "query", scope: scopeFor(target), state, prompt: "select_account",
      code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    return `${authority(target)}/authorize?${query}`;
  }

  private get callback() { return `${this.config.origin}/api/hosted/authorization/callback`; }

  async complete(owner: string, state: string, code: string | null, allowedTargets: HostedTarget[]) {
    const grant = this.pending.get(state);
    if (!grant || grant.expiresAt <= Date.now() || grant.owner !== owner) throw new OperationError("Dataverse sign-in expired or belongs to a different session.", 403);
    this.pending.delete(state);
    if (!allowedTargets.some(target => target.id === grant.target.id)) throw new OperationError("Approved target not found.", 404);
    if (!code || code.length > 8192) throw new OperationError("Dataverse sign-in was not completed.", 422);
    const result = await this.fetcher(`${authority(grant.target)}/token`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ client_id: this.config.clientId, client_secret: this.config.secret,
        grant_type: "authorization_code", code, redirect_uri: this.callback, scope: scopeFor(grant.target), code_verifier: grant.verifier }),
    });
    if (!result.ok) throw new OperationError("Dataverse sign-in failed. Verify tenant consent, account access and Conditional Access.", 403);
    const token = tokenSchema.parse(await result.json());
    this.sessions.set(this.key(owner, grant.target), { value: token.access_token, expiresAt: Date.now() + Math.min(token.expires_in, 3600) * 1000 });
  }

  available(owner: string, target: HostedTarget): boolean {
    return this.config.authorization === "application" || (this.sessions.get(this.key(owner, target))?.expiresAt ?? 0) > Date.now() + 60_000;
  }

  revoke(owner: string) {
    for (const [state, grant] of this.pending) if (grant.owner === owner) this.pending.delete(state);
    for (const key of this.sessions.keys()) if (key.startsWith(`${owner}:`)) this.sessions.delete(key);
  }

  credential(owner: string, target: HostedTarget): TokenSource {
    if (!this.available(owner, target)) throw new OperationError("Sign in to this Dataverse environment before starting the operation.", 403);
    if (this.config.authorization === "application") {
      let credential = this.apps.get(target.tenantId);
      if (!credential) {
        credential = new ClientSecretCredential(target.tenantId, this.config.clientId, this.config.secret);
        this.apps.set(target.tenantId, credential);
      }
      const app = credential;
      return { getToken: async scope => scope === scopeFor(target) ? app.getToken(scope) : null };
    }
    return { getToken: async scope => {
      const token = this.sessions.get(this.key(owner, target));
      return scope === scopeFor(target) && token && token.expiresAt > Date.now() ? { token: token.value } : null;
    } };
  }
}
