// Step 11: timing and memory of the pin path at launch size (20,000 catalogue entries, 5,000
// reference items) and, in the full form, at the 100,000-entry limit (NFR1.1, NFR2.1, NFR14.1,
// NFR14.2). The short form runs in every `jest` run with a generous bound; set
// RULES_ACCESS_PERF=full for the 100,000-entry run and RULES_ACCESS_PERF_STRICT=1 to assert the
// targets exactly (the nightly run and the release workflow do). Results are recorded either way.
import { canonicalJson } from "@/units/rules-access/library/canonicalJson";
import { RulesLibrary } from "@/units/rules-access/library/rulesLibrary";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { NOW } from "../helpers";
import { p95, record, seedLibrary } from "./seed";

const STRICT = process.env.RULES_ACCESS_PERF_STRICT === "1";
const FULL = process.env.RULES_ACCESS_PERF === "full";
// The targets of NFR1.1; the default run allows three times as long, because a shared test machine
// is not the final host.
const BUILD_LAUNCH_MS = STRICT ? 3_000 : 9_000;
const BUILD_LIMIT_MS = STRICT ? 10_000 : 30_000;
const CACHED_PIN_MS = STRICT ? 50 : 150;

jest.setTimeout(300_000);

async function measure(
  sizes: { catalogue: number; references: number },
  buildBudgetMs: number,
  label: string,
) {
  const store = new InMemoryRulesAccessStore();
  await seedLibrary(store, sizes);
  const library = new RulesLibrary({ store, now: () => NOW });

  const t0 = performance.now();
  const first = await library.pin();
  const buildMs = performance.now() - t0;
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const snapshotBytes = Buffer.byteLength(canonicalJson(first.value.snapshot));

  const cached: number[] = [];
  for (let i = 0; i < 100; i += 1) {
    const t = performance.now();
    const again = await library.pin();
    cached.push(performance.now() - t);
    expect(again.ok && again.value.snapshot).toBe(first.value.snapshot);
  }
  const rebuild = new RulesLibrary({ store, now: () => NOW });
  const t1 = performance.now();
  await rebuild.at(first.value.snapshot.ruleLibraryVersion);
  const coldAtMs = performance.now() - t1;

  await record({
    test: label,
    catalogueEntries: sizes.catalogue,
    referenceItems: sizes.references,
    buildMs: Math.round(buildMs),
    coldRebuildMs: Math.round(coldAtMs),
    cachedPinP95Ms: Number(p95(cached).toFixed(2)),
    snapshotBytes,
    targetBuildMs: buildBudgetMs,
    strict: STRICT,
  });
  expect(buildMs).toBeLessThan(buildBudgetMs);
  expect(p95(cached)).toBeLessThan(CACHED_PIN_MS);
  // NFR14.2: about 1 KB an entry, so 100,000 entries stay near 100 MB and well under the 256 MB bound.
  expect(snapshotBytes).toBeLessThan(256 * 1024 * 1024);
  expect(library.snapshotCache.has(first.value.snapshot.ruleLibraryVersion)).toBe(true);
}

describe("pin timing and memory (NFR1.1, NFR14.2)", () => {
  it("launch size: builds within the target and serves cached pins within 50 ms at p95", async () => {
    await measure({ catalogue: 20_000, references: 5_000 }, BUILD_LAUNCH_MS, "launch-size");
  });

  (FULL ? it : it.skip)("the 100,000-entry limit: builds within 10 s", async () => {
    await measure({ catalogue: 100_000, references: 5_000 }, BUILD_LIMIT_MS, "entry-limit");
  });

  it("a cache full of large labels still pins: it builds again, never fails (NFR14.2)", async () => {
    const store = new InMemoryRulesAccessStore();
    await seedLibrary(store, { catalogue: 2_000, references: 100 });
    const library = new RulesLibrary({
      store,
      now: () => NOW,
      bounds: { maxLabels: 8, maxBytes: 1 },
    });
    const a = await library.pin();
    const b = await library.pin();
    expect(a.ok && b.ok).toBe(true);
    expect(library.snapshotCache.labels()).toEqual([]); // larger than the whole bound: served, not kept
    expect(a.ok && b.ok && canonicalJson(a.value.snapshot)).toBe(
      b.ok ? canonicalJson(b.value.snapshot) : "",
    );
  });
});
