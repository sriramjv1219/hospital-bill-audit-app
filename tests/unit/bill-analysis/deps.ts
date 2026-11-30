// Builds the bill-analysis parts for a test: an in-memory store, a key ring with a throwaway
// key, the vault, and a code-tests gateway over the recorded-output adapter with the generated
// synthetic recordings. Each test gets its own; nothing is shared between files.
import type { Result } from "@/contracts/types/errors";
import type { BillReaderAdapter } from "@/contracts/types/interfaces/c6";
import { newId } from "@/contracts/server/ids/newId";
import { BILL_READER_POLICY } from "@/contracts/server/retry/policies";
import {
  DEFAULT_ANALYSIS_SETTINGS,
  type AnalysisSettings,
} from "@/units/bill-analysis/model/settings";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { ReaderGateway, type ReaderEngine } from "@/units/bill-analysis/reading/gateway";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { recordingsFromFile, type Recording } from "@/units/bill-analysis/reading/recordings";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import { IdentifierVault } from "@/units/bill-analysis/vault/identifierVault";
import { KeyRing } from "@/units/bill-analysis/vault/keyRing";
import { InMemorySecretStore } from "@/units/bill-analysis/vault/secretStore";
import { readFileSync } from "node:fs";
import path from "node:path";
import { FIXTURES, throwawayKey } from "./helpers";

export const FAST_READER = { ...BILL_READER_POLICY, backoffMs: [1, 1, 1], jitterMs: 0 };

/** The generated synthetic recordings, plus the probe pages' recordings. */
export function generatedRecordings(): Record<string, Recording> {
  const main = recordingsFromFile(
    JSON.parse(readFileSync(path.join(FIXTURES, "recordings.json"), "utf8")),
  );
  const probe = recordingsFromFile(
    JSON.parse(
      readFileSync(
        path.join(FIXTURES, "../../../../units/bill-analysis/probe/probe-recordings.json"),
        "utf8",
      ),
    ),
  );
  if (!main.ok || !probe.ok) throw new Error("generated recordings are invalid");
  return { ...main.value, ...probe.value };
}

export async function keyRing(store: InMemoryBillAnalysisStore) {
  const secretStore = new InMemorySecretStore([
    { keyId: "key_test", material: throwawayKey(), activatesAt: "2026-01-01T00:00:00Z" },
  ]);
  const ring = await KeyRing.start({ secretStore, usage: store });
  if (!ring.ok) throw new Error("key ring did not start");
  return ring.value;
}

export function gatewayOver(engine: ReaderEngine | BillReaderAdapter): ReaderGateway {
  const approved = loadApprovedReaders();
  if (!approved.ok) throw new Error("approved list invalid");
  const gw = ReaderGateway.create({
    tier: "code-tests",
    approved: approved.value,
    readers: ["recorded-output"],
    engine: engine as ReaderEngine,
    retryPolicy: FAST_READER,
  });
  if (!gw.ok) throw new Error(gw.error.reason);
  return gw.value;
}

export interface TestParts {
  readonly store: InMemoryBillAnalysisStore;
  readonly vault: IdentifierVault;
  readonly ring: KeyRing;
  readonly gateway: ReaderGateway;
  readonly settings: AnalysisSettings;
}

/** Fresh parts; `engine` replaces the recorded-output adapter (for failure paths). */
export async function testParts(engine?: ReaderEngine): Promise<TestParts> {
  const store = new InMemoryBillAnalysisStore();
  const ring = await keyRing(store);
  return {
    store,
    ring,
    vault: new IdentifierVault(ring),
    gateway: gatewayOver(engine ?? new RecordedOutputAdapter(generatedRecordings())),
    settings: DEFAULT_ANALYSIS_SETTINGS,
  };
}

/** A recorded-output engine that answers `answer` for every page. */
export function answering(answer: () => Promise<Result<unknown>>): ReaderEngine {
  return { name: "recorded-output", readPage: answer };
}

export function pageInput(
  parts: TestParts,
  pageImage: Uint8Array,
  overrides: Record<string, unknown> = {},
) {
  return {
    sessionId: newId("SessionId"),
    fileId: newId("FileId"),
    pageId: newId("PageId"),
    pageNumber: 1,
    pageImage,
    documentType: "final-bill",
    adapter: parts.gateway,
    ...overrides,
  };
}
