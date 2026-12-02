// Step 8: the in-force rule (BR1.6, BR1.9), canonical bytes (BR5.3, BR5.9) and the cache bound
// (NFR14.2). Synthetic data only.
import fc from "fast-check";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { canonicalJson, sha256Hex } from "@/units/rules-access/library/canonicalJson";
import { pickInForce } from "@/units/rules-access/library/inForce";
import { SnapshotCache } from "@/units/rules-access/library/snapshotCache";
import type { StoredRevision } from "@/units/rules-access/model/library";
import { BUILDER } from "../helpers";

function rev(
  key: string,
  revision: number,
  effectiveFrom: string,
  extra: Partial<StoredRevision> = {},
): StoredRevision {
  return {
    itemType: "reference-item",
    itemKey: `nppa-ceiling/${key}`,
    revision,
    value: { value: { ceilingPaisePerUnit: revision * 100 }, unit: "tablet" },
    ended: false,
    source: "SYNTHETIC - NOT REAL DATA",
    effectiveFrom,
    owner: BUILDER,
    reviewDate: "2030-01-01",
    libraryVersion: revision,
    ...extra,
  };
}

const inForceRevisions = (rows: StoredRevision[]) => pickInForce(rows).map((r) => r.revision);

describe("the in-force revision (BR1.6)", () => {
  it("takes the latest start day, not the highest revision number", () => {
    // Revision 2 is scheduled for later; a correction (revision 3) keeps the first start day (BR1.9).
    expect(
      inForceRevisions([
        rev("a", 1, "2026-01-01"),
        rev("a", 2, "2026-04-01"),
        rev("a", 3, "2026-01-01"),
      ]),
    ).toEqual([2]);
  });

  it("breaks a tie on the start day with the higher revision number", () => {
    expect(inForceRevisions([rev("a", 1, "2026-01-01"), rev("a", 2, "2026-01-01")])).toEqual([2]);
    expect(inForceRevisions([rev("a", 2, "2026-01-01"), rev("a", 1, "2026-01-01")])).toEqual([2]);
  });

  it("leaves an item out once its ended revision is the winner, and brings it back with a revival", () => {
    expect(
      pickInForce([rev("a", 1, "2026-01-01"), rev("a", 2, "2026-03-01", { ended: true })]),
    ).toEqual([]);
    expect(
      inForceRevisions([
        rev("a", 1, "2026-01-01"),
        rev("a", 2, "2026-03-01", { ended: true }),
        rev("a", 3, "2026-06-01"),
      ]),
    ).toEqual([3]);
  });

  it("is blind to input order and keeps each item to one row, in key order", () => {
    const rows = [rev("b", 1, "2026-01-01"), rev("a", 1, "2026-01-01"), rev("a", 2, "2026-02-01")];
    expect(pickInForce(rows).map((r) => r.itemKey)).toEqual(["nppa-ceiling/a", "nppa-ceiling/b"]);
    expect(pickInForce([...rows].reverse())).toEqual(pickInForce(rows));
  });

  it("holds for any generated history: one winner per item, none later than the rule allows (property)", () => {
    const row = fc.record({
      key: fc.constantFrom("a", "b", "c"),
      day: fc.integer({ min: 0, max: 20 }),
      ended: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.array(row, { minLength: 1, maxLength: 25 }),
        fc.integer({ min: 0, max: 5 }),
        (generated, shuffleSeed) => {
          const counters = new Map<string, number>();
          const rows = generated.map((g) => {
            const n = (counters.get(g.key) ?? 0) + 1;
            counters.set(g.key, n);
            return rev(g.key, n, `2026-01-${String(g.day + 1).padStart(2, "0")}`, {
              ended: g.ended,
            });
          });
          const rotated = [
            ...rows.slice(shuffleSeed % rows.length),
            ...rows.slice(0, shuffleSeed % rows.length),
          ];
          const a = pickInForce(rows);
          expect(pickInForce(rotated)).toEqual(a);
          for (const winner of a) {
            const own = rows.filter((r) => r.itemKey === winner.itemKey);
            expect(winner.ended).toBe(false);
            for (const other of own) {
              const later =
                other.effectiveFrom > winner.effectiveFrom ||
                (other.effectiveFrom === winner.effectiveFrom && other.revision > winner.revision);
              expect(later).toBe(false);
            }
          }
          expect(new Set(a.map((w) => w.itemKey)).size).toBe(a.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("canonical JSON (TS-4, BR5.9)", () => {
  it("sorts keys at every depth, keeps arrays in the order given and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1, 2], c: undefined } })).toBe(
      '{"a":{"d":[3,1,2]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it("hashes with SHA-256, lower-case hex", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("gives the same bytes for the same value however its keys were inserted (property)", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 6 }), fc.integer()), (dict) => {
        const reversed = Object.fromEntries(Object.entries(dict).reverse());
        expect(canonicalJson(reversed)).toBe(canonicalJson(dict));
      }),
      { numRuns: 100 },
    );
  });
});

describe("the pin cache (NFR14.2, TS-5)", () => {
  const snap = (label: string) => ({ ruleLibraryVersion: label }) as unknown as RuleSnapshot;

  it("holds at most 8 labels and drops the oldest first", () => {
    const cache = new SnapshotCache();
    for (let i = 1; i <= 9; i += 1) cache.put(`${i}.2026-12-02`, snap(`${i}`), 10);
    expect(cache.labels()).toEqual(Array.from({ length: 8 }, (_, i) => `${i + 2}.2026-12-02`));
    expect(cache.has("1.2026-12-02")).toBe(false);
  });

  it("counts a read as a use, so the least recently used label goes first", () => {
    const cache = new SnapshotCache({ maxLabels: 3, maxBytes: 1_000 });
    cache.put("1.d", snap("1"), 1);
    cache.put("2.d", snap("2"), 1);
    cache.put("3.d", snap("3"), 1);
    expect(cache.get("1.d")).toBeDefined();
    cache.put("4.d", snap("4"), 1);
    expect(cache.labels()).toEqual(["3.d", "1.d", "4.d"]);
  });

  it("is bounded by bytes: at 256 MB and 100 MB each it holds two labels", () => {
    const cache = new SnapshotCache();
    const MB = 1024 * 1024;
    for (const n of [1, 2, 3]) cache.put(`${n}.d`, snap(`${n}`), 100 * MB);
    expect(cache.labels()).toEqual(["2.d", "3.d"]);
    expect(cache.bytes).toBe(200 * MB);
  });

  it("serves but does not keep an entry bigger than the whole bound", () => {
    const cache = new SnapshotCache({ maxLabels: 8, maxBytes: 100 });
    expect(cache.put("1.d", snap("1"), 101)).toBe(false);
    expect(cache.has("1.d")).toBe(false);
    expect(cache.put("2.d", snap("2"), 100)).toBe(true);
  });

  it("replaces an entry of the same label without double counting its bytes", () => {
    const cache = new SnapshotCache({ maxLabels: 8, maxBytes: 100 });
    cache.put("1.d", snap("1"), 60);
    cache.put("1.d", snap("1"), 60);
    expect(cache.bytes).toBe(60);
  });
});
