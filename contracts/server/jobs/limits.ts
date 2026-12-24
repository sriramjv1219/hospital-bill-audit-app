import "server-only";

/*
 * The interval bounds of a scheduled job (contracts BR6.1; CN-1), in a module of their own so the
 * processing settings (contracts/server/config/processingConfig.ts) and the job runner can both
 * read them without importing each other.
 */

/** The shortest interval a scheduled job may have: one minute (BR6.1). */
export const MIN_INTERVAL_SECONDS = 60;
/** The longest interval a scheduled job may have: one day (BR6.1). */
export const MAX_INTERVAL_SECONDS = 86_400;
