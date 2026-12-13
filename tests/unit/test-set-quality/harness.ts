// The unit-test harness of test-set-quality: the unit over its in-memory store and file area, a
// scriptable fake renderer, a scriptable fake rules-access and the real bill-analysis LabelledBill
// check (code-generation Steps 2 and 20). Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import type { AuthorizeInput } from "@/contracts/types/interfaces/units";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { parseLabelledBill } from "@/units/bill-analysis";
import {
  createTestSetQuality,
  InMemoryObjectStore,
  InMemoryTestSetStore,
  type TestSetQualityDeps,
  type TestSetQualityUnit,
} from "@/units/test-set-quality";
import type { Renderer, RenderOutcome } from "@/units/test-set-quality/render/pool";

/** One `authorize` call as the fake saw it. */
export type AuthorizeCall = AuthorizeInput & {
  readonly stepUp?: { readonly staffSessionId?: StaffSessionId };
};

/** A fake rules-access: roles per staff ID, the entries written, and a switch to fail the log. */
export class FakeAccess {
  readonly calls: AuthorizeCall[] = [];
  readonly entries: { staffId: StaffId; action: string; targetType: string; targetId?: string }[] =
    [];
  readonly roles = new Map<string, readonly string[]>();
  readonly steppedUp = new Set<string>();
  logFails = false;

  grant(staffId: StaffId, ...roles: string[]): this {
    this.roles.set(staffId, roles);
    return this;
  }

  async authorize(input: AuthorizeCall): Promise<Result<void>> {
    this.calls.push(input);
    const held = this.roles.get(input.staffId) ?? [];
    if (!input.roles.some((r) => held.includes(r))) {
      this.entries.push({ ...pick(input), action: "role-denied" });
      return fail("ROLE_DENIED", "role missing");
    }
    if (input.stepUp) {
      const id = input.stepUp.staffSessionId;
      if (!id || !this.steppedUp.has(id)) return fail("STEP_UP_REQUIRED", "step-up needed");
    }
    if (this.logFails) return fail("STORE_UNAVAILABLE", "access log down");
    this.entries.push(pick(input));
    return okVoid();
  }
}

function pick(input: AuthorizeCall) {
  return {
    staffId: input.staffId,
    action: input.action,
    targetType: input.targetType,
    ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
  };
}

/** A scriptable renderer: answers from `next`, or a default one-page PDF with a small picture. */
export class FakeRenderer implements Renderer {
  readonly calls: { mode: "check" | "page"; page?: number; bytes: number }[] = [];
  next: (mode: "check" | "page") => Result<RenderOutcome> = () => ({
    ok: true,
    value: {
      outcome: "ok",
      pageCount: 1,
      flags: {
        encrypted: false,
        embeddedFiles: false,
        javascript: false,
        launchAction: false,
        xfa: false,
      },
      png: TINY_PNG,
    },
  });

  async check(file: Uint8Array): Promise<Result<RenderOutcome>> {
    this.calls.push({ mode: "check", bytes: file.byteLength });
    return this.next("check");
  }

  async page(file: Uint8Array, page: number): Promise<Result<RenderOutcome>> {
    this.calls.push({ mode: "page", page, bytes: file.byteLength });
    return this.next("page");
  }
}

/** A 1x1 PNG (synthetic; no content). */
export const TINY_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** A controllable clock. */
export class FakeClock {
  constructor(public value = Date.parse("2026-12-13T10:00:00.000Z")) {}
  now(): number {
    return this.value;
  }
  advance(ms: number): void {
    this.value += ms;
  }
}

/** The unit with every part reachable from the test. */
export interface Harness {
  readonly unit: TestSetQualityUnit;
  readonly store: InMemoryTestSetStore;
  readonly files: InMemoryObjectStore;
  readonly renderer: FakeRenderer;
  readonly access: FakeAccess;
  readonly clock: FakeClock;
}

/** Builds the unit over fresh in-memory parts; `overrides` replaces any dependency. */
export function makeHarness(overrides: Partial<TestSetQualityDeps> = {}): Harness {
  const store = new InMemoryTestSetStore({ retry: { delays: [0, 0, 0], sleep: async () => {} } });
  const files = new InMemoryObjectStore();
  const renderer = new FakeRenderer();
  const access = new FakeAccess();
  const clock = new FakeClock();
  const unit = createTestSetQuality({
    store,
    files,
    usage: files,
    renderer,
    access,
    validateLabelledBill: parseLabelledBill,
    declaredChecks: new Set(CHECK_DECLARATIONS.map((d) => d.checkId)),
    clock,
    ...overrides,
  });
  return { unit, store, files, renderer, access, clock };
}
