// The declaration sync as the builder's deployment step (plan Step 24; BR4.2, BR4.3; R-21): run after
// a release that changes the check declarations, as a named ops account on the command channel. It is
// its own approval and library version; a second run publishes nothing.
//   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:declaration-sync -- --staff stf_...
import type { StaffId } from "@/contracts/types/ids";
import { commandUnit, runDeclarationSync } from "@/units/rules-access/setup/commands";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
const staff = arg("staff");
if (!url || !staff) {
  console.error("declaration-sync: set RULES_ACCESS_SETUP_DATABASE_URL and pass --staff");
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(url: string, staff: string): Promise<void> {
  const store = new PgRulesAccessStore({ connectionString: url });
  const access = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const report = await runDeclarationSync(commandUnit(store, access), {
      staffId: staff as StaffId,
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

main(url, staff).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
