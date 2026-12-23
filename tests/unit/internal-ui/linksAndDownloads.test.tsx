/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 46 (NFR7.7, NFR7.8; security-design section 8): the review of
// change-source links and downloads. A source is a link only for a parsed `https:` address; every
// link element in the unit goes to an internal path or through that check; every CSV download is
// built by the formula-safe builder; every file is saved through the one download helper.
import "@testing-library/jest-dom";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { downloadBlob, downloadText } from "@/units/internal-ui/csv/download";
import { csvCell, toCsv } from "@/units/internal-ui/csv/readCsv";
import { sourceLink } from "@/units/internal-ui/rules/changes";

const UNIT = path.join(process.cwd(), "units/internal-ui");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
const sources = files(UNIT).map((f) => ({
  file: path.relative(UNIT, f),
  text: readFileSync(f, "utf8"),
}));

describe("change-source links (NFR7.7)", () => {
  it.each([
    ["https://example.test/gazette", "https://example.test/gazette"],
    ["HTTPS://EXAMPLE.TEST/A", "https://example.test/A"],
  ])("links %p", (source, href) => {
    expect(sourceLink(source)).toBe(href);
  });

  it.each([
    "http://example.test/a",
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "mailto:x@example.test",
    "//example.test/a",
    "/internal/rules",
    "NPPA notice 2026",
    "",
  ])("does not link %p", (source) => {
    expect(sourceLink(source)).toBeUndefined();
  });

  it("draws a raw link element only in the files that check the address first", () => {
    const raw = sources
      .filter((s) => /<a\s/.test(s.text))
      .map((s) => s.file)
      .sort();
    expect(raw).toEqual(
      [
        "parts/SessionEnded.tsx",
        "rules/ChangePage.tsx",
        "shell/SignInView.tsx",
        "shell/SkipLink.tsx",
        "support/MarkdownView.tsx",
      ].sort(),
    );
    for (const s of sources.filter((x) =>
      ["rules/ChangePage.tsx", "support/MarkdownView.tsx"].includes(x.file),
    )) {
      expect(s.text).toContain("sourceLink(");
    }
  });
});

describe("downloads (NFR7.8)", () => {
  it("saves every file through the one download helper", () => {
    const direct = sources.filter(
      (s) => s.file !== "csv/download.ts" && /createObjectURL|\.download\s*=/.test(s.text),
    );
    expect(direct.map((s) => s.file)).toEqual([]);
  });

  it("builds every CSV download with the formula-safe builder", () => {
    for (const s of sources.filter((x) => x.text.includes("downloadText("))) {
      if (s.file === "csv/download.ts") continue;
      if (s.text.includes('"text/csv')) expect(s.text).toContain("toCsv(");
    }
    expect(toCsv([["=1+1", "@x", "ok"]])).toBe("'=1+1,'@x,ok\r\n");
    expect(csvCell("-2")).toBe("'-2");
  });

  it("offers text and bytes as files and revokes the address straight after", () => {
    const seen: string[] = [];
    const deps = {
      createUrl: () => "blob:synthetic",
      revokeUrl: (u: string) => seen.push(`revoke ${u}`),
      click: (h: string, n: string) => seen.push(`click ${h} ${n}`),
    };
    downloadText("a,b", "template.csv", "text/csv", deps);
    downloadBlob(new Blob([new Uint8Array([1])]), "part.tar", deps);
    expect(seen).toEqual([
      "click blob:synthetic template.csv",
      "revoke blob:synthetic",
      "click blob:synthetic part.tar",
      "revoke blob:synthetic",
    ]);
  });

  it("revokes the address even when the click throws", () => {
    const revoked: string[] = [];
    expect(() =>
      downloadBlob(new Blob(["x"]), "x.tar", {
        createUrl: () => "blob:y",
        revokeUrl: (u) => revoked.push(u),
        click: () => {
          throw new Error("blocked");
        },
      }),
    ).toThrow("blocked");
    expect(revoked).toEqual(["blob:y"]);
  });

  it("uses the browser's own link when no click is passed", () => {
    const created = jest.fn(() => "blob:z");
    const revoke = jest.fn();
    const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    downloadBlob(new Blob(["x"]), "x.tar", { createUrl: created, revokeUrl: revoke });
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:z");
    click.mockRestore();
  });
});
