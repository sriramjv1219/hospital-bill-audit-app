import "server-only";

/**
 * Characters of the Indian scripts BR1.4 names: Devanagari, Bengali, Gurmukhi, Gujarati,
 * Oriya, Tamil, Telugu, Kannada and Malayalam, by the platform's Unicode script extensions
 * (TS-5), so shared marks such as the danda count too.
 */
const INDIAN_SCRIPT =
  /[\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}]/u;

/** True when `text` holds any character of an Indian script (BR1.4). */
export function hasIndianScript(text: string): boolean {
  return INDIAN_SCRIPT.test(text);
}

/** True when any of the texts holds an Indian-script character (one row's cells). */
export function rowHasIndianScript(texts: readonly string[]): boolean {
  return texts.some(hasIndianScript);
}
