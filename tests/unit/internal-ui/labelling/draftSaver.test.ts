/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 35 (W9 step 5; BR4.2; NFR1.5; security-design section 9;
// performance-design section 4): every draft state. The minute save never doubles, revision 0
// first, DRAFT_STALE stops (two tabs), DRAFT_TOO_LARGE and the 2 MiB browser check, the 60 KiB
// leaving save, discard, and the stop on LABELS_COMPLETE and NOT_FOUND. Made-up drafts only.
import { TextEncoder } from "node:util";
import { renderHook, act } from "@testing-library/react";
import type { CallResult } from "@/units/internal-ui/api/ApiClient";
import {
  byteLength,
  DraftSaver,
  LEAVING_SAVE_MAX_BYTES,
  type DraftStatus,
} from "@/units/internal-ui/labelling/draftSaver";
import { useLabelDraft } from "@/units/internal-ui/labelling/useLabelDraft";
import { fakeClient, ready, refused } from "../fakeClient";

Object.assign(globalThis, { TextEncoder });

const BILL = "tbl_OOOOOOOOOOOOOOOOOOOOOO";
const draft = { schemaVersion: 1, pageLines: [] };
const saved = (revision: number) => ready({ revision, savedAt: "2026-12-23T05:00:00Z" });

function saver(
  handler: (body: unknown, n: number) => CallResult | Promise<CallResult>,
  revision = 0,
) {
  const statuses: DraftStatus[] = [];
  const fake = fakeClient({
    "PUT /test-bills/{testBillId}/label-draft": (o, n) => handler(o.body, n),
    "DELETE /test-bills/{testBillId}/label-draft": () => ready(undefined, 204),
  });
  const s = new DraftSaver(fake.client, BILL, { revision }, (st) => statuses.push(st));
  return { s, fake, statuses };
}

describe("DraftSaver", () => {
  it("saves nothing until the form changes, then sends revision 0 first and the answer's after", async () => {
    const { s, fake, statuses } = saver((_b, n) => saved(n));
    await s.tick(() => draft);
    expect(fake.calls).toHaveLength(0);
    s.changed();
    expect(s.dirty).toBe(true);
    await s.tick(() => draft);
    s.changed();
    await s.tick(() => draft);
    const bodies = fake.callsOf("PUT /test-bills/{testBillId}/label-draft").map((o) => o.body);
    expect(bodies).toEqual([
      { revision: 0, draft },
      { revision: 1, draft },
    ]);
    expect(statuses.at(-1)).toEqual({ kind: "saved", at: "2026-12-23T05:00:00Z" });
    expect(s.dirty).toBe(false);
  });

  it("never doubles a save still in flight when the next minute comes", async () => {
    let release: () => void = () => undefined;
    const { s, fake } = saver(
      () =>
        new Promise((resolve) => {
          release = () => resolve(saved(1));
        }),
    );
    s.changed();
    const first = s.tick(() => draft);
    s.changed();
    await s.tick(() => draft);
    await s.save(() => draft);
    expect(fake.calls).toHaveLength(1);
    release();
    await first;
    // The change made during the save is still unsaved, so the next minute sends it.
    expect(s.status).toEqual({ kind: "unsaved" });
  });

  it("stops for good on DRAFT_STALE (another tab saved first)", async () => {
    const { s, fake, statuses } = saver(() => refused({ status: 409, code: "DRAFT_STALE" }));
    s.changed();
    await s.tick(() => draft);
    expect(statuses.at(-1)).toEqual({ kind: "stale" });
    s.changed();
    await s.tick(() => draft);
    expect(fake.calls).toHaveLength(1);
    expect(s.isStopped).toBe(true);
    expect(s.leave(() => draft)).toBe(false);
  });

  it("shows Too big to save on DRAFT_TOO_LARGE, and checks 2 MiB before sending", async () => {
    const { s, fake, statuses } = saver(() => refused({ status: 413, code: "DRAFT_TOO_LARGE" }));
    s.changed();
    await s.tick(() => draft);
    expect(statuses.at(-1)).toEqual({ kind: "too-large" });
    await s.tick(() => draft);
    expect(fake.calls).toHaveLength(1);
    const big = saver(() => saved(1));
    big.s.changed();
    await big.s.tick(() => ({ labelledBill: { text: "x".repeat(2_097_153) } }));
    expect(big.statuses.at(-1)).toEqual({ kind: "too-large" });
    expect(big.fake.calls).toHaveLength(0);
  });

  it("shows Draft not saved on a failure, keeps the changes, and tries again", async () => {
    const { s, statuses } = saver((_b, n) =>
      n === 1 ? refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }) : saved(1),
    );
    s.changed();
    await s.tick(() => draft);
    expect(statuses.at(-1)).toMatchObject({ kind: "failed", error: { code: "STORE_UNAVAILABLE" } });
    expect(s.dirty).toBe(true);
    await s.save(() => draft);
    expect(statuses.at(-1)).toMatchObject({ kind: "saved" });
  });

  it.each(["LABELS_COMPLETE", "NOT_FOUND"] as const)("stops for good on %s", async (code) => {
    const { s, fake, statuses } = saver(() => refused({ status: 409, code }));
    s.changed();
    await s.tick(() => draft);
    expect(statuses.at(-1)).toEqual({ kind: "stopped", code });
    s.changed();
    await s.tick(() => draft);
    expect(fake.calls).toHaveLength(1);
  });

  it("ends on a session end", async () => {
    const { s, statuses } = saver(() =>
      refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    );
    s.changed();
    await s.tick(() => draft);
    expect(statuses.at(-1)).toEqual({ kind: "ended" });
  });

  it("sends the leaving save with keepalive only under 60 KiB", () => {
    const { s, fake } = saver(() => saved(1), 4);
    expect(s.leave(() => draft)).toBe(false);
    s.changed();
    expect(s.leave(() => draft)).toBe(true);
    const sent = fake.callsOf("PUT /test-bills/{testBillId}/label-draft")[0]!;
    expect(sent.keepalive).toBe(true);
    expect(sent.body).toEqual({ revision: 4, draft });
    const filler = "x".repeat(LEAVING_SAVE_MAX_BYTES);
    expect(s.leave(() => ({ labelledBill: { filler } }))).toBe(false);
    expect(fake.calls).toHaveLength(1);
    expect(byteLength("₹")).toBe(3);
  });

  it("discards the draft and creates a new one on the next save", async () => {
    const { s, fake, statuses } = saver(() => saved(1), 7);
    s.changed();
    expect(await s.discard()).toBeUndefined();
    expect(statuses.at(-1)).toEqual({ kind: "none" });
    expect(s.dirty).toBe(false);
    s.changed();
    await s.tick(() => draft);
    expect(fake.callsOf("PUT /test-bills/{testBillId}/label-draft")[0]!.body).toMatchObject({
      revision: 0,
    });
  });

  it("answers a failed discard", async () => {
    const fake = fakeClient({
      "DELETE /test-bills/{testBillId}/label-draft": () =>
        refused({ status: 404, code: "NOT_FOUND" }),
    });
    const s = new DraftSaver(fake.client, BILL, { revision: 2 }, () => undefined);
    expect(await s.discard()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("starts from the draft's saved time, and after a submit the next save creates", async () => {
    const fake = fakeClient({ "PUT /test-bills/{testBillId}/label-draft": () => saved(1) });
    const s = new DraftSaver(
      fake.client,
      BILL,
      { revision: 3, savedAt: "2026-12-22T00:00:00Z" },
      () => undefined,
    );
    expect(s.status).toEqual({ kind: "saved", at: "2026-12-22T00:00:00Z" });
    s.changed();
    s.submitted();
    expect(s.dirty).toBe(false);
    expect(s.status).toEqual({ kind: "none" });
    s.changed();
    await s.tick(() => draft);
    expect(fake.callsOf("PUT /test-bills/{testBillId}/label-draft")[0]!.body).toMatchObject({
      revision: 0,
    });
  });
});

describe("useLabelDraft", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function events() {
    const listeners = new Map<string, (e: Event) => void>();
    return {
      listeners,
      target: {
        addEventListener: (name: string, fn: EventListenerOrEventListenerObject) =>
          listeners.set(name, fn as (e: Event) => void),
        removeEventListener: (name: string) => listeners.delete(name),
      } as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
    };
  }

  it("saves once a minute while changed, on a fake clock (S8)", async () => {
    const fake = fakeClient({ "PUT /test-bills/{testBillId}/label-draft": (_o, n) => saved(n) });
    const { target } = events();
    const { result } = renderHook(() =>
      useLabelDraft({
        client: fake.client,
        testBillId: BILL,
        start: { revision: 0 },
        build: () => draft,
        target,
      }),
    );
    for (let minute = 0; minute < 40; minute += 1) {
      act(() => result.current.changed());
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
    }
    expect(fake.calls).toHaveLength(40);
    expect(fake.callsOf("PUT /test-bills/{testBillId}/label-draft").at(-1)!.body).toMatchObject({
      revision: 39,
    });
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    expect(fake.calls).toHaveLength(40);
    expect(result.current.status.kind).toBe("saved");
  });

  it("asks before leaving only with unsaved changes, and sends the leaving save on pagehide", () => {
    const fake = fakeClient({ "PUT /test-bills/{testBillId}/label-draft": () => saved(1) });
    const { target, listeners } = events();
    const { result, unmount } = renderHook(() =>
      useLabelDraft({
        client: fake.client,
        testBillId: BILL,
        start: { revision: 2 },
        build: () => draft,
        target,
      }),
    );
    const ask = () => {
      const e = { preventDefault: jest.fn(), returnValue: "x" };
      listeners.get("beforeunload")!(e as unknown as Event);
      return e;
    };
    expect(ask().preventDefault).not.toHaveBeenCalled();
    act(() => result.current.changed());
    expect(ask().preventDefault).toHaveBeenCalled();
    listeners.get("pagehide")!(new Event("pagehide"));
    expect(fake.callsOf("PUT /test-bills/{testBillId}/label-draft")[0]).toMatchObject({
      keepalive: true,
    });
    unmount();
    expect(listeners.size).toBe(0);
  });

  it("saves now on Try again, and discards", async () => {
    const fake = fakeClient({
      "PUT /test-bills/{testBillId}/label-draft": () => saved(1),
      "DELETE /test-bills/{testBillId}/label-draft": () => ready(undefined, 204),
    });
    const { target } = events();
    const { result } = renderHook(() =>
      useLabelDraft({
        client: fake.client,
        testBillId: BILL,
        start: { revision: 0 },
        build: () => draft,
        target,
      }),
    );
    act(() => result.current.changed());
    await act(async () => result.current.saveNow());
    expect(fake.callsOf("PUT /test-bills/{testBillId}/label-draft")).toHaveLength(1);
    await act(async () => {
      await result.current.discard();
    });
    expect(result.current.status).toEqual({ kind: "none" });
  });
});
