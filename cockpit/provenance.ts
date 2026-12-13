import { z } from "zod";
import { sourceProvenanceSchema, type SourceProvenance } from "../core/qualification.ts";
export { sourceProvenanceSchema };

export const sourceBindingSchema = sourceProvenanceSchema.pick({
  sourceHash: true, orgUrl: true, siteId: true, releaseId: true, artifactHash: true, buildId: true,
}).strict();
export type SourceBinding = z.infer<typeof sourceBindingSchema>;
export const reviewedReferenceSchema = z.object({
  reference: z.string().trim().min(1).max(2048),
  binding: sourceBindingSchema,
}).strict();
export type ReviewedReference = z.infer<typeof reviewedReferenceSchema>;

function orgIdentity(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      (url.pathname !== "" && url.pathname !== "/")) {
    throw new Error("Organization URL must be an HTTPS origin without credentials, path, query or fragment.");
  }
  return url.origin;
}

function sameBinding(left: SourceBinding, right: SourceBinding): boolean {
  return orgIdentity(left.orgUrl) === orgIdentity(right.orgUrl) &&
    (["sourceHash", "siteId", "releaseId", "artifactHash", "buildId"] as const)
      .every(key => left[key] === right[key]);
}

/**
 * reviewedReferences is a trusted caller boundary: populate only from separately reviewed
 * local records, never from fields in the uploaded declaration. LINKED is not attestation.
 */
export function validateSourceProvenance(
  input: unknown, expected: SourceBinding, reviewedReferences: readonly ReviewedReference[] = [],
): SourceProvenance | undefined {
  const binding = sourceBindingSchema.parse(expected);
  orgIdentity(binding.orgUrl);
  if (input === undefined || input === null) return undefined;
  const declaration = sourceProvenanceSchema.parse(input);
  orgIdentity(declaration.orgUrl);
  const reviewed = reviewedReferences.map(reference => reviewedReferenceSchema.parse(reference));
  for (const reference of reviewed) orgIdentity(reference.binding.orgUrl);
  if (!sameBinding(declaration, binding)) return { ...declaration, status: "MISMATCH" };
  if (declaration.acquisition === "unknown" || declaration.status === "UNKNOWN") {
    return { ...declaration, status: "UNKNOWN" };
  }
  const matched = reviewed.filter(item => declaration.evidenceReferences.includes(item.reference));
  if (matched.some(item => !sameBinding(item.binding, binding))) return { ...declaration, status: "MISMATCH" };
  return { ...declaration, status: matched.length ? "LINKED" : "DECLARED" };
}

const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,127}$/i);
export const observationBindingSchema = z.object({
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  behaviorHash: z.string().regex(/^[a-f0-9]{64}$/),
  behaviorId: z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,127}$/i),
}).strict();
export type ObservationBinding = z.infer<typeof observationBindingSchema>;
export const supplementalObservationSchema = observationBindingSchema.extend({
  contractVersion: z.literal(1),
  method: z.enum(["GET", "POST", "PATCH", "DELETE"]),
  entitySet: identifier,
  columns: z.record(identifier, z.array(identifier).max(1000)),
  responseStatus: z.number().int().min(100).max(599),
  evidenceReference: z.string().max(512).regex(/^[a-z0-9][a-z0-9_./-]*$/i)
    .refine(value => !value.split("/").some(part => part === ".." || part === "." || part === "")),
  observedAt: z.string().datetime(),
}).strict();
export type SupplementalObservationInput = z.infer<typeof supplementalObservationSchema>;
export type SupplementalObservation = SupplementalObservationInput & {
  coverage: "visited-behavior-only";
  unvisitedBranches: "UNPROVEN";
  platformAttestation: false;
};

/** Expected binding must come from persisted reviewed source/behavior, not the upload. */
export function validateSupplementalObservation(
  input: unknown, expected: ObservationBinding,
): SupplementalObservation {
  const binding = observationBindingSchema.parse(expected);
  const observation = supplementalObservationSchema.parse(input);
  if ((["sourceHash", "behaviorHash", "behaviorId"] as const).some(key => observation[key] !== binding[key])) {
    throw new Error("Observation does not match the reviewed source and behavior.");
  }
  return {
    ...observation, coverage: "visited-behavior-only", unvisitedBranches: "UNPROVEN", platformAttestation: false,
  };
}

export interface AcquisitionClassification {
  kind: "traditional-export" | "spa-project" | "compiled-only" | "unknown";
  guidance: string;
  automaticDownload: false;
}

/** Path hints classify acquisition only, never authenticity, completeness or deployment. */
export function classifyAcquisition(paths: readonly string[]): AcquisitionClassification {
  const names = paths.map(path => path.replaceAll("\\", "/").toLowerCase());
  const traditional = names.some(path => /(^|\/)(?:[^/]+\.)?website\.ya?ml$/.test(path));
  const project = names.includes("package.json") && names.some(path => /^src\/.+\.[jt]sx?$/.test(path));
  if (traditional && !project) return {
    kind: "traditional-export", automaticDownload: false,
    guidance: "Independently acquire a traditional Power Pages export with the appropriate authenticated PAC workflow. Verify site, organization, configuration and release separately.",
  };
  if (project && !traditional) return {
    kind: "spa-project", automaticDownload: false,
    guidance: "Obtain the original SPA project, lockfile and build instructions from its owner; link build outputs, deployed assets and release independently. Framework semantics remain unsupported.",
  };
  if (!traditional && !project && names.some(path => /(^|\/)(dist|build|assets)\/.+\.(js|css)$/.test(path))) return {
    kind: "compiled-only", automaticDownload: false,
    guidance: "Compiled assets alone cannot establish original source coverage. Request the original project and independently verified build-to-release linkage.",
  };
  return {
    kind: "unknown", automaticDownload: false,
    guidance: "Ask the operator to identify the site type and independently acquire its complete local source. Missing or conflicting path hints remain unknown.",
  };
}
