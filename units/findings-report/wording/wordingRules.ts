/*
 * The wording rules shared by the device-side check and the build-time guard (BR12.1, BR12.2;
 * TS-9). This module imports nothing, so family-ui can bundle `checkWording` for the browser.
 * Founder-owned wording: changes go through the founder's approval (NFR17.2).
 */

/** The version of these rules (part of the catalogue's content version). */
export const WORDING_RULES_VERSION = "1";

/** Banned word starts (BR12.1): any word beginning with one of these is matched. */
export const BANNED_WORD_STARTS = ["fraud", "scam", "cheat", "illegal"] as const;

/**
 * Withholding-payment phrases and their common forms (BR12.2), as regular-expression sources
 * over normalised text (NFKC, lower case). Any run of spacing counts as one space, and the
 * apostrophe may be straight, curly or left out.
 */
export const WITHHOLDING_PHRASES = [
  "do\\s+not\\s+pay",
  "don['’]?t\\s+pay",
  "not\\s+to\\s+pay",
  "no\\s+need\\s+to\\s+pay",
  "refus(?:e|es|ed|ing)\\s+to\\s+pay",
  "withh(?:old|olds|eld|olding)\\s+(?:the\\s+)?payments?",
  "stop\\s+payments?",
] as const;

/** Characters that can hide a word and are dropped before matching (zero-width and soft hyphen). */
export const INVISIBLE_CHARACTERS = ["­", "​", "‌", "‍", "⁠", "﻿"] as const;

/** Advice shown with a problem; the screen's gentle note names the word (BR12.6). */
export const REPLACEMENT_ADVICE = {
  "banned-term": "Describe what the bill shows instead, for example 'this charge appears twice'.",
  "withholding-phrase":
    "Ask for the charge to be explained or corrected instead; you can raise issues after paying.",
} as const;
