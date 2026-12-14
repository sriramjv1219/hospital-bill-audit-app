// Step 29: every row of the orphan decision table (security-design section 7) and the export sweep
// rules (section 6), with the 1-hour grace, and the record-expiry rules of the hourly sweep.
// Synthetic data only.
import type { TestBillId } from "@/contracts/types/ids";
import { parseTestSetKey } from "@/units/test-set-quality/files/keys";
import {
  archiveExpired,
  closedRowDue,
  idsNamed,
  orphanDecision,
  ORPHAN_GRACE_MS,
  quarantineExpired,
  renderGaveUp,
  uploadAbandoned,
  type SweepFacts,
} from "@/units/test-set-quality/model/sweep";

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const OLD = NOW - ORPHAN_GRACE_MS;
const YOUNG = NOW - ORPHAN_GRACE_MS + 1;
const B = "tbl_BBBBBBBBBBBBBBBBBBBBBB" as TestBillId;
const U = "upl_UUUUUUUUUUUUUUUUUUUUUU";
const E = "exp_EEEEEEEEEEEEEEEEEEEEEE";
const TMP = "quarantine/tmp/TTTTTTTTTTTTTTTTTTTTTT";

function facts(overrides: Partial<SweepFacts> = {}): SweepFacts {
  return {
    bills: new Map([[B, "in-set"]]),
    files: [
      { testBillId: B, kind: "redacted", pageNumber: 1, fileFormat: "pdf" },
      { testBillId: B, kind: "quarantined-original", pageNumber: 1, fileFormat: "pdf" },
    ],
    uploads: new Map([[U, "open"]]),
    archives: new Map(),
    ...overrides,
  };
}

const decide = (key: string, f: SweepFacts, at = OLD) =>
  orphanDecision({ key, lastModified: at }, f, NOW);

describe("orphanDecision: bills/", () => {
  it("keeps a page with its BillFile row", () => {
    expect(decide(`bills/${B}/page-01.pdf`, facts())).toBe("keep");
  });
  it("deletes a page with no BillFile row for that page or that format", () => {
    expect(decide(`bills/${B}/page-02.pdf`, facts())).toBe("delete");
    expect(decide(`bills/${B}/page-01.png`, facts())).toBe("delete");
  });
  it("deletes a page of a withdrawn or deleted bill", () => {
    expect(decide(`bills/${B}/page-01.pdf`, facts({ bills: new Map([[B, "withdrawn"]]) }))).toBe(
      "delete",
    );
    expect(decide(`bills/${B}/page-01.pdf`, facts({ bills: new Map(), files: [] }))).toBe("delete");
  });
  it("keeps a page's picture with its row and deletes one without", () => {
    expect(decide(`bills/${B}/render/page-01.png`, facts())).toBe("keep");
    expect(decide(`bills/${B}/render/page-03.png`, facts())).toBe("delete");
  });
});

describe("orphanDecision: quarantine/", () => {
  it("keeps an original and its pictures while the original's row exists", () => {
    expect(decide(`quarantine/${B}/original.pdf`, facts())).toBe("keep");
    expect(decide(`quarantine/${B}/render/page-007.png`, facts())).toBe("keep");
  });
  it("deletes them once the original's row is gone", () => {
    const f = facts({ files: [] });
    expect(decide(`quarantine/${B}/original.pdf`, f)).toBe("delete");
    expect(decide(`quarantine/${B}/render/page-001.png`, f)).toBe("delete");
  });
  it("always deletes the sink's temporary object, once past the grace", () => {
    expect(decide(TMP, facts())).toBe("delete");
    expect(decide(TMP, facts(), YOUNG)).toBe("too-young");
  });
});

describe("orphanDecision: uploads/", () => {
  it("keeps a chunk of an open session", () => {
    expect(decide(`uploads/${U}/1`, facts())).toBe("keep");
  });
  it("deletes a chunk of a closed session or of none", () => {
    expect(decide(`uploads/${U}/1`, facts({ uploads: new Map([[U, "completed"]]) }))).toBe(
      "delete",
    );
    expect(decide(`uploads/${U}/2`, facts({ uploads: new Map() }))).toBe("delete");
  });
});

describe("orphanDecision: exports/ (section 6)", () => {
  const key = (g: number) => `exports/${E}/${g}.tar`;
  const withArchive = (state: string, generation: number, readyGeneration?: number) =>
    facts({
      archives: new Map([
        [E, { state: state as never, generation, ...(readyGeneration ? { readyGeneration } : {}) }],
      ]),
    });
  it("deletes an object with no archive row", () => {
    expect(decide(key(1), facts())).toBe("delete");
  });
  for (const state of ["withdrawn", "expired", "deleted", "downloaded", "failed"]) {
    it(`deletes an object of a ${state} archive`, () => {
      expect(decide(key(2), withArchive(state, 2, state === "downloaded" ? 2 : undefined))).toBe(
        "delete",
      );
    });
  }
  it("keeps only the ready generation of a ready archive", () => {
    expect(decide(key(2), withArchive("ready", 3, 2))).toBe("keep");
    expect(decide(key(3), withArchive("ready", 3, 2))).toBe("delete");
  });
  it("never deletes the current generation of a building archive, however old", () => {
    expect(decide(key(3), withArchive("building", 3), NOW - 10 * ORPHAN_GRACE_MS)).toBe("keep");
    expect(decide(key(2), withArchive("building", 3))).toBe("delete");
  });
});

describe("orphanDecision: the grace and the keys it cannot name", () => {
  it("never deletes an object younger than 1 hour; exactly 1 hour old may go", () => {
    expect(decide(`bills/${B}/page-09.pdf`, facts(), YOUNG)).toBe("too-young");
    expect(decide(`bills/${B}/page-09.pdf`, facts(), OLD)).toBe("delete");
  });
  it("keeps health/probe and any key outside the fixed forms", () => {
    expect(decide("health/probe", facts())).toBe("keep");
    expect(decide("bills/not-an-id/page-01.pdf", facts())).toBe("keep");
    expect(parseTestSetKey("bills/not-an-id/page-01.pdf")).toBeUndefined();
  });
});

describe("idsNamed", () => {
  it("collects each bill, upload and export ID once", () => {
    expect(
      idsNamed([
        `bills/${B}/page-01.pdf`,
        `quarantine/${B}/original.jpg`,
        `uploads/${U}/1`,
        `uploads/${U}/2`,
        `exports/${E}/1.tar`,
        TMP,
        "junk",
      ]),
    ).toEqual({ testBillIds: [B], uploadIds: [U], exportIds: [E] });
  });
});

describe("record expiry rules", () => {
  it("expires a quarantined original at exactly its delete-by time, never a redacted page", () => {
    const deleteBy = new Date(NOW).toISOString();
    expect(quarantineExpired({ kind: "quarantined-original", deleteBy }, NOW)).toBe(true);
    expect(quarantineExpired({ kind: "quarantined-original", deleteBy }, NOW - 1)).toBe(false);
    expect(quarantineExpired({ kind: "redacted" }, NOW)).toBe(false);
  });
  it("abandons an open upload at 24 hours, and only an open one", () => {
    const expiresAt = new Date(NOW).toISOString();
    expect(uploadAbandoned({ state: "open", expiresAt }, NOW)).toBe(true);
    expect(uploadAbandoned({ state: "open", expiresAt }, NOW - 1)).toBe(false);
    expect(uploadAbandoned({ state: "completed", expiresAt }, NOW)).toBe(false);
  });
  it("expires a ready archive at its hour", () => {
    const expiresAt = new Date(NOW).toISOString();
    expect(archiveExpired({ state: "ready", expiresAt }, NOW)).toBe(true);
    expect(archiveExpired({ state: "building" }, NOW)).toBe(false);
  });
  it("deletes a closed row only past its keep time", () => {
    const closedAt = new Date(NOW - 1000).toISOString();
    expect(closedRowDue(closedAt, 1000, NOW)).toBe(true);
    expect(closedRowDue(closedAt, 1001, NOW)).toBe(false);
    expect(closedRowDue(undefined, 0, NOW)).toBe(false);
  });
  it("counts an original as given up after 3 claims with pages missing", () => {
    const base = { kind: "quarantined-original" as const, pageCount: 3 };
    expect(renderGaveUp({ ...base, renderAttempts: 3, pagesRendered: 2 })).toBe(true);
    expect(renderGaveUp({ ...base, renderAttempts: 2, pagesRendered: 2 })).toBe(false);
    expect(renderGaveUp({ ...base, renderAttempts: 3, pagesRendered: 3 })).toBe(false);
  });
});
