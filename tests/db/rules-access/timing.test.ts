// Step 11 (database job): timing and memory of the pin path against real PostgreSQL at launch size
// and, with RULES_ACCESS_PERF=full, at the 100,000-entry limit (NFR1.1, NFR14.2). Results are
// recorded to RULES_ACCESS_PERF_RESULTS when set; the targets are asserted exactly only with
// RULES_ACCESS_PERF_STRICT=1 (nightly and release), since a CI runner is not the final host.
import { canonicalJson } from "@/units/rules-access/library/canonicalJson";
import { RulesLibrary } from "@/units/rules-access/library/rulesLibrary";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";
import { NOW } from "../../unit/rules-access/helpers";
import { p95, record, seedLibrary } from "../../unit/rules-access/performance/seed";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

const STRICT = process.env.RULES_ACCESS_PERF_STRICT === "1";
const FULL = process.env.RULES_ACCESS_PERF === "full";
jest.setTimeout(600_000);

describeDb("pin timing against PostgreSQL (NFR1.1)", () => {
  let db: TestDatabase;
  let store: PgRulesAccessStore;
  beforeEach(async () => {
    db = await createTestDatabase();
    store = new PgRulesAccessStore({ connectionString: db.url, max: 4 });
  });
  afterEach(async () => {
    await store.close();
    await db.drop();
  });

  async function measure(
    sizes: { catalogue: number; references: number },
    budgetMs: number,
    label: string,
  ) {
    const seeded0 = performance.now();
    await seedLibrary(store, sizes);
    const seedMs = performance.now() - seeded0;
    await db.pool().query("ANALYZE");
    const library = new RulesLibrary({ store, now: () => NOW });
    const t0 = performance.now();
    const first = await library.pin();
    const buildMs = performance.now() - t0;
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const cached: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const t = performance.now();
      const again = await library.pin();
      cached.push(performance.now() - t);
      expect(again.ok).toBe(true);
    }
    const latestRead: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const t = performance.now();
      await store.latestVersion();
      latestRead.push(performance.now() - t);
    }
    const bytes = Buffer.byteLength(canonicalJson(first.value.snapshot));
    await record({
      test: `db-${label}`,
      catalogueEntries: sizes.catalogue,
      referenceItems: sizes.references,
      seedMs: Math.round(seedMs),
      buildMs: Math.round(buildMs),
      cachedPinP95Ms: Number(p95(cached).toFixed(2)),
      latestVersionReadP95Ms: Number(p95(latestRead).toFixed(2)),
      snapshotBytes: bytes,
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      targetBuildMs: budgetMs,
      strict: STRICT,
    });
    expect(buildMs).toBeLessThan(STRICT ? budgetMs : budgetMs * 3);
    expect(p95(cached)).toBeLessThan(STRICT ? 50 : 150);
    expect(p95(latestRead)).toBeLessThan(STRICT ? 20 : 100);
  }

  it("launch size: 20,000 catalogue entries and 5,000 reference items", async () => {
    await measure({ catalogue: 20_000, references: 5_000 }, 3_000, "launch-size");
  });

  (FULL ? it : it.skip)("the 100,000-entry limit", async () => {
    await measure({ catalogue: 100_000, references: 5_000 }, 10_000, "entry-limit");
  });
});
