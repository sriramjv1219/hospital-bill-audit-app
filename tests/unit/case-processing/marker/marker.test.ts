// The marker test, in-memory form (code-generation Step 53; NFR8.1, NFR8.5, NFR7.10, NFR20.2;
// cicd-pipeline stage 7). A synthetic bill whose page readings, printed title, file name and the
// other units' failure reasons all carry a marker runs through a full job, a failed step, a retry
// and a worker kill (a lost lease taken over by the lease check). Afterwards the marker is in no
// record of the store, no log line, gauge, alert or error answer, and no file under the temporary
// folder. The two-process form is tests/db/case-processing/marker.test.ts. Synthetic data only.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { progress } from "@/units/case-processing/operations/progress";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import { Gauges } from "@/units/case-processing/worker/gauges";
import { captureLogs, checkerHarness } from "../worker/workerHarness";

/** A fresh marker for this run; it appears in nothing the test commits. */
const MARKER = `MRK${newId("JobId").slice("job_".length, "job_".length + 12)}`;

/** Every value the in-memory store holds, Maps and Sets included, as text. */
function storeText(store: object): string {
  return JSON.stringify(store, (_key, value: unknown) =>
    value instanceof Map ? [...value.entries()] : value instanceof Set ? [...value] : value,
  );
}

let logs: ReturnType<typeof captureLogs>;
let tmp: string;
let savedTmp: string | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  logs = captureLogs();
  savedTmp = process.env.TMPDIR;
  tmp = mkdtempSync(path.join(tmpdir(), "cp-marker-"));
  process.env.TMPDIR = tmp;
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
  if (savedTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = savedTmp;
  rmSync(tmp, { recursive: true, force: true });
});

describe("the marker test, in-memory form (NFR8.1, NFR8.5)", () => {
  it("leaves the marker in no record, log line, gauge, alert, error or temporary file", async () => {
    const c = checkerHarness();
    const handed: string[] = [];
    const answers: Result<unknown>[] = [];
    // The other units hand the marker back in every free-text place they have.
    const readPage = c.units.analysis.readPage.bind(c.units.analysis);
    c.units.analysis.readPage = async (input) => {
      const read = await readPage(input);
      handed.push("readPage");
      return read.ok
        ? ok({
            ...read.value,
            printedTitle: `${MARKER} Final Bill`,
            fileName: `${MARKER}.pdf`,
          } as never)
        : read;
    };
    let billModelFailures = 0;
    const buildBillModel = c.units.analysis.buildBillModel.bind(c.units.analysis);
    c.units.analysis.buildBillModel = async (input) => {
      if (billModelFailures > 0) {
        billModelFailures -= 1;
        handed.push("buildBillModel");
        return fail("INTERNAL", `${MARKER} could not join the pages of ${MARKER}.pdf`);
      }
      return buildBillModel(input);
    };
    c.units.analysis.reportDetails = async () => {
      handed.push("reportDetails");
      return ok({ hospitalName: `${MARKER} Hospital`, patientName: MARKER } as never);
    };

    // 1. A full job.
    await c.start("read");
    expect((await c.runNext()).state).toBe("completed");
    // 2. A failed step: the bill model fails with the marker in its reason.
    billModelFailures = 1;
    await c.start("bill-model");
    const failed = await c.runNext();
    expect(failed).toMatchObject({ state: "failed", failureCode: "STEP_FAILED" });
    // 3. The retry.
    answers.push(await retryJob(c.operations, c.sessionId));
    expect((await c.runNext()).state).toBe("completed");
    // 4. A worker kill during the checks: the lease runs out and the lease check takes over.
    await c.killedAt("checks", { from: "checks" });
    c.expire();
    await c.checker.check();
    expect((await c.runNext()).state).toBe("completed");
    answers.push(await progress(c.operations, c.sessionId));
    answers.push(await retryJob(c.operations, c.sessionId));
    await new Gauges({ store: c.store, settings: c.settings, holder: "w-marker" }).send();

    expect(handed).toEqual(expect.arrayContaining(["readPage", "buildBillModel", "reportDetails"]));
    expect(logs.lines.length).toBeGreaterThan(10);
    expect(logs.events("case-processing.queue")).toHaveLength(1);
    expect(storeText(c.store)).not.toContain(MARKER);
    expect(logs.lines.join("\n")).not.toContain(MARKER);
    expect(JSON.stringify(answers)).not.toContain(MARKER);
    expect(readdirSync(tmp)).toEqual([]);
  });
});
