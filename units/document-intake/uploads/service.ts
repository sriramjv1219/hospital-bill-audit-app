// The document-intake service (C8, C6 SessionDataOwner; code-generation Step 17): the record
// store, the temporary file store, the renderer client (with its permits) and the arrival log,
// composed behind the contract. Every operation checks its input against its strict schema
// (VALIDATION_FAILED on any mismatch), answers by state, turns an unexpected fault into INTERNAL
// (logged without its message) and writes one call line, labelled `probe` for the external probe's
// session (R-06). Group 3 added the unlock, the reading operations and the skip; Group 4 the full
// release with the beta hand-over, session deletion, the beta reference codes and the probe mark.
import "@/units/document-intake/boundary";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type {
  BetaReferenceCodes,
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
import { checkChunk } from "@/units/document-intake/uploads/check";
import { completeFile } from "@/units/document-intake/uploads/complete";
import { NameMatches, type IntakeDeps } from "@/units/document-intake/uploads/context";
import { listFiles } from "@/units/document-intake/uploads/list";
import { unlockPdf } from "@/units/document-intake/uploads/unlock";
import { removeFile } from "@/units/document-intake/uploads/remove";
import { deleteSessionData } from "@/units/document-intake/deletion/session";
import {
  billModelInputs,
  recordBillModelResults,
} from "@/units/document-intake/reading/billModelInputs";
import { keepFile, setDocumentType } from "@/units/document-intake/types/setDocumentType";
import { releaseOriginal } from "@/units/document-intake/deletion/release";
import {
  betaReferenceCodes,
  confirmBetaReferenceCodesShown,
  markProbeSession,
} from "@/units/document-intake/deletion/codes";
import { ProbeSessions } from "@/units/document-intake/telemetry/probe";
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

  /** Which sessions are the external probe's, as this process knows them (R-06). */
  readonly probes: ProbeSessions;

  constructor(private readonly deps: IntakeDeps) {
    registerDocumentIntakeLabels();
    this.probes = new ProbeSessions(deps.store);
  }

  /** The session a call names, when its input was valid. */
  private static sessionOf(input: unknown): SessionId | undefined {
    if (typeof input === "string") return input as SessionId;
    if (typeof input === "object" && input !== null && "sessionId" in input) {
      return (input as { sessionId: SessionId }).sessionId;
    }
    return undefined;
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
    const sessionId = input.ok ? IntakeService.sessionOf(input.value) : undefined;
    const probe = sessionId ? await this.probes.isProbe(sessionId) : false;
    logCall(operation, answer.result, this.deps.clock.now() - startedAt, answer.waited, probe);
    if (sessionId && operation === "deleteSessionData" && answer.result.ok) {
      this.probes.forget(sessionId);
    }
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

  /** Answers as `appendChunk` would, storing no bytes (session-privacy R-12). */
  checkChunk(input: unknown): Promise<Result<void>> {
    return this.call("checkChunk", Ops.CheckChunkInput, input, async (i) =>
      answered(await checkChunk(this.deps, i)),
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

  /** The registry entries this owner deletes (BR5.3; code-generation Step 51). */
  listSessionKeyedEntities(): readonly string[] {
    return ["UploadedFile", "UploadedDocument", "IntakeRateCount", "DocumentChecklist"];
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

  betaReferenceCodes(sessionId: SessionId): Promise<Result<BetaReferenceCodes>> {
    return this.call("betaReferenceCodes", ids.SessionId, sessionId, async (sid) =>
      answered(await betaReferenceCodes(this.deps, sid)),
    );
  }

  confirmBetaReferenceCodesShown(input: unknown): Promise<Result<void>> {
    return this.call(
      "confirmBetaReferenceCodesShown",
      Ops.ConfirmBetaReferenceCodesShownInput,
      input,
      async (i) => answered(await confirmBetaReferenceCodesShown(this.deps, i)),
    );
  }

  markProbeSession(sessionId: SessionId): Promise<Result<void>> {
    return this.call("markProbeSession", Ops.MarkProbeSessionInput, sessionId, async (sid) => {
      const marked = await markProbeSession(this.deps, sid);
      if (marked.ok) this.probes.remember(sid, true);
      return answered(marked);
    });
  }
}
