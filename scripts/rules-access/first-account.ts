// The first ops account and the recovery mode (BR9.3, BR9.9): run by the builder on their own machine
// with the set-up role's connection; never reachable from the web.
//   First account (refused once any account exists):
//     RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:first-account -- \
//       --name "Display name" --issuer https://provider.example --subject <provider subject>
//   Recovery (replace a lost identity of an ops account; ends its sessions):
//     RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:first-account -- \
//       --recover --staff stf_... --subject <new provider subject>
// The subject is printed nowhere; the command prints the staff ID and the operator's machine login.
import os from "node:os";
import { runFirstAccount, runRecovery } from "@/units/rules-access/setup/accounts";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const url = process.env.RULES_ACCESS_SETUP_DATABASE_URL;
const recover = process.argv.includes("--recover");
const subject = arg("subject");
const name = arg("name");
const issuer = arg("issuer");
const staff = arg("staff");
const usable = recover ? Boolean(staff && subject) : Boolean(name && issuer && subject);
if (!url || !usable) {
  console.error(
    "first-account: set RULES_ACCESS_SETUP_DATABASE_URL and pass --name, --issuer and --subject," +
      " or --recover with --staff and --subject",
  );
  process.exit(1);
}
const operator = os.userInfo().username;
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(url: string): Promise<void> {
  const store = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const report = recover
      ? await runRecovery(store, { staffId: staff!, subject: subject! }, operator)
      : await runFirstAccount(
          store,
          { displayName: name!, issuer: issuer!, subject: subject! },
          operator,
        );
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
