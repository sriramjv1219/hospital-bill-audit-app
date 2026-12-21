// The document-intake service (C8, C6 SessionDataOwner; code-generation Step 17): the record
// store, the temporary file store, the renderer client (with its permits) and the arrival log,
// composed behind the contract. Every operation checks its input against its strict schema
// (VALIDATION_FAILED on any mismatch), answers by state, turns an unexpected fault into INTERNAL
// (logged without its message) and writes one call line. Group 3 added the unlock, the reading
// operations, the skip and the first form of the release; the beta operations follow in Group 4.
import "@/units/document-intake/boundary";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type {
  BillModelInputs,
  DocumentIntake,
  FileListing,
  PageToProcess,
} from "@/contracts/types/interfaces/units";
import type { Checklist } from "@/contracts/types/shapes";
import { internal } from "@/contracts/server/errors/result";
import { logFault } from "@/contracts/server/log/logger";
import * as Ops from "@/contracts/server/schemas/operations";
import { parseInput } from "@/contracts/server/schemas/parse";
import { ids } from "@/contracts/server/schemas/primitives";
import {
  logCall,
  registerDocumentIntakeLabels,
  type IntakeOperation,
} from "@/units/document-intake/telemetry/events";
import { announceFile, checklistOf, setBillStage } from "@/units/document-intake/uploads/announce";
import { appendChunk, receivedOffset } from "@/units/document-intake/uploads/chunks";
import { completeFile } from "@/units/document-intake/uploads/complete";
import { NameMatches, type IntakeDeps } from "@/units/document-intake/uploads/context";
import { listFiles } from "@/units/document-intake/uploads/list";
import { unlockPdf } from "@/units/document-intake/uploads/unlock";
import { deleteSessionData, removeFile } from "@/units/document-intake/uploads/remove";
import {
  billModelInputs,
  recordBillModelResults,
} from "@/units/document-intake/reading/billModelInputs";
import { keepFile, setDocumentType } from "@/units/document-intake/types/setDocumentType";
import { releaseOriginal } from "@/units/document-intake/deletion/release";
import { pageImage, pagesToProcess } from "@/units/document-intake/reading/pages";
import { recordReadResults, skipReupload } from "@/units/document-intake/reading/results";

/** What an operation body answers: its result, and whether it waited for a cut under way. */
interface Answered<T> {
  readonly result: Result<T>;
  readonly waited: boolean;
}

const answered = <T>(result: Result<T>): Answered<T> => ({ result, waited: false });

/** The document-intake service. */
export class IntakeService implements DocumentIntake {
  /** File-name matches, from announce to completion, in this process's memory only (BR6.2). */
  readonly names = new NameMatches();

  constructor(private readonly deps: IntakeDeps) {
    registerDocumentIntakeLabels();
  }

  private async call<S extends z.ZodType, T>(
    operation: IntakeOperation,
    schema: S,
    raw: unknown,
    body: (input: z.output<S>) => Promise<Answered<T>>,
  ): Promise<Result<T>> {
    const startedAt = this.deps.clock.now();
    let answer: Answered<T>;
    const input = parseInput(schema, raw);
    if (!input.ok) {
      answer = answered(input);
    } else {
      try {
        answer = await body(input.value);
      } catch (error) {
        logFault("unit.fault", error);
        answer = answered(internal());
      }
    }
    logCall(operation, answer.result, this.deps.clock.now() - startedAt, answer.waited);
    return answer.result;
  }

  setBillStage(input: unknown): Promise<Result<void>> {
    return this.call("setBillStage", Ops.SetBillStageInput, input, async (i) =>
      answered(await setBillStage(this.deps, i)),
    );
  }

  checklist(sessionId: SessionId): Promise<Result<Checklist>> {
    return this.call("checklist", ids.SessionId, sessionId, async (sid) =>
      answered(await checklistOf(this.deps, sid)),
    );
  }

  announceFile(input: unknown): Promise<Result<{ fileId: FileId; chunkSize: number }>> {
    return this.call("announceFile", Ops.AnnounceFileInput, input, async (i) =>
      answered(await announceFile(this.deps, this.names, i)),
    );
  }

  listFiles(sessionId: SessionId): Promise<Result<FileListing>> {
    return this.call("listFiles", ids.SessionId, sessionId, async (sid) =>
      answered(await listFiles(this.deps, sid)),
    );
  }

  receivedOffset(input: unknown): Promise<Result<{ offset: number }>> {
    return this.call("receivedOffset", Ops.FileRefInput, input, async (i) =>
      answered(await receivedOffset(this.deps, i)),
    );
  }

  appendChunk(input: unknown): Promise<Result<void>> {
    return this.call("appendChunk", Ops.AppendChunkInput, input, async (i) =>
      answered(await appendChunk(this.deps, i)),
    );
  }

  completeFile(input: unknown): Promise<Result<void>> {
    return this.call("completeFile", Ops.FileRefInput, input, (i) =>
      completeFile(this.deps, this.names, i),
    );
  }

  removeFile(input: unknown): Promise<Result<{ removed: true }>> {
    return this.call("removeFile", Ops.FileRefInput, input, (i) =>
      removeFile(this.deps, this.names, i),
    );
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return this.call("deleteSessionData", ids.SessionId, sessionId, async (sid) =>
      answered(await deleteSessionData(this.deps, this.names, sid)),
    );
  }

  listSessionKeyedEntities(): readonly string[] {
    return ["UploadedFile", "DocumentChecklist"];
  }

  setDocumentType(input: unknown): Promise<Result<void>> {
    return this.call("setDocumentType", Ops.SetDocumentTypeInput, input, async (i) =>
      answered(await setDocumentType(this.deps, i)),
    );
  }

  keepFile(input: unknown): Promise<Result<void>> {
    return this.call("keepFile", Ops.FileRefInput, input, async (i) =>
      answered(await keepFile(this.deps, i)),
    );
  }

  billModelInputs(sessionId: SessionId): Promise<Result<BillModelInputs>> {
    return this.call("billModelInputs", ids.SessionId, sessionId, async (sid) =>
      answered(await billModelInputs(this.deps, sid)),
    );
  }

  recordBillModelResults(input: unknown): Promise<Result<void>> {
    return this.call("recordBillModelResults", Ops.RecordBillModelResultsInput, input, async (i) =>
      answered(await recordBillModelResults(this.deps, i)),
    );
  }

  unlockPdf(input: unknown): Promise<Result<void>> {
    return this.call("unlockPdf", Ops.UnlockPdfInput, input, (i) =>
      unlockPdf(this.deps, this.names, i),
    );
  }

  pagesToProcess(sessionId: SessionId): Promise<Result<PageToProcess[]>> {
    return this.call("pagesToProcess", ids.SessionId, sessionId, async (sid) =>
      answered(await pagesToProcess(this.deps, sid)),
    );
  }

  pageImage(input: unknown): Promise<Result<Uint8Array>> {
    return this.call("pageImage", Ops.PageRefInput, input, async (i) =>
      answered(await pageImage(this.deps, i)),
    );
  }

  recordReadResults(input: unknown): Promise<Result<void>> {
    return this.call("recordReadResults", Ops.RecordReadResultsInput, input, async (i) =>
      answered(await recordReadResults(this.deps, i)),
    );
  }

  skipReupload(input: unknown): Promise<Result<void>> {
    return this.call("skipReupload", Ops.SkipReuploadInput, input, async (i) =>
      answered(await skipReupload(this.deps, i)),
    );
  }

  releaseOriginal(input: unknown): Promise<Result<{ deleted: true }>> {
    return this.call("releaseOriginal", Ops.FileRefInput, input, (i) =>
      releaseOriginal(this.deps, i),
    );
  }
}
