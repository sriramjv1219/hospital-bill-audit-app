// Step 6: the key-retirement job (Infrastructure Design section 4 and R-11; CN-IF1).
import { KeyRetirementJob, RETIRED_KEY_GRACE_MS } from "@/units/bill-analysis/jobs/keyRetirement";
import { keyRetirementMain } from "@/units/bill-analysis/jobs/keyRetirementMain";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import {
  InMemorySecretStore,
  type IdentifierKeyRecord,
} from "@/units/bill-analysis/vault/secretStore";
import { throwawayKey } from "../helpers";
import { readRecord, session } from "./records";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-10T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const key = (keyId: string, activatesAt: number): IdentifierKeyRecord => ({
  keyId,
  material: throwawayKey(),
  activatesAt: iso(activatesAt),
});

function job(keys: IdentifierKeyRecord[], now: number, usage = new InMemoryBillAnalysisStore()) {
  const secretStore = new InMemorySecretStore(keys);
  return { job: new KeyRetirementJob({ secretStore, usage, now: () => now }), secretStore, usage };
}

describe("key retirement", () => {
  it("destroys a key retired over 24 hours ago that no reading carries", async () => {
    // key_old was retired when key_now activated at T0; the job runs 25 hours later.
    const { job: j, secretStore } = job(
      [key("key_old", T0 - 30 * 24 * HOUR), key("key_now", T0)],
      T0 + 25 * HOUR,
    );
    expect(await j.run()).toEqual({ ok: true, value: { destroyed: 1, kept: 1, skipped: false } });
    expect(secretStore.keyIds()).toEqual(["key_now"]);
  });

  it("keeps a retired key still carried by a stored reading", async () => {
    const usage = new InMemoryBillAnalysisStore();
    await usage.putPageReading(readRecord(session(), { sealedWith: "key_old" }));
    const { job: j, secretStore } = job(
      [key("key_old", T0 - 30 * 24 * HOUR), key("key_now", T0)],
      T0 + 48 * HOUR,
      usage,
    );
    await j.run();
    expect(secretStore.keyIds()).toEqual(["key_now", "key_old"]);
  });

  it("keeps a key retired under 24 hours ago, and destroys it once 24 hours have passed", async () => {
    const keys = [key("key_old", T0 - 30 * 24 * HOUR), key("key_now", T0)];
    const early = job(keys, T0 + RETIRED_KEY_GRACE_MS - 1);
    await early.job.run();
    expect(early.secretStore.keyIds()).toContain("key_old");
    const due = job(keys, T0 + RETIRED_KEY_GRACE_MS);
    await due.job.run();
    expect(due.secretStore.keyIds()).toEqual(["key_now"]);
  });

  it("never destroys the current key or a key not yet active", async () => {
    const { job: j, secretStore } = job(
      [key("key_now", T0), key("key_next", T0 + 24 * HOUR)],
      T0 + 5 * HOUR,
    );
    await j.run();
    expect(secretStore.keyIds()).toEqual(["key_next", "key_now"]);
  });

  it("dates retirement from when the next key activated, not from the key's own age", async () => {
    // key_a was current until key_b activated 2 hours ago: retired only 2 hours.
    const now = T0 + 100 * 24 * HOUR;
    const { job: j, secretStore } = job([key("key_a", T0), key("key_b", now - 2 * HOUR)], now);
    await j.run();
    expect(secretStore.keyIds()).toEqual(["key_a", "key_b"]);
  });

  it("skips a run while the previous one is still going", async () => {
    const usage = new InMemoryBillAnalysisStore();
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(usage, "isKeyUnused").mockImplementation(async () => {
      await slow;
      return { ok: true, value: true };
    });
    const { job: j } = job(
      [key("key_old", T0 - 30 * 24 * HOUR), key("key_now", T0)],
      T0 + 48 * HOUR,
      usage,
    );
    const first = j.run();
    expect(await j.run()).toEqual({ ok: true, value: { destroyed: 0, kept: 0, skipped: true } });
    release();
    expect((await first).ok).toBe(true);
  });

  it("returns the secret store's failure and destroys nothing without a current key", async () => {
    const empty = job([key("key_next", T0 + HOUR)], T0);
    expect((await empty.job.run()).ok).toBe(false);
    expect(empty.secretStore.keyIds()).toEqual(["key_next"]);
    const failing = job([key("key_now", T0)], T0 + HOUR);
    failing.secretStore.failNextList = true;
    expect(await failing.job.run()).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
  });

  it("refuses to run as a process until a shared store is chosen with hosting", () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(keyRetirementMain({})).toBe(2);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});
