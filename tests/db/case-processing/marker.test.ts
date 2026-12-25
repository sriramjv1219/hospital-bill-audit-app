// The marker test, two-process form (code-generation Step 53; NFR8.1, NFR8.5, NFR7.10, NFR20.2;
// cicd-pipeline stage 7). The app side runs in this process on the PostgreSQL store and two workers
// run as their own Node processes, each with a temporary folder of its own. The stub units hand the
// marker back in every free-text place they have: each reading's printed title and file name, and
// the reason of every scripted failure. The session runs a full job, a failed step, a retry and a
// worker killed during the checks. Afterwards the marker is in no row of the case_processing schema,
// no log line of either worker or of this process, no gauge, alert or error answer, and no file in
// either worker's temporary folder. Synthetic data only, at the 1/10 time scale.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import { newId } from "@/contracts/server/ids/newId";
import { progress } from "@/units/case-processing/operations/progress";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import { captureLogs } from "../../unit/case-processing/worker/workerHarness";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import { createProcessHarness, waitFor, type ProcessHarness } from "./processHarness";

jest.setTimeout(180_000);

/** Every file below `dir`. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

const MARKER = `MRK${newId("JobId").slice("job_".length, "job_".length + 12)}`;

describeDb("the marker test, two-process form (NFR8.1, NFR8.5)", () => {
  let db: CpTestDatabase;
  let h: ProcessHarness;
  const folders: string[] = [];
  let logs: ReturnType<typeof captureLogs>;

  beforeAll(async () => {
    db = await createCpTestDatabase();
    h = await createProcessHarness(db);
    logs = captureLogs();
  });
  afterAll(async () => {
    logs.stop();
    await h.close();
    await db.drop();
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  it("leaves the marker in no row, log line, gauge, alert, error or temporary file", async () => {
    const folder = (label: string) => {
      const made = mkdtempSync(path.join(tmpdir(), `cp-marker-${label}-`));
      folders.push(made);
      return made;
    };
    await h.startWorker("m1", { tmpDir: folder("m1") });
    await h.startWorker("m2", { tmpDir: folder("m2") });
    h.world.script.reason = `${MARKER} could not join the pages of ${MARKER}.pdf`;
    h.world.script.readExtra = { printedTitle: `${MARKER} Final Bill`, fileName: `${MARKER}.pdf` };
    const session = h.world.addSession(1, 3);
    const answers: Result<unknown>[] = [];

    // 1. A full job.
    const first = await h.start(session.sessionId);
    expect((await h.settled(session.sessionId, first)).state).toBe("completed");
    // 2. A failed step, with the marker in the failure's reason.
    h.world.script.fail.set("buildBillModel", ["INTERNAL"]);
    const failing = await h.start(session.sessionId, "bill-model");
    expect((await h.settled(session.sessionId, failing)).state).toBe("failed");
    // 3. The retry.
    const retried = await retryJob(h.operations, session.sessionId);
    answers.push(retried);
    if (!retried.ok) throw new Error("retry refused");
    expect((await h.settled(session.sessionId, retried.value.jobId)).state).toBe("completed");
    // 4. A worker killed during the checks; the other worker takes the job over.
    const pause = h.world.pause("runChecks");
    const lost = await h.start(session.sessionId, "checks");
    const held = await pause.reached;
    await h.worker(held.worker).kill();
    pause.release();
    expect((await h.settled(session.sessionId, lost, 90_000)).state).toBe("completed");
    answers.push(await progress(h.operations, session.sessionId));
    const live = h.workers.find((w) => w.label !== held.worker && w.alive())!;
    await waitFor(
      "a queue gauge from the live worker",
      () => live.events("case-processing.queue").length > 0,
      30_000,
    );

    const readings = h.world.calls.filter((c) => c.name === "readPage" && c.answered);
    expect(readings.length).toBeGreaterThan(0);
    const tables = await h.admin.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'case_processing'",
    );
    expect(tables.rows.length).toBeGreaterThanOrEqual(6);
    for (const { table_name: table } of tables.rows) {
      const rows = await h.admin.query<{ row: string }>(
        `SELECT row_to_json(t)::text AS row FROM case_processing.${table} t`,
      );
      expect(rows.rows.map((r) => r.row).join("\n")).not.toContain(MARKER);
    }
    for (const worker of h.workers) {
      expect(JSON.stringify(worker.logs)).not.toContain(MARKER);
      expect(worker.stderr.join("\n")).not.toContain(MARKER);
    }
    expect(logs.lines.join("\n")).not.toContain(MARKER);
    expect(JSON.stringify(answers)).not.toContain(MARKER);
    // Each worker's temporary folder holds nothing but the TypeScript loader's compile cache
    // (`tsx-<uid>`: compiled source code, written because the worker runs through tsx), and no
    // file in it carries the marker.
    for (const made of folders) {
      expect(readdirSync(made).filter((entry) => !/^tsx-\d+$/.test(entry))).toEqual([]);
      for (const file of filesUnder(made)) expect(readFileSync(file, "utf8")).not.toContain(MARKER);
    }
  });
});
