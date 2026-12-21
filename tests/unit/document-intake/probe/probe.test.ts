// The probe script (code-generation Step 58; NFR3.1, NFR18.1; R-06): it refuses to run without the
// token, runs announce, one chunk, complete, list and end against a site, ends the session whatever
// happened, and logs the outcome and duration only. The site here is the contracts container's
// route handlers called in process; the token is generated in the test.
import type { BoundaryHandler } from "@/contracts/server/routes/boundary";
import { processSingleton } from "@/contracts/server/config/processSingleton";
import { readRuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { createContainer, getContainer } from "@/contracts/standins/container";
import type { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import { FAMILY_API } from "@/contracts/standins/familyApi";
import {
  cookiePair,
  probeCommand,
  probeOrigin,
  probePdf,
  runProbe,
} from "@/scripts/document-intake/probe";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { apiEnv, SITE, type ApiEnv } from "../../contracts/api/helpers";
import { okRun } from "../uploads/harness";
import { FakeTransport } from "../render/fakeRenderer";
import { newId } from "@/contracts/server/ids/newId";

/** A token made in the test from two contracts IDs' random parts: 44 URL-safe characters. */
const newToken = () => `${newId("JobId").slice(4)}${newId("JobId").slice(4)}`;

const ORIGIN = SITE;

/** Routes a fetch to the C1 handler of its path, as the site would. */
function siteFetch(): typeof fetch {
  const table = FAMILY_API as unknown as Record<
    string,
    Record<string, { handler: BoundaryHandler }>
  >;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const apiPath = url.pathname.replace(/^\/api/, "");
    const parts = apiPath.split("/");
    for (const [template, methods] of Object.entries(table)) {
      // Segment by segment, with no pattern built from text: `{name}` takes any one segment.
      const want = template.split("/");
      if (want.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const fits = want.every((w, i) => {
        if (w.startsWith("{") && w.endsWith("}")) {
          params[w.slice(1, -1)] = parts[i];
          return parts[i].length > 0;
        }
        return w === parts[i];
      });
      if (!fits) continue;
      const route = methods[(init?.method ?? "GET").toUpperCase()];
      if (!route) return new Response(null, { status: 405 });
      return route.handler(new Request(url, init), { params: Promise.resolve(params) });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

let env: ApiEnv;
let token: string;
let logs: CapturedLogs;

beforeEach(async () => {
  token = newToken();
  const transport = new FakeTransport((run, request) => okRun(1, "SYNTHETIC")(run, request));
  env = await apiEnv();
  const config = readRuntimeConfig(process.env);
  if (!config.ok) throw new Error(config.error.reason);
  processSingleton("stand-in-container", () =>
    createContainer(config.value, { intake: { transport }, intakeProbeToken: token }),
  );
  logs = captureLogs();
});
afterEach(async () => {
  logs.stop();
  await env.cleanup();
});

describe("the probe run", () => {
  it("runs every step and leaves no session data behind", async () => {
    const outcome = await runProbe({ baseUrl: ORIGIN, token, fetch: siteFetch() });
    expect(outcome.ok).toBe(true);
    const store = getContainer().intakeUnit.deps.store as InMemoryIntakeStore;
    expect(await store.sweepSessions(10)).toEqual({ ok: true, value: [] });
    const calls = logs.lines().filter((l) => l.event === "document-intake.call");
    expect(calls.length).toBeGreaterThanOrEqual(4);
    // Every call of the probe's session is labelled, so the good-call ratio leaves it out.
    expect(
      calls.every((l) => l.intakeProbe === "yes" || l.intakeOperation === "deleteSessionData"),
    ).toBe(true);
    expect(logs.raw()).not.toContain(token);
  });

  it("fails at the start with a wrong token, and the route answers as if absent", async () => {
    const outcome = await runProbe({
      baseUrl: ORIGIN,
      token: newToken(),
      fetch: siteFetch(),
    });
    expect(outcome).toMatchObject({ ok: false, step: "start" });
  });

  it("ends the session even when a later step fails", async () => {
    const calls: string[] = [];
    const site = siteFetch();
    const failing = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${new URL(String(input)).pathname}`);
      if (method === "PATCH") return new Response(null, { status: 503 });
      return site(input, init);
    }) as typeof fetch;
    const outcome = await runProbe({ baseUrl: ORIGIN, token, fetch: failing });
    expect(outcome).toMatchObject({ ok: false, step: "chunk" });
    expect(calls.at(-1)).toBe("DELETE /api/session");
  });

  it("refuses to run without the token, or with a bad base URL, naming the variable only", async () => {
    await expect(probeCommand({ PROBE_BASE_URL: ORIGIN })).rejects.toThrow(
      "DOCUMENT_INTAKE_PROBE_TOKEN",
    );
    await expect(
      probeCommand({ PROBE_BASE_URL: ORIGIN, DOCUMENT_INTAKE_PROBE_TOKEN: "short" }),
    ).rejects.toThrow("expected form");
    await expect(
      probeCommand({ PROBE_BASE_URL: "ftp://x", DOCUMENT_INTAKE_PROBE_TOKEN: token }),
    ).rejects.toThrow("PROBE_BASE_URL");
  });

  it("logs document-intake.probe with the outcome and the duration only", async () => {
    const outcome = await probeCommand(
      { PROBE_BASE_URL: ORIGIN, DOCUMENT_INTAKE_PROBE_TOKEN: token },
      siteFetch(),
    );
    expect(outcome.ok).toBe(true);
    const line = logs.lines().find((l) => l.event === "document-intake.probe");
    expect(line).toMatchObject({ intakeOutcome: "ok" });
    expect(typeof line?.durationMs).toBe("number");
  });
});

describe("the probe's parts", () => {
  it("makes the same tiny synthetic PDF every time", () => {
    const a = probePdf();
    expect(Buffer.from(a).toString("latin1").startsWith("%PDF-1.7")).toBe(true);
    expect(a.byteLength).toBeLessThan(2_000);
    expect(Buffer.from(probePdf()).equals(Buffer.from(a))).toBe(true);
  });

  it("takes a bare http(s) origin only", () => {
    expect(probeOrigin("https://staging.example")).toBe("https://staging.example");
    expect(probeOrigin("https://staging.example/")).toBe("https://staging.example");
    expect(probeOrigin("https://staging.example/x")).toBeUndefined();
    expect(probeOrigin("https://u:p@staging.example")).toBeUndefined();
    expect(probeOrigin("javascript:alert(1)")).toBeUndefined();
    expect(probeOrigin("not a url")).toBeUndefined();
  });

  it("takes only the session cookie's pair from Set-Cookie", () => {
    expect(cookiePair("hbc_session=abc; HttpOnly; Path=/")).toBe("hbc_session=abc");
    expect(cookiePair("other=abc")).toBeUndefined();
    expect(cookiePair(null)).toBeUndefined();
  });
});
