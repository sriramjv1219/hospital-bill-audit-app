// Prints the Insurance Check total (feedback-insights reliability design section 6; NFR14.4;
// Infra R-10). Run on the builder's machine once a month with the total-reader login, the only role
// that may read the total, whose credential comes from the environment, never from a file:
//   RECORD_STORE_TOTAL_DATABASE_URL=...?sslmode=verify-full npm run feedback-insights:insurance-total
import { createRecordPool, RECORD_ROLE_ENV } from "@/units/feedback-insights/store/pg/pool";
import { createTotalClient } from "@/units/feedback-insights/store/pg/totalClient";

/** The total-reader's connection string. */
export const TOTAL_URL_ENV = RECORD_ROLE_ENV.total;

/** Reads the total; answers the line the command prints. */
export async function insuranceTotalCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const pool = createRecordPool("total", { max: 1, env });
  if (!pool.ok) throw new Error(`insurance-total: ${pool.error.reason}`);
  try {
    const total = await createTotalClient(pool.value).insuranceTotal();
    if (!total.ok) throw new Error(`insurance-total: ${total.error.code}`);
    return `feedback-insights insurance total: ${total.value}`;
  } finally {
    await pool.value.end();
  }
}

if (require.main === module) {
  insuranceTotalCommand()
    .then((line) => console.log(line))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "failed");
      process.exitCode = 1;
    });
}
