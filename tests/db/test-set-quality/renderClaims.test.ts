// Step 31: the render claim against PostgreSQL, under the render role (security-design section 5;
// infrastructure R-12): a task that dies is claimed again after 10 minutes, two workers never claim
// the same original, and after 3 claims the original is not claimed and is counted as given up.
import { ok } from "@/contracts/server/errors/result";
import { MAX_RENDER_ATTEMPTS, RENDER_CLAIM_MS } from "@/units/test-set-quality/model/sweep";
import { betaBill, original } from "../../unit/test-set-quality/store/storeContractBolt25";
import { pgStoreAllRoles, truncateAll } from "./bolt25Db";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const T0 = Date.parse("2026-12-13T10:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();

describeDb("render claims on PostgreSQL", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => truncateAll(db));

  async function seed(store: Awaited<ReturnType<typeof pgStoreAllRoles>>, count: number) {
    const ids: string[] = [];
    for (let k = 0; k < count; k += 1) {
      const beta = betaBill();
      await store.transaction("app", async (tx) => {
        await tx.insertConsent(beta.consent);
        await tx.insertBill(beta.bill);
        await tx.insertBillFile({
          ...original(beta.bill.testBillId, { pageCount: 3 }),
          storedAt: at(k),
        });
        return ok(undefined);
      });
      ids.push(beta.bill.testBillId);
    }
    return ids;
  }

  const claim = (store: Awaited<ReturnType<typeof pgStoreAllRoles>>, ms: number) =>
    store.transaction("render", async (tx) =>
      ok(await tx.claimRender(at(ms), RENDER_CLAIM_MS, MAX_RENDER_ATTEMPTS)),
    );

  it("claims a dead task's original again only after 10 minutes, and gives up after 3 claims", async () => {
    const store = await pgStoreAllRoles(db);
    try {
      const [id] = await seed(store, 1);
      expect((await claim(store, 0)).ok && (await claim(store, 0))).toEqual({
        ok: true,
        value: undefined,
      });
      expect(await claim(store, RENDER_CLAIM_MS - 1)).toEqual({ ok: true, value: undefined });
      const second = await claim(store, RENDER_CLAIM_MS);
      expect(second.ok && second.value).toEqual(
        expect.objectContaining({ testBillId: id, renderAttempts: 2 }),
      );
      const third = await claim(store, 2 * RENDER_CLAIM_MS);
      expect(third.ok && third.value?.renderAttempts).toBe(3);
      expect(await claim(store, 10 * RENDER_CLAIM_MS)).toEqual({ ok: true, value: undefined });
      const gaveUp = await store.transaction("job", async (tx) =>
        ok(await tx.renderGaveUp(MAX_RENDER_ATTEMPTS)),
      );
      expect(gaveUp).toEqual({ ok: true, value: 1 });
    } finally {
      await store.close();
    }
  });

  it("never gives two workers at once the same original", async () => {
    const store = await pgStoreAllRoles(db);
    try {
      await seed(store, 2);
      const [a, b] = await Promise.all([claim(store, 0), claim(store, 0)]);
      expect(a.ok && b.ok).toBe(true);
      if (!a.ok || !b.ok) return;
      expect(a.value && b.value).toBeTruthy();
      expect(a.value!.testBillId).not.toBe(b.value!.testBillId);
    } finally {
      await store.close();
    }
  });
});
