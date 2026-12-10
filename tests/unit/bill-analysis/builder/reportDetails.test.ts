// findings-report plan Step 12: bill-analysis `reportDetails` (C10, CN-20; NFR8.4). Every listed
// field, none of the six restricted values, NOT_FOUND across sessions and STORE_UNAVAILABLE when
// the store is down. Synthetic bills only, with the canary values for the inventory.
import type { SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { ReportBillDetailsInput } from "@/contracts/server/schemas/reportContent";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import { reportDetails, reportDetailsOf } from "@/units/bill-analysis/views/reportDetails";
import { CANARIES } from "../helpers";
import { modelOf, finalBill } from "../checks/factory";
import { HOSPITAL_HEADER, Scenario } from "./scenario";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

async function billSession() {
  const s = await Scenario.create();
  await s.page({
    documentType: "final-bill",
    header: {
      ...HOSPITAL_HEADER,
      billNumber: "SYN-RD1",
      billDate: "04/11/2026",
      patientName: CANARIES.patientName,
      uhid: CANARIES.uhid,
      patientAge: CANARIES.age,
      phone: CANARIES.phone,
      address: CANARIES.address,
      policyNumber: CANARIES.policyNumber,
    },
    lines: [
      {
        description: "Room charges general ward",
        date: "02/11/2026",
        quantity: "1",
        rate: "2,500.00",
        net: "2,500.00",
      },
      { description: "Consultation fee", net: "1,200.00" },
    ],
    totals: { netTotal: "3,700.00", advances: "1,000.00", patientPayable: "2,700.00" },
  });
  await s.built("at-discharge");
  return s;
}

describe("reportDetails (C10, CN-20)", () => {
  it("returns every listed field and fits the contract", async () => {
    const s = await billSession();
    const details = await reportDetails(s.repository, s.sessionId);
    if (!details.ok) throw new Error(details.error.code);
    const v = details.value;
    expect(ReportBillDetailsInput.safeParse(v).success).toBe(true);
    expect(v).toMatchObject({
      hospitalName: "Sample Care Hospital (synthetic)",
      billStage: "at-discharge",
      billTotal: 370_000,
      advancesPaid: 100_000,
      balanceDue: 270_000,
      unassessedAmount: 0,
    });
    expect(v.billDocuments).toHaveLength(1);
    expect(v.billDocuments[0]).toMatchObject({
      kind: "final-bill",
      billNumber: "SYN-RD1",
      billDate: "2026-11-04",
      inCaseTotal: true,
    });
    expect(v.billDocuments[0].billKey).toMatch(/^bk_[0-9a-f]{32}$/);
    expect(v.lines.map((l) => [l.lineNumber, l.descriptionAsRead, l.netAmount])).toEqual([
      [1, "Room charges general ward", 250_000],
      [2, "Consultation fee", 120_000],
    ]);
    const [roomLine] = v.lines;
    expect(roomLine).toMatchObject({
      page: 1,
      lineKind: "charge",
      serviceDate: "2026-11-02",
      billDocumentId: v.billDocuments[0].billDocumentId,
    });
    expect(roomLine.lineKey).toMatch(/^lk_[0-9a-f]{32}$/);
    expect(roomLine.category).toBeDefined();
    expect(v.unreadLines).toEqual([]);
  });

  it("holds none of the six restricted values from a bill that carries them all (NFR8.4)", async () => {
    const s = await billSession();
    const details = await reportDetails(s.repository, s.sessionId);
    const text = JSON.stringify(details);
    for (const value of [
      CANARIES.patientName,
      CANARIES.uhid,
      CANARIES.phone,
      CANARIES.address,
      CANARIES.policyNumber,
      CANARIES.age,
    ]) {
      expect(text).not.toContain(value);
    }
    expect(text).not.toMatch(/"(patientName|uhid|ipNumber|phone|address|policyNumber|patientAge)"/);
  });

  it("is NOT_FOUND for another session", async () => {
    const s = await billSession();
    expect(code(await reportDetails(s.repository, newId("SessionId")))).toBe("NOT_FOUND");
  });

  it("fails with STORE_UNAVAILABLE when the store is down", async () => {
    const down = {
      getBillModel: async () => fail("STORE_UNAVAILABLE", "store down"),
    } as unknown as BillAnalysisStore;
    const result = await reportDetails(new BillModelRepository(down), "ses_x" as SessionId);
    expect(code(result)).toBe("STORE_UNAVAILABLE");
  });

  it("leaves out a negative balance, maps document kinds, numbers lines per bill and lists unread lines", () => {
    const model = modelOf({
      docs: [
        finalBill([{ net: 100 }, { net: 200 }], {
          netTotal: 300,
          advances: 500,
          patientPayable: -200,
        }),
        { role: "interim-hospital", key: "interim", checked: true, lines: [{ net: 50 }] },
        { role: "pharmacy", key: "pharmacy", checked: false, lines: [{ net: 70 }] },
        { role: "other-bill", key: "summary", summary: true, lines: [] },
        {
          role: "other-bill",
          key: "other",
          lines: [],
          unread: [{ sourcePage: 2, reason: "illegible" }],
        },
      ],
    });
    const v = reportDetailsOf(model);
    expect(v.balanceDue).toBeUndefined();
    expect(v.advancesPaid).toBe(500);
    expect(v.billDocuments.map((d) => d.kind)).toEqual([
      "final-bill",
      "interim-bill",
      "pharmacy-bill",
      "summary-bill",
      "other-bill",
    ]);
    // Only the checked bills' lines; numbering restarts per bill.
    expect(v.lines.map((l) => l.lineNumber)).toEqual([1, 2, 1]);
    expect(v.lines.some((l) => l.netAmount === 70)).toBe(false);
    expect(v.unreadLines).toEqual([
      { billDocumentId: model.billDocuments[4].billDocumentId, page: 2, reason: "illegible" },
    ]);
  });

  it("gives INTERNAL when the view would not fit the contract", async () => {
    const model = modelOf({ docs: [finalBill([{ net: 100 }])] });
    const broken = { ...model, billDocuments: [] };
    const repo = {
      load: async () => ({ ok: true, value: broken }),
    } as unknown as BillModelRepository;
    // A line whose bill document is missing is left out, so the view still fits.
    expect(code(await reportDetails(repo, model.case.sessionId))).toBe("OK");
    const tooLong = {
      ...model,
      lines: model.lines.map((l) => ({ ...l, originalDescription: "x".repeat(2001) })),
    };
    const repo2 = {
      load: async () => ({ ok: true, value: tooLong }),
    } as unknown as BillModelRepository;
    expect(code(await reportDetails(repo2, model.case.sessionId))).toBe("INTERNAL");
  });
});
