// The case-processing worker entry point (functional-spec.md W11; BR7.1 to BR7.3; NFR3.2, NFR3.5;
// code-generation Step 38). Run as `npm run case-processing:worker`, one long-running process from
// the same release as the app. It starts the worker from its environment (worker/startup.ts), and on
// the host's stop signal (`SIGTERM`) drains and exits (reliability-design section 5). A refused start
// exits non-zero, so the host restarts it within 60 s (NFR3.2). The app's bundle never imports this
// file (ESLint; cicd-pipeline stage 3). It writes no temporary file; failures are logged as codes.
import "@/units/case-processing/boundary";
import { logFault } from "@/contracts/server/log/logger";
import {
  defaultCompositionLoader,
  startWorkerFromEnv,
} from "@/units/case-processing/worker/startup";

async function main(): Promise<number> {
  const started = await startWorkerFromEnv(process.env, defaultCompositionLoader);
  if (!started.ok) return 1;
  const { stop } = started.value;
  let stopping: Promise<void> | undefined;
  const onStop = () => {
    stopping ??= stop().then(() => process.exit(0));
  };
  process.on("SIGTERM", onStop);
  process.on("SIGINT", onStop);
  return 0;
}

main()
  .then((code) => {
    if (code !== 0) process.exit(code);
  })
  .catch((error: unknown) => {
    logFault("unit.fault", error);
    process.exit(1);
  });
