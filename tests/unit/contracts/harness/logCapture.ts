// Captures what the allow-list logger writes, by pointing it at an in-memory destination.
import { setLogDestination } from "@/contracts/server/log/logger";

export interface CapturedLogs {
  /** Raw JSON lines, as they would reach standard output. */
  raw(): string;
  /** Parsed lines. */
  lines(): Record<string, unknown>[];
  /** Parsed lines marked as alerts. */
  alerts(): Record<string, unknown>[];
  /** Restores standard output. */
  stop(): void;
}

export function captureLogs(): CapturedLogs {
  const written: string[] = [];
  setLogDestination({ write: (line: string) => void written.push(line) });
  return {
    raw: () => written.join(""),
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
    alerts: () =>
      written
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.alert === true),
    stop: () => setLogDestination(undefined),
  };
}
