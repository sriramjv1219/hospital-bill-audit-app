// Step 8: the reader probe (NFR3.2; NFR Requirements R-12; NFR Design R-11).
import { fail, ok } from "@/contracts/server/errors/result";
import type { PageReading } from "@/contracts/types/shapes";
import {
  combineWorkers,
  loadProbePages,
  PAID_PROBE_EVERY_MINUTES,
  PROBE_LIMIT_MS,
  ReaderProbe,
  type ProbeDeps,
} from "@/units/bill-analysis/probe/readerProbe";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { REPO_ROOT } from "../helpers";
import { testParts } from "../deps";

const loaded = loadProbePages(REPO_ROOT);
if (!loaded.ok) throw new Error("probe pages missing");
const PAGES = loaded.value;

function fakeGateway(
  options: { idle?: boolean; answer?: (bytes: Uint8Array) => Promise<unknown> } = {},
) {
  const calls: Uint8Array[] = [];
  const gateway: ProbeDeps["gateway"] = {
    hasIdleReader: () => options.idle ?? true,
    readOnIdle: async (input) => {
      calls.push(input.pageImage);
      if (options.answer) return (await options.answer(input.pageImage)) as never;
      const page = PAGES.find((p) => p.bytes === input.pageImage)!;
      return ok(page.recording);
    },
  };
  return { gateway, calls };
}

let logs: CapturedLogs;
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());
const events = () => logs.lines().map((l) => l.event);

describe("reader probe", () => {
  it("counts a minute with a real page read as up, without probing", async () => {
    const { gateway, calls } = fakeGateway();
    const probe = new ReaderProbe({ gateway, pages: PAGES });
    probe.noteRealSuccess();
    expect(await probe.tick()).toBe("up");
    expect(calls).toHaveLength(0);
    expect(events()).toEqual(["reader.probe.ok"]);
  });

  it("reads a probe page on an idle reader, alternating the PDF and photo pages", async () => {
    const { gateway, calls } = fakeGateway();
    const probe = new ReaderProbe({ gateway, pages: PAGES });
    expect([await probe.tick(), await probe.tick(), await probe.tick()]).toEqual([
      "up",
      "up",
      "up",
    ]);
    expect(calls.map((b) => PAGES.findIndex((p) => p.bytes === b))).toEqual([0, 1, 0]);
  });

  it("fails when the answer does not match the recording exactly, or the reader fails", async () => {
    const wrong = fakeGateway({
      answer: async () => ok({ ...PAGES[0].recording, legibility: 0.5 } as PageReading),
    });
    expect(await new ReaderProbe({ gateway: wrong.gateway, pages: PAGES }).tick()).toBe("down");
    const failing = fakeGateway({ answer: async () => fail("SERVICE_UNAVAILABLE", "down") });
    expect(await new ReaderProbe({ gateway: failing.gateway, pages: PAGES }).tick()).toBe("down");
    expect(events()).toEqual(["reader.probe.failed", "reader.probe.failed"]);
  });

  it("fails an answer that arrives after its limit (22 s for the PDF page)", async () => {
    let now = 0;
    const late = fakeGateway({
      answer: async (bytes) => {
        now += PROBE_LIMIT_MS.pdf + 1;
        return ok(PAGES.find((p) => p.bytes === bytes)!.recording);
      },
    });
    expect(
      await new ReaderProbe({ gateway: late.gateway, pages: PAGES, now: () => now }).tick(),
    ).toBe("down");
  });

  it("leaves a minute out when no reader is idle and no real page was read", async () => {
    const { gateway, calls } = fakeGateway({ idle: false });
    expect(await new ReaderProbe({ gateway, pages: PAGES }).tick()).toBe("left-out");
    expect(calls).toHaveLength(0);
    expect(events()).toEqual(["reader.probe.left-out"]);
  });

  it("probes a paid reader at most every 15 minutes", async () => {
    const { gateway, calls } = fakeGateway();
    const probe = new ReaderProbe({ gateway, pages: PAGES, paid: true });
    const statuses = [];
    for (let i = 0; i < PAID_PROBE_EVERY_MINUTES + 1; i += 1) statuses.push(await probe.tick());
    expect(calls).toHaveLength(2);
    expect(statuses.filter((s) => s === "skipped")).toHaveLength(PAID_PROBE_EVERY_MINUTES - 1);
  });

  it("counts a minute up when either of two workers is up", () => {
    expect(combineWorkers(["down", "up"])).toBe("up");
    expect(combineWorkers(["left-out", "left-out"])).toBe("left-out");
    expect(combineWorkers(["left-out", "down"])).toBe("down");
    expect(combineWorkers(["skipped", "skipped"])).toBe("skipped");
  });

  it("probes through the real gateway with the probe page recordings (code-test tier)", async () => {
    const parts = await testParts();
    const probe = new ReaderProbe({ gateway: parts.gateway, pages: PAGES });
    expect([await probe.tick(), await probe.tick()]).toEqual(["up", "up"]);
  });

  it("runs once a minute on a timer that never keeps the process alive", async () => {
    jest.useFakeTimers();
    try {
      const { gateway } = fakeGateway();
      const probe = new ReaderProbe({ gateway, pages: PAGES });
      const tick = jest.spyOn(probe, "tick").mockResolvedValue("up");
      probe.start();
      probe.start();
      jest.advanceTimersByTime(3 * 60_000);
      expect(tick).toHaveBeenCalledTimes(3);
      probe.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it("reports missing probe pages", () => {
    expect(loadProbePages("/nonexistent").ok).toBe(false);
  });
});
