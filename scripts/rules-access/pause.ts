// The builder's pause command (plan Step 24; BR4.5, BR4.6): switches a check to shadow or off at once,
// with a typed reason, as a named ops account on the command channel. It never makes a check live.
//   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:pause -- \
//     --staff stf_... --check chk_... --state shadow|off --reason "why"
import type { StaffId } from "@/contracts/types/ids";
import { commandUnit, runPause } from "@/units/rules-access/setup/commands";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
const staff = arg("staff");
const check = arg("check");
const state = arg("state");
const reason = arg("reason");
if (!url || !staff || !check || !state || !reason) {
  console.error(
    "pause: set RULES_ACCESS_SETUP_DATABASE_URL and pass --staff, --check, --state and --reason",
  );
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(
  url: string,
  input: { staff: string; check: string; state: string; reason: string },
) {
  const store = new PgRulesAccessStore({ connectionString: url });
  const access = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const report = await runPause(commandUnit(store, access), {
      staffId: input.staff as StaffId,
      checkId: input.check,
      state: input.state,
      reason: input.reason,
    });
    report.lines.forEach((line) =>
      report.exitCode === 0 ? console.log(line) : console.error(line),
    );
    process.exitCode = report.exitCode;
  } finally {
    await store.close();
    await access.close();
  }
}

main(url, { staff, check, state, reason }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
