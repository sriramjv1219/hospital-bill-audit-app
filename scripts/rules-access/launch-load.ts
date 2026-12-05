// The builder's launch load (plan Step 12; BR6.6; review R-01): loads the launch import files into an
// EMPTY library, as the named staff account on the command channel. The account must be active and
// hold ops and domain admin; each change's access-log entry (channel `command`) is written before the
// change is saved, and when one cannot be written the load stops there. The files are the founder's,
// prepared from public sources outside the repository; never commit them.
//   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:launch-load -- \
//     --staff stf_... --source "where the values come from" --file a.json [--file b.json ...]
import { readFileSync } from "node:fs";
import type { StaffId } from "@/contracts/types/ids";
import { commandUnit, runLaunchLoad } from "@/units/rules-access/setup/commands";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function files(): string[] {
  const out: string[] = [];
  process.argv.forEach((value, index) => {
    if (value === "--file" && process.argv[index + 1]) out.push(process.argv[index + 1]);
  });
  return out;
}

const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
const staff = arg("staff");
const source = arg("source");
const paths = files();
if (!url || !staff || !source || paths.length === 0) {
  console.error(
    "launch-load: set RULES_ACCESS_SETUP_DATABASE_URL and pass --staff, --source and at least one --file",
  );
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(url: string, staff: string, source: string, paths: string[]): Promise<void> {
  const store = new PgRulesAccessStore({ connectionString: url });
  const access = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const report = await runLaunchLoad(
      store,
      {
        files: paths.map((p) => new Uint8Array(readFileSync(p))),
        staffId: staff as StaffId,
        now: new Date(),
        source,
      },
      commandUnit(store, access),
    );
    report.lines.forEach((line) =>
      report.exitCode === 0 ? console.log(line) : console.error(line),
    );
    process.exitCode = report.exitCode;
  } finally {
    await store.close();
    await access.close();
  }
}

main(url, staff, source, paths).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
