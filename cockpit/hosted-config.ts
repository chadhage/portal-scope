import { env } from "node:process";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { targetInputSchema } from "./types.ts";

export const inviteRole = "portalscope_invited";
const fields = targetInputSchema.shape;
export const hostedTargetSchema = z.strictObject({
  name: fields.name, environment: fields.environment, orgUrl: fields.orgUrl, siteUrl: fields.siteUrl,
  siteId: fields.siteId, dataModel: fields.dataModel, siteVersion: fields.siteVersion, siteVersionEvidence: fields.siteVersionEvidence,
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  role: z.string().regex(/^portalscope_target_[a-z0-9_]{1,40}$/),
});

export type HostedTarget = z.infer<typeof hostedTargetSchema>;
const uuid = z.string().uuid();
const httpsOrigin = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && url.origin === value;
}, "Use an exact HTTPS origin without a trailing slash.");

export function loadHostedConfig(settings = env) {
  const config = z.object({
    PORTALSCOPE_ORIGIN: httpsOrigin,
    PORTALSCOPE_DATA_DIR: z.string().refine(isAbsolute, "Use an absolute path to persistent storage."),
    PORTALSCOPE_PROFILE: z.enum(["analysis", "browser-verification"]),
    PORTALSCOPE_AUTHORIZATION: z.enum(["delegated", "application"]),
    PORTALSCOPE_DATAVERSE_CLIENT_ID: uuid,
    PORTALSCOPE_DATAVERSE_CLIENT_SECRET: z.string().trim().min(1).refine(secret => !secret.startsWith("@Microsoft.KeyVault("),
      "The Dataverse secret must be resolved by the host."),
    PORTALSCOPE_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(10),
    PORTALSCOPE_BROWSER_PROXY: z.string().optional(),
  }).parse(settings);
  const targets = z.array(hostedTargetSchema).min(1).max(10).parse(JSON.parse(settings.PORTALSCOPE_TARGETS ?? "[]"));
  if (new Set(targets.map(target => target.id)).size !== targets.length) throw new Error("Hosted target IDs must be unique.");
  if (new Set(targets.map(target => target.role)).size !== targets.length) throw new Error("Hosted target roles must be unique.");
  const proxy = config.PORTALSCOPE_BROWSER_PROXY;
  if (config.PORTALSCOPE_PROFILE === "browser-verification") {
    if (!proxy || !/^https?:\/\/[a-z0-9.-]+:\d+$/i.test(proxy) || !URL.canParse(proxy)) {
      throw new Error("Hosted browser verification requires an administrator-managed egress proxy.");
    }
    if (new Set(targets.map(target => target.siteUrl)).size !== 1) {
      throw new Error("Deploy a separate browser-verification instance per approved Power Pages origin.");
    }
  }
  return {
    origin: config.PORTALSCOPE_ORIGIN, directory: config.PORTALSCOPE_DATA_DIR, targets,
    profile: config.PORTALSCOPE_PROFILE, authorization: config.PORTALSCOPE_AUTHORIZATION,
    clientId: config.PORTALSCOPE_DATAVERSE_CLIENT_ID, secret: config.PORTALSCOPE_DATAVERSE_CLIENT_SECRET,
    retentionMs: config.PORTALSCOPE_RETENTION_DAYS * 86_400_000, proxy,
  };
}

export type HostedConfig = ReturnType<typeof loadHostedConfig>;
