export interface TokenSource { getToken(scope: string): Promise<{ token: string } | null> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class ReadOnlyDataverseClient {
  private readonly orgOrigin: string;
  private readonly credential: TokenSource;
  private readonly fetcher: typeof fetch;
  private readonly apiPath = "/api/data/v9.2/";

  constructor(org: string, credential: TokenSource, fetcher: typeof fetch = fetch) {
    let url: URL;
    try {
      url = new URL(org);
    } catch {
      throw new Error("Dataverse organization must be an HTTPS URL.");
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Dataverse organization must be an HTTPS URL without credentials.");
    }
    this.orgOrigin = url.origin;
    this.credential = credential;
    this.fetcher = fetcher;
  }

  private resolve(path: string, previous?: URL): URL {
    let url: URL;
    try {
      const absolute = /^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith("//");
      const apiRelative = path.startsWith("/api/");
      url = new URL(
        absolute || apiRelative ? path : path.replace(/^\/+/, ""),
        previous ?? `${this.orgOrigin}${this.apiPath}`,
      );
    } catch {
      throw new Error("Invalid Dataverse request path.");
    }
    if (url.origin !== this.orgOrigin || url.username || url.password) {
      throw new Error("Dataverse request origin does not match the organization origin.");
    }
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(url.pathname);
    } catch {
      throw new Error("Invalid Dataverse request path encoding.");
    }
    if (!url.pathname.startsWith(this.apiPath) || !decodedPath.startsWith(this.apiPath) ||
        decodedPath.includes("\\") || decodedPath.split("/").some(part => part === "." || part === "..") ||
        url.hash) {
      throw new Error("Dataverse request must remain within /api/data/v9.2/.");
    }
    return url;
  }

  private async request(url: URL, allowNotFound: boolean): Promise<Response> {
    const description = `Dataverse GET ${url.pathname}`;
    let accessToken: { token: string } | null;
    try {
      accessToken = await this.credential.getToken(`${this.orgOrigin}/.default`);
    } catch {
      throw new Error(`${description} failed: credential acquisition failed.`);
    }
    if (!accessToken || typeof accessToken.token !== "string" || !accessToken.token.trim()) {
      throw new Error(`${description} failed: credential returned an empty token.`);
    }
    let response: Response;
    try {
      response = await this.fetcher(url.href, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${accessToken.token}`,
          "OData-MaxVersion": "4.0",
          "OData-Version": "4.0",
        },
      });
    } catch {
      throw new Error(`${description} failed: network error or request timeout.`);
    }
    if (!response.ok && !(allowNotFound && response.status === 404)) {
      throw new Error(`${description} failed with HTTP ${response.status}.`);
    }
    if (response.url) {
      try {
        this.resolve(response.url);
      } catch {
        throw new Error(`${description} failed with HTTP ${response.status}: unsafe response origin or path.`);
      }
    }
    return response;
  }

  private async body(response: Response, url: URL): Promise<Record<string, unknown>> {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error(`Dataverse GET ${url.pathname} returned invalid JSON (HTTP ${response.status}).`);
    }
    if (!isRecord(body)) {
      throw new Error(`Dataverse GET ${url.pathname} returned a non-record body (HTTP ${response.status}).`);
    }
    return body;
  }

  async list(path: string): Promise<Record<string, unknown>[]> {
    let url = this.resolve(path);
    const visited = new Set<string>();
    const records: Record<string, unknown>[] = [];
    while (true) {
      if (visited.has(url.href)) {
        throw new Error(`Dataverse GET ${url.pathname} encountered a repeated pagination nextLink.`);
      }
      visited.add(url.href);
      const response = await this.request(url, false);
      const body = await this.body(response, url);
      if (!Array.isArray(body.value) || !body.value.every(isRecord)) {
        throw new Error(`Dataverse GET ${url.pathname} returned an invalid value record array (HTTP ${response.status}).`);
      }
      records.push(...body.value);
      const next = body["@odata.nextLink"];
      if (next === undefined) return records;
      if (typeof next !== "string" || !next.trim()) {
        throw new Error(`Dataverse GET ${url.pathname} returned an invalid nextLink (HTTP ${response.status}).`);
      }
      url = this.resolve(next, url);
    }
  }

  async get(path: string): Promise<Record<string, unknown> | undefined> {
    const url = this.resolve(path);
    const response = await this.request(url, true);
    return response.status === 404 ? undefined : this.body(response, url);
  }
}
