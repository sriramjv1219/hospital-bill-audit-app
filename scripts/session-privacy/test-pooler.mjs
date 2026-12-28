#!/usr/bin/env node
// Starts and stops a throwaway PgBouncer in front of the throwaway PostgreSQL (session-privacy
// code-generation Step 39; NFR Design R-17; NFR14.7), so the session stores' database tests can run
// again through a transaction-mode pooler:
//   node scripts/session-privacy/test-pooler.mjs up     starts it, writes .session-privacy-test-pooler.json
//   node scripts/session-privacy/test-pooler.mjs down   removes it and the file
// Run `npm run test:db:up` first. Then:
//   SESSION_PRIVACY_TEST_VIA_POOLER=1 APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 \
//     npx jest --config jest.db.config.ts --runInBand \
//     tests/db/session-privacy/pgStore.test.ts tests/db/session-privacy/guardedStore.test.ts
//
// The pooler runs in transaction mode with `max_prepared_statements = 0`, so it passes no named
// statement through and keeps no session state between transactions. Every database of the server
// is reachable through it (`*`), so each test file's own database works. Clients sign in as their own
// roles with the passwords the database harness made in the run: PgBouncer fetches each role's SCRAM
// secret with `auth_query` as the throwaway server's administrator, so no runtime password is ever
// written anywhere. The administrator's throwaway password (already in the git-ignored connection
// file of `test:db:up`) is copied into the container and the local copy deleted at once.
//
// Free and open source: PgBouncer (ISC licence) in a small public image, pinned by digest like the
// PostgreSQL image. Nothing here is used outside tests.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** PgBouncer 1.24.1, pinned by its index digest (pulled 2026-12-28; `docker pull` printed it). */
export const PGBOUNCER_IMAGE =
  "edoburu/pgbouncer:v1.24.1-p1@sha256:3db3d7223e93af52b4116f642951a1a5fa44702a88c2a59cf7562cac19320c9e";
const NAME = "hbc-session-privacy-test-pooler";
const DB_FILE = path.join(process.cwd(), ".rules-access-test-db.json");
const FILE = path.join(process.cwd(), ".session-privacy-test-pooler.json");

function docker(args, options = {}) {
  return spawnSync("docker", args, { encoding: "utf8", ...options });
}

/** A container's address on the default bridge network (newer Docker leaves the top-level field empty). */
function addressOf(container) {
  const found = docker([
    "inspect",
    "-f",
    '{{with index .NetworkSettings.Networks "bridge"}}{{.IPAddress}}{{end}}',
    container,
  ]);
  return found.status === 0 ? found.stdout.trim() : "";
}

function fail(message) {
  console.error(`test-pooler: ${message}`);
  process.exit(1);
}

/** The pooler's settings (R-17): transaction mode, no prepared statements, SCRAM pass-through. */
export function pgbouncerIni(serverHost) {
  return [
    "[databases]",
    `* = host=${serverHost} port=5432`,
    "",
    "[pgbouncer]",
    "listen_addr = 0.0.0.0",
    "listen_port = 6432",
    "pool_mode = transaction",
    "max_prepared_statements = 0",
    "auth_type = scram-sha-256",
    "auth_file = /etc/pgbouncer/userlist.txt",
    "auth_user = postgres",
    "auth_query = SELECT usename, passwd FROM pg_shadow WHERE usename = $1",
    "max_client_conn = 500",
    "default_pool_size = 40",
    "server_reset_query = DISCARD ALL",
    "ignore_startup_parameters = extra_float_digits",
    "",
  ].join("\n");
}

function up() {
  if (!existsSync(DB_FILE)) fail("run `npm run test:db:up` first");
  const db = JSON.parse(readFileSync(DB_FILE, "utf8"));
  const admin = new URL(db.url);
  const serverHost = addressOf(db.container);
  if (!serverHost) fail("could not find the test server's container address");
  docker(["rm", "-f", NAME]);
  const created = docker([
    "create",
    "--name",
    NAME,
    "-p",
    "127.0.0.1::6432",
    "--entrypoint",
    "/usr/bin/pgbouncer",
    PGBOUNCER_IMAGE,
    "/etc/pgbouncer/pgbouncer.ini",
  ]);
  if (created.status !== 0) fail(`could not create the pooler: ${created.stderr.trim()}`);
  const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-pooler-"));
  try {
    const ini = path.join(dir, "pgbouncer.ini");
    const users = path.join(dir, "userlist.txt");
    writeFileSync(ini, pgbouncerIni(serverHost));
    writeFileSync(
      users,
      `"${decodeURIComponent(admin.username)}" "${decodeURIComponent(admin.password)}"\n`,
    );
    // The container's user must read them; the folder itself is private to this user.
    chmodSync(ini, 0o644);
    chmodSync(users, 0o644);
    for (const file of [ini, users]) {
      const copied = docker(["cp", file, `${NAME}:/etc/pgbouncer/${path.basename(file)}`]);
      if (copied.status !== 0) fail(`could not copy the pooler settings: ${copied.stderr.trim()}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const started = docker(["start", NAME]);
  if (started.status !== 0) fail(`could not start the pooler: ${started.stderr.trim()}`);
  const port = docker(["port", NAME, "6432/tcp"]).stdout.trim().split(":").pop();
  if (!port) fail("could not find the pooler's port");
  // Wait until it answers: a sign-in as the administrator through the pooler.
  for (let i = 0; i < 60; i += 1) {
    const probe = docker([
      "exec",
      "-e",
      `PGPASSWORD=${decodeURIComponent(admin.password)}`,
      db.container,
      "psql",
      "-h",
      serverHost,
      "-U",
      decodeURIComponent(admin.username),
      "-d",
      "postgres",
      "-tAc",
      "SELECT 1",
    ]);
    const viaPooler = docker([
      "exec",
      "-e",
      `PGPASSWORD=${decodeURIComponent(admin.password)}`,
      db.container,
      "psql",
      "-h",
      addressOf(NAME),
      "-p",
      "6432",
      "-U",
      decodeURIComponent(admin.username),
      "-d",
      "postgres",
      "-tAc",
      "SELECT 1",
    ]);
    if (probe.status === 0 && viaPooler.status === 0) {
      writeFileSync(
        FILE,
        JSON.stringify({
          host: "127.0.0.1",
          port: Number(port),
          container: NAME,
          image: PGBOUNCER_IMAGE,
        }),
        { mode: 0o600 },
      );
      console.log(
        `test-pooler: up on 127.0.0.1:${port} (transaction mode, no prepared statements)`,
      );
      return;
    }
    spawnSync("sleep", ["0.5"]);
  }
  const logs = docker(["logs", "--tail", "20", NAME]);
  fail(`the pooler did not answer:\n${logs.stdout}${logs.stderr}`);
}

function down() {
  docker(["rm", "-f", NAME]);
  rmSync(FILE, { force: true });
  console.log("test-pooler: down");
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const command = process.argv[2];
  if (command === "up") up();
  else if (command === "down") down();
  else fail("usage: node scripts/session-privacy/test-pooler.mjs up | down");
}
