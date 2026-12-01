import "server-only";
import type { ReadValue } from "@/contracts/types/shapes";
import type { ValueRead } from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import { parseAmount, type AmountOptions } from "@/units/bill-analysis/parse/amounts";
import {
  istToInstant,
  parseDate,
  parseDateTime,
  parseTime,
} from "@/units/bill-analysis/parse/dates";
import { parsePercent, parseQuantity } from "@/units/bill-analysis/parse/quantities";

/*
 * Turning a printed value into a ValueRead with its low-confidence mark (BR2.1 to BR2.5;
 * Functional Design R-13). Values are parsed only here, when the bill model is built or a family
 * correction arrives; the page readings keep the text as printed (BR1.1).
 */

/** The kinds of value, which decide the low-confidence line (BR2.5). */
export type ValueKind = "money" | "quantity" | "date" | "time" | "percent" | "text";

/** The low-confidence line for a kind: numbers, dates and times, or text (BR2.5; Q3 A). */
export function lowLine(kind: ValueKind, settings: AnalysisSettings): number {
  return kind === "text" ? settings.lowConfidenceText : settings.lowConfidenceNumbers;
}

/** A confidence just below the low line, for a value that did not parse unambiguously (BR2.2). */
export function belowLine(line: number): number {
  return Math.max(0, Math.round((line - 0.01) * 100) / 100);
}

/**
 * True while a value is low and unconfirmed (BR2.5, BR2.6): its confidence is below the line for
 * its kind, or it has no parsed value. A confirmed value is never low.
 */
export function isLow<T>(
  value: ValueRead<T>,
  kind: ValueKind,
  settings: AnalysisSettings,
): boolean {
  if (value.confirmed) return false;
  return value.value === undefined || value.confidence < lowLine(kind, settings);
}

/** A value read with its parse: the value, or none (ambiguous texts sit below the low line). */
function settle<T>(
  read: ReadValue,
  kind: ValueKind,
  settings: AnalysisSettings,
  parsed: T | undefined,
  ambiguous: boolean,
): ValueRead<T> {
  const confidence = ambiguous
    ? Math.min(read.confidence, belowLine(lowLine(kind, settings)))
    : read.confidence;
  return {
    ...(parsed !== undefined ? { value: parsed } : {}),
    printed: read.text,
    confidence,
    confirmed: false,
  };
}

/** A money value (BR2.1, BR2.2). */
export function moneyValue(
  read: ReadValue,
  settings: AnalysisSettings,
  options: AmountOptions = {},
): ValueRead<number> {
  const parsed = parseAmount(read.text, options);
  return settle(
    read,
    "money",
    settings,
    parsed.kind === "value" ? parsed.paise : undefined,
    parsed.kind === "ambiguous",
  );
}

/** A quantity (BR2.4). */
export function quantityValue(read: ReadValue, settings: AnalysisSettings): ValueRead<number> {
  return settle(read, "quantity", settings, parseQuantity(read.text)?.value, false);
}

/** A calendar date, day first (BR2.3). A date printed with a time keeps only the date here. */
export function dateValue(read: ReadValue, settings: AnalysisSettings): ValueRead<string> {
  const date = parseDate(read.text) ?? parseDateTime(read.text)?.date;
  return settle(read, "date", settings, date, false);
}

/**
 * A time in IST stored as the UTC instant on its date (BR2.3). With no date to place it on, or a
 * time that does not parse, it has no value.
 */
export function timeValue(
  read: ReadValue,
  date: string | undefined,
  settings: AnalysisSettings,
): ValueRead<string> {
  const withDate = parseDateTime(read.text);
  const time = withDate?.time ?? parseTime(read.text);
  const on = withDate?.date ?? date;
  return settle(read, "time", settings, time && on ? istToInstant(on, time) : undefined, false);
}

/** A stated percentage. */
export function percentValue(read: ReadValue, settings: AnalysisSettings): ValueRead<number> {
  return settle(read, "percent", settings, parsePercent(read.text)?.value, false);
}

/** A text value; empty text has no value. */
export function textValue(read: ReadValue, settings: AnalysisSettings): ValueRead<string> {
  const trimmed = read.text.trim();
  return settle(read, "text", settings, trimmed.length > 0 ? trimmed : undefined, false);
}
