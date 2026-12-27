#!/usr/bin/env node
// Starts and stops the throwaway PostgreSQL the rules-access database tests use (plan Step 2, Q2 A).
//   node scripts/rules-access/test-db.mjs up     starts it and writes .rules-access-test-db.json
//   node scripts/rules-access/test-db.mjs down   removes it and the file
// The container uses the same major version as the automatic checks (pinned by digest), a random
// password made now and never stored anywhere but the git-ignored connection file, and a host port
// that Docker picks at random on the loopback address (never 5432). It is removed on `down`.
import { spawnSync } from "node:child_process";
// A throwaway test password, not an ID, so the ID-only restriction on secure random does not apply.
// eslint-disable-next-line no-restricted-imports
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** postgres 18 (alpine), pinned by its index digest (looked up 2026-12-02 with `docker inspect`). */
export const POSTGRES_IMAGE =
  "postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71";
const NAME = "hbc-rules-access-test-db";
/**
 * Server settings of the shared throwaway server (session-privacy Infrastructure Design R-03, R-08,
 * R-11): room for every unit's pools and roles (250 connections), and logging that never writes a
 * statement's text or detail, so a duplicate key or a cancelled statement leaves no session ID in
 * the server log (security-design section 4).
 */
export const SERVER_SETTINGS = [
  "max_connections=250",
  "log_statement=none",
  "log_min_duration_statement=-1",
  "log_duration=off",
  "log_error_verbosity=terse",
  "log_min_error_statement=panic",
  "log_lock_waits=off",
  "log_min_duration_sample=-1",
  "log_transaction_sample_rate=0",
];
const FILE = path.join(process.cwd(), ".rules-access-test-db.json");

function docker(args, options = {}) {
  return spawnSync("docker", args, { encoding: "utf8", ...options });
}

function fail(message) {
  console.error(`test-db: ${message}`);
  process.exit(1);
}

function up() {
  const info = docker(["info", "--format", "{{.ServerVersion}}"]);
  if (info.status !== 0) {
    fail("Docker is not running. Start Docker Desktop (or the CI runner's Docker) and try again.");
  }
  docker(["rm", "-f", NAME]);
  const password = randomBytes(18).toString("base64url");
  const run = docker([
    "run",
    "-d",
    "--rm",
    "--name",
    NAME,
    "-e",
    `POSTGRES_PASSWORD=${password}`,
    "-p",
    "127.0.0.1::5432",
    POSTGRES_IMAGE,
    "postgres",
    ...SERVER_SETTINGS.flatMap((setting) => ["-c", setting]),
  ]);
  if (run.status !== 0) fail(`could not start the container: ${run.stderr.trim()}`);
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    ready = docker(["exec", NAME, "pg_isready", "-U", "postgres"]).status === 0;
    if (!ready) spawnSync("sleep", ["1"]);
  }
  if (!ready) fail("the database did not become ready in 60 seconds");
  // pg_isready answers during the first start-up too; wait until a real query works.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const ok = docker(["exec", NAME, "psql", "-U", "postgres", "-tAc", "select 1"]).status === 0;
    if (ok) break;
    spawnSync("sleep", ["1"]);
  }
  const mapped = docker(["port", NAME, "5432/tcp"]).stdout.trim().split("\n")[0];
  const port = mapped.slice(mapped.lastIndexOf(":") + 1);
  if (!/^\d+$/.test(port) || port === "5432") fail("could not read the mapped port");
  const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  writeFileSync(FILE, JSON.stringify({ url, container: NAME, image: POSTGRES_IMAGE }), {
    mode: 0o600,
  });
  console.log(
    `test-db: up on 127.0.0.1:${port} (connection written to .rules-access-test-db.json)`,
  );
}

function down() {
  docker(["rm", "-f", NAME]);
  if (existsSync(FILE)) rmSync(FILE);
  console.log("test-db: removed");
}

/** The admin connection string for the tests: the environment first, then the file `up` wrote. */
export function readTestDatabaseUrl() {
  if (process.env.RULES_ACCESS_TEST_DATABASE_URL) return process.env.RULES_ACCESS_TEST_DATABASE_URL;
  if (existsSync(FILE)) return JSON.parse(readFileSync(FILE, "utf8")).url;
  return undefined;
}

const command =
  process.argv[1] && path.basename(process.argv[1]) === "test-db.mjs" ? process.argv[2] : undefined;
if (command === "up") up();
else if (command === "down") down();
else if (command !== undefined) fail("usage: test-db.mjs up|down");
