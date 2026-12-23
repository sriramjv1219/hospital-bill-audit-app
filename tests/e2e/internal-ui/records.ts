// The synthetic records the internal-ui page checks open (code-generation Step 18; cicd-pipeline
// section 2, review R-02). Made through C2 inside the internal-ui specs, once per run and only for
// the built pages that need them, never in a global set-up, so no other spec sees them. None is a
// quarantined bill or a beta reference code. Every value is invented.
import { expect, type Page } from "@playwright/test";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A made-up ID with the given prefix, new on every run. */
export function syntheticId(prefix: string): string {
  const pick = () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return `${prefix}_${Array.from({ length: 22 }, pick).join("")}`;
}

const hex64 = () =>
  Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

const COVERAGE = {
  documentFormat: "pdf",
  captureQuality: "digital",
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  hasDischargeSummary: true,
};

const origin = (page: Page) => ({ Origin: new URL(page.url()).origin });

/**
 * The first check `GET rules/checks` lists; fails if the list is empty. The skeleton library stores
 * no check until a declaration sync has run (a step-up action), so the first check page (Group 2,
 * Step 20) runs that sync first; until then this maker is not called.
 */
export async function checkRecord(page: Page): Promise<string> {
  const answer = await page.request.get("/internal/api/rules/checks");
  expect(answer.status()).toBe(200);
  const body = (await answer.json()) as {
    rows?: { checkId: string }[];
    checks?: { checkId: string }[];
  };
  const first = (body.rows ?? body.checks ?? [])[0];
  expect(first, "GET rules/checks listed no check").toBeDefined();
  return first!.checkId;
}

/**
 * A proposed change: one synthetic reference-item add. Reference items are edited by a domain
 * admin, so the maker page is signed in as the admin account (ops and domain-admin).
 */
export async function changeRecord(page: Page): Promise<string> {
  const listed = await page.request.get("/internal/api/accounts");
  expect(listed.status()).toBe(200);
  const { rows } = (await listed.json()) as { rows: { accountId: string; displayName: string }[] };
  const owner = rows.find((r) => r.displayName === "Synthetic E2E Admin")?.accountId;
  expect(owner, "the admin account is not listed").toBeDefined();
  const answer = await page.request.post("/internal/api/rules/changes", {
    headers: origin(page),
    data: {
      why: "Synthetic end-to-end change, never approved.",
      source: "SYNTHETIC - NOT REAL DATA",
      edits: [
        {
          targetType: "reference-item",
          targetKey: `gst-rate/e2e-${syntheticId("x").slice(2, 12).toLowerCase()}`,
          operation: "add",
          after: {
            value: { rate: 0.05 },
            source: "SYNTHETIC - NOT REAL DATA",
            effectiveFrom: "2026-01-01",
            owner,
            reviewDate: "2027-01-01",
          },
        },
      ],
    },
  });
  expect(answer.status(), await answer.text()).toBe(202);
  return ((await answer.json()) as { changeId: string }).changeId;
}

/**
 * A registered synthetic test bill. cicd-pipeline section 2 also uploads one synthetic page, but the
 * end-to-end server refuses page uploads with REAL_BILLS_NOT_ALLOWED while no residency decision is
 * in force, and a decision cannot be recorded in production (NFR7.12); the bill pages built in
 * Group 3 therefore start from a bill with no pages (listed for the founder at the Group 1 review).
 */
export async function testBillRecord(page: Page): Promise<string> {
  const testBillId = syntheticId("tbl");
  const registered = await page.request.post("/internal/api/test-bills", {
    headers: origin(page),
    data: {
      source: "synthetic",
      testBillId,
      coverage: COVERAGE,
      answerKey: { fingerprint: hex64(), generatorVersion: "accuracy-gen-1" },
    },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  return testBillId;
}

/** A synthetic accuracy run imported from a made-up C5 file naming one synthetic bill. */
export async function runRecord(page: Page, testBillId: string): Promise<string> {
  const file = {
    schemaVersion: 1,
    runId: `run-e2e-${syntheticId("r").slice(2, 14)}`,
    ranAt: new Date(Date.now() - 60_000).toISOString(),
    readerName: "synthetic-reader",
    readerVersion: "1.0.0",
    promptOrModelVersion: "p1",
    ruleLibraryVersion: "1.2026-01-01",
    referenceDataVersions: { nppa: "2026-11" },
    serviceApproved: false,
    perBill: [{ testBillId, lineAccuracy: 0.97, format: "pdf" }],
    lineAccuracyPdf: 0.97,
    lineAccuracyPhoto: 0.91,
    perCheck: [],
    coverage: {
      byState: { kerala: 1 },
      byHospitalType: { private: 1 },
      byProcedure: { appendectomy: 1 },
      byFormat: { pdf: 1 },
      byCaptureQuality: { digital: 1 },
    },
  };
  const answer = await page.request.post("/internal/api/accuracy-runs", {
    headers: origin(page),
    data: file,
  });
  expect(answer.status(), await answer.text()).toBe(201);
  return ((await answer.json()) as { accuracyRunId: string }).accuracyRunId;
}

/**
 * The path values of each slot, made lazily: only the slots a checked page needs. The records are
 * made on their own page, signed in as the admin account (ops and domain-admin, which every maker
 * needs), opened only when a slot is first asked for, so a page with no slot makes nothing.
 */
export class Records {
  private readonly made = new Map<string, Promise<string>>();
  private maker: Promise<Page> | undefined;

  constructor(private readonly openMaker: () => Promise<Page>) {}

  private page(): Promise<Page> {
    this.maker ??= this.openMaker();
    return this.maker;
  }

  private once(slot: string, make: (page: Page) => Promise<string>): Promise<string> {
    let value = this.made.get(slot);
    if (!value) {
      value = this.page().then(make);
      this.made.set(slot, value);
    }
    return value;
  }

  /** The values for every `{slot}` of `pattern`. */
  async valuesFor(pattern: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [, slot] of pattern.matchAll(/\{(\w+)\}/g)) {
      out[slot!] = await this.value(slot!);
    }
    return out;
  }

  private value(slot: string): Promise<string> {
    switch (slot) {
      case "checkId":
        return this.once(slot, checkRecord);
      case "changeId":
        return this.once(slot, changeRecord);
      case "testBillId":
        return this.once(slot, testBillRecord);
      case "runId":
        return this.once(slot, async (page) => runRecord(page, await this.value("testBillId")));
      default:
        return Promise.reject(new Error(`no record maker for {${slot}}`));
    }
  }
}
