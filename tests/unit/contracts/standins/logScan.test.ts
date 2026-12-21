// Step 10: the log-scan test (NFR8.1, NFR8.4; BR1.4, BR3.4, BR9.1, BR10.3). Synthetic bill
// text, a synthetic password, session IDs and amounts are pushed through every failure path
// of every stand-in; none of them may appear in log output, alerts or any Result's reason.
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { BillReaderAdapter, SessionDataOwner } from "@/contracts/types/interfaces/c6";
import { fail } from "@/contracts/server/errors/result";
import { BILL_READER_POLICY } from "@/contracts/server/retry/policies";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { captureLogs } from "../harness/logCapture";
import {
  BILL_ANALYSIS,
  CASE_PROCESSING,
  DOCUMENT_INTAKE,
  FEEDBACK_INSIGHTS,
  FINDINGS_REPORT,
  SESSION_PRIVACY,
} from "../harness/operationTables";
import { openSession, processAll, readFixture, testContainer, upload } from "../harness/standIns";

/** Fixed synthetic probes, searched for in every capture. */
const PROBES = {
  billText: "Room charges, general ward",
  hospital: "Sample Care Hospital (synthetic)",
  patient: "Synthetic Patient Asha Example",
  password: "synthetic-pdf-password-1234",
  amountPrinted: "-450.00",
  amountTotal: "8,270.00",
  amountPaise: "750000",
};

describe("log scan", () => {
  it("finds no probe in any log line, alert or reason across every failure path", async () => {
    const logs = captureLogs();
    const reasons: string[] = [];
    const sessionIds: SessionId[] = [];
    const keep = async <T>(promise: Promise<Result<T>>) => {
      const result = await promise;
      if (!result.ok) reasons.push(result.error.reason);
      return result;
    };

    // A faulty adapter whose error carries probes, and an owner that keeps failing once.
    const faulty: BillReaderAdapter = {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => {
        throw new Error(`${PROBES.billText} ${PROBES.patient} ${PROBES.amountTotal}`);
      },
    };
    let failOnce = 6;
    const wrapOwner = (unit: string, owner: SessionDataOwner): SessionDataOwner => ({
      listSessionKeyedEntities: () => owner.listSessionKeyedEntities(),
      deleteSessionData: async (sid) =>
        unit === "bill-analysis" && failOnce-- > 0
          ? fail("STORE_UNAVAILABLE", "synthetic outage")
          : owner.deleteSessionData(sid),
    });
    const env = await testContainer({ wrapOwner });
    // Shortened waits; the real backoff timings are covered by the retry tests.
    const fastReader = { ...BILL_READER_POLICY, backoffMs: [1, 1, 1], jitterMs: 0 };
    const faultyEnv = await testContainer({ adapter: faulty, readerPolicy: fastReader });
    try {
      const { c } = env;
      const sessionId = await openSession(c);
      sessionIds.push(sessionId);
      const garbageSession = PROBES.patient as SessionId;

      // Garbage inputs carrying probes, to every operation that takes input.
      const garbage = {
        sessionId,
        fileName: PROBES.billText,
        password: PROBES.password,
        note: PROBES.patient,
      };
      const tables: [object, Record<string, boolean>][] = [
        [c.sessionPrivacy, SESSION_PRIVACY],
        [c.documentIntake, DOCUMENT_INTAKE],
        [c.billAnalysis, BILL_ANALYSIS],
        [c.caseProcessing, CASE_PROCESSING],
        [c.findingsReport, FINDINGS_REPORT],
        [c.feedbackInsights, FEEDBACK_INSIGHTS],
      ];
      for (const [unit, table] of tables) {
        const ops = unit as Record<string, (input: unknown) => Promise<Result<unknown>>>;
        for (const name of Object.keys(table)) {
          if (
            name === "deleteSessionData" ||
            name === "endSession" ||
            name === "discardEverything"
          ) {
            await keep(ops[name].call(unit, garbageSession));
            continue;
          }
          await keep(ops[name].call(unit, garbage));
          await keep(ops[name].call(unit, garbageSession));
        }
      }

      // The password path: the stand-in refuses passwords outright (NFR8.4).
      await keep(
        c.documentIntake.unlockPdf({
          sessionId,
          fileId: "fil_AAAAAAAAAAAAAAAAAAAAAA" as FileId,
          password: PROBES.password,
        }),
      );

      // Upload failure paths: limits, offsets, checksum.
      await keep(
        c.documentIntake.announceFile({
          sessionId,
          fileName: PROBES.patient,
          sizeBytes: 25_000_001,
          sha256: "a".repeat(64),
          mediaType: "application/pdf",
          groupingKey: "g1",
        }),
      );
      const bill = await readFixture("skeleton-bill.pdf");
      const announced = await c.documentIntake.announceFile({
        sessionId,
        fileName: PROBES.billText,
        sizeBytes: bill.byteLength,
        sha256: "0".repeat(64),
        mediaType: "application/pdf",
        groupingKey: "g1",
      });
      const fileId = announced.ok ? announced.value.fileId : ("" as FileId);
      await keep(c.documentIntake.appendChunk({ sessionId, fileId, offset: 9, bytes: bill }));
      await keep(c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: bill }));
      await keep(c.documentIntake.completeFile({ sessionId, fileId }));

      // A full journey with each fixture, then a failed and a resumed deletion.
      await upload(c, sessionId, bill);
      await upload(c, sessionId, await readFixture("skeleton-bill-fail.pdf"));
      await processAll(c, sessionId);
      await keep(
        c.billAnalysis.runChecks({ sessionId: await openSession(c), snapshot: STUB_RULE_SNAPSHOT }),
      );
      await keep(c.sessionPrivacy.endSession({ sessionId, reason: "finished" }));
      await c.sessionPrivacy.idleSweep.run();
      await keep(c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: bill }));
      await keep(c.sessionPrivacy.resolveSession({ cookieValue: sessionId }));

      // A reader that throws with probes in its message (INTERNAL faults with stack traces).
      const faultySession = await openSession(faultyEnv.c);
      sessionIds.push(faultySession);
      await upload(faultyEnv.c, faultySession, bill);
      await processAll(faultyEnv.c, faultySession);
      await keep(faultyEnv.c.sessionPrivacy.discardEverything(faultySession));
    } finally {
      logs.stop();
      await env.cleanup();
      await faultyEnv.cleanup();
    }

    const everything = `${logs.raw()}\n${reasons.join("\n")}`;
    expect(logs.lines().length).toBeGreaterThan(20);
    expect(logs.lines().some((line) => typeof line.stack === "string")).toBe(true);
    expect(logs.alerts().length).toBeGreaterThan(0);
    for (const probe of [...Object.values(PROBES), ...sessionIds]) {
      expect(everything).not.toContain(probe);
    }
  });
});
