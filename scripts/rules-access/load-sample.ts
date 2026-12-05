// The builder's sample loader (plan Steps 9 and 12): applies the SYNTHETIC sample launch files to a
// THROWAWAY LOCAL OR TEST DATABASE ONLY. It checks no staff account and writes NO access-log entry,
// so it must never be used for real launch data: the real launch load is `rules-access:launch-load`.
// It refuses the launch profile and a database that already holds a library version.
//   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:load-sample [-- --demo-states]
// `--demo-states` gives the checks the states of bill-analysis's fixture snapshot, with made-up
// promotion IDs: for demos and tests only, never for launch (BR4.1, BR6.6).
import { newId } from "@/contracts/server/ids/newId";
import { CHECK_CODES, checkIdOf } from "@/units/bill-analysis/checks/checkIds";
import { runSampleLoad, sampleLoadRefusal } from "@/units/rules-access/setup/commands";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";
import {
  FIXTURE_SHADOW_CHECKS,
  SAMPLE_FILES,
  SAMPLE_STAFF_ID,
  sampleBytes,
} from "../../tests/fixtures/synthetic/rules-access/sampleLibrary";

const refused = sampleLoadRefusal();
if (refused) {
  refused.lines.forEach((line) => console.error(line));
  process.exit(1);
}
const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
if (!url) {
  console.error(
    "load-sample: set RULES_ACCESS_SETUP_DATABASE_URL (set-up role, from the environment)",
  );
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(url: string): Promise<void> {
  const store = new PgRulesAccessStore({ connectionString: url });
  try {
    const liveChecks = process.argv.includes("--demo-states")
      ? new Map(
          CHECK_CODES.map((code) => checkIdOf(code))
            .filter((id) => !FIXTURE_SHADOW_CHECKS.has(id))
            .map((id) => [id, newId("PromotionId")] as const),
        )
      : undefined;
    const report = await runSampleLoad(store, {
      files: SAMPLE_FILES.map(sampleBytes),
      staffId: SAMPLE_STAFF_ID,
      now: new Date(),
      source: "SYNTHETIC - NOT REAL DATA (sample launch load)",
      ...(liveChecks ? { liveChecks } : {}),
    });
    report.lines.forEach((line) =>
      report.exitCode === 0 ? console.log(line) : console.error(line),
    );
    process.exitCode = report.exitCode;
  } finally {
    await store.close();
  }
}

main(url).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
