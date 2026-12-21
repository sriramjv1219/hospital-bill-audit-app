/*
 * Next.js calls `register` once when a server instance starts (node_modules/next/dist/docs/
 * 01-app/02-guides/instrumentation.md). In the Node.js runtime it starts the dev and E2E job
 * driver, which decides itself whether this process may run it (contracts/standins/devJobDriver.ts):
 * only in the `skeleton` profile, never during `next build`, in `launch` or under Jest.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startDevJobDriver } = await import("@/contracts/standins/devJobDriver");
  startDevJobDriver(process.env);
}
