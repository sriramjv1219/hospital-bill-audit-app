// The marker test, two-process form (code-generation Step 53; NFR8.2, NFR7.10, NFR20.2;
// security-design section 8). The app side and a worker are separate Node processes on the
// throwaway PostgreSQL. Two sessions carry a tracked declaration value; the stub owners, the job
// cancel and the record store answer their failures with a synthetic bill marker and the session
// ID in the reason. The sessions go through start, consent, declaration, a Discard with a failed
// owner, an idle end, the sweep's runs (counters and gauges included) and the operator commands.
// Afterwards no log line, gauge, alert, error answer or stderr line of either process holds the
// session IDs, the declaration value or the marker, nor does the database server's own log; the
// session IDs appear only on the operator terminal's captured output. Runs in the database job at
// 1/10 and nightly at real timings. The in-memory form is
// tests/unit/session-privacy/marker/marker.test.ts. Synthetic data only.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { describeDb } from "./spDbHarness";
import {
  createProcessHarness,
  scaled,
  type ProcessHarness,
  type SpProcess,
} from "./processHarness";

jest.setTimeout(Math.max(240_000, scaled(2_400_000)));

const MARKER = `MRK${newId("JobId").slice("job_".length, "job_".length + 12)}`;
const DECLARED = "authorised-representative";
const ADULT = "patient-cannot-decide";
const DECLARATION = {
  relationship: DECLARED,
  authorisedToShare: true,
  patientIsMinor: false,
  adultDeclaration: ADULT,
};

const FILE = path.join(process.cwd(), ".rules-access-test-db.json");

/** The throwaway container's own log, when this run started it (as in serverLog.test.ts). */
function serverLog(): string | undefined {
  if (!existsSync(FILE)) return undefined;
  const container = (JSON.parse(readFileSync(FILE, "utf8")) as { container?: string }).container;
  if (!container) return undefined;
  const read = spawnSync("docker", ["logs", container], { encoding: "utf8" });
  if (read.status !== 0) throw new Error("docker logs failed");
  return `${read.stdout}${read.stderr}`;
}

type Terminal = { code: number; out: string; err: string };

describeDb("the marker test, two-process form (Step 53)", () => {
  let h: ProcessHarness;
  let app: SpProcess;
  let worker: SpProcess;

  beforeAll(async () => {
    h = await createProcessHarness();
    app = await h.app();
    worker = await h.worker("w-marker");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("leaves the session IDs, the declaration value and the marker in no log, gauge, alert, error or server log line", async () => {
    const answers: unknown[] = [];
    h.world.failReason = (name, sessionId) =>
      `${MARKER} ${name} could not finish for ${String(sessionId)} (${DECLARED}, ${ADULT})`;
    // The job cancel and the record store fail once, findings-report fails every time.
    h.world.failing.set("cancel", ["STORE_UNAVAILABLE"]);
    h.world.failing.set("storeConsentedRecord", ["STORE_FAILED"]);
    h.world.failing.set("delete:findings-report", "STORE_UNAVAILABLE");

    const discarded = await app.command<SessionId>("readyAs", DECLARATION);
    answers.push(await app.command("storageYes", discarded));
    answers.push(await app.command("discard", discarded));
    const idle = await app.command<SessionId>("readyAs", DECLARATION);
    answers.push(await app.command("storageYes", idle));
    answers.push(await app.command("idleEnd", idle));
    for (let run = 0; run < 2; run += 1) answers.push(await worker.command("sweep"));
    expect((await h.row(discarded)).state).toBe("ENDING");
    expect((await h.row(idle)).state).toBe("ENDING");
    expect(h.world.callsOf("delete:findings-report").length).toBeGreaterThan(0);
    answers.push(await app.command("resolve", discarded));

    // The operator commands, with both endings an hour and more old.
    await h.admin.query(
      "UPDATE session_privacy.session SET ending_since = now() - interval '2 hours' WHERE session_id = ANY($1)",
      [[discarded, idle]],
    );
    const listing = await worker.command<Terminal>("stuckListing");
    h.world.failing.delete("delete:findings-report");
    await h.admin.query(
      "UPDATE session_privacy.session SET next_attempt_at = now() WHERE session_id = ANY($1)",
      [[discarded, idle]],
    );
    const continued = await worker.command<Terminal>("continueOne", idle);
    const refused = await worker.command<Terminal>("continueOne", MARKER);
    expect(listing.code).toBe(0);
    expect(listing.out).toContain(discarded);
    expect(listing.out).toContain(idle);
    expect(refused.code).not.toBe(0);

    const logs = [...app.logs, ...worker.logs];
    expect(logs.length).toBeGreaterThan(10);
    expect(worker.events("session.sweep").length).toBeGreaterThan(0);
    expect(logs.some((line) => line.event === "session-privacy.active")).toBe(true);
    expect(logs.some((line) => String(line.event).startsWith("alert."))).toBe(true);
    const written = JSON.stringify(logs) + app.stderr.join("") + worker.stderr.join("");
    // The sweep reports the harness takes over IPC carry IDs by design (they are the test's own
    // view, never logged), so only the service answers are searched here.
    const said = JSON.stringify(answers);
    const terminalErrors = listing.err + continued.err + refused.err;
    const server = serverLog();
    for (const tracked of [discarded, idle, DECLARED, ADULT, MARKER]) {
      expect(written).not.toContain(tracked);
      expect(said).not.toContain(tracked);
      expect(terminalErrors).not.toContain(tracked);
      if (server !== undefined) expect(server).not.toContain(tracked);
    }
    for (const tracked of [DECLARED, ADULT, MARKER]) {
      expect(listing.out + continued.out).not.toContain(tracked);
    }
  });
});
