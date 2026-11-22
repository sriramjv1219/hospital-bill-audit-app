// Helpers for the API-layer tests: a fresh process container per test with its own
// temporary folder, and requests built the way a browser sends them (Origin, Cookie).
// Every file sent is a synthetic bill or made-up bytes; nothing comes from a real bill.
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BoundaryHandler } from "@/contracts/server/routes/boundary";
import { getContainer, resetContainer } from "@/contracts/standins/container";

export const SITE = "http://localhost:3100";
export const FOREIGN = "https://attacker.example";

export interface ApiEnv {
  readonly root: string;
  leftovers(): Promise<string[]>;
  cleanup(): Promise<void>;
}

/** Points the process container at a test-owned folder and our test site origin. */
export async function apiEnv(): Promise<ApiEnv> {
  const root = await mkdtemp(path.join(os.tmpdir(), "hbc-api-"));
  process.env.SITE_ORIGIN = SITE;
  process.env.SKELETON_TMP_DIR = root;
  delete process.env.APP_BUILD_PROFILE;
  resetContainer();
  return {
    root,
    leftovers: async () => (await readdir(root, { recursive: true })).map(String),
    cleanup: async () => {
      resetContainer();
      delete process.env.SITE_ORIGIN;
      delete process.env.SKELETON_TMP_DIR;
      await rm(root, { recursive: true, force: true });
    },
  };
}

export interface CallOptions {
  readonly cookie?: string;
  /** `null` sends no Origin header; by default state-changing calls send our own. */
  readonly origin?: string | null;
  readonly json?: unknown;
  readonly bytes?: Uint8Array;
  readonly headers?: Record<string, string>;
  readonly params?: Record<string, string>;
  readonly query?: string;
}

/** Calls a route handler directly with a standard `Request`, as Next.js would. */
export async function call(
  handler: BoundaryHandler,
  method: string,
  urlPath: string,
  options: CallOptions = {},
): Promise<Response> {
  const headers = new Headers(options.headers);
  const origin = options.origin === undefined ? SITE : options.origin;
  if (origin !== null) headers.set("Origin", origin);
  if (options.cookie) headers.set("Cookie", `hbc_session=${options.cookie}`);
  let body: BodyInit | undefined;
  if (options.json !== undefined) {
    body = JSON.stringify(options.json);
    headers.set("Content-Type", "application/json");
  } else if (options.bytes) {
    body = options.bytes as unknown as BodyInit;
    headers.set("Content-Type", "application/octet-stream");
  }
  const request = new Request(`${SITE}/api${urlPath}${options.query ?? ""}`, {
    method,
    headers,
    body,
  });
  return handler(request, { params: Promise.resolve(options.params ?? {}) });
}

/** The session ID from a `Set-Cookie` header, or `undefined`. */
export function cookieFrom(response: Response): string | undefined {
  const header = response.headers.get("set-cookie") ?? "";
  const match = /hbc_session=([^;]*)/.exec(header);
  return match && match[1] ? match[1] : undefined;
}

export async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Waits for the session's job in the shared container to settle. */
export async function settle(sessionId: string): Promise<void> {
  await getContainer().caseProcessing.jobSettled(sessionId as never);
}
