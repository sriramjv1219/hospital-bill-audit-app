import "server-only";
import { log } from "@/contracts/server/log/logger";
import { installFatalHandlers } from "@/units/accuracy-runner/shared/fatal";
import { main, parseRunArgs } from "./main";

/*
 * Starts the runner in the container (`node runner.mjs --run-id <id> --commit <sha> --clean <flag>`;
 * plan Step 9). The exit code is 0, 2 or 1 (security-design.md section 6). The top-level handlers
 * are registered first (section 8; review R-03): an uncaught exception or an unhandled rejection
 * anywhere, a reader pipe or a timer included, logs only `internal-error` and the run ID, then
 * exits 1. An error that escapes `main` is logged the same way (NFR8.1).
 */
const argv = process.argv.slice(2);
const runId = parseRunArgs(argv)?.runId;
installFatalHandlers(process, runId);
main(argv).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    log("accuracy.run.failed", { ...(runId ? { runId } : {}), reasonCode: "internal-error" });
    process.exitCode = 1;
  },
);
