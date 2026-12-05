// Shared set-up for the internal route tests (plan Step 19): the process container wired to the
// in-process fake provider and synthetic staff accounts, and a small browser that keeps cookies and
// follows the sign-in round trip. Synthetic data only: every name and subject is invented.
import { newSecretToken } from "@/contracts/server/ids/newId";
import { processSingleton } from "@/contracts/server/config/processSingleton";
import { readRuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import {
  createContainer,
  getContainer,
  resetContainer,
  type StandInContainer,
} from "@/contracts/standins/container";
import type { InternalHandler } from "@/units/rules-access/routes/boundary";
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";
import type { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { FakeProvider } from "../../../fixtures/synthetic/rules-access/fakeProvider";
import { apiEnv, type ApiEnv } from "../../contracts/api/helpers";

export const SITE = "http://localhost:3100";
export const FOREIGN = "https://attacker.example";

/** The synthetic staff accounts the container seeds (SKELETON_STAFF_ACCOUNTS). */
export const STAFF = {
  ops: "synthetic-route-ops",
  ops2: "synthetic-route-ops-2",
  admin: "synthetic-route-admin",
  support: "synthetic-route-support",
  retired: "synthetic-route-retired",
} as const;

export interface RouteEnv {
  readonly env: ApiEnv;
  readonly provider: FakeProvider;
  readonly container: StandInContainer;
  readonly store: InMemoryAccessStore;
  cleanup(): Promise<void>;
}

/** Builds the process container with staff sign-in pointed at the in-process fake provider. */
export async function routeEnv(extraEnv: Record<string, string> = {}): Promise<RouteEnv> {
  const env = await apiEnv();
  const provider = new FakeProvider();
  const config = readRuntimeConfig(process.env);
  if (!config.ok) throw new Error(config.error.reason);
  const staffEnv = {
    STAFF_OIDC_ISSUER: provider.issuer,
    STAFF_OIDC_CLIENT_ID: provider.clientId,
    STAFF_COOKIE_KEY: newSecretToken(),
    STAFF_OIDC_REDIRECT_URI: `${SITE}/internal/api/auth/callback`,
    SKELETON_STAFF_ACCOUNTS: JSON.stringify([
      { displayName: "Synthetic Route Ops", subject: STAFF.ops, roles: ["ops"] },
      { displayName: "Synthetic Route Ops Two", subject: STAFF.ops2, roles: ["ops"] },
      { displayName: "Synthetic Route Admin", subject: STAFF.admin, roles: ["domain-admin"] },
      { displayName: "Synthetic Route Support", subject: STAFF.support, roles: ["support"] },
      {
        displayName: "Synthetic Route Retired",
        subject: STAFF.retired,
        roles: ["ops"],
        active: false,
      },
    ]),
    ...extraEnv,
  };
  resetContainer();
  processSingleton("stand-in-container", () =>
    createContainer(config.value, { staffEnv, staffFetch: provider.fetch }),
  );
  const container = getContainer();
  return {
    env,
    provider,
    container,
    store: container.rulesAccess.access.store as InMemoryAccessStore,
    cleanup: () => env.cleanup(),
  };
}

/** A route handler by C2 path and method. */
export function route(path: string, method: string): InternalHandler {
  const handler = INTERNAL_ROUTES[path]?.[method];
  if (!handler) throw new Error(`no route ${method} ${path}`);
  return handler;
}

export interface SendOptions {
  /** `null` sends no Origin; by default state-changing calls send our own. */
  readonly origin?: string | null;
  readonly json?: unknown;
  readonly query?: string;
  readonly headers?: Record<string, string>;
  /** Extra raw cookies, sent after the jar's. */
  readonly cookie?: string;
  /** Values of the path's `{name}` segments, passed as Next.js passes them (a promise). */
  readonly params?: Record<string, string>;
  /** A raw body sent as JSON text, for size tests. */
  readonly raw?: string;
}

/** A browser: keeps the cookies the routes set, as a browser would for our own site. */
export class Browser {
  readonly jar = new Map<string, string>();

  cookieHeader(extra?: string): string | undefined {
    const parts = [...this.jar].map(([k, v]) => `${k}=${v}`);
    if (extra) parts.push(extra);
    return parts.length > 0 ? parts.join("; ") : undefined;
  }

  keep(response: Response): Response {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
      const cleared = attributes.some((a) => a.trim() === "Max-Age=0");
      if (cleared || value === "") this.jar.delete(name.trim());
      else this.jar.set(name.trim(), value);
    }
    return response;
  }

  async send(path: string, method: string, options: SendOptions = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    const changes = method !== "GET" && method !== "HEAD";
    const origin = options.origin === undefined ? (changes ? SITE : null) : options.origin;
    if (origin !== null) headers.set("Origin", origin);
    const cookie = this.cookieHeader(options.cookie);
    if (cookie) headers.set("Cookie", cookie);
    let body: string | undefined;
    if (options.json !== undefined || options.raw !== undefined) {
      body = options.raw ?? JSON.stringify(options.json);
      headers.set("Content-Type", "application/json");
    }
    const params = options.params ?? {};
    const concrete = path.replace(/\{(\w+)\}/g, (_m, name: string) =>
      encodeURIComponent(params[name] ?? ""),
    );
    const request = new Request(`${SITE}/internal/api${concrete}${options.query ?? ""}`, {
      method,
      headers,
      body,
    });
    return this.keep(await route(path, method)(request, { params: Promise.resolve(params) }));
  }

  /** Follows the whole sign-in: start, the fake provider's answer, then the callback. */
  async signIn(
    provider: FakeProvider,
    subject: string,
    options: { returnTo?: string; via?: "/auth/sign-in" | "/auth/step-up" } = {},
  ): Promise<Response> {
    provider.next = { ...provider.next, subject };
    const query = options.returnTo ? `?returnTo=${encodeURIComponent(options.returnTo)}` : "";
    const started = await this.send(options.via ?? "/auth/sign-in", "GET", { query });
    if (started.status !== 302) return started;
    const callback = provider.authorize(started.headers.get("location") ?? "");
    return this.send("/auth/callback", "GET", { query: callback.search });
  }
}

/** The JSON body of a response. */
export async function body(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

/** Makes the browser's current session's second factor older than the step-up window. */
export async function makeStale(env: RouteEnv, browser: Browser): Promise<void> {
  const active = await env.container.rulesAccess.access.session(browser.jar.get("hbc_staff"));
  if (!active.ok) throw new Error("no session");
  await env.store.setSecondFactor(
    active.value.session.staffSessionId,
    new Date(Date.now() - 11 * 60_000).toISOString(),
  );
}
