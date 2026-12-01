/**
 * The only things the reader writes to standard error: one of these codes, so its standard
 * error can never carry page content (bill-analysis NFR8.1; security-design.md section 2).
 */
export const STDERR_CODES = [
  "LOCK_MISMATCH",
  "SOCKET_OPEN",
  "BAD_FRAME",
  "ENGINE_FAILED",
  "TEMP_NOT_EMPTY",
] as const;
export type StderrCode = (typeof STDERR_CODES)[number];

/** Writes one allow-listed code to standard error. */
export function reportCode(
  code: StderrCode,
  write: (text: string) => void = (t) => process.stderr.write(t),
): void {
  write(`${STDERR_CODES.includes(code) ? code : "ENGINE_FAILED"}\n`);
}

/** The codes an answer may carry back to the pool. */
export type AnswerCode = "VALIDATION_FAILED" | "READ_REJECTED" | "INTERNAL";
