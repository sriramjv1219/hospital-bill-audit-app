// Report wording drawn exactly as given (BR7.1; NFR7.6): each segment of a `Paragraph` becomes a
// React text node, never markup, so text holding markup shows as literal characters. A glossary
// term is followed by its inline explanation in brackets (AC5.5.1).
import type { Paragraph } from "@/contracts/types/shapes";

/** A paragraph's segments as one string, the inline explanation after its term. */
export function paragraphString(paragraph: Paragraph): string {
  return paragraph.segments
    .map((s) => (s.inlineExplanation ? `${s.text} (${s.inlineExplanation})` : s.text))
    .join("")
    .trim();
}

/** A paragraph of report wording as a `<p>` of plain text. */
export function ParagraphText({
  paragraph,
  className,
  testId,
}: {
  readonly paragraph: Paragraph;
  readonly className?: string;
  readonly testId?: string;
}) {
  return (
    <p className={className} data-testid={testId}>
      {paragraphString(paragraph)}
    </p>
  );
}
