// The identifier check, blind labels, differences and reconciliation (code-generation Steps 19 and
// 20; S4 to S6, S22, S23; BR2.3, BR2.4, BR4.1 to BR4.7, BR5.1 to BR5.3; FD review-02 R-12).
// In-memory store and file area, fake rules-access, the real bill-analysis LabelledBill check.
// Synthetic data only.
import type { CheckId, ContributorConsentId, TestBillId } from "@/contracts/types/ids";
import { ok, okVoid } from "@/contracts/server/errors/result";
import { testSetLineId } from "@/contracts/server/ids/testSetLineId";
import { InMemoryObjectStore } from "@/units/test-set-quality";
import { billPageKey } from "@/units/test-set-quality/files/keys";
import {
  ADMIN,
  COVERAGE,
  decide,
  fixture,
  inSetBill,
  labelFor,
  OPS_A,
  OPS_B,
  redactedBill,
  registerConsented,
  scenario,
  SUPPORT,
  syntheticBill,
  uploadPage,
} from "../scenario";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? undefined : r.error?.code);

type Envelope = ReturnType<typeof labelFor>;

/** A second labeller's envelope that differs from the first in a cell, a line's amount, the bill number and the issues. */
function differing(id: TestBillId): Envelope {
  const e = structuredClone(labelFor(id));
  e.pageLines[0]!.lines[0]!.cells[0]!.text = "Made-up different description";
  e.pageLines[0]!.lines[1]!.cells[1]!.text = "7";
  (e.labelledBill.billDocuments as { billNumber: string }[])[0]!.billNumber = "SYN-DIFFERENT-1";
  e.issueLabels = [];
  return e;
}

async function checked() {
  const h = scenario();
  await decide(h);
  const id = await inSetBill(h);
  return { h, id };
}

async function bothLabelled(second: (id: TestBillId) => Envelope = differing) {
  const { h, id } = await checked();
  expect(
    (await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) })).ok,
  ).toBe(true);
  h.clock.advance(1000);
  expect(
    (await h.unit.submitLabels({ staffId: ADMIN, testBillId: id, labels: second(id) })).ok,
  ).toBe(true);
  return { h, id };
}

describe("the identifier check (W4; BR2.3)", () => {
  it("S4 the redactor confirming their own bill is SAME_PERSON and the bill stays awaiting the check", async () => {
    const h = scenario();
    await decide(h);
    const id = await redactedBill(h);
    const r = await h.unit.confirmIdentifierCheck({
      staffId: OPS_A,
      testBillId: id,
      outcome: "no-identifier",
    });
    expect(code(r)).toBe("SAME_PERSON");
    const bill = await h.unit.readTestBill({ staffId: OPS_A, testBillId: id });
    expect(bill.ok && bill.value.state).toBe("awaiting-check");
  });

  it("another staff member's confirmation puts the bill in the set", async () => {
    const h = scenario();
    await decide(h);
    const id = await redactedBill(h);
    const r = await h.unit.confirmIdentifierCheck({
      staffId: ADMIN,
      testBillId: id,
      outcome: "no-identifier",
    });
    expect(r).toEqual({ ok: true, value: { state: "in-set" } });
    const stored = await h.store.transaction("app", async (tx) => ok(await tx.bill(id)));
    expect(stored.ok && stored.value).toMatchObject({
      identifierCheckedBy: ADMIN,
      state: "in-set",
    });
  });

  it("a found identifier deletes the bill and its pages, records the deletion and keeps the written consent", async () => {
    const h = scenario();
    await decide(h);
    const id = await registerConsented(h);
    await uploadPage(h, id, 1, fixture("pages/page-01.pdf"), "pdf");
    await uploadPage(h, id, 2, fixture("pages/page-01.png"), "png");
    const before = await h.store.transaction("app", async (tx) => ok(await tx.bill(id)));
    const consentId = before.ok ? before.value!.contributorConsentId! : undefined;
    const r = await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: id,
      outcome: "identifier-found",
    });
    expect(r).toEqual({ ok: true, value: { state: "deleted" } });
    expect(h.files.keys()).toEqual([]);
    const after = await h.store.transaction("app", async (tx) =>
      ok({
        bill: await tx.bill(id),
        events: await tx.deletionEvents(),
        consent: await tx.consent(consentId!),
      }),
    );
    expect(after.ok && after.value.bill).toBeUndefined();
    expect(after.ok && after.value.events.map((e) => [e.kind, e.testBillId])).toEqual([
      ["identifier-found", id],
    ]);
    expect(after.ok && after.value.consent).toBeDefined();
    const again = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: { existing: consentId! },
      coverage: COVERAGE,
    });
    expect(again.ok).toBe(true);
  });

  it("S22 a found identifier on a beta bill deletes its redacted pages, the bill and the beta consent", async () => {
    const h = scenario();
    await decide(h);
    const id = "tbl_BETABILLAAAAAAAAAAAAAA" as TestBillId;
    const consentId = "ccn_BETACONSENTAAAAAAAAAAA" as ContributorConsentId;
    await h.store.transaction("app", async (tx) => {
      await tx.insertConsent({
        contributorConsentId: consentId,
        consentKind: "beta",
        referenceCode: "BETA00CODE",
        givenOn: "2026-12-01",
        collectedBy: OPS_A,
      });
      await tx.insertBill({
        testBillId: id,
        source: "beta",
        state: "awaiting-check",
        contributorConsentId: consentId,
        coverage: COVERAGE,
        registeredAt: "2026-12-13T10:00:00.000Z",
        redactedBy: OPS_A,
      });
      return okVoid();
    });
    // The beta redaction path is Group 2: the redacted page is put in place directly here.
    const page = fixture("pages/page-01.png");
    const stored = await h.files.put(billPageKey(id, 1, "png"), page);
    if (!stored.ok) throw new Error(stored.error.code);
    await h.store.transaction("app", async (tx) => {
      await tx.insertBillFile({
        testBillId: id,
        kind: "redacted",
        pageNumber: 1,
        fileFormat: "png",
        sha256: stored.value.sha256,
        sizeBytes: page.byteLength,
        storedAt: "2026-12-13T10:00:00.000Z",
        pageCount: 1,
        pagesRendered: 1,
        renderAttempts: 0,
      });
      return okVoid();
    });
    const r = await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: id,
      outcome: "identifier-found",
    });
    expect(r.ok).toBe(true);
    const after = await h.store.transaction("app", async (tx) =>
      ok({ bill: await tx.bill(id), consent: await tx.consent(consentId) }),
    );
    expect(after).toEqual({ ok: true, value: { bill: undefined, consent: undefined } });
    expect(h.files.keys()).toEqual([]);
  });

  it("leaves the bill as it was when a page cannot be deleted, so the check can be tried again", async () => {
    let down = true;
    const files = new InMemoryObjectStore({
      fault: (op) => (op === "delete" && down ? "unavailable" : undefined),
    });
    const h = scenario({ files, usage: files });
    await decide(h);
    const id = await registerConsented(h);
    await uploadPage(h, id, 1, fixture("pages/page-01.png"), "png");
    const r = await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: id,
      outcome: "identifier-found",
    });
    expect(code(r)).toBe("STORE_UNAVAILABLE");
    const read = await h.unit.readTestBill({ staffId: OPS_A, testBillId: id });
    expect(read.ok && read.value.state).toBe("awaiting-check");
    down = false;
    const retry = await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: id,
      outcome: "identifier-found",
    });
    expect(retry.ok).toBe(true);
  });

  it("answers NOT_FOUND for a bill not awaiting the check, refuses one with no page yet, and support is ROLE_DENIED", async () => {
    const h = scenario();
    await decide(h);
    const synthetic = syntheticBill(0);
    await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...synthetic });
    const noPages = await registerConsented(h);
    expect(
      code(
        await h.unit.confirmIdentifierCheck({
          staffId: OPS_B,
          testBillId: synthetic.testBillId,
          outcome: "no-identifier",
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      code(
        await h.unit.confirmIdentifierCheck({
          staffId: OPS_B,
          testBillId: noPages,
          outcome: "no-identifier",
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        await h.unit.confirmIdentifierCheck({
          staffId: SUPPORT,
          testBillId: noPages,
          outcome: "no-identifier",
        }),
      ),
    ).toBe("ROLE_DENIED");
  });
});

describe("blind labels (W5; BR4.1 to BR4.5)", () => {
  it("S5 the second labeller sees only their own (empty) label and that the other has submitted", async () => {
    const { h, id } = await checked();
    expect(
      (await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) })).ok,
    ).toBe(true);
    const data = await h.unit.readLabellingData({ staffId: ADMIN, testBillId: id });
    expect(data.ok && data.value).toEqual({
      testBillId: id,
      coverage: COVERAGE,
      pages: data.ok ? data.value.pages : [],
      otherSubmitted: true,
    });
    expect(await h.unit.readLabels({ staffId: ADMIN, testBillId: id })).toEqual({
      ok: true,
      value: { labels: [] },
    });
    const own = await h.unit.readLabels({ staffId: OPS_A, testBillId: id });
    expect(own.ok && own.value.labels.map((l) => l.labeller)).toEqual([OPS_A]);
    const mine = await h.unit.readLabellingData({ staffId: OPS_A, testBillId: id });
    expect(mine.ok && mine.value.ownLabel?.labeller).toBe(OPS_A);
    expect(mine.ok && mine.value.otherSubmitted).toBe(false);
    // BR4.4: the labelling answer holds pages, coverage and the caller's own label only.
    expect(mine.ok && Object.keys(mine.value).sort()).toEqual(
      ["coverage", "otherSubmitted", "ownLabel", "pages", "testBillId"].sort(),
    );
  });

  it("a labeller's second submission replaces their own label until the other exists (FD BR4.5)", async () => {
    const { h, id } = await checked();
    await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) });
    h.clock.advance(1000);
    expect(
      (await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: differing(id) })).ok,
    ).toBe(true);
    const labels = await h.store.transaction("app", async (tx) => ok(await tx.labels(id)));
    expect(labels.ok && labels.value).toHaveLength(1);
    expect(labels.ok && labels.value[0]!.frozen).toBe(false);
  });

  it("freezes both once both exist; any further label, the same person's or a third account's, is LABELS_COMPLETE", async () => {
    const { h, id } = await bothLabelled();
    const labels = await h.store.transaction("app", async (tx) => ok(await tx.labels(id)));
    expect(labels.ok && labels.value.map((l) => l.frozen)).toEqual([true, true]);
    for (const staffId of [OPS_A, ADMIN, OPS_B]) {
      expect(
        code(await h.unit.submitLabels({ staffId, testBillId: id, labels: labelFor(id) })),
      ).toBe("LABELS_COMPLETE");
    }
    const both = await h.unit.readLabels({ staffId: ADMIN, testBillId: id });
    expect(both.ok && both.value.labels.map((l) => l.labeller)).toEqual([OPS_A, ADMIN]);
  });

  it("refuses a synthetic bill VALIDATION_FAILED and a bill awaiting the check NOT_FOUND", async () => {
    const h = scenario();
    await decide(h);
    const synthetic = syntheticBill(0);
    await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...synthetic });
    const waiting = await redactedBill(h);
    const s = await h.unit.submitLabels({
      staffId: OPS_A,
      testBillId: synthetic.testBillId,
      labels: labelFor(synthetic.testBillId),
    });
    expect(code(s)).toBe("VALIDATION_FAILED");
    expect(
      code(
        await h.unit.submitLabels({
          staffId: OPS_A,
          testBillId: waiting,
          labels: labelFor(waiting),
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(code(await h.unit.readLabellingData({ staffId: OPS_A, testBillId: waiting }))).toBe(
      "NOT_FOUND",
    );
    expect(code(await h.unit.readLabels({ staffId: OPS_A, testBillId: waiting }))).toBe(
      "NOT_FOUND",
    );
  });

  it("applies the R-12 strict check after the line IDs are filled", async () => {
    const { h, id } = await checked();
    const typedId = structuredClone(labelFor(id));
    (
      typedId.labelledBill.billDocuments as { lines: Record<string, unknown>[] }[]
    )[0]!.lines[0]!.lineId = "lin_x";
    const otherBill = structuredClone(labelFor(id));
    otherBill.labelledBill.testBillId = "tbl_OTHERBILLAAAAAAAAAAAAA";
    const missingPage = structuredClone(labelFor(id));
    missingPage.pageLines = missingPage.pageLines.slice(1);
    const undeclared = structuredClone(labelFor(id));
    undeclared.issueLabels = [
      { checkId: "chk_not-declared" as CheckId, lines: [{ page: 1, line: 1 }] },
    ];
    const badBill = structuredClone(labelFor(id));
    delete (badBill.labelledBill as Record<string, unknown>).case;
    for (const labels of [typedId, otherBill, missingPage, undeclared, badBill]) {
      expect(code(await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels }))).toBe(
        "VALIDATION_FAILED",
      );
    }
    const stored = await h.store.transaction("app", async (tx) => ok(await tx.labels(id)));
    expect(stored).toEqual({ ok: true, value: [] });
  });

  it("S23 two labellers' lines at the same position share a line ID, and no session ID is stored", async () => {
    const { h, id } = await bothLabelled();
    const both = await h.unit.readLabels({ staffId: OPS_A, testBillId: id });
    if (!both.ok) throw new Error(both.error.code);
    const [a, b] = both.value.labels;
    const want = testSetLineId(id, 1, 2);
    expect(a!.pageLines[0]!.lines[1]!.lineId).toBe(want);
    expect(b!.pageLines[0]!.lines[1]!.lineId).toBe(want);
    expect(JSON.stringify(both.value)).not.toMatch(/"(ses|sts)_/);
  });

  it("only ops and domain admins can label; support is ROLE_DENIED", async () => {
    const { h, id } = await checked();
    expect(
      code(await h.unit.submitLabels({ staffId: SUPPORT, testBillId: id, labels: labelFor(id) })),
    ).toBe("ROLE_DENIED");
  });
});

describe("differences and reconciliation (W6; BR5.1 to BR5.3)", () => {
  it("shows no differences before both labels exist (LABELS_INCOMPLETE), none for identical labels", async () => {
    const { h, id } = await checked();
    expect(code(await h.unit.readDifferences({ staffId: OPS_A, testBillId: id }))).toBe(
      "LABELS_INCOMPLETE",
    );
    await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) });
    await h.unit.submitLabels({ staffId: ADMIN, testBillId: id, labels: labelFor(id) });
    expect(await h.unit.readDifferences({ staffId: OPS_A, testBillId: id })).toEqual({
      ok: true,
      value: { differences: [] },
    });
  });

  it("S6 settling all but one difference is refused, naming the unsettled one; nothing is stored", async () => {
    const { h, id } = await bothLabelled();
    const diffs = await h.unit.readDifferences({ staffId: OPS_A, testBillId: id });
    if (!diffs.ok) throw new Error(diffs.error.code);
    const list = diffs.value.differences;
    expect(list.length).toBeGreaterThanOrEqual(4);
    const kinds = new Set(list.map((d) => d.kind));
    expect([...kinds].sort()).toEqual(["cell", "issue", "labelled-bill"].sort());
    const settlements = list.slice(0, -1).map((d) => ({
      differenceKey: d.differenceKey,
      resolution: "first-label" as const,
      reason: "matches the made-up page",
    }));
    const r = await h.unit.reconcile({
      staffId: OPS_A,
      testBillId: id,
      resolution: { settlements },
      reason: "made-up reconciliation",
    });
    expect(code(r)).toBe("VALIDATION_FAILED");
    const problems = (r as unknown as { problems?: { key: string }[] }).problems;
    expect(problems?.map((p) => p.key)).toEqual([list.at(-1)!.differenceKey]);
    const stored = await h.store.transaction("app", async (tx) => ok(await tx.reconciliation(id)));
    expect(stored).toEqual({ ok: true, value: undefined });
  });

  it("a reconciliation that settles every difference is stored once; a second is ALREADY_RECONCILED", async () => {
    const { h, id } = await bothLabelled();
    const diffs = await h.unit.readDifferences({ staffId: ADMIN, testBillId: id });
    if (!diffs.ok) throw new Error(diffs.error.code);
    const settlements = diffs.value.differences.map((d, i) => ({
      differenceKey: d.differenceKey,
      resolution: i % 2 === 0 ? ("first-label" as const) : ("second-label" as const),
      reason: "checked against the made-up page",
    }));
    const input = {
      staffId: ADMIN,
      testBillId: id,
      resolution: { settlements },
      reason: "made-up reconciliation",
    };
    expect(await h.unit.reconcile(input)).toEqual({ ok: true, value: undefined });
    const stored = await h.store.transaction("app", async (tx) => ok(await tx.reconciliation(id)));
    expect(stored.ok && stored.value?.reconciledBy).toBe(ADMIN);
    expect(code(await h.unit.reconcile(input))).toBe("ALREADY_RECONCILED");
    expect(
      code(await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) })),
    ).toBe("LABELS_COMPLETE");
  });

  it("refuses a reconciliation before both labels (LABELS_INCOMPLETE) and by someone who did not label (ROLE_DENIED)", async () => {
    const { h, id } = await checked();
    const input = {
      staffId: OPS_A,
      testBillId: id,
      resolution: { settlements: [] },
      reason: "made-up",
    };
    expect(code(await h.unit.reconcile(input))).toBe("LABELS_INCOMPLETE");
    await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) });
    await h.unit.submitLabels({ staffId: ADMIN, testBillId: id, labels: differing(id) });
    expect(code(await h.unit.reconcile({ ...input, staffId: OPS_B }))).toBe("ROLE_DENIED");
  });

  it("refuses a settlement naming a difference that does not exist", async () => {
    const { h, id } = await bothLabelled();
    const diffs = await h.unit.readDifferences({ staffId: ADMIN, testBillId: id });
    if (!diffs.ok) throw new Error(diffs.error.code);
    const settlements = [
      ...diffs.value.differences.map((d) => ({
        differenceKey: d.differenceKey,
        resolution: "first-label" as const,
        reason: "made-up",
      })),
      {
        differenceKey: "cell:9:9:description",
        resolution: "first-label" as const,
        reason: "made-up",
      },
    ];
    const r = await h.unit.reconcile({
      staffId: ADMIN,
      testBillId: id,
      resolution: { settlements },
      reason: "x",
    });
    expect(code(r)).toBe("VALIDATION_FAILED");
  });
});
