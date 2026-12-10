import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ReportId, SessionId } from "@/contracts/types/ids";
import type {
  BuildFindingsInput,
  BuildFindingsOutput,
  BuildReportInput,
  CheckWordingInput,
  CheckWordingResult,
  FindingsReport,
  GenerateLetterInput,
  GrievanceTimelinesInput,
  ReportContentInput,
  SetMarkInput,
} from "@/contracts/types/interfaces/units";
import type {
  ConsentedFinding,
  FirstLook,
  GeneratedLetter,
  ReportContent,
} from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import * as Ops from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { checkWording } from "@/units/findings-report/checkWording";
import { readReportContent } from "@/units/findings-report/content/contentAssembler";
import { readFirstLook } from "@/units/findings-report/content/firstLookReader";
import { operation } from "@/units/findings-report/facade/operation";
import { generateLetter } from "@/units/findings-report/letters/generateLetter";
import { setMark } from "@/units/findings-report/marks/setMark";
import type { Clock } from "@/units/findings-report/publish/deadline";
import { RevisionPublisher } from "@/units/findings-report/publish/revisionPublisher";
import type { Timeline } from "@/units/findings-report/report/ladder";
import { consentedExtract, deleteSessionData } from "@/units/findings-report/session/sessionData";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/*
 * The findings-report unit (U6), the C11 facade (contract-summary.md C11, change note CN-19; R-10).
 * Every operation checks its input with its strict contracts schema first and returns a `Result`;
 * nothing throws across the boundary. The build operations then check that the run, outcomes,
 * snapshot and bill details belong together (BR1.4) and that the session is still open (BR1.6),
 * through the RevisionPublisher. The read operations build their answer on every call; nothing is
 * cached (NFR7.4). Logs go only through the contracts allow-list logger (BR1.5).
 */

/** The one rules-access operation this unit calls (C13, through the container). */
export interface TimelinesSource {
  grievanceTimelines(
    input: GrievanceTimelinesInput,
  ): Promise<Result<readonly { step: string; days: number }[]>>;
}

/** What the findings-report unit is built with (logical-components.md FindingsReportFacade). */
export interface FindingsReportDeps {
  readonly store: ReportStore;
  readonly rulesAccess: TimelinesSource;
  /** The build deadline's clock (tests); the system clock otherwise. */
  readonly clock?: Clock;
  /** The time stamped on content, letters and marks (tests); the system time otherwise. */
  readonly now?: () => string;
}

/** The C11 findings-report unit. */
export class FindingsReportUnit implements FindingsReport {
  private readonly publisher: RevisionPublisher;
  private readonly now: () => string;

  constructor(private readonly deps: FindingsReportDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    this.publisher = new RevisionPublisher({
      store: deps.store,
      timelines: async (ruleLibraryVersion) => {
        const read = await deps.rulesAccess.grievanceTimelines({ ruleLibraryVersion });
        return read.ok ? ok(read.value as readonly Timeline[]) : read;
      },
      ...(deps.clock ? { clock: deps.clock } : {}),
    });
  }

  buildFindings(input: BuildFindingsInput): Promise<Result<BuildFindingsOutput>> {
    return operation(Ops.BuildFindingsInput, input, (i) => this.publisher.buildFindings(i));
  }

  buildReport(input: BuildReportInput): Promise<Result<{ reportId: ReportId; revision: number }>> {
    return operation(Ops.BuildReportInput, input, (i) => this.publisher.buildReport(i));
  }

  firstLook(sessionId: SessionId): Promise<Result<FirstLook>> {
    return operation(ids.SessionId, sessionId, (sid) => readFirstLook(this.deps.store, sid));
  }

  reportContent(input: ReportContentInput): Promise<Result<ReportContent>> {
    return operation(Ops.ReportContentInput, input, (i) =>
      readReportContent(this.deps.store, i, this.now),
    );
  }

  setMark(input: SetMarkInput): Promise<Result<void>> {
    return operation(Ops.SetMarkInput, input, (i) =>
      setMark(
        this.deps.store,
        { sessionId: i.sessionId, findingId: i.findingId, mark: i.mark },
        this.now,
      ),
    );
  }

  generateLetter(input: GenerateLetterInput): Promise<Result<GeneratedLetter>> {
    return operation(Ops.GenerateLetterInput, input, (i) =>
      generateLetter(this.deps.store, i, this.now),
    );
  }

  checkWording(input: CheckWordingInput): Promise<Result<CheckWordingResult>> {
    return operation(Ops.CheckWordingInput, input, async (i) => ok(checkWording(i.text)));
  }

  consentedExtract(sessionId: SessionId): Promise<Result<{ findings: ConsentedFinding[] }>> {
    return operation(ids.SessionId, sessionId, (sid) => consentedExtract(this.deps.store, sid));
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, (sid) => deleteSessionData(this.deps.store, sid));
  }

  listSessionKeyedEntities(): readonly string[] {
    return entitiesOwnedBy("findings-report");
  }
}
