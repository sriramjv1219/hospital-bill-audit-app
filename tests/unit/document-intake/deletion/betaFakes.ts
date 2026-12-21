// Fakes for the closed beta (code-generation Step 59): a sink that answers what a test scripts,
// and a consent lookup. Every byte and code is made up.
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId, TestBillId } from "@/contracts/types/ids";
import type {
  AcceptBetaOriginalAnswer,
  AcceptBetaOriginalInput,
  BetaConsentLookup,
  BetaHandoverSink,
} from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import type { BetaWiring } from "@/units/document-intake/deletion/beta";

export const CONSENT = `bcn_${"B".repeat(22)}` as BetaConsentId;
const TEST_BILL = `tbl_${"T".repeat(22)}` as TestBillId;

/** A code of the right form, different per call. */
export const codeOf = (n: number) => `SYN${String(n).padStart(7, "0")}`;

/** A sink whose answers the test sets; it counts calls and keeps no bytes. */
export class FakeSink implements BetaHandoverSink {
  calls = 0;
  sizes: number[] = [];
  answer: (call: number) => Promise<Result<AcceptBetaOriginalAnswer>> | "hang" = (n) =>
    Promise.resolve(ok({ testBillId: TEST_BILL, referenceCode: codeOf(n) }));

  acceptBetaOriginal(input: AcceptBetaOriginalInput): Promise<Result<AcceptBetaOriginalAnswer>> {
    this.calls += 1;
    this.sizes.push(input.file.byteLength);
    const answer = this.answer(this.calls);
    return answer === "hang" ? new Promise(() => undefined) : answer;
  }

  failWith(code: "INTERNAL" | "VALIDATION_FAILED" | "STORE_UNAVAILABLE"): void {
    this.answer = () => Promise.resolve(fail(code, "synthetic sink fault"));
  }
}

/** A consent lookup answering CONSENT for the sessions given, null for every other. */
export class FakeConsent implements BetaConsentLookup {
  constructor(private readonly consented: readonly SessionId[]) {}

  async betaConsentFor(sessionId: SessionId): Promise<Result<BetaConsentId | null>> {
    return ok(this.consented.includes(sessionId) ? CONSENT : null);
  }
}

/** The beta wired on, for the sessions given. */
export function betaOn(sink: FakeSink, consented: readonly SessionId[]): BetaWiring {
  return { enabled: true, sink, consent: new FakeConsent(consented) };
}
