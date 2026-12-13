// A read that overlaps a publish (code review R-01; security-design section 10; NFR7.1, BR14.2).
// The pointer, header and chunk reads are separate store calls, so a newer build can publish and
// delete the revision a read is following between them. The read follows the pointer again; it
// never answers NOT_FOUND for a report that exists, and the consented extract is never emptied.
import { ok } from "@/contracts/server/errors/result";
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import { READ_ATTEMPTS, readCurrent } from "@/units/findings-report/content/readCurrent";
import { RevisionPublisher } from "@/units/findings-report/publish/revisionPublisher";
import { consentedExtract } from "@/units/findings-report/session/sessionData";
import { InMemoryReportStore } from "@/units/findings-report/store/inMemoryReportStore";
import type { ReportStore } from "@/units/findings-report/store/reportStore";
import { interleavingScheduler } from "@/units/findings-report/store/scheduler";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";
import {
  ALL_TIMELINES,
  s1Gloves,
  s2DrugDays,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { SESSION, publish } from "@/tests/unit/findings-report/read/harness";

beforeAll(() => {
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});
afterAll(() => clearLogValueValidators());

type Method = keyof ReportStore;

/** The store as the read side sees it: `hook` runs before each call reaches the store. */
function hooked(inner: ReportStore, hook: (method: Method) => Promise<void>): ReportStore {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await hook(prop as Method);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/** A store, a publisher writing to it directly, and the calls the read side made. */
function setUp(inner = new InMemoryReportStore()) {
  const publisher = new RevisionPublisher({
    store: inner,
    timelines: async () => ok(ALL_TIMELINES),
  });
  const calls: Method[] = [];
  return { inner, publisher, calls };
}

describe("a publish between the read's store calls (R-01)", () => {
  it("follows the new revision when the header it named was deleted", async () => {
    const { inner, publisher, calls } = setUp();
    expect(await publish(publisher, s1Gloves())).toBe(1);
    let fired = false;
    const store = hooked(inner, async (m) => {
      calls.push(m);
      if (m === "readHeader" && !fired) {
        fired = true;
        // Revision 2 publishes and revision 1 is deleted just after the pointer was read.
        expect(await publish(publisher, s2DrugDays())).toBe(2);
      }
    });
    const read = await readCurrent(store, SESSION);
    expect(read.ok && read.value.header.revision).toBe(2);
    expect(calls.filter((m) => m === "readPointer")).toHaveLength(2);
  });

  it("follows the new revision when the chunks it named were deleted", async () => {
    const { inner, publisher, calls } = setUp();
    await publish(publisher, s1Gloves());
    let fired = false;
    const store = hooked(inner, async (m) => {
      calls.push(m);
      if (m === "readChunks" && !fired) {
        fired = true;
        await publish(publisher, s2DrugDays());
      }
    });
    const read = await readCurrent(store, SESSION);
    expect(read.ok && read.value.header.revision).toBe(2);
    expect(read.ok && read.value.data.findings.length).toBeGreaterThan(0);
    expect(calls.filter((m) => m === "readPointer")).toHaveLength(2);
  });

  it("gives the consented extract of the new revision, never an empty list", async () => {
    const { inner, publisher } = setUp();
    await publish(publisher, s1Gloves());
    let fired = false;
    const store = hooked(inner, async (m) => {
      if (m === "readHeader" && !fired) {
        fired = true;
        await publish(publisher, s2DrugDays());
      }
    });
    const during = await consentedExtract(store, SESSION);
    const after = await consentedExtract(inner, SESSION);
    expect(during.ok && during.value.findings.length).toBeGreaterThan(0);
    expect(during).toEqual(after);
  });

  it("gives the retryable STORE_UNAVAILABLE, not NOT_FOUND or an empty extract, when every attempt is overtaken", async () => {
    const { inner, publisher, calls } = setUp();
    await publish(publisher, s1Gloves());
    let publishing = false;
    const store = hooked(inner, async (m) => {
      calls.push(m);
      if (m === "readHeader" && !publishing) {
        publishing = true;
        await publish(publisher, s2DrugDays());
        publishing = false;
      }
    });
    const read = await readCurrent(store, SESSION);
    expect(!read.ok && read.error.code).toBe("STORE_UNAVAILABLE");
    expect(calls.filter((m) => m === "readPointer")).toHaveLength(READ_ATTEMPTS);
    const extract = await consentedExtract(store, SESSION);
    expect(!extract.ok && extract.error.code).toBe("STORE_UNAVAILABLE");
  });

  it("still answers NOT_FOUND, and an empty extract, before any report", async () => {
    const { inner } = setUp();
    const read = await readCurrent(inner, SESSION);
    expect(!read.ok && read.error.code).toBe("NOT_FOUND");
    const extract = await consentedExtract(inner, SESSION);
    expect(extract.ok && extract.value.findings).toEqual([]);
  });
});

describe("reads and a publish in a seeded interleaving (R-01)", () => {
  it.each(Array.from({ length: 30 }, (_, i) => [i + 1]))(
    "seed %i: every read serves revision 1 or 2 and the extract is never empty",
    async (seed) => {
      const { inner, publisher } = setUp(new InMemoryReportStore(interleavingScheduler(seed)));
      await publish(publisher, s1Gloves());
      const [published, read, extract, again] = await Promise.all([
        publish(publisher, s2DrugDays()),
        readCurrent(inner, SESSION),
        consentedExtract(inner, SESSION),
        readCurrent(inner, SESSION),
      ]);
      expect(published).toBe(2);
      for (const r of [read, again]) {
        expect(r.ok).toBe(true);
        if (r.ok) expect([1, 2]).toContain(r.value.header.revision);
      }
      expect(extract.ok && extract.value.findings.length).toBeGreaterThan(0);
    },
  );
});
