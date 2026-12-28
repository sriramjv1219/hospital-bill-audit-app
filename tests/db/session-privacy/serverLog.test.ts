// Step 48: the NFR8.3 log test (security-design section 4; cicd-pipeline section 2). On the
// throwaway server, which runs with the logging settings of the infrastructure specification
// (`scripts/rules-access/test-db.mjs`), a duplicate-key error and a cancelled statement are forced
// with a session ID as a bound value; the server's own log then holds both errors and not the
// session ID. The log is read with `docker logs` from the container named in the connection file
// `test:db:up` wrote. Synthetic data only.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { newId } from "@/contracts/server/ids/newId";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

const FILE = path.join(process.cwd(), ".rules-access-test-db.json");

/** The throwaway container's name, when this run started it. */
function containerName(): string | undefined {
  if (!existsSync(FILE)) return undefined;
  return (JSON.parse(readFileSync(FILE, "utf8")) as { container?: string }).container;
}

function serverLog(container: string): string {
  const read = spawnSync("docker", ["logs", container], { encoding: "utf8" });
  if (read.status !== 0) throw new Error("docker logs failed");
  return `${read.stdout}${read.stderr}`;
}

describeDb("the session server's own log (NFR8.3)", () => {
  let db: SpTestDatabase;
  beforeAll(async () => {
    db = await createSpTestDatabase();
  });
  afterAll(async () => {
    await db?.drop();
  });

  const container = containerName();
  // A run against an outside server (RULES_ACCESS_TEST_DATABASE_URL) cannot read its log; in CI the
  // connection file is always there, so the test always runs.
  const runIt = container ? it : it.skip;

  runIt("keeps no session ID after a duplicate-key error and a cancelled statement", async () => {
    const sessionId = newId("SessionId");
    const app = await db.as("session_privacy_app");
    const insert = `INSERT INTO session_privacy.session (session_id, last_activity_at, created_at, is_probe)
                      VALUES ($1, now(), now(), false)`;
    await app.query(insert, [sessionId]);
    await expect(app.query(insert, [sessionId])).rejects.toMatchObject({ code: "23505" });
    const client = await app.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('statement_timeout', '50', true)");
      await expect(
        client.query("SELECT pg_sleep(1) FROM session_privacy.session WHERE session_id = $1", [
          sessionId,
        ]),
      ).rejects.toMatchObject({ code: "57014" });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    // Give the server's log collector a moment to write the two lines.
    await new Promise((r) => setTimeout(r, 500));
    const log = serverLog(container!);
    expect(log).toContain("duplicate key value violates unique constraint");
    expect(log).toContain("canceling statement due to statement timeout");
    expect(log).not.toContain(sessionId);
    expect(log).not.toContain("session_privacy.session WHERE");
  });
});
