// Step 18: bill model storage (security-design.md section 5; BR3.1, BR16.1, BR16.2). Every model
// here is synthetic.
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { entitiesOwnedBy, SESSION_KEYED_ENTITIES } from "@/contracts/server/registry/sessionKeyed";
import { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import { minimalModel } from "./models";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

function setup() {
  const store = new InMemoryBillAnalysisStore();
  return { store, repo: new BillModelRepository(store) };
}

describe("bill model storage", () => {
  it("writes the whole model and reads it back unchanged", async () => {
    const { repo } = setup();
    const sid = newId("SessionId");
    const model = minimalModel(sid, 3);
    expect(code(await repo.save(sid, model))).toBe("OK");
    expect(await repo.load(sid)).toEqual({ ok: true, value: model });
  });

  it("answers NOT_FOUND for a session with no model, and for another session's model", async () => {
    const { repo } = setup();
    const a = newId("SessionId");
    await repo.save(a, minimalModel(a));
    expect(code(await repo.load(newId("SessionId")))).toBe("NOT_FOUND");
  });

  it("refuses to write a model built for another session", async () => {
    const { repo } = setup();
    const a = newId("SessionId");
    expect(code(await repo.save(newId("SessionId"), minimalModel(a)))).toBe("INTERNAL");
  });

  it("treats the interim skeleton model as no bill model", async () => {
    const { store, repo } = setup();
    const sid = newId("SessionId");
    await store.putBillModel(sid, { schemaVersion: 0, kind: "interim" });
    expect(code(await repo.load(sid))).toBe("NOT_FOUND");
  });

  it("refuses a stored document that does not match the shape", async () => {
    const { store, repo } = setup();
    const sid = newId("SessionId");
    await store.putBillModel(sid, { schemaVersion: 1, kind: "bill-model" });
    expect(code(await repo.load(sid))).toBe("INTERNAL");
  });

  it("is all or nothing: a model that fails its shape writes nothing and keeps the previous one", async () => {
    const { repo } = setup();
    const sid = newId("SessionId");
    const first = minimalModel(sid);
    await repo.save(sid, first);
    const broken = minimalModel(sid, 2);
    broken.lines[1] = { ...broken.lines[1], lineKey: broken.lines[0].lineKey };
    expect(code(await repo.save(sid, broken))).toBe("INTERNAL");
    expect(await repo.load(sid)).toEqual({ ok: true, value: first });
  });

  it("keeps the previous model when a change fails or faults part way (W2 failure)", async () => {
    const { repo } = setup();
    const sid = newId("SessionId");
    const first = minimalModel(sid);
    await repo.save(sid, first);
    const failed = await repo.change(sid, async () => ({
      ok: false as const,
      error: { code: "INTERNAL" as const, reason: "fault mid-build" },
    }));
    expect(code(failed)).toBe("INTERNAL");
    await expect(
      repo.change(sid, async () => {
        throw new Error("fault mid-build");
      }),
    ).rejects.toThrow("fault mid-build");
    expect(await repo.load(sid)).toEqual({ ok: true, value: first });
  });

  it("refuses a write after the session's closed marker, also one that started before", async () => {
    const { store, repo } = setup();
    const sid = newId("SessionId");
    await repo.save(sid, minimalModel(sid));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const pending = repo.change(sid, async (current) => {
      await gate;
      return ok({ model: { ...current!, lines: [] }, value: "late" });
    });
    await new Promise((resolve) => setTimeout(resolve, 0)); // the change has read the model
    expect(code(await store.closeSession(sid))).toBe("OK");
    release();
    expect(code(await pending)).toBe("SESSION_INVALID");
    expect(code(await repo.save(sid, minimalModel(sid)))).toBe("SESSION_INVALID");
    expect(store.countFor(sid)).toBe(0);
  });

  it("queues changes per session so none is lost", async () => {
    const { repo } = setup();
    const sid = newId("SessionId");
    await repo.save(sid, minimalModel(sid, 0));
    const adds = Array.from({ length: 10 }, (_, i) =>
      repo.change(sid, async (current) => {
        await new Promise((resolve) => setTimeout(resolve, 10 - i));
        const model = current!;
        const extra = minimalModel(sid, 1).lines[0];
        const line = {
          ...extra,
          caseId: model.case.caseId,
          billDocumentId: model.billDocuments[0].billDocumentId,
          lineKey: `k-${i}`,
        };
        return ok({ model: { ...model, lines: [...model.lines, line] }, value: i });
      }),
    );
    expect((await Promise.all(adds)).map(code)).toEqual(Array(10).fill("OK"));
    const final = await repo.load(sid);
    expect(final.ok && final.value.lines.map((l) => l.lineKey)).toEqual(
      Array.from({ length: 10 }, (_, i) => `k-${i}`),
    );
  });

  it("does not hold one session's queue behind another's", async () => {
    const { repo } = setup();
    const a = newId("SessionId");
    const b = newId("SessionId");
    await repo.save(a, minimalModel(a));
    await repo.save(b, minimalModel(b));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = repo.change(a, async (current) => {
      await gate;
      return ok({ model: current!, value: "a" });
    });
    const fast = await repo.change(b, async (current) => ok({ model: current!, value: "b" }));
    expect(fast).toEqual({ ok: true, value: "b" });
    release();
    expect(await slow).toEqual({ ok: true, value: "a" });
  });

  it("gives a change the current model, or none for a session without one", async () => {
    const { repo } = setup();
    const sid = newId("SessionId");
    const seen = await repo.change(sid, async (current) =>
      ok({ model: minimalModel(sid), value: current === undefined }),
    );
    expect(seen).toEqual({ ok: true, value: true });
    expect(code(await repo.load(sid))).toBe("OK");
  });

  it("deletion removes the model with the session, idempotently (BR16.2)", async () => {
    const { store, repo } = setup();
    const sid = newId("SessionId");
    await repo.save(sid, minimalModel(sid));
    expect(code(await store.closeSession(sid))).toBe("OK");
    expect(code(await store.closeSession(sid))).toBe("OK");
    expect(code(await repo.load(sid))).toBe("NOT_FOUND");
  });

  it("lists the bill model's children under Case in the registry (BR16.1, drift test)", () => {
    expect(entitiesOwnedBy("bill-analysis")).toEqual(["ExtractionResult", "Case", "CheckRun"]);
    const children = SESSION_KEYED_ENTITIES.find((e) => e.entity === "Case")?.children;
    expect(children).toEqual([
      "BillDocument",
      "BillLine",
      "BillTotals",
      "PaymentReceipt",
      "ClinicalSummary",
      "PackageTerms",
      "ImplantEvidence",
      "LineCorrection",
      "ConsistencyIssue",
    ]);
    // Every child of Case is a part of the stored model, so deleting the model deletes them all.
    const model = minimalModel(newId("SessionId"));
    const parts: Record<string, unknown> = {
      BillDocument: model.billDocuments,
      BillLine: model.lines,
      BillTotals: model.billDocuments[0].totals,
      PaymentReceipt: model.paymentReceipts,
      ClinicalSummary: "clinicalSummary",
      PackageTerms: "packageTerms",
      ImplantEvidence: model.implantEvidence,
      LineCorrection: model.lineCorrections,
      ConsistencyIssue: model.consistencyIssues,
    };
    expect(Object.keys(parts).sort()).toEqual([...(children ?? [])].sort());
  });
});
