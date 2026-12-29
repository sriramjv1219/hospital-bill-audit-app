// Shared set-up for the family-ui W26 route tests (code-generation Step 11): a session whose
// synthetic bill has been read and checked, the answer checks every route shares, and the check that
// none of the seven routes is rate-counted (NFR7.6). Every bill here is synthetic.
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as processingRoute from "@/app/api/processing/route";
import { getContainer } from "@/contracts/standins/container";
import { FAMILY_API } from "@/contracts/standins/familyApi";
import { call, jsonOf, settle } from "../../contracts/api/helpers";
import { openSession, uploadFile } from "../../contracts/api/journey";
import { specOf } from "./boundaryCapture";

const FIXTURES = path.resolve(__dirname, "../../../fixtures/synthetic");

/** The seven thin routes of W26 (CN-FU2), as `[path, method]`. */
export const W26_ROUTES = [
  ["/case", "GET"],
  ["/case", "PUT"],
  ["/lines", "GET"],
  ["/lines/{lineId}", "PATCH"],
  ["/first-look", "GET"],
  ["/findings/{findingId}/mark", "PUT"],
  ["/letters/{letterType}", "GET"],
] as const;

/** The route entry of `FAMILY_API` for one of the seven. */
export function routeOf(routePath: (typeof W26_ROUTES)[number][0], method: string) {
  const methods = FAMILY_API[routePath] as unknown as Record<
    string,
    (typeof FAMILY_API)["/case"]["GET"]
  >;
  const route = methods[method];
  if (!route) throw new Error(`no ${method} ${routePath}`);
  return route;
}

/** A session with both gates passed, the synthetic bill uploaded, read and checked. */
export async function processedSession(): Promise<string> {
  const cookie = await openSession();
  const bytes = new Uint8Array(await readFile(path.join(FIXTURES, "skeleton-bill.pdf")));
  await uploadFile(cookie, bytes);
  const started = await call(processingRoute.POST, "POST", "/processing", { cookie });
  if (started.status !== 202) throw new Error(`processing ${started.status}`);
  await settle(cookie);
  return cookie;
}

/** The error answer: its status, code and `no-store`; the message is the catalogue text only. */
export async function expectError(
  response: Response,
  status: number,
  code: string,
  hidden: readonly string[] = [],
): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const text = await response.text();
  const body = JSON.parse(text) as Record<string, unknown>;
  expect(body.code).toBe(code);
  for (const h of hidden) expect(text).not.toContain(h);
}

/** A success answer with no body and `no-store`. */
export async function expectEmpty(response: Response, status: number): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
}

/** A 200 JSON answer with `no-store`; returns the body. */
export async function expectJson(response: Response): Promise<Record<string, unknown>> {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return jsonOf(response);
}

/**
 * The route's boundary spec: built for a session with every gate and no `rateLimit` hook (NFR7.6),
 * with the Origin check exactly on the writes. Needs the `boundaryCapture` mock in the test file.
 */
export function expectThinRoute(handler: unknown, changesState: boolean): void {
  const spec = specOf(handler as never);
  expect(spec.rateLimit).toBeUndefined();
  expect(spec.gates).toBe("all");
  expect(spec.changesState).toBe(changesState);
}

/** Makes the session's job look as if it were still running (`isPreparing` true). */
export function preparing() {
  return jest
    .spyOn(getContainer().caseProcessing, "isPreparing")
    .mockResolvedValue({ ok: true, value: true });
}

/** A reason text a failing unit gives, which no answer may carry (CN-2). */
export const UNIT_REASON = "unit reason text that must stay on the server";
