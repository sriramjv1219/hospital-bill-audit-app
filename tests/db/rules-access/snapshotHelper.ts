import type { RulesAccessUnit } from "@/units/rules-access";

/** The pinned snapshot of a unit, or undefined when it cannot be pinned. */
export async function readTestSnapshot(unit: RulesAccessUnit) {
  const pinned = await unit.pinSnapshot();
  return pinned.ok ? pinned.value.snapshot : undefined;
}
