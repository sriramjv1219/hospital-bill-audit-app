// The ReportStore conformance suite (findings-report plan Step 7; cicd-pipeline section 4). Any
// store implementation runs it through `runStoreConformance(factory)`. Synthetic data only.
import type { FindingId, ReportId, SessionId } from "@/contracts/types/ids";
import type {
  FirstLookSummary,
  RevisionChunk,
  RevisionHeader,
} from "@/units/findings-report/model/stored";
import { chunkPart } from "@/units/findings-report/store/chunking";
import { MAX_STORED_ITEM_BYTES } from "@/units/findings-report/store/keys";
import type { ReportStore } from "@/units/findings-report/store/reportStore";
import type { Scheduler } from "@/units/findings-report/store/scheduler";
import { crn, idOf, line, sid } from "@/tests/fixtures/synthetic/findings-report/builders";

/** Makes a fresh, empty store; the scheduler is optional. */
export type StoreFactory = (scheduler?: Scheduler) => ReportStore;

export const REPORT = idOf<ReportId>("rep_", "conformance");

export function headerFor(revision: number, extra: Partial<RevisionHeader> = {}): RevisionHeader {
  return {
    schemaVersion: 1,
    revision,
    reportId: REPORT,
    state: "building",
    checkRunId: crn(revision),
    purpose: "full",
    startedAt: "2026-03-12T09:00:00Z",
    deadlineAt: "2026-03-12T09:00:50Z",
    ruleLibraryVersion: "1.2026-12-02",
    referenceDataVersions: {},
    contentVersion: "text-2026.12.1",
    outcomesDigest: "0".repeat(64),
    chunks: [{ part: "bill-lines", index: 0, items: 1 }],
    lineCount: 1,
    findingCount: 0,
    withheldCount: 0,
    ...extra,
  };
}

export const linesChunk = (n = 1): RevisionChunk => ({
  schemaVersion: 1,
  part: "bill-lines",
  items: [line(n, 100 * n)],
});

export function firstLookFor(revision: number): FirstLookSummary {
  return {
    schemaVersion: 1,
    checkRunId: crn(revision),
    revision,
    count: 1,
    topics: ["Medical Consumables"],
    largestCategories: ["Medical Consumables"],
    builtAt: "2026-03-12T09:00:00Z",
  };
}

/** Opens the next revision, writes one chunk and its header; answers the revision number. */
export async function openAndWrite(store: ReportStore, session: SessionId): Promise<number> {
  for (;;) {
    const pointer = await store.readPointer(session);
    if (!pointer.ok) throw new Error(pointer.error.code);
    const opened = await store.openRevision(session, pointer.value?.latestStarted ?? 0, REPORT);
    if (opened.ok) {
      const n = opened.value.revision;
      await store.writeChunk(session, n, "bill-lines", 0, linesChunk(n));
      await store.writeHeader(session, headerFor(n));
      return n;
    }
    if (opened.error.code !== "VALIDATION_FAILED") throw new Error(opened.error.code);
  }
}

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);

export function runStoreConformance(name: string, factory: StoreFactory): void {
  const A = sid("conformance-a");
  const B = sid("conformance-b");

  describe(`${name}: opening revisions (R-01)`, () => {
    it("creates the pointer on the first open only, and two opens get different numbers", async () => {
      const store = factory();
      expect(await store.readPointer(A)).toEqual({ ok: true, value: undefined });
      const first = await store.openRevision(A, 0, REPORT);
      expect(first).toMatchObject({ ok: true, value: { revision: 1, reportId: REPORT } });
      // A second open from the same stale read is refused: the compare-and-set moved.
      expect(code(await store.openRevision(A, 0, idOf("rep_", "other")))).toBe("VALIDATION_FAILED");
      const second = await store.openRevision(A, 1, idOf("rep_", "other"));
      // The pointer keeps its report ID: one report per session.
      expect(second).toMatchObject({ ok: true, value: { revision: 2, reportId: REPORT } });
    });

    it("concurrent opens never share a number", async () => {
      const store = factory();
      const numbers = await Promise.all([1, 2, 3, 4].map(() => openAndWrite(store, A)));
      expect(new Set(numbers).size).toBe(4);
      expect(numbers.sort()).toEqual([1, 2, 3, 4]);
    });
  });

  describe(`${name}: conditional writes and publish`, () => {
    it("an overtaken build cannot write a chunk or a header", async () => {
      const store = factory();
      await store.openRevision(A, 0, REPORT);
      await store.openRevision(A, 1, REPORT);
      expect(code(await store.writeChunk(A, 1, "bill-lines", 0, linesChunk()))).toBe(
        "VALIDATION_FAILED",
      );
      expect(code(await store.writeHeader(A, headerFor(1)))).toBe("VALIDATION_FAILED");
      expect(code(await store.writeHeader(A, headerFor(2)))).toBe("OK");
    });

    it("publish with the first look is refused when overtaken, or when current is not older", async () => {
      const store = factory();
      const one = await openAndWrite(store, A);
      const two = await openAndWrite(store, A);
      expect(code(await store.publish(A, one, firstLookFor(one)))).toBe("VALIDATION_FAILED");
      expect(await store.readFirstLook(A)).toEqual({ ok: true, value: undefined });
      expect(code(await store.publish(A, two, firstLookFor(two)))).toBe("OK");
      expect(await store.readFirstLook(A)).toMatchObject({ ok: true, value: { revision: two } });
      // Publishing the same revision again: current is not older.
      expect(code(await store.publish(A, two))).toBe("VALIDATION_FAILED");
      expect(await store.readHeader(A, two)).toMatchObject({
        ok: true,
        value: { state: "complete" },
      });
    });

    it("refuses every write once the marker exists, and publish with SESSION_INVALID", async () => {
      const store = factory();
      const n = await openAndWrite(store, A);
      await store.closeSession(A);
      expect(code(await store.publish(A, n))).toBe("SESSION_INVALID");
      expect(code(await store.openRevision(A, n, REPORT))).toBe("SESSION_INVALID");
      expect(code(await store.writeChunk(A, n, "bill-lines", 0, linesChunk()))).toBe(
        "SESSION_INVALID",
      );
      expect(code(await store.writeHeader(A, headerFor(n)))).toBe("SESSION_INVALID");
      expect(code(await store.replaceMarks(A, { schemaVersion: 1, marks: {} }))).toBe(
        "SESSION_INVALID",
      );
      // The other session is untouched by A's marker.
      expect(code(await store.openRevision(B, 0, REPORT))).toBe("OK");
    });

    it("refuses a chunk whose part does not match its key", async () => {
      const store = factory();
      await store.openRevision(A, 0, REPORT);
      expect(code(await store.writeChunk(A, 1, "findings", 0, linesChunk()))).toBe(
        "VALIDATION_FAILED",
      );
    });
  });

  describe(`${name}: cross-session isolation (NFR7.1)`, () => {
    it("a read, write or delete under one session never reaches another's documents", async () => {
      const store = factory();
      const n = await openAndWrite(store, A);
      await store.publish(A, n, firstLookFor(n));
      await store.replaceMarks(A, {
        schemaVersion: 1,
        marks: {
          [idOf<FindingId>("fnd_", 1)]: { mark: "will-ask", markedAt: "2026-03-12T09:00:00Z" },
        },
      });
      expect(await store.readPointer(B)).toEqual({ ok: true, value: undefined });
      expect(code(await store.readHeader(B, n))).toBe("NOT_FOUND");
      expect(code(await store.readChunks(B, headerFor(n)))).toBe("NOT_FOUND");
      expect(await store.readFirstLook(B)).toEqual({ ok: true, value: undefined });
      expect(await store.readMarks(B)).toEqual({ ok: true, value: undefined });
      // B's writes and deletes leave A whole.
      expect(code(await store.writeHeader(B, headerFor(n)))).toBe("VALIDATION_FAILED");
      await store.deleteRevision(B, n);
      await store.deleteSession(B);
      await store.closeSession(B);
      expect(await store.listSession(A)).toMatchObject({ ok: true });
      const keys = await store.listSession(A);
      expect(keys.ok && keys.value.length).toBe(5);
      expect(await store.readHeader(A, n)).toMatchObject({ ok: true });
    });
  });

  describe(`${name}: sizes (R-12)`, () => {
    it("writes an item of exactly 256 KB as stored and reads it back unchanged", async () => {
      const store = factory();
      await store.openRevision(A, 0, REPORT);
      // Lines of 2,000-character descriptions, then one line padded so the stored chunk is
      // exactly the limit, measured on the stored form (key, session and value).
      const size = (items: unknown[]) =>
        new TextEncoder().encode(
          JSON.stringify({
            sessionId: A,
            key: "rev:1:chunk:bill-lines:0",
            value: { schemaVersion: 1, part: "bill-lines", items },
          }),
        ).length;
      const lines: ReturnType<typeof line>[] = [];
      for (let n = 1; ; n += 1) {
        const room =
          MAX_STORED_ITEM_BYTES - size([...lines, line(n, 100, { descriptionAsRead: "" })]);
        if (room < 0) throw new Error("cannot pad exactly");
        if (room <= 2000) {
          lines.push(line(n, 100, { descriptionAsRead: "d".repeat(room) }));
          break;
        }
        lines.push(line(n, 100, { descriptionAsRead: "d".repeat(Math.min(2000, room - 400)) }));
      }
      expect(size(lines)).toBe(MAX_STORED_ITEM_BYTES);
      const planned = chunkPart(A, 1, "bill-lines", lines);
      expect(planned.ok).toBe(true);
      if (!planned.ok) return;
      expect(planned.value).toHaveLength(1);
      const { chunk } = planned.value[0];
      expect(code(await store.writeChunk(A, 1, "bill-lines", 0, chunk))).toBe("OK");
      const read = await store.readChunks(
        A,
        headerFor(1, { chunks: [{ part: "bill-lines", index: 0, items: lines.length }] }),
      );
      expect(read).toEqual({ ok: true, value: [chunk] });
      // One byte over: the chunker splits it, and the store refuses the unsplit chunk.
      const over = [
        ...lines.slice(0, -1),
        {
          ...lines[lines.length - 1],
          descriptionAsRead: lines[lines.length - 1].descriptionAsRead + "d",
        },
      ];
      const split = chunkPart(A, 1, "bill-lines", over);
      expect(split.ok && split.value.length).toBe(2);
      const unsplit = { ...chunk, items: over } as RevisionChunk;
      expect(code(await store.writeChunk(A, 1, "bill-lines", 0, unsplit))).toBe(
        "VALIDATION_FAILED",
      );
    });

    it("the chunker refuses one item that cannot fit alone", () => {
      const result = chunkPart(A, 1, "bill-lines", [line(1, 1)], 100);
      expect(code(result)).toBe("VALIDATION_FAILED");
    });
  });

  describe(`${name}: listing, deleting and sweeping`, () => {
    it("lists and deletes every document of a session, repeatedly", async () => {
      const store = factory();
      for (let round = 0; round < 3; round += 1) {
        const n = await openAndWrite(store, A);
        await store.publish(A, n, firstLookFor(n));
        await store.replaceMarks(A, { schemaVersion: 1, marks: {} });
        const keys = await store.listSession(A);
        expect(keys.ok && keys.value.length).toBeGreaterThan(0);
        await store.deleteSession(A);
        await store.deleteSession(A);
        expect(await store.listSession(A)).toEqual({ ok: true, value: [] });
        expect(await store.confirmEmpty(A)).toEqual({ ok: true, value: true });
      }
    });

    it("sweepAtOpen leaves the current revision and every number at or above n", async () => {
      const store = factory();
      const one = await openAndWrite(store, A);
      const two = await openAndWrite(store, A);
      await store.publish(A, two);
      const three = await openAndWrite(store, A);
      const four = await openAndWrite(store, A);
      // Revisions 1 and 3 are left behind by stopped builds; 2 is current.
      await store.sweepAtOpen(A, four);
      expect(code(await store.readHeader(A, one))).toBe("NOT_FOUND");
      expect(code(await store.readHeader(A, three))).toBe("NOT_FOUND");
      expect(code(await store.readHeader(A, two))).toBe("OK");
      expect(code(await store.readHeader(A, four))).toBe("OK");
    });

    it("deleteRevision never removes the current one; deleteRevisionsBelow clears older ones", async () => {
      const store = factory();
      const one = await openAndWrite(store, A);
      await store.publish(A, one);
      const two = await openAndWrite(store, A);
      await store.deleteRevision(A, one);
      expect(code(await store.readHeader(A, one))).toBe("OK");
      await store.publish(A, two);
      await store.deleteRevisionsBelow(A, two);
      expect(code(await store.readHeader(A, one))).toBe("NOT_FOUND");
      expect(code(await store.readHeader(A, two))).toBe("OK");
    });
  });

  describe(`${name}: a two-build race over 200 seeded schedules`, () => {
    it("only the later build can publish once it has opened, in every interleaving", async () => {
      const { interleavingScheduler } = await import("@/units/findings-report/store/scheduler");
      let overlapped = 0;
      for (let seed = 1; seed <= 200; seed += 1) {
        const store = factory(interleavingScheduler(seed));
        const opened: number[] = [];
        const build = async () => {
          const n = await openAndWrite(store, A);
          opened.push(n);
          const published = await store.publish(A, n, firstLookFor(n));
          // The earlier build publishes only if the later had not yet opened.
          return { n, published: published.ok, laterOpenedFirst: opened.length === 2 };
        };
        const results = await Promise.all([build(), build()]);
        const later = Math.max(...results.map((r) => r.n));
        const earlier = results.find((r) => r.n < later);
        expect(results.find((r) => r.n === later)?.published).toBe(true);
        if (earlier && earlier.laterOpenedFirst) {
          expect(earlier.published).toBe(false);
          overlapped += 1;
        }
        const pointer = await store.readPointer(A);
        expect(pointer.ok && pointer.value).toMatchObject({ latestStarted: later, current: later });
        const look = await store.readFirstLook(A);
        expect(look.ok && look.value?.revision).toBe(later);
      }
      // The seeds really interleave: most schedules overlap the two builds.
      expect(overlapped).toBeGreaterThan(50);
    });
  });
}
