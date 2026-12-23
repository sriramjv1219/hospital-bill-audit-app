import { z } from "zod";

/*
 * Calendar dates, browser-safe (change note CN-IU6). `calendarDate` moved here from
 * `contracts/server/schemas/primitives.ts`, which re-exports it.
 */

/** An ISO 8601 calendar date, such as `2026-11-15` (BR2.6). */
export const calendarDate = z.iso.date();
