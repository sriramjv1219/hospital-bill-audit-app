import "@/units/findings-report/boundary";
import type { Paragraph } from "@/contracts/types/shapes";
import type { GlossaryTerm } from "@/units/findings-report/model/catalogue";
import { GLOSSARY } from "@/units/findings-report/wording/glossary";

/*
 * Glossary terms explained inline at their first use in each report part (BR12.8; AC5.5.1). One
 * `Glosser` per part: the first segment matching a term's form carries the term's ID and plain
 * explanation; later uses in the same part do not.
 */

interface Form {
  readonly term: GlossaryTerm;
  readonly pattern: RegExp;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const FORMS: readonly Form[] = GLOSSARY.flatMap((term) =>
  // Longer forms first, so "ceiling prices" is found before "ceiling price".
  [...term.forms]
    .sort((a, b) => b.length - a.length)
    .map((f) => ({
      term,
      pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escape(f)}(?![\\p{L}\\p{N}])`, "iu"),
    })),
);

/** Wording for one report part, with each glossary term explained at its first use. */
export class Glosser {
  private readonly seen = new Set<string>();

  /** A paragraph of `text`, split so each first use of a term is its own segment. */
  paragraph(text: string): Paragraph {
    const segments: Paragraph["segments"] = [];
    let rest = text;
    while (rest.length > 0) {
      let best: { index: number; length: number; term: GlossaryTerm } | undefined;
      for (const form of FORMS) {
        if (this.seen.has(form.term.termId)) continue;
        const m = form.pattern.exec(rest);
        if (m && (best === undefined || m.index < best.index)) {
          best = { index: m.index, length: m[0].length, term: form.term };
        }
      }
      if (!best) {
        segments.push({ text: rest });
        break;
      }
      if (best.index > 0) segments.push({ text: rest.slice(0, best.index) });
      segments.push({
        text: rest.slice(best.index, best.index + best.length),
        glossaryTermId: best.term.termId,
        inlineExplanation: best.term.plainExplanation,
      });
      this.seen.add(best.term.termId);
      rest = rest.slice(best.index + best.length);
    }
    return { segments: segments.length > 0 ? segments : [{ text: " " }] };
  }

  /** A stored paragraph re-glossed for this part (stored paragraphs hold plain text). */
  from(p: Paragraph): Paragraph {
    return this.paragraph(p.segments.map((s) => s.text).join(""));
  }
}
