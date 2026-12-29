// The screen test harness (family-ui code generation Steps 21 to 29): a fake `fetch` that answers
// each "METHOD /api/path" from a table and records every request, and a render inside
// `JourneyProvider` with the store seeded before the screen mounts. Each test file mocks
// `next/navigation` and `next/link` itself (jest.mock is hoisted per file). Synthetic values only.
import { render, type RenderResult } from "@testing-library/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { JourneyAction } from "@/units/family-ui/journey/store";
import {
  JourneyProvider,
  useJourney,
  type JourneyContextValue,
} from "@/units/family-ui/journey/JourneyProvider";

/** One answer: a status and a JSON body (or none). */
export interface Reply {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}

/** A recorded request. */
export interface Request {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly headers: Record<string, string>;
}

type Route = Reply | Reply[] | ((request: Request) => Reply);

/** A small `Headers` for jsdom, which has none: lower-case names, get, set, has and forEach. */
class SimpleHeaders {
  private readonly map = new Map<string, string>();
  constructor(init?: unknown) {
    if (init instanceof SimpleHeaders) init.forEach((v, k) => this.map.set(k, v));
    else if (init && typeof init === "object") {
      for (const [k, v] of Object.entries(init as Record<string, string>)) this.set(k, v);
    }
  }
  get(name: string): string | null {
    return this.map.get(name.toLowerCase()) ?? null;
  }
  set(name: string, value: string): void {
    this.map.set(name.toLowerCase(), String(value));
  }
  has(name: string): boolean {
    return this.map.has(name.toLowerCase());
  }
  forEach(each: (value: string, key: string) => void): void {
    for (const [k, v] of this.map) each(v, k);
  }
}

/** A fake of the family API on `fetch`. */
export class FakeApi {
  readonly requests: Request[] = [];
  private readonly routes = new Map<string, Route>();
  private spy?: jest.Mock;
  private previous: typeof fetch | undefined;

  /** Answers "METHOD /api/path"; a list answers in turn and its last answer repeats. */
  on(key: string, route: Route): this {
    this.routes.set(key, route);
    return this;
  }

  install(): this {
    if (typeof globalThis.Headers === "undefined") {
      (globalThis as { Headers?: unknown }).Headers = SimpleHeaders;
    }
    const impl = async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
      let body: unknown;
      if (typeof init?.body === "string") body = JSON.parse(init.body);
      else if (init?.body !== undefined && init?.body !== null) body = init.body;
      const request: Request = { method, path: url.pathname, body, headers };
      this.requests.push(request);
      const reply = this.reply(request);
      const text = reply.body === undefined || method === "HEAD" ? "" : JSON.stringify(reply.body);
      return {
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        headers: new Headers(reply.headers ?? {}),
        text: async () => text,
      } as unknown as Response;
    };
    this.previous = globalThis.fetch;
    this.spy = jest.fn(impl);
    globalThis.fetch = this.spy as unknown as typeof fetch;
    return this;
  }

  restore(): void {
    globalThis.fetch = this.previous as typeof fetch;
  }

  private reply(request: Request): Reply {
    const route = this.routes.get(`${request.method} ${request.path}`);
    if (route === undefined) return { status: 404, body: { code: "NOT_FOUND", message: "x" } };
    if (typeof route === "function") return route(request);
    if (Array.isArray(route)) return route.length > 1 ? route.shift()! : route[0]!;
    return route;
  }

  /** The requests with this method and path. */
  sent(method: string, path: string): Request[] {
    return this.requests.filter((r) => r.method === method && r.path === path);
  }
}

/** An error reply in the C1 form. */
export function failWith(status: number, code: string): Reply {
  return { status, body: { code, message: "synthetic" } };
}

function Seeded({
  actions,
  onJourney,
  children,
}: {
  readonly actions: readonly JourneyAction[];
  readonly onJourney?: (journey: JourneyContextValue) => void;
  readonly children: ReactNode;
}) {
  const journey = useJourney();
  const [ready, setReady] = useState(actions.length === 0);
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    for (const action of actions) journey.dispatch(action);
    // Shown on the next render, once every seeded action is in the store.
    setReady(true);
  }, [actions, journey]);
  useEffect(() => {
    onJourney?.(journey);
  });
  return ready ? <>{children}</> : null;
}

/** Renders a screen inside the provider, with the store seeded by `actions` first. */
export function renderScreen(
  screen: ReactNode,
  options: {
    readonly actions?: readonly JourneyAction[];
    readonly onJourney?: (journey: JourneyContextValue) => void;
    readonly replace?: (target: string) => void;
    /**
     * The provider's session guards (Steps 43 to 45: idle watch, restore guard, cover, load-time
     * rebuild). Off unless a test is about them, so each screen's request log holds its own reads.
     */
    readonly guards?: boolean;
    readonly reload?: () => void;
  } = {},
): RenderResult {
  return render(
    <JourneyProvider
      replace={options.replace ?? (() => undefined)}
      guards={options.guards ?? false}
      {...(options.reload ? { reload: options.reload } : {})}
    >
      <Seeded actions={options.actions ?? []} onJourney={options.onJourney}>
        {screen}
      </Seeded>
    </JourneyProvider>,
  );
}
