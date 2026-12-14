import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, TestBillId } from "@/contracts/types/ids";
import type { AcceptBetaOriginalAnswer } from "@/contracts/types/interfaces/c6";
import type { TestBillCoverage } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId, newOpaqueName } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  AcceptBetaOriginalInput,
  MAX_TEST_BILL_PAGES,
} from "@/contracts/server/schemas/operations";
import { quarantineOriginalKey, quarantineTmpKey } from "@/units/test-set-quality/files/keys";
import type { ObjectStore, UsageSource } from "@/units/test-set-quality/files/objectStore";
import { checkQuota } from "@/units/test-set-quality/files/quota";
import type {
  BillFileRecord,
  ConsentRecord,
  TestBillRecord,
} from "@/units/test-set-quality/model/entities";
import { canRegisterReal } from "@/units/test-set-quality/model/residency";
import { HANDOVER_WINDOW_MS, QUARANTINE_MS } from "@/units/test-set-quality/model/sweep";
import type { Renderer } from "@/units/test-set-quality/render/pool";
import { parse, runOperation, type OperationDeps } from "@/units/test-set-quality/run";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * The C6 beta hand-over sink (functional-spec W8; BR2.2, BR2.7, BR3.3; reliability-design section 6;
 * NFR3.10; code-generation Step 33). document-intake calls it, with no staff caller, before it
 * deletes its own copy of a closed-beta original. The original is checked by its signature only
 * (PDF, PNG or JPEG; a PDF at most 25,000,000 bytes and 60 pages), streamed to a temporary object
 * while its SHA-256 is computed, then, in one transaction: the BetaHandoverKey is claimed, the
 * object is copied to `quarantine/<id>/original.*`, and the beta consent (a generated 10-character
 * reference code), the bill (`awaiting-redaction`) and its BillFile (`deleteBy` 7 days on) are
 * written. The same bytes again within 10 minutes are a retry and answer the earlier IDs. The
 * temporary object is deleted in every case; anything a crash leaves is removed by the orphan sweep.
 *
 * The bill's coverage is not known until a person redacts it, so it is stored with placeholder
 * labels (`unknown`, a final bill, the format and quality the signature implies) and the redaction
 * step records the real coverage (Step 33 redaction; founder item).
 */

/** What the sink needs. */
export interface BetaSinkDeps extends OperationDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly renderer: Renderer;
  readonly usage?: UsageSource;
  readonly quotas?: { readonly working?: number };
  /** The beta setting (BR2.7): off after launch, and the sink refuses. */
  readonly betaEnabled?: boolean;
}

/** The largest original the sink takes. */
export const MAX_ORIGINAL_BYTES = 25_000_000;

type OriginalFormat = BillFileRecord["fileFormat"];

/** The format a file's first bytes declare, or `undefined` for anything else (BR2.2). */
export function signatureOf(file: Uint8Array): OriginalFormat | undefined {
  const starts = (magic: readonly number[]) => magic.every((b, k) => file[k] === b);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts([0xff, 0xd8, 0xff])) return "jpeg";
  return undefined;
}

/** The placeholder coverage of a bill nobody has redacted yet. */
export function placeholderCoverage(format: OriginalFormat): TestBillCoverage {
  return {
    indianState: "unknown",
    hospitalType: "unknown",
    procedureType: "unknown",
    billType: "final",
    documentFormat: format === "pdf" ? "pdf" : "photo",
    captureQuality: format === "pdf" ? "digital" : "good",
    hasDischargeSummary: false,
  };
}

/** A generated beta reference code: 10 letters and digits from the contracts ID maker (BR3.3). */
export function newBetaReferenceCode(): string {
  let code = "";
  while (code.length < 10) code += newOpaqueName().replace(/[^A-Za-z0-9]/g, "");
  return code.slice(0, 10);
}

function requestId(): string {
  return `req_${newId("JobId").slice("job_".length)}`;
}

/** The sink: `acceptBetaOriginal` (C6). */
export function acceptBetaOriginal(
  deps: BetaSinkDeps,
  raw: unknown,
): Promise<Result<AcceptBetaOriginalAnswer>> {
  return runOperation(deps, "acceptBetaOriginal", async () => {
    if (!deps.betaEnabled) return fail("BETA_OFF", "the beta setting is off");
    const input = parse(AcceptBetaOriginalInput, raw);
    if (!input.ok) return input;
    // The betaConsentId is checked present by the schema and then discarded (BR3.3).
    const file = input.value.file;
    const format = signatureOf(file);
    if (!format) return fail("VALIDATION_FAILED", "the original is not a PDF, PNG or JPEG");
    if (file.byteLength > MAX_ORIGINAL_BYTES) {
      return fail("VALIDATION_FAILED", "the original is over 25,000,000 bytes");
    }
    const decided = await deps.store.transaction("app", async (tx) =>
      ok(canRegisterReal(await tx.decisionInForce())),
    );
    if (!decided.ok) return decided;
    if (!decided.value) return fail("REAL_BILLS_NOT_ALLOWED", "no residency decision is in force");
    // The 95% refusal comes before anything is stored.
    const quota = await checkQuota(deps.usage, "working", deps.quotas?.working);
    if (!quota.ok) return quota;
    let pageCount = 1;
    if (format === "pdf") {
      const checked = await deps.renderer.check(file, requestId());
      if (!checked.ok) return checked;
      const r = checked.value;
      if (r.outcome !== "ok" || r.pageCount === undefined) {
        return fail("VALIDATION_FAILED", "the PDF could not be read");
      }
      if (r.pageCount > MAX_TEST_BILL_PAGES) {
        return fail("VALIDATION_FAILED", "the PDF has more than 60 pages");
      }
      pageCount = r.pageCount;
    }
    const tmpKey = quarantineTmpKey(newOpaqueName());
    const staged = await deps.files.put(
      tmpKey,
      {
        stream: (async function* () {
          yield file;
        })(),
        sizeBytes: file.byteLength,
      },
      { contentType: "application/octet-stream" },
    );
    if (!staged.ok) {
      await deps.files.delete(tmpKey);
      return staged;
    }
    try {
      return await handOver(deps, file, format, pageCount, staged.value.sha256);
    } finally {
      await deps.files.delete(tmpKey);
    }
  });
}

async function handOver(
  deps: BetaSinkDeps,
  file: Uint8Array,
  format: OriginalFormat,
  pageCount: number,
  sha256: string,
): Promise<Result<AcceptBetaOriginalAnswer>> {
  const now = deps.clock.now();
  const at = new Date(now).toISOString();
  const testBillId = newId("TestBillId");
  const consentId = newId("ContributorConsentId") as ContributorConsentId;
  const referenceCode = newBetaReferenceCode();
  const answer = await deps.store.transaction(
    "app",
    async (tx): Promise<Result<AcceptBetaOriginalAnswer & { retry: boolean }>> => {
      if (!canRegisterReal(await tx.decisionInForce())) {
        return fail("REAL_BILLS_NOT_ALLOWED", "no residency decision is in force");
      }
      const key = { sha256, testBillId, acceptedAt: at };
      const claim = await tx.claimHandoverKey(key, HANDOVER_WINDOW_MS);
      if (!claim.claimed) {
        const earlier = await earlierAnswer(tx, claim.earlier.testBillId);
        if (earlier) return ok({ ...earlier, retry: true });
        // The earlier bill is gone (redacted and checked away, or withdrawn): a new hand-over.
        await tx.replaceHandoverKey(key);
      }
      const copied = await deps.files.put(quarantineOriginalKey(testBillId, format), file, {
        contentType: format === "pdf" ? "application/pdf" : `image/${format}`,
      });
      if (!copied.ok) return copied;
      const consent: ConsentRecord = {
        contributorConsentId: consentId,
        consentKind: "beta",
        referenceCode,
        givenOn: at.slice(0, 10),
      };
      const bill: TestBillRecord = {
        testBillId,
        source: "beta",
        state: "awaiting-redaction",
        contributorConsentId: consentId,
        coverage: placeholderCoverage(format),
        registeredAt: at,
      };
      const original: BillFileRecord = {
        testBillId,
        kind: "quarantined-original",
        pageNumber: 1,
        fileFormat: format,
        sha256,
        sizeBytes: file.byteLength,
        storedAt: at,
        deleteBy: new Date(now + QUARANTINE_MS).toISOString(),
        pageCount,
        // An image original is its own page picture; a PDF's pages are drawn by the render job.
        pagesRendered: format === "pdf" ? 0 : 1,
        renderAttempts: 0,
      };
      await tx.insertConsent(consent);
      await tx.insertBill(bill);
      await tx.insertBillFile(original);
      return ok({ testBillId, referenceCode, retry: false });
    },
  );
  if (!answer.ok) {
    // The copy may have been made before the transaction failed; the orphan sweep removes it.
    return answer;
  }
  log("test-set.beta-accepted", {
    testBillId: answer.value.testBillId,
    testSetOutcome: answer.value.retry ? "retry" : "ok",
  });
  return ok({ testBillId: answer.value.testBillId, referenceCode: answer.value.referenceCode });
}

/** The earlier hand-over's answer, while its bill and consent still exist. */
async function earlierAnswer(
  tx: Parameters<Parameters<TestSetStore["transaction"]>[1]>[0],
  testBillId: TestBillId,
): Promise<AcceptBetaOriginalAnswer | undefined> {
  const bill = await tx.bill(testBillId);
  if (!bill?.contributorConsentId) return undefined;
  const consent = await tx.consent(bill.contributorConsentId);
  if (!consent || consent.consentKind !== "beta") return undefined;
  return { testBillId, referenceCode: consent.referenceCode };
}
