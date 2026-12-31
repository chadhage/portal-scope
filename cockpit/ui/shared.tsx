import { z } from "zod";
import type { ReactNode } from "react";

// Primitives shared by App.tsx and the scope-reconciliation components. Behaviour is identical to the
// previous private copies in App.tsx.
export const keyName = "power-pages-cockpit-key";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export async function api<T>(path: string, schema: z.ZodType<T>, payload?: unknown,
  method: "GET" | "POST" | "PUT" | "DELETE" = payload === undefined ? "GET" : "POST"): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${sessionStorage.getItem(keyName) ?? ""}`, ...(payload !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(path === "/workspaces" ? 500000 : ["/auth/login", "/auth/pac-login", "/discovery-snapshots"].includes(path) ? 200000 : 90000),
  });
  const value: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(value);
    throw new ApiError(error.success ? error.data.error : `Cockpit request failed: HTTP ${response.status}`, response.status);
  }
  return schema.parse(value);
}

export const icons = {
  radar: "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 12l8-8M12 11v2M11 12h2",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  shield: "M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6",
  code: "M8 5l-6 7 6 7M16 5l6 7-6 7M14 3l-4 18",
  check: "M5 12l4 4L19 6", x: "M6 6l12 12M18 6L6 18",
  file: "M14 2H5v20h14V7zM14 2v6h5M8 12h8M8 16h8",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2",
  play: "M7 3l14 9-14 9z", plus: "M12 4v16M4 12h16",
  arrow: "M4 12h16M14 6l6 6-6 6", moon: "M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 1v3M12 20v3M1 12h3M20 12h3M4 4l2 2M18 18l2 2M4 20l2-2M18 6l2-2",
  refresh: "M20 7a9 9 0 1 0 1 8M20 2v6h-6",
  alert: "M12 3L2 21h20zM12 9v5M12 17v1",
  download: "M12 3v12M7 10l5 5 5-5M4 16v5h16v-5",
  lock: "M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0v4",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6l4 2",
  link: "M10 13l4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M13 17a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1",
};

export function Icon({ name, size = 18, spinning = false }: { name: keyof typeof icons; size?: number; spinning?: boolean }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={spinning ? "spinner" : undefined}><path d={icons[name]} /></svg>;
}

export function Badge({ value }: { value: string }) {
  const mood = /FAIL|BLOCKED|prod/.test(value) ? "bad" : /CONFIG_VERIFIED|UNVERIFIED|CAPTURING|PAUSED/.test(value) ? "warn" :
    /VERIFIED|PASS|READY|ANONYMOUS/.test(value) ? "good" : /SYNTHETIC|REVIEWED/.test(value) ? "accent" : "";
  return <span className={`badge ${mood}`}>{value.replaceAll("_", " ")}</span>;
}

export function Panel({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="panel"><div className="panel-header"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}

export function Field({ name, title, required = false, value, type = "text", help, full = false }: {
  name: string; title: string; required?: boolean; value?: string; type?: string; help?: string; full?: boolean;
}) {
  return <label className={`field ${full ? "full" : ""}`}>{title}<input name={name} type={type} required={required} defaultValue={value} />{help && <small>{help}</small>}</label>;
}

export const get = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

export function localDateTimeNow(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export type OperationRunner = (label: string, operation: () => Promise<void>) => void;
