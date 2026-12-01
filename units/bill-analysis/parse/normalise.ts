import "server-only";

/** An abbreviation list ready for lookup: normalised abbreviation to normalised expansion. */
export type Abbreviations = ReadonlyMap<string, string>;

const NO_ABBREVIATIONS: Abbreviations = new Map();

/** Lower-cases, keeps a decimal point between digits, turns every other mark into a space. */
function tokens(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d)\.(?=\d)/g, "$1\u0000")
    .replace(/[^\p{L}\p{N}\u0000]+/gu, " ")
    .replace(/\u0000/g, ".")
    .split(" ")
    .filter((token) => token.length > 0);
}

/**
 * Normalises text the same way for every comparison (BR4.4): abbreviations expanded from the
 * snapshot's list (for example `inj` to `injection`, `tab` to `tablet`), lower case, single
 * spaces, and every punctuation mark dropped except a decimal point between digits ("1.5 mg").
 * Deterministic, with no fuzzy matching (TS-5).
 */
export function normaliseText(
  text: string,
  abbreviations: Abbreviations = NO_ABBREVIATIONS,
): string {
  const out: string[] = [];
  for (const token of tokens(text)) out.push(abbreviations.get(token) ?? token);
  return out.join(" ");
}

/** Builds the lookup map from the snapshot's abbreviation list, normalising both sides once. */
export function abbreviationMap(list: Readonly<Record<string, string>>): Abbreviations {
  const map = new Map<string, string>();
  for (const [abbreviation, expansion] of Object.entries(list)) {
    const key = tokens(abbreviation).join(" ");
    if (key.length > 0 && !key.includes(" ")) map.set(key, tokens(expansion).join(" "));
  }
  return map;
}

/** True when `phrase` (already normalised) appears in `text` (already normalised) as whole words. */
export function containsPhrase(text: string, phrase: string): boolean {
  if (phrase.length === 0) return false;
  return ` ${text} `.includes(` ${phrase} `);
}
