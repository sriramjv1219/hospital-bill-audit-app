import "server-only";
import type { ConsentedClinicalSummary } from "@/contracts/types/shapes";
import type { ClinicalTerm } from "@/contracts/server/schemas/snapshotContent";

/*
 * Term matching for the consented extract (change notes CN-30, CN-31; feedback-insights BR5.14).
 * Each diagnosis and procedure read is matched against the `procedure-term` and `diagnosis-term`
 * lists of the snapshot the case was built with: lower-cased, punctuation and spaces collapsed, and
 * equal to a term's name or one of its synonyms. Only the matched standard names (at most 10 each,
 * without duplicates) and the not-on-list counts leave this unit, never a string as read, so a
 * name or other identifier written next to a diagnosis never reaches a stored record.
 */

/** The most matched names kept per list (BR5.14). */
export const MAX_MATCHED_TERMS = 10;

/** The comparison form: lower case, every run of punctuation or space as one space, trimmed. */
export function normaliseTerm(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A lookup from a term's normalised name and synonyms to its standard name. */
export type TermIndex = ReadonlyMap<string, string>;

/** Builds the lookup for one list; an absent list is empty. */
export function indexTerms(terms: readonly ClinicalTerm[] | undefined): TermIndex {
  const index = new Map<string, string>();
  for (const term of terms ?? []) {
    for (const form of [term.name, ...term.synonyms]) {
      const key = normaliseTerm(form);
      if (key && !index.has(key)) index.set(key, term.name);
    }
  }
  return index;
}

/** The matched standard names (at most 10, first seen first, no repeats) and the unmatched count. */
export function matchTerms(
  read: readonly string[],
  index: TermIndex,
): { names: string[]; notOnList: number } {
  const names: string[] = [];
  let notOnList = 0;
  for (const text of read) {
    const name = index.get(normaliseTerm(text));
    if (name === undefined) {
      notOnList += 1;
      continue;
    }
    if (!names.includes(name) && names.length < MAX_MATCHED_TERMS) names.push(name);
  }
  return { names, notOnList };
}

/** The consented clinical summary of what was read, against the snapshot's two lists. */
export function matchClinicalSummary(
  read: { readonly procedures: readonly string[]; readonly diagnoses: readonly string[] },
  lists: {
    readonly procedureTerms?: readonly ClinicalTerm[];
    readonly diagnosisTerms?: readonly ClinicalTerm[];
  },
): ConsentedClinicalSummary {
  const procedures = matchTerms(read.procedures, indexTerms(lists.procedureTerms));
  const diagnoses = matchTerms(read.diagnoses, indexTerms(lists.diagnosisTerms));
  return {
    procedures: procedures.names,
    diagnoses: diagnoses.names,
    proceduresNotOnList: procedures.notOnList,
    diagnosesNotOnList: diagnoses.notOnList,
  };
}
