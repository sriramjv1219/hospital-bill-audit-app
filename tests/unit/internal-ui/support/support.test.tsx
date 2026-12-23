/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 45 (W23; US10.4; BR7.1, BR7.2; NFR7.7): the support material's
// renderer keeps headings, paragraphs, lists, bold and https links only; raw HTML, scripts and links
// of other schemes are dropped; the support page draws the real support material file.
import "@testing-library/jest-dom";
import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import {
  dropHtml,
  inline,
  MarkdownView,
  parseMarkdown,
} from "@/units/internal-ui/support/MarkdownView";
import { materialOf, SupportPage } from "@/units/internal-ui/support/SupportPage";
import { t } from "@/text/catalogue";
import { fakeClient, ready, refused } from "../fakeClient";

const MATERIAL = readFileSync(path.join(process.cwd(), "text", "support-material.md"), "utf8");

describe("parseMarkdown", () => {
  it("reads headings, paragraphs over several lines, and both kinds of list", () => {
    expect(
      parseMarkdown(
        "# Title\n\nOne\ntwo.\n\n- a\n  more\n* b\n\n1. first\n2) second\n#### Deep\n###### Deeper",
      ),
    ).toEqual([
      { kind: "heading", level: 1, text: "Title" },
      { kind: "paragraph", text: "One two." },
      { kind: "list", ordered: false, items: ["a more", "b"] },
      { kind: "list", ordered: true, items: ["first", "second"] },
      { kind: "heading", level: 4, text: "Deep" },
      { kind: "heading", level: 4, text: "Deeper" },
    ]);
  });

  it("starts a new list when the kind changes and ends a paragraph at a list", () => {
    expect(parseMarkdown("Text\n- a\n1. b")).toEqual([
      { kind: "paragraph", text: "Text" },
      { kind: "list", ordered: false, items: ["a"] },
      { kind: "list", ordered: true, items: ["b"] },
    ]);
  });
});

describe("dropHtml", () => {
  it("drops scripts and styles whole, comments and every tag", () => {
    expect(dropHtml('A<script>alert("x")</script>B<style>p{}</style>C<!-- note -->D')).toBe("ABCD");
    expect(dropHtml('<img src=x onerror="alert(1)">Kept <b>bold</b>')).toBe("Kept bold");
    expect(dropHtml("An open <script>never closed")).toBe("An open ");
    expect(dropHtml("1 < 2 and 3 > 2")).toBe("1 < 2 and 3 > 2");
  });

  it("repeats until no tag is left, so a removal cannot leave a new tag behind", () => {
    expect(dropHtml("<<b>script>alert(1)<</b>/script>After")).toBe("After");
    expect(dropHtml("<<!-- x -->img src=x onerror=alert(1)>Kept")).toBe("Kept");
    expect(dropHtml("<!<!-- a -->-- b -->Kept")).toBe("Kept");
    // Nested or split tags: whatever words are left, no tag, comment or end tag is.
    for (const input of [
      "<<b>script>",
      "<scr<script>x</script>ipt>alert(1)</script>Kept",
      "<sty<style>le>p{}</style>",
      "<<i>iframe src=x>",
      "<</b>/script>",
      "<<<b>b>script>",
    ]) {
      expect(dropHtml(input)).not.toMatch(/<[A-Za-z!/]/);
    }
  });
});

describe("MarkdownView", () => {
  it("renders no raw HTML: no script, image, iframe or handler reaches the page", () => {
    const { container } = render(
      <MarkdownView
        markdown={
          '## Help\n\n<script>window.__x = 1</script>\n<iframe src="https://x.test"></iframe>\n<img src=x onerror=alert(1)>Safe text'
        }
      />,
    );
    expect(container.querySelector("script, img, iframe, [onerror]")).toBeNull();
    expect(container).toHaveTextContent("Safe text");
    expect(container).not.toHaveTextContent("window.__x");
  });

  it("draws https links as links and other schemes as words only", () => {
    render(
      <MarkdownView
        markdown={
          "See [the notice](https://example.test/privacy), [bad](javascript:void0), [plain](http://example.test) and [mail](mailto:x@example.test)."
        }
      />,
    );
    expect(screen.getByRole("link", { name: "the notice" })).toHaveAttribute(
      "href",
      "https://example.test/privacy",
    );
    expect(screen.getByRole("link", { name: "the notice" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByTestId("markdown-view")).toHaveTextContent(
      "See the notice, bad, plain and mail.",
    );
  });

  it("keeps bold as strong text", () => {
    const { container } = render(<>{inline("A **kept** word")}</>);
    expect(container.querySelector("strong")).toHaveTextContent("kept");
  });

  it("leaves out the first title when the page draws its own h1, and starts below it", () => {
    render(
      <>
        <h1>Page</h1>
        <MarkdownView markdown={"# Support material\n\n# Second\n\n## Part"} skipTitle />
      </>,
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Second",
      "Part",
    ]);
  });
});

describe("SupportPage", () => {
  it("draws the support material file as headings and lists, with one h1", async () => {
    const fake = fakeClient({
      "GET /support-material": () => ready({ format: "markdown", text: MATERIAL }),
    });
    render(<SupportPage client={fake.client} />);
    expect(await screen.findByTestId("markdown-view")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("heading", { name: "Why we cannot look up a family's case" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("list").length).toBeGreaterThanOrEqual(4);
    expect(fake.calls).toHaveLength(1);
  });

  it("says the material is empty for an odd answer, and offers Try again on failure", async () => {
    expect(materialOf({ format: "html", text: "<p>x</p>" })).toBe("");
    const empty = fakeClient({ "GET /support-material": () => ready({}) });
    const { unmount } = render(<SupportPage client={empty.client} />);
    expect(await screen.findByTestId("support-empty")).toBeInTheDocument();
    unmount();
    const down = fakeClient({
      "GET /support-material": () =>
        refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }),
    });
    render(<SupportPage client={down.client} />);
    expect(
      await screen.findByRole("button", { name: t("internal.try-again") }),
    ).toBeInTheDocument();
  });
});
