// Step 11: the shared store suite against the in-memory store, plus its own fault hooks.
import { okVoid } from "@/contracts/server/errors/result";
import { InMemoryTestSetStore } from "@/units/test-set-quality/store/inMemoryStore";
import {
  STORE_RETRY_DELAYS_MS,
  withStoreRetry,
  TransientStoreFault,
} from "@/units/test-set-quality/store/retry";
import { bill, storeContract } from "./storeContract";
import { storeContractBolt25 } from "./storeContractBolt25";
import { storeContractBolt26 } from "./storeContractBolt26";

const noWait = { delays: [0, 0, 0], sleep: async () => {} };

describe("in-memory test-set store", () => {
  storeContract(async () => {
    const store = new InMemoryTestSetStore({ retry: noWait });
    return { store, close: () => store.close() };
  });
});

describe("in-memory test-set store (Bolt 25)", () => {
  storeContractBolt25(async () => {
    const store = new InMemoryTestSetStore({ retry: noWait });
    return { store, close: () => store.close() };
  });
});

describe("in-memory test-set store (Bolt 26)", () => {
  storeContractBolt26(async () => {
    const store = new InMemoryTestSetStore({ retry: noWait });
    return { store, close: () => store.close() };
  });
});

describe("in-memory store fault hooks", () => {
  it("retries an injected transient fault, then answers", async () => {
    let n = 0;
    const store = new InMemoryTestSetStore({
      retry: noWait,
      fault: (op) => (op === "insertBill" && (n += 1) < 3 ? "transient" : undefined),
    });
    const answer = await store.transaction(
      "app",
      async (tx) => (await tx.insertBill(bill()), okVoid()),
    );
    expect(answer.ok).toBe(true);
  });

  it("answers STORE_UNAVAILABLE for an unavailable store and after close", async () => {
    const store = new InMemoryTestSetStore({ retry: noWait, fault: () => "unavailable" });
    const answer = await store.transaction(
      "app",
      async (tx) => (await tx.insertBill(bill()), okVoid()),
    );
    expect(answer).toEqual({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "test-set store unavailable" },
    });
    expect((await store.ping()).ok).toBe(false);
    const closed = new InMemoryTestSetStore();
    await closed.close();
    expect((await closed.ping()).ok).toBe(false);
  });

  it("runs calls one after another", async () => {
    const order: string[] = [];
    const store = new InMemoryTestSetStore({ retry: noWait });
    await Promise.all([
      store.transaction("app", async () => {
        order.push("a-start");
        await new Promise((r) => setTimeout(r, 5));
        order.push("a-end");
        return okVoid();
      }),
      store.transaction("app", async () => {
        order.push("b");
        return okVoid();
      }),
    ]);
    expect(order).toEqual(["a-start", "a-end", "b"]);
  });
});

describe("withStoreRetry (reliability-design section 1)", () => {
  it("waits 100, 200 and 400 ms with up to half again as jitter", async () => {
    const waits: number[] = [];
    await expect(
      withStoreRetry(
        async () => {
          throw new TransientStoreFault("x");
        },
        (e) => e instanceof TransientStoreFault,
        { sleep: async (ms) => void waits.push(ms), jitter: () => 1 },
      ),
    ).rejects.toThrow("x");
    expect(STORE_RETRY_DELAYS_MS).toEqual([100, 200, 400]);
    expect(waits).toEqual([150, 300, 600]);
  });

  it("does not retry a fault that is not transient", async () => {
    let n = 0;
    await expect(
      withStoreRetry(
        async () => {
          n += 1;
          throw new Error("refused");
        },
        () => false,
        { sleep: async () => {} },
      ),
    ).rejects.toThrow("refused");
    expect(n).toBe(1);
  });
});
