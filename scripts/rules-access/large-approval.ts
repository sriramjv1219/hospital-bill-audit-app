// The builder's large approval (plan Step 23; performance design 3): approves a proposed change of
// more than 2,000 edits, which the web refuses, through the same approval code as the web, as a named
// ops or domain-admin account on the command channel (logged with channel `command`).
//   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:large-approval -- \
//     --staff stf_... --change chg_... [--reason "self-approval reason"]
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { commandUnit, runLargeApproval } from "@/units/rules-access/setup/commands";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
const staff = arg("staff");
const change = arg("change");
const reason = arg("reason");
if (!url || !staff || !change) {
  console.error(
    "large-approval: set RULES_ACCESS_SETUP_DATABASE_URL and pass --staff and --change",
  );
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(url: string, staff: string, change: string): Promise<void> {
  const store = new PgRulesAccessStore({ connectionString: url });
  const access = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const report = await runLargeApproval(commandUnit(store, access), {
      staffId: staff as StaffId,
      changeId: change as ChangeId,
      ...(reason ? { selfApprovalReason: reason } : {}),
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

main(url, staff, change).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
