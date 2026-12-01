import "server-only";
import type { CheckContext, OutcomeBuilder } from "@/units/bill-analysis/checks/context";

/**
 * One check as code (entities.md CheckDefinitionInCode): it reads the context and reports through
 * the builder; it returns nothing and writes nothing (BR6.11). A check that throws is recorded as
 * "could not run - internal error" by the runner, and the rest still run (BR6.13).
 */
export type CheckFn = (context: CheckContext, out: OutcomeBuilder) => void;
