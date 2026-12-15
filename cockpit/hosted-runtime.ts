import { chromium } from "@playwright/test";
import type { Browser, BrowserContextOptions } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Runtime, storageSchema } from "./runtime.ts";
import type { Store } from "./store.ts";
import { OperationError } from "./types.ts";
import type { Journey, JourneyInput, RoleProfile, RuntimeCheck } from "./types.ts";

type StorageState = ReturnType<typeof storageSchema.parse>;

export class HostedRuntime extends Runtime {
  private state: StorageState | undefined;
  private profiles: RoleProfile[] = [];
  private journeys: Journey[] = [];
  private readonly proxy: string | undefined;
  private readonly siteOrigin: string;
  constructor(store: Store, proxy: string | undefined, siteOrigin: string) {
    super(store);
    this.proxy = proxy;
    this.siteOrigin = siteOrigin;
  }
  attach(targetId: string, roleIds: string[], input: unknown, journey?: JourneyInput) {
    const state = input === undefined ? undefined : storageSchema.parse(input);
    const host = new URL(this.siteOrigin).hostname;
    if (state) {
      // Require host-only cookies rather than uploading credentials valid on sibling sites.
      state.cookies = state.cookies.filter(cookie => cookie.domain === host && cookie.secure);
      state.origins = state.origins.filter(origin => origin.origin === this.siteOrigin);
      if (!state.cookies.length && !state.origins.length) throw new OperationError("No host-scoped session state matches this Power Pages site.", 422);
    } else if (roleIds.length) throw new OperationError("A role session is required for declared roles.", 422);
    if (journey?.steps.some(step => step.action === "click" || step.action === "fill" ||
      (step.action === "goto" && new URL(step.path, this.siteOrigin).origin !== this.siteOrigin))) {
      throw new OperationError("Hosted journeys only allow same-site navigation and assertions.", 422);
    }
    const id = randomUUID();
    this.state = state;
    this.profiles = [{ id, targetId, roleIds, name: state ? "Imported session" : "Anonymous", anonymous: !state,
      status: state ? "READY" : "ANONYMOUS" }];
    this.journeys = journey ? [{ ...journey, id: randomUUID(), profileId: id, targetId }] : [];
  }
  protected override async sessionState(profile: RoleProfile) {
    if (!profile.anonymous && !this.state) throw new OperationError("The hosted browser session expired.", 422);
    return profile.anonymous ? undefined : this.state;
  }
  override async capability() {
    if (!this.proxy) return { name: "Browser verification", available: false, detail: "Disabled by the hosted analysis-only profile." };
    return super.capability();
  }
  protected override async launch(headless: boolean) {
    if (!headless || !this.proxy) throw new Error("Interactive desktop browser capture is disabled in hosted mode.");
    return chromium.launch({ headless, chromiumSandbox: true, proxy: { server: this.proxy, bypass: "<-loopback>" } });
  }
  protected override async context(browser: Browser, options: BrowserContextOptions) {
    const context = await super.context(browser, { ...options, acceptDownloads: false, serviceWorkers: "block" });
    await context.route("**/*", async route => {
      const request = route.request();
      if (new URL(request.url()).origin !== this.siteOrigin || !["GET", "HEAD", "OPTIONS"].includes(request.method())) {
        await route.abort("blockedbyclient");
      }
      else await route.continue();
    });
    await context.routeWebSocket("**/*", route => route.close());
    return context;
  }
  override async verify(...[target, inventory, scan, , , , checkStop]: Parameters<Runtime["verify"]>): Promise<RuntimeCheck[]> {
    if (!this.proxy) return [{ name: "Hosted browser verification", profile: "All profiles", status: "UNVERIFIED",
      message: "This deployment performs live analysis and configuration read-back only. No browser verification was performed." }];
    return super.verify(target, inventory, scan, this.profiles, this.journeys, true, checkStop);
  }
}
