// The builder's large import (plan Step 12; NFR7.7, NFR1.2): reads an import file too big for the
// screen (up to 100,000,000 bytes) with the SAME validation code as the web route and stores it as
// one proposed change. Nothing is applied: approval is a separate step (large-approval or the web).
// The named staff account must be an active domain admin; the access-log entry (channel `command`)
// is written before the proposal is stored, and when it cannot be written nothing is stored.
//   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:large-import -- \
//     --file path/to/file.json --staff stf_... --why "reason" --source "where the values come from"
// A refusal prints each bad item's position, key, field and reason (never a value) and exits 1.
import { readFileSync } from "node:fs";
import type { StaffId } from "@/contracts/types/ids";
import { commandUnit, runLargeImport } from "@/units/rules-access/setup/commands";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
const file = arg("file");
const staff = arg("staff");
const why = arg("why");
const source = arg("source");
if (!url || !file || !staff || !why || !source) {
  console.error(
    "large-import: set RULES_ACCESS_SETUP_DATABASE_URL and pass --file, --staff, --why and --source",
  );
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(
  url: string,
  file: string,
  staff: string,
  why: string,
  source: string,
): Promise<void> {
  const store = new PgRulesAccessStore({ connectionString: url });
  const access = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const report = await runLargeImport(commandUnit(store, access), {
      bytes: new Uint8Array(readFileSync(file)),
      staffId: staff as StaffId,
      why,
      source,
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

main(url, file, staff, why, source).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
