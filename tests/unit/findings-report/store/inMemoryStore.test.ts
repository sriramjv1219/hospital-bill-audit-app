// The in-memory ReportStore against the conformance suite (findings-report plan Step 7).
import { InMemoryReportStore } from "@/units/findings-report/store/inMemoryReportStore";
import { headerFor, linesChunk, REPORT, runStoreConformance } from "./conformance";
import { sid } from "@/tests/fixtures/synthetic/findings-report/builders";

jest.setTimeout(60_000);

runStoreConformance("in-memory store", (scheduler) => new InMemoryReportStore(scheduler));

describe("in-memory store specifics", () => {
  it("refuses a damaged or other-version stored document instead of serving it (R-19)", async () => {
    const store = new InMemoryReportStore();
    const s = sid("damaged");
    await store.openRevision(s, 0, REPORT);
    await store.writeChunk(s, 1, "bill-lines", 0, linesChunk());
    await store.writeHeader(s, headerFor(1));
    // Reach into the stored form to simulate a document of another schema version.
    const docs = (store as unknown as { docs: { put(a: string, b: string, c: string): void } })
      .docs;
    docs.put(
      s,
      "rev:1:header",
      JSON.stringify({
        sessionId: s,
        key: "rev:1:header",
        value: { ...headerFor(1), schemaVersion: 2 },
      }),
    );
    expect(await store.readHeader(s, 1)).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
  });

  it("refuses a header or a chunk that does not parse", async () => {
    const store = new InMemoryReportStore();
    const s = sid("bad-shapes");
    await store.openRevision(s, 0, REPORT);
    const bad = { ...headerFor(1), extra: 1 } as unknown as ReturnType<typeof headerFor>;
    expect(await store.writeHeader(s, bad)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const chunk = { ...linesChunk(), items: [{ nope: 1 }] } as unknown as ReturnType<
      typeof linesChunk
    >;
    expect(await store.writeChunk(s, 1, "bill-lines", 0, chunk)).toMatchObject({ ok: false });
  });

  it("keeps the marker after a session's documents are deleted", async () => {
    const store = new InMemoryReportStore();
    const s = sid("marker");
    await store.closeSession(s);
    await store.deleteSession(s);
    expect(await store.openRevision(s, 0, REPORT)).toMatchObject({
      ok: false,
      error: { code: "SESSION_INVALID" },
    });
  });
});
