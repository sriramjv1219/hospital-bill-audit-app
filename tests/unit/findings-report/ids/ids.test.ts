// Finding IDs and the outcomes digest (findings-report plan Step 10; BR2.5, BR1.7; CN-19).
import { RANDOM_PART_PATTERN } from "@/contracts/server/ids/kinds";
import { base64Url, deriveFindingId } from "@/units/findings-report/ids/findingId";
import { canonicalJson, outcomesDigest } from "@/units/findings-report/ids/outcomesDigest";
import { sid } from "@/tests/fixtures/synthetic/findings-report/builders";

const GROUP = "chk_dup-01|bil_0000000000000000000001|gloves-sterile";

describe("deriveFindingId (BR2.5)", () => {
  it("is stable for the same session and group key", async () => {
    expect(await deriveFindingId(sid(1), GROUP)).toBe(await deriveFindingId(sid(1), GROUP));
  });

  it("differs across sessions and across group keys", async () => {
    const a = await deriveFindingId(sid(1), GROUP);
    expect(await deriveFindingId(sid(2), GROUP)).not.toBe(a);
    expect(await deriveFindingId(sid(1), `${GROUP}x`)).not.toBe(a);
  });

  it("passes the shared ID pattern", async () => {
    const id = await deriveFindingId(sid(1), GROUP);
    expect(id).toMatch(new RegExp(`^fnd_${RANDOM_PART_PATTERN}$`));
  });

  it("says nothing about the group key", async () => {
    const id = await deriveFindingId(sid(1), GROUP);
    const body = id.slice(4).toLowerCase();
    for (const part of GROUP.toLowerCase()
      .split(/[|_-]/)
      .filter((p) => p.length >= 4)) {
      expect(body).not.toContain(part);
    }
  });

  it("encodes URL-safe base64 without padding", () => {
    expect(base64Url(new Uint8Array([251, 255]))).toBe("-_8");
    expect(base64Url(new Uint8Array([0, 0, 0]))).toBe("AAAA");
    expect(base64Url(new Uint8Array([1]))).toBe("AQ");
  });
});

describe("outcomes digest (BR1.7)", () => {
  it("is stable under key reordering at any depth", async () => {
    const a = { b: 1, a: { y: [1, { q: 2, p: 1 }], x: "z" } };
    const b = { a: { x: "z", y: [1, { p: 1, q: 2 }] }, b: 1 };
    expect(await outcomesDigest(a)).toBe(await outcomesDigest(b));
  });

  it("changes with array order and with values", async () => {
    expect(await outcomesDigest([1, 2])).not.toBe(await outcomesDigest([2, 1]));
    expect(await outcomesDigest({ a: 1 })).not.toBe(await outcomesDigest({ a: 2 }));
  });

  it("drops undefined fields and writes hex SHA-256", async () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
    expect(await outcomesDigest({})).toMatch(/^[0-9a-f]{64}$/);
  });
});
