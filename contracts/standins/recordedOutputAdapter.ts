import "server-only";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { BillReaderAdapter, ReadPageAdapterInput } from "@/contracts/types/interfaces/c6";
import type { PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { ReadPageAdapterInput as ReadPageAdapterInputSchema } from "@/contracts/server/schemas/operations";
import { operation } from "@/contracts/standins/operation";
import { RECORDINGS, type Recording } from "@/contracts/standins/recordings";

/** The adapter's name, as listed on the build profile's allow-list (NFR19.1). */
export const RECORDED_OUTPUT_ADAPTER_NAME = "recorded-output";

/**
 * The recorded-output bill-reader adapter (C3): the only adapter tests and the skeleton
 * wire (BR9.4, BR10.3). It answers from recordings keyed by the SHA-256 of the page bytes:
 * a recorded reading, `READ_REJECTED` for the fixture marked to fail, and `READ_REJECTED`
 * ("no recording") for any other page. It never logs or stores page content (BR9.1) and
 * returns values as printed (BR9.3).
 */
export class RecordedOutputAdapter implements BillReaderAdapter {
  readonly name = RECORDED_OUTPUT_ADAPTER_NAME;
  readonly schemaVersion = 1 as const;

  constructor(private readonly recordings: Readonly<Record<string, Recording>> = RECORDINGS) {}

  readPage(input: ReadPageAdapterInput): Promise<Result<PageReading>> {
    return operation(ReadPageAdapterInputSchema, input, async ({ pageImage, pageNumber }) => {
      const digest = createHash("sha256").update(pageImage).digest("hex");
      const recording = Object.hasOwn(this.recordings, digest)
        ? this.recordings[digest]
        : undefined;
      if (!recording) return fail("READ_REJECTED", "no recording");
      if (recording.kind === "rejected")
        return fail("READ_REJECTED", "recording marks this page as rejected");
      return ok({ ...recording.reading, pageNumber });
    });
  }
}
