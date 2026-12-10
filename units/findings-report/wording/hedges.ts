import "@/units/findings-report/boundary";

/*
 * The hedge words (BR12.3): a Worth asking finding, or any finding that is not high confidence,
 * says one of these in its observation and concern. Founder-owned wording (NFR17.2).
 */

/** The hedge words and phrases, lower case. */
export const HEDGE_WORDS = [
  "appears",
  "appear",
  "may",
  "might",
  "seems",
  "we could not find",
  "worth asking",
  "could",
] as const;
