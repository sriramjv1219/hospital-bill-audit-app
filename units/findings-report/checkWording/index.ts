/*
 * checkWording (W7; BR12.6; TS-9): a pure function, text in and `{ passes, problems }` out. It
 * finds banned words at a word start (BR12.1) and withholding-payment phrases (BR12.2) in one pass
 * with one precompiled pattern, over the text normalised to NFKC and lower case, and reports each
 * problem with its position in the text as given. It never stores, logs or sends the text: family-ui
 * bundles it and runs it on the family's device. It imports only the wording rules.
 */
import {
  BANNED_WORD_STARTS,
  INVISIBLE_CHARACTERS,
  WITHHOLDING_PHRASES,
} from "@/units/findings-report/wording/wordingRules";

/**
 * A string only this module's script chunk holds, so the letter-page size check can find the chunk
 * among the page's scripts (R-16). family-ui's letter page loads this module with a dynamic
 * `import()`, which keeps every export, so the marker stays in the chunk; the bundle-size test
 * checks that it survives minification.
 */
export const CHECK_WORDING_CHUNK_MARKER = "hbc-check-wording-chunk";

/** One problem found, with its position in the original text. */
export interface WordingProblem {
  readonly kind: "banned-term" | "withholding-phrase";
  readonly term: string;
  readonly start: number;
  readonly end: number;
}

/** The result of the check. */
export interface WordingCheck {
  readonly passes: boolean;
  readonly problems: WordingProblem[];
}

const NOT_WORD = "(?<![\\p{L}\\p{N}])";
const BANNED = `${NOT_WORD}(?<banned>(?:${BANNED_WORD_STARTS.join("|")})\\p{L}*)`;
const WITHHOLDING = `${NOT_WORD}(?<withholding>${WITHHOLDING_PHRASES.join("|")})(?![\\p{L}\\p{N}])`;
const PATTERN = new RegExp(`${BANNED}|${WITHHOLDING}`, "gu");
const INVISIBLE = new Set<string>(INVISIBLE_CHARACTERS);

/** The text normalised for matching, with each normalised unit's position in the original. */
export interface NormalisedText {
  readonly text: string;
  /** For each UTF-16 unit of `text`, the original start of the character it came from. */
  readonly starts: number[];
  /** For each UTF-16 unit of `text`, the original end of the character it came from. */
  readonly ends: number[];
}

/** NFKC and lower case per character, dropping invisible characters, keeping positions. */
export function normalise(input: string): NormalisedText {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  for (const char of input) {
    const end = index + char.length;
    if (!INVISIBLE.has(char)) {
      const out = char.normalize("NFKC").toLowerCase();
      for (let i = 0; i < out.length; i += 1) {
        starts.push(index);
        ends.push(end);
      }
      text += out;
    }
    index = end;
  }
  return { text, starts, ends };
}

/** Finds the problems in a normalised text; positions are in the original. */
export function problemsIn(normalised: NormalisedText, original: string): WordingProblem[] {
  const problems: WordingProblem[] = [];
  PATTERN.lastIndex = 0;
  for (const match of normalised.text.matchAll(PATTERN)) {
    const at = match.index;
    const length = match[0].length;
    const start = normalised.starts[at];
    const end = normalised.ends[at + length - 1];
    problems.push({
      kind: match.groups?.banned !== undefined ? "banned-term" : "withholding-phrase",
      term: original.slice(start, end),
      start,
      end,
    });
  }
  return problems;
}

/** Checks one text (W7). */
export function checkWording(text: string): WordingCheck {
  const problems = problemsIn(normalise(text), text);
  return { passes: problems.length === 0, problems };
}
