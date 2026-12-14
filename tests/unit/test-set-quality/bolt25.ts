// Helpers of the Bolt 25 unit tests (code-generation Step 35): the harness with the beta setting
// on, one fake clock shared by the unit and the file area, and synthetic beta hand-overs. Every
// original here is a committed synthetic fixture or made-up bytes carrying SYNTHETIC_NOTICE.
import type { BetaConsentId, TestBillId } from "@/contracts/types/ids";
import { SYNTHETIC_NOTICE } from "@/contracts/server/vocabulary/testSet";
import { InMemoryObjectStore, type TestSetQualityDeps } from "@/units/test-set-quality";
import { FakeClock, type Harness } from "./harness";
import { decide, fixture, OPS_A, scenario, syntheticBill } from "./scenario";

export const BETA_CONSENT = "bcn_SYNTHETICBETAAAAAAAAAA" as BetaConsentId;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The harness whose unit and file area share `clock`; beta on unless told otherwise. */
export function bolt25Scenario(
  options: {
    readonly betaEnabled?: boolean;
    readonly storeClosed?: boolean;
    readonly overrides?: Partial<TestSetQualityDeps>;
  } = {},
): Harness {
  const clock = new FakeClock();
  const files = new InMemoryObjectStore({ now: () => clock.now() });
  const h = scenario({
    files,
    usage: files,
    clock,
    betaEnabled: options.betaEnabled ?? true,
    ...(options.storeClosed ? { storeClosed: true } : {}),
    ...options.overrides,
  });
  return { ...h, clock, files };
}

/** Made-up JPEG bytes: the signature, then the synthetic notice. */
export function syntheticJpeg(): Uint8Array {
  const text = new TextEncoder().encode(SYNTHETIC_NOTICE);
  const out = new Uint8Array(3 + text.byteLength);
  out.set([0xff, 0xd8, 0xff]);
  out.set(text, 3);
  return out;
}

/** The synthetic originals by format. */
export const ORIGINALS = {
  pdf: () => fixture("pages/two-page.pdf"),
  png: () => fixture("pages/page-01.png"),
  jpeg: syntheticJpeg,
};

/** Hands a synthetic original over through the sink; throws when refused. */
export async function handOver(
  h: Harness,
  file: Uint8Array = ORIGINALS.png(),
): Promise<{ testBillId: TestBillId; referenceCode: string }> {
  const answer = await h.unit.acceptBetaOriginal({
    file,
    documentType: "bill",
    betaConsentId: BETA_CONSENT,
  });
  if (!answer.ok) throw new Error(`hand-over: ${answer.error.code}`);
  return answer.value;
}

/** The harness with a residency decision in force. */
export async function decided(
  options: Parameters<typeof bolt25Scenario>[0] = {},
): Promise<Harness> {
  const h = bolt25Scenario(options);
  await decide(h);
  return h;
}

/** Registers the 40-bill synthetic set (BR1.5) and answers its bill IDs. */
export async function syntheticSet(h: Harness): Promise<TestBillId[]> {
  const bills = Array.from({ length: 40 }, (_, i) => syntheticBill(i));
  const answer = await h.unit.registerSyntheticSet({
    staffId: OPS_A,
    manifest: {
      schemaVersion: 1 as const,
      notice: SYNTHETIC_NOTICE,
      testBillIds: bills.map((b) => b.testBillId),
    },
    bills,
  });
  if (!answer.ok) throw new Error(`synthetic set: ${answer.error.code}`);
  return bills.map((b) => b.testBillId);
}
