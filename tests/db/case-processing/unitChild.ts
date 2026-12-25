// The worker side of the late-write check (code-generation Step 42; NFR7.8; security-design section
// 6): a separate Node process holding the other units as the worker process would, so their late
// writes come from a different process than the deletion. Forked by lateWrites.test.ts through tsx
// with the `react-server` condition and the server-only hook.
//   - document-intake on its PostgreSQL store, signed in as `di_worker` (the release, record and
//     deletion credential), with an in-memory byte store: the calls it is asked for never reach a
//     byte, because a refused or not-found session stops them first;
//   - bill-analysis and findings-report from the contracts container, as the stand-in worker
//     composition holds them: each with an in-memory store of this process only (Q9).
// Each request from the parent runs one call and answers its Result. Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import { createDocumentIntake } from "@/units/document-intake";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { createIntakePool } from "@/units/document-intake/store/pg/pool";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";

/** A request from the parent. */
export interface UnitCall {
  readonly id: number;
  readonly unit: "intake" | "analysis" | "findings";
  readonly method: string;
  readonly input: unknown;
}

type Callable = Record<string, (input: unknown) => Promise<Result<unknown>>>;

async function main(): Promise<void> {
  const pool = createIntakePool("worker", {
    connectionString: process.env.LATE_WRITES_DI_WORKER_URL ?? "",
    allowPlainConnection: true,
    max: 2,
  });
  if (!pool.ok) throw new Error("no document-intake pool");
  const intake = createDocumentIntake({
    store: new PgIntakeStore(pool.value),
    bytes: new InMemoryByteStore(),
  });
  const { getContainer } = await import("@/contracts/standins/container");
  const container = getContainer();
  const units: Record<UnitCall["unit"], Callable> = {
    intake: intake.service as unknown as Callable,
    analysis: container.billAnalysis as unknown as Callable,
    findings: container.findingsReport as unknown as Callable,
  };
  process.on("message", (call: UnitCall) => {
    const target = units[call.unit];
    const method = target[call.method];
    const running: Promise<Result<unknown>> = method
      ? method.call(target, call.input)
      : Promise.resolve(fail("NOT_FOUND", "no such call"));
    void running
      .catch(() => fail("INTERNAL", "the call threw"))
      .then((result) => process.send?.({ id: call.id, result }));
  });
  process.on("disconnect", () => process.exit(0));
  process.send?.({ id: 0, result: { ok: true, value: "ready" } });
}

void main().catch(() => process.exit(1));
