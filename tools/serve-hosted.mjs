import { createServer } from "node:http";
import { HostedApi, hostedStorageReady } from "../cockpit/hosted-api.ts";
import { loadHostedConfig } from "../cockpit/hosted-config.ts";

if (process.env.PORTALSCOPE_LINKED_INGRESS !== "required") {
  throw new Error("Enable and verify Azure Static Web Apps (Linked) authentication before starting the hosted API.");
}
const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid hosted HTTP port.");
const config = loadHostedConfig();
await hostedStorageReady(config.directory);
const api = new HostedApi(config);
await api.sweep();
let sweep;
const cleanup = setInterval(() => {
  sweep ??= api.sweep().catch(() => console.error("Hosted retention sweep failed. Check persistent storage."))
    .finally(() => { sweep = undefined; });
}, 15 * 60_000);

const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (request, response) => {
  if (request.url === "/health" && request.method === "GET") {
    response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "application/json" });
    response.end('{"status":"ready"}');
    return;
  }
  void api.listen(request, response);
});
server.listen(port, "0.0.0.0", () => console.log("PortalScope hosted API is listening."));

function stop() {
  clearInterval(cleanup);
  server.close(error => {
    if (error) throw error;
    void Promise.all([api.stop(), sweep]).catch(() => {
      console.error("Hosted shutdown did not complete cleanly.");
      process.exitCode = 1;
    });
  });
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
