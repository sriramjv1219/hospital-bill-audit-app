// Password attempts on a protected PDF (BR5.2, BR5.3; code-generation Step 41). Pure: no I/O.
// Only the count of wrong passwords is ever kept; the password itself never is (BR5.1).
import "@/units/document-intake/boundary";

/** The most wrong passwords a protected file allows (BR5.2). */
export const PASSWORD_ATTEMPTS = 5;

/** How many attempts are left after `wrongPasswordCount` wrong passwords: 5 minus the count, at least 0 (BR5.2). */
export function attemptsLeft(wrongPasswordCount: number): number {
  return Math.max(0, PASSWORD_ATTEMPTS - Math.max(0, Math.trunc(wrongPasswordCount)));
}

/** What one more wrong password does: counts it and, at the fifth, uses the attempts up (BR5.3). */
export function afterWrongPassword(wrongPasswordCount: number): {
  readonly wrongPasswordCount: number;
  readonly attemptsLeft: number;
  readonly used: boolean;
} {
  const count = Math.min(PASSWORD_ATTEMPTS, Math.max(0, Math.trunc(wrongPasswordCount)) + 1);
  const left = attemptsLeft(count);
  return { wrongPasswordCount: count, attemptsLeft: left, used: left === 0 };
}
