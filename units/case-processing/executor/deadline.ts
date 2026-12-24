// Step limits by racing (performance-design section 6; NFR1.5 as built, Infrastructure Design R-13;
// BR3.7, BR3.8; code-generation Step 21). No contract operation takes a stop signal, so a call to
// another unit is raced against a timer: when the timer wins the call is left to finish on its own
// and its answer, whenever it comes, is dropped without being recorded. A call that throws is
// answered INTERNAL, so a fault in another unit never crosses this boundary.
import "@/units/case-processing/boundary";
import type { Millis, ProcessingClock, Sleep } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import { internal } from "@/contracts/server/errors/result";
import { logFault } from "@/contracts/server/log/logger";

/** How a raced call ended. */
export type Raced<T> =
  { readonly kind: "answered"; readonly result: Result<T> } | { readonly kind: "late" };

/** A call to another unit, turned into a Result even when it throws. */
export async function safely<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await call();
  } catch (error) {
    logFault("unit.fault", error);
    return internal("a called unit failed");
  }
}

/**
 * Races `call` against `deadline`. Past the deadline already, the call is not made. When the timer
 * wins, `late` is answered and the call's eventual answer is ignored; the timer is always cleared,
 * so a lost race never keeps the process alive.
 */
export async function raceDeadline<T>(
  call: () => Promise<Result<T>>,
  deadline: Millis,
  clock: ProcessingClock,
  sleep: Sleep,
): Promise<Raced<T>> {
  const left = deadline - clock.now();
  if (left <= 0) return { kind: "late" };
  const timer = new AbortController();
  const answered = safely(call).then((result): Raced<T> => ({ kind: "answered", result }));
  const late = sleep(left, timer.signal).then((): Raced<T> => ({ kind: "late" }));
  try {
    return await Promise.race([answered, late]);
  } finally {
    timer.abort();
  }
}
