// Step 35: the C6 beta hand-over sink, the quarantine view and the redaction of an original
// (BR2.2, BR2.5 to BR2.7, BR3.3; NFR3.10; S14, S15), with a fake clock. Synthetic originals only.
import type { TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { MAX_ORIGINAL_BYTES } from "@/units/test-set-quality/sink/betaSink";
import type { Harness } from "../harness";
import { BETA_CONSENT, bolt25Scenario, DAY, decided, handOver, MINUTE, ORIGINALS } from "../bolt25";
import { ADMIN, COVERAGE, fixture, OPS_A, OPS_B, SUPPORT, uploadPage } from "../scenario";

const accept = (h: Harness, file: Uint8Array) =>
  h.unit.acceptBetaOriginal({ file, documentType: "bill", betaConsentId: BETA_CONSENT });

async function read<T>(h: Harness, fn: Parameters<Harness["store"]["transaction"]>[1]) {
  const answer = await h.store.transaction("app", fn);
  if (!answer.ok) throw new Error(answer.error.code);
  return answer.value as T;
}

const codeOf = (answer: { ok: boolean; error?: { code: string } }) =>
  answer.ok ? "OK" : answer.error?.code;

describe("the beta sink's refusals (BR2.2, BR2.7)", () => {
  it("S15 refuses BETA_OFF with the beta setting off and stores nothing", async () => {
    const h = bolt25Scenario({ betaEnabled: false });
    expect(codeOf(await accept(h, ORIGINALS.png()))).toBe("BETA_OFF");
    expect(h.files.keys()).toEqual([]);
  });

  it("refuses REAL_BILLS_NOT_ALLOWED with no residency decision", async () => {
    const h = bolt25Scenario();
    expect(codeOf(await accept(h, ORIGINALS.png()))).toBe("REAL_BILLS_NOT_ALLOWED");
    expect(h.files.keys()).toEqual([]);
  });

  it("refuses STORE_UNAVAILABLE at 95% of the working quota, before storing anything", async () => {
    const h = bolt25Scenario({ overrides: { quotas: { working: 100 } } });
    await (async () => {
      const d = await h.unit.recordTestSetupDecision(OPS_A);
      if (!d.ok) throw new Error(d.error.code);
    })();
    h.files.seed("health/probe", new Uint8Array(95));
    expect(codeOf(await accept(h, ORIGINALS.png()))).toBe("STORE_UNAVAILABLE");
    expect(h.files.keys()).toEqual(["health/probe"]);
  });

  it("checks the signature only: PDF, PNG or JPEG, at most 25,000,000 bytes and 60 pages", async () => {
    const h = await decided();
    expect(codeOf(await accept(h, new TextEncoder().encode("SYNTHETIC not a bill")))).toBe(
      "VALIDATION_FAILED",
    );
    const big = new Uint8Array(MAX_ORIGINAL_BYTES + 1);
    big.set(ORIGINALS.png().subarray(0, 8));
    expect(codeOf(await accept(h, big))).toBe("VALIDATION_FAILED");
    h.renderer.next = () => ok({ outcome: "ok", pageCount: 61 });
    expect(codeOf(await accept(h, ORIGINALS.pdf()))).toBe("VALIDATION_FAILED");
    h.renderer.next = () => ok({ outcome: "timeout" });
    expect(codeOf(await accept(h, ORIGINALS.pdf()))).toBe("VALIDATION_FAILED");
    expect(h.files.keys()).toEqual([]);
  });

  it("answers STORE_UNAVAILABLE with the store closed", async () => {
    const h = bolt25Scenario({ storeClosed: true });
    expect(codeOf(await accept(h, ORIGINALS.png()))).toBe("STORE_UNAVAILABLE");
  });
});

describe("the hand-over (BR2.2, BR3.3)", () => {
  it("S14 stores the original in quarantine, a beta consent with a 10-character code and a bill awaiting redaction", async () => {
    const h = await decided();
    const now = h.clock.now();
    const answer = await accept(h, ORIGINALS.png());
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    const { testBillId, referenceCode } = answer.value;
    expect(referenceCode).toMatch(/^[A-Za-z0-9]{10}$/);
    expect(h.files.keys()).toEqual([`quarantine/${testBillId}/original.png`]);
    const bill = await read<{ state: string; source: string; contributorConsentId: string }>(
      h,
      async (tx) => ok(await tx.bill(testBillId)),
    );
    expect(bill).toEqual(expect.objectContaining({ state: "awaiting-redaction", source: "beta" }));
    const consent = await read<Record<string, unknown>>(h, async (tx) =>
      ok(await tx.consent(bill.contributorConsentId as never)),
    );
    expect(consent).toEqual({
      contributorConsentId: bill.contributorConsentId,
      consentKind: "beta",
      referenceCode,
      givenOn: new Date(now).toISOString().slice(0, 10),
    });
    const [original] = await read<{ deleteBy: string; pageCount: number }[]>(h, async (tx) =>
      ok(await tx.billFiles(testBillId)),
    );
    expect(original).toEqual(
      expect.objectContaining({
        kind: "quarantined-original",
        fileFormat: "png",
        deleteBy: new Date(now + 7 * DAY).toISOString(),
        pageCount: 1,
        pagesRendered: 1,
      }),
    );
    // The session-scoped beta consent ID is checked and discarded (BR3.3).
    const everything = await read(h, async (tx) =>
      ok([await tx.listBills(undefined, 200), await tx.billFiles(testBillId), consent]),
    );
    expect(JSON.stringify(everything)).not.toContain(BETA_CONSENT);
  });

  it("takes a PDF with its page count from the renderer, and a JPEG", async () => {
    const h = await decided();
    h.renderer.next = () => ok({ outcome: "ok", pageCount: 2 });
    const pdf = await handOver(h, ORIGINALS.pdf());
    const [file] = await read<{ pageCount: number; pagesRendered: number }[]>(h, async (tx) =>
      ok(await tx.billFiles(pdf.testBillId)),
    );
    expect(file).toEqual(expect.objectContaining({ pageCount: 2, pagesRendered: 0 }));
    const jpeg = await handOver(h, ORIGINALS.jpeg());
    expect(h.files.keys()).toContain(`quarantine/${jpeg.testBillId}/original.jpg`);
  });

  it("answers a retry within 10 minutes with the earlier IDs, and takes the same bytes at 10:00 as a new bill", async () => {
    const h = await decided();
    const first = await handOver(h);
    h.clock.advance(10 * MINUTE - 1000);
    const retry = await handOver(h);
    expect(retry).toEqual(first);
    h.clock.advance(1000);
    const later = await handOver(h);
    expect(later.testBillId).not.toBe(first.testBillId);
    expect(later.referenceCode).not.toBe(first.referenceCode);
    expect(h.files.keys().filter((k) => k.startsWith("quarantine/tmp/"))).toEqual([]);
  });

  it("takes the same bytes as a new bill once the earlier bill is gone", async () => {
    const h = await decided();
    const first = await handOver(h);
    await h.store.transaction("app", async (tx) => {
      const bill = await tx.bill(first.testBillId);
      await tx.deleteBill(first.testBillId);
      await tx.deleteConsent(bill!.contributorConsentId!);
      return ok(undefined);
    });
    h.clock.advance(MINUTE);
    const again = await handOver(h);
    expect(again.testBillId).not.toBe(first.testBillId);
  });

  it("deletes its temporary object and stores no bill when the copy fails", async () => {
    const h = await decided();
    const put = h.files.put.bind(h.files);
    h.files.put = async (key, body, options) =>
      key.endsWith("/original.png")
        ? { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "down" } }
        : put(key, body, options);
    expect(codeOf(await accept(h, ORIGINALS.png()))).toBe("STORE_UNAVAILABLE");
    expect(h.files.keys()).toEqual([]);
    expect(await read<unknown[]>(h, async (tx) => ok(await tx.listBills(undefined, 10)))).toEqual(
      [],
    );
  });
});

describe("the quarantine view (BR2.5)", () => {
  it("lists beta originals awaiting redaction to ops only, with one entry per list", async () => {
    const h = await decided();
    const { testBillId } = await handOver(h);
    const listed = await h.unit.listQuarantine({ staffId: OPS_A });
    expect(listed.ok && listed.value.bills).toEqual([
      expect.objectContaining({ testBillId, fileFormat: "png", pageCount: 1 }),
    ]);
    expect(h.access.entries.at(-1)).toEqual({
      staffId: OPS_A,
      action: "list",
      targetType: "test-bill",
    });
    for (const staffId of [ADMIN, SUPPORT]) {
      expect(codeOf(await h.unit.listQuarantine({ staffId }))).toBe("ROLE_DENIED");
    }
  });

  it("opens an image original's page as it is, and a PDF page drawn on demand then kept", async () => {
    const h = await decided();
    const png = await handOver(h, ORIGINALS.png());
    const page = await h.unit.readQuarantinePage({
      staffId: OPS_A,
      testBillId: png.testBillId,
      page: 1,
    });
    expect(page.ok && page.value.contentType).toBe("image/png");
    expect(page.ok && Buffer.from(page.value.bytes).equals(Buffer.from(ORIGINALS.png()))).toBe(
      true,
    );
    const jpeg = await handOver(h, ORIGINALS.jpeg());
    const jpegPage = await h.unit.readQuarantinePage({
      staffId: OPS_A,
      testBillId: jpeg.testBillId,
      page: 1,
    });
    expect(jpegPage.ok && jpegPage.value.contentType).toBe("image/jpeg");
    h.renderer.next = () => ok({ outcome: "ok", pageCount: 2 });
    const pdf = await handOver(h, ORIGINALS.pdf());
    h.renderer.next = (mode) =>
      ok(mode === "page" ? { outcome: "ok", png: ORIGINALS.png() } : { outcome: "ok" });
    const drawn = await h.unit.readQuarantinePage({
      staffId: OPS_A,
      testBillId: pdf.testBillId,
      page: 2,
    });
    expect(drawn.ok && drawn.value.filename).toBe("page-02.png");
    expect(h.files.keys()).toContain(`quarantine/${pdf.testBillId}/render/page-002.png`);
    const calls = h.renderer.calls.length;
    expect(
      (await h.unit.readQuarantinePage({ staffId: OPS_A, testBillId: pdf.testBillId, page: 2 })).ok,
    ).toBe(true);
    expect(h.renderer.calls.length).toBe(calls);
    const reads = h.access.entries.filter((e) => e.action === "read");
    expect(reads).toHaveLength(4);
  });

  it("answers NOT_FOUND past the last page and for a bill that is not in quarantine; ops only", async () => {
    const h = await decided();
    const { testBillId } = await handOver(h);
    expect(codeOf(await h.unit.readQuarantinePage({ staffId: OPS_A, testBillId, page: 2 }))).toBe(
      "NOT_FOUND",
    );
    expect(codeOf(await h.unit.readQuarantinePage({ staffId: ADMIN, testBillId, page: 1 }))).toBe(
      "ROLE_DENIED",
    );
    // The original is never reachable through the redacted-page route.
    expect(codeOf(await h.unit.readPage({ staffId: OPS_A, testBillId, page: 1 }))).toBe(
      "NOT_FOUND",
    );
    expect(
      codeOf(
        await h.unit.readQuarantinePage({
          staffId: OPS_A,
          testBillId: "tbl_NOSUCHBILLAAAAAAAAAAAA" as TestBillId,
          page: 1,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("the redaction of a beta original (BR2.6)", () => {
  it("saves the redacted pages, removes the original and moves the bill to awaiting-check with its real coverage", async () => {
    const h = await decided();
    const { testBillId } = await handOver(h);
    expect(
      codeOf(await h.unit.completeRedaction({ staffId: OPS_A, testBillId, coverage: COVERAGE })),
    ).toBe("VALIDATION_FAILED");
    const uploaded = await uploadPage(h, testBillId, 1, fixture("pages/page-01.png"), "png");
    expect(uploaded.ok).toBe(true);
    const saved = await h.unit.completeRedaction({
      staffId: OPS_A,
      testBillId,
      coverage: COVERAGE,
    });
    expect(saved).toEqual({ ok: true, value: { state: "awaiting-check" } });
    const bill = await read<{ state: string; coverage: unknown; redactedBy: string }>(
      h,
      async (tx) => ok(await tx.bill(testBillId)),
    );
    expect(bill).toEqual(
      expect.objectContaining({ state: "awaiting-check", coverage: COVERAGE, redactedBy: OPS_A }),
    );
    const files = await read<{ kind: string }[]>(h, async (tx) =>
      ok(await tx.billFiles(testBillId)),
    );
    expect(files.map((f) => f.kind)).toEqual(["redacted"]);
    expect(h.files.keys().filter((k) => k.startsWith("quarantine/"))).toEqual([]);
    const listed = await h.unit.listQuarantine({ staffId: OPS_A });
    expect(listed.ok && listed.value.bills).toEqual([]);
    expect(
      codeOf(await h.unit.completeRedaction({ staffId: OPS_A, testBillId, coverage: COVERAGE })),
    ).toBe("NOT_FOUND");
    const checked = await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId,
      outcome: "no-identifier",
    });
    expect(checked).toEqual({ ok: true, value: { state: "in-set" } });
  });

  it("refuses a bill that is not beta, and roles other than ops", async () => {
    const h = await decided();
    const { testBillId } = await handOver(h);
    expect(
      codeOf(await h.unit.completeRedaction({ staffId: ADMIN, testBillId, coverage: COVERAGE })),
    ).toBe("ROLE_DENIED");
    expect(
      codeOf(
        await h.unit.completeRedaction({
          staffId: OPS_A,
          testBillId: "tbl_NOSUCHBILLAAAAAAAAAAAA" as TestBillId,
          coverage: COVERAGE,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});
