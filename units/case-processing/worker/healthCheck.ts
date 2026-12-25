// The worker's health check (NFR3.2, NFR7.9; infrastructure-specification "Worker host settings";
// code-generation Step 38). Only when `CASE_PROCESSING_HEALTH_PORT` is set: one port for the host's
// health probe, which the host's network configuration keeps on its private health network (the
// worker has no other inbound port). `GET /health` answers 200 while the worker's last heartbeat
// write is under 90 s old (scaled) and 503 otherwise; any other request answers 404. No answer holds
// data or an ID: the body is a fixed word. Nothing is logged per request.
import "@/units/case-processing/boundary";
import { createServer, type Server } from "node:http";
import { systemClock, type Millis, type ProcessingClock } from "@/units/case-processing/boundary";

/** What the health check reads. */
export interface HealthCheckDeps {
  /** When the last heartbeat write succeeded. */
  lastBeatOkAt(): Millis | undefined;
  /** The live window: 90 s, scaled. */
  readonly windowMs: number;
  readonly clock?: ProcessingClock;
}

/** True while the last heartbeat write is under the window old. */
export function isHealthy(deps: HealthCheckDeps): boolean {
  const at = deps.lastBeatOkAt();
  const now = (deps.clock ?? systemClock).now();
  return at !== undefined && now - at < deps.windowMs;
}

/** Starts the health-check port; answers the server so the worker closes it at exit. */
export function startHealthCheck(port: number, deps: HealthCheckDeps): Promise<Server> {
  const server = createServer((request, response) => {
    const headers = { "content-type": "text/plain", "cache-control": "no-store" };
    if (request.method !== "GET" || request.url !== "/health") {
      response.writeHead(404, headers).end("not found");
      return;
    }
    const healthy = isHealthy(deps);
    response.writeHead(healthy ? 200 : 503, headers).end(healthy ? "healthy" : "unhealthy");
  });
  // The probe needs nothing kept open between calls.
  server.keepAliveTimeout = 1_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => {
      server.off("error", reject);
      server.unref();
      resolve(server);
    });
  });
}
