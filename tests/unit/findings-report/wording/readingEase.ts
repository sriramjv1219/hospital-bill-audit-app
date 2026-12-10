// An in-unit reading-ease scorer (findings-report plan Step 10; TS-4; NFR17.1). Test-only: the
// Flesch reading-ease formula with a plain English syllable counter. No dependency.

/** Counts the syllables of one English word, by vowel groups with the common silent endings. */
export function syllables(word: string): number {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (w.length === 0) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, (m) => m[0]);
  w = w.replace(/^y/, "");
  const groups = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 0);
}

/** The words of a text: runs of letters, digits and apostrophes. Links and amounts count as one. */
export function words(text: string): string[] {
  return (
    text.match(/[A-Za-z0-9₹][A-Za-z0-9'’.,:/₹-]*/g)?.map((w) => w.replace(/[.,:]+$/, "")) ?? []
  );
}

/** The number of sentences: runs ending in . ! or ?, at least one. */
export function sentences(text: string): number {
  const ends = text.replace(/https?:\/\/\S+/g, "link").match(/[.!?]+(?=\s|$)/g);
  return Math.max(1, ends ? ends.length : 0);
}

/** The Flesch reading ease of a text; 60 or more is plain English. */
export function readingEase(text: string): number {
  const ws = words(text);
  if (ws.length === 0) return 100;
  const syl = ws.reduce(
    (sum, w) => sum + (/^[0-9₹]/.test(w) || /^https?:/.test(w) ? 1 : syllables(w)),
    0,
  );
  return 206.835 - 1.015 * (ws.length / sentences(text)) - 84.6 * (syl / ws.length);
}
