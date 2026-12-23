import type { ReactNode } from "react";
import { sourceLink } from "@/units/internal-ui/rules/changes";

/*
 * The support material's renderer (internal-ui W23 step 2; BR7.1; NFR7.7; code-generation Step
 * 45): headings, paragraphs and lists only, with **bold** and links. Raw HTML is dropped, with the
 * whole content of `<script>` and `<style>` elements and HTML comments; a link is drawn as a link
 * only for a parsed `https:` address (the same rule as a change's source), any other scheme is its
 * words only. Nothing is set as HTML: every piece is React text, so nothing in the file can run.
 */

/** One block of the material. */
export type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly string[] };

/**
 * Raw HTML, in one pattern so a single replace removes it: script and style elements whole (to their
 * end tag, or to the end of the text), comments, then every other tag. At one position the earlier
 * alternatives are tried first.
 */
const RAW_HTML =
  /<script\b[\s\S]*?(?:<\/script\s*>|$)|<style\b[\s\S]*?(?:<\/style\s*>|$)|<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z][^>]*>?/gi;

/**
 * The text with raw HTML removed. The removal repeats until nothing changes, because one pass can
 * leave a new tag behind (`<<b>script>` loses `<b>` and becomes `<script>`). Each pass that changes
 * the text makes it shorter, so the loop ends.
 */
export function dropHtml(text: string): string {
  let input = text;
  let previous: string;
  do {
    previous = input;
    input = input.replace(RAW_HTML, "");
  } while (input !== previous);
  return input;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,3}[.)]\s+(.*)$/;

/** The blocks of a Markdown text (the subset above). */
export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | undefined;
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
    if (list) blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
    list = undefined;
  };
  for (const raw of dropHtml(markdown).split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === "") {
      flush();
      continue;
    }
    const heading = HEADING.exec(line.trim());
    if (heading) {
      flush();
      const level = Math.min(4, heading[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ kind: "heading", level, text: heading[2]!.trim() });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? undefined : NUMBERED.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      if (paragraph.length > 0) flush();
      const ordered = numbered !== undefined && numbered !== null;
      if (list && list.ordered !== ordered) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[1]!.trim());
      continue;
    }
    if (list) {
      // A line under a list item continues that item.
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

const INLINE = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** A line's words with **bold** and links; a link that is not https is its words only. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > at) out.push(text.slice(at, start));
    if (match[1] !== undefined) {
      out.push(<strong key={start}>{match[1]}</strong>);
    } else {
      const href = sourceLink(match[3]!);
      out.push(
        href ? (
          <a key={start} href={href} rel="noopener noreferrer" className="text-primary underline">
            {match[2]}
          </a>
        ) : (
          match[2]
        ),
      );
    }
    at = start + match[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const HEADING_CLASS = {
  1: "text-2xl font-semibold",
  2: "text-xl font-semibold",
  3: "text-lg font-semibold",
  4: "font-semibold",
} as const;

export function MarkdownView({
  markdown,
  skipTitle = false,
}: {
  readonly markdown: string;
  /** The page draws its own `h1`: a first level-1 heading is not drawn again. */
  readonly skipTitle?: boolean;
}) {
  const all = parseMarkdown(markdown);
  const blocks = skipTitle && all[0]?.kind === "heading" && all[0].level === 1 ? all.slice(1) : all;
  return (
    <div className="flex max-w-3xl flex-col gap-3" data-testid="markdown-view">
      {blocks.map((block, i) => {
        if (block.kind === "heading") {
          // The page's own h1 is the only h1 when it draws one.
          const level = skipTitle ? Math.min(4, Math.max(2, block.level)) : block.level;
          const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4";
          return (
            <Tag key={i} className={HEADING_CLASS[level as 1 | 2 | 3 | 4]}>
              {inline(block.text)}
            </Tag>
          );
        }
        if (block.kind === "paragraph") return <p key={i}>{inline(block.text)}</p>;
        const List = block.ordered ? "ol" : "ul";
        return (
          <List key={i} className={block.ordered ? "list-decimal pl-6" : "list-disc pl-6"}>
            {block.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
