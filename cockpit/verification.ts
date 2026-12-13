import type { Mission, RuntimeCheck, Verification, VerificationDimensions } from "./types.ts";

export function scopedDimensions(mission: { mode: Mission["mode"]; inventory?: Mission["inventory"]; scan?: Mission["scan"] },
  verification: Pick<Verification, "readBackPassed" | "securityUnchanged" | "gates" | "runtime"> & { invalidatedAt?: string | undefined }): VerificationDimensions {
  const synthetic = mission.mode === "synthetic";
  const security = mission.inventory?.columnSecurity, provenance = mission.scan?.provenance;
  const failedRuntime = verification.runtime.some(check => check.status === "FAIL");
  return {
    schemaVersion: 1,
    configuration: { status: verification.invalidatedAt ? "UNKNOWN" :
      verification.readBackPassed && verification.gates.every(gate => gate.passed) ? "PASS" : "FAIL",
      detail: "Recorded settings read-back and static gates only; not release, effective column-policy, runtime or deployment sign-off." },
    provenance: { status: synthetic ? "NOT_APPLICABLE" : provenance?.status === "MISMATCH" ? "FAIL" : provenance ? "UNVERIFIED" : "UNKNOWN",
      detail: synthetic ? "Synthetic fixture has no deployed release." :
        "Local source/reference linkage, including LINKED, is not independent proof of the deployed release." },
    columnSecurity: { status: synthetic ? "NOT_APPLICABLE" : !verification.securityUnchanged ? "FAIL" :
      security?.status === "FAIL" ? "FAIL" : security?.status === "UNSUPPORTED" ? "UNSUPPORTED" :
        !security || security.status === "UNKNOWN" ? "UNKNOWN" : "UNVERIFIED",
      detail: "An unchanged or imported column-control snapshot, including PASS/empty controls, is not effective platform-policy attestation." },
    runtime: { status: failedRuntime ? "FAIL" : synthetic && verification.runtime.length > 0 &&
      verification.runtime.every(row => ["PASS", "SKIPPED"].includes(row.status)) ? "PASS" : "UNVERIFIED",
      detail: synthetic ? "Fixture runtime only." :
        "Only recorded probes/journeys were exercised. Caller, effective identity, role/record/column and unvisited behavior coverage remain unqualified." },
    signOff: { status: synthetic ? "NOT_APPLICABLE" : "UNKNOWN",
      detail: "No independent release-bound production sign-off is established by this tool." },
  };
}

export function redactEvidence<T>(value: T): T {
  const sanitize = (input: unknown, key = "", inAttributes = false): unknown => {
    if (/^(?:authorization|cookies?|set-cookie|headers|storageState|sessionState|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|access[_-]?key|api[_-]?key|__RequestVerificationToken)$/i.test(key)) return "[redacted]";
    if (key === "note" || key === "reviewer") return "[redacted operator declaration]";
    if (key === "sourceRoot") return input === "SYNTHETIC" ? input : "[redacted local source root]";
    if (Array.isArray(input)) return input.map(row => sanitize(row, key, inAttributes));
    if (input !== null && typeof input === "object") {
      const object = input as Record<string, unknown>, result: Record<string, unknown> = {};
      for (const [name, child] of Object.entries(object)) {
        if (["sourcePath", "sourceDirectory", "tenantId"].includes(name)) continue;
        if (name === "value" && typeof object.name === "string" &&
            !/^Webapi\/[_a-zA-Z][_a-zA-Z0-9]*\/(?:fields|enabled)$/.test(object.name)) {
          result[name] = "[redacted unrelated setting value]"; continue;
        }
        if (key === "attributes" && typeof child === "string") {
          result[name] = "[redacted attribute]"; continue;
        }
        result[name] = sanitize(child, name, inAttributes || key === "attributes");
      }
      return result;
    }
    if (typeof input !== "string") return input;
    if (inAttributes) return "[redacted attribute]";
    let text = input.replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/(["']?(?:access[_-]?token|refresh[_-]?token|client[_-]?secret|password|api[_-]?key|access[_-]?key|authorization|cookie|__RequestVerificationToken)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1[redacted]")
      .replace(/https?:\/\/[^\s"'<>]+/gi, match => {
        try { const url = new URL(match); url.username = ""; url.password = ""; url.search = ""; url.hash = ""; return url.href; }
        catch { return "[redacted URL]"; }
      })
      .replace(/\b[A-Za-z]:[\\/][^\s"'<>]+|\\\\[^\\\s]+\\[^\s"'<>]+/g, "[redacted local path]");
    if (key === "url") text = text.split(/[?#]/)[0]!;
    return text;
  };
  return sanitize(value) as T;
}

export function releaseSecurityWarning(): RuntimeCheck {
  return {
    name: "Release and security coverage", profile: "All profiles", status: "UNVERIFIED",
    message: "Deployed source identity and applicable column security have not been independently established.",
  };
}

export function normalizeReleaseSecurityWarnings(checks: RuntimeCheck[]): RuntimeCheck[] {
  const warning = releaseSecurityWarning();
  let found = false;
  const normalized = checks.flatMap(check => {
    if (check.name !== warning.name) return [check];
    if (found) return [];
    found = true;
    return [warning];
  });
  if (!found) normalized.push(warning);
  return normalized;
}

export function mergeCacheRetry(previous: RuntimeCheck[], probes: RuntimeCheck[]): RuntimeCheck[] {
  const exercised = previous.filter(check => /\[(journey|mutation):/.test(check.name));
  const keys = new Set(exercised.map(check => `${check.profile}:${check.name}`));
  const warning = releaseSecurityWarning();
  return [...probes.filter(check => check.name !== warning.name && !keys.has(`${check.profile}:${check.name}`) &&
    !(check.name.includes("[coverage:") && exercised.some(row => row.profile === check.profile &&
      row.status === "PASS" && row.name.includes("[journey:")))), ...exercised, warning];
}
