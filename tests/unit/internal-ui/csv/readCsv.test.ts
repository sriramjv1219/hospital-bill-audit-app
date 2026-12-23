// internal-ui code-generation Step 22 (security-design section 7; S5): the finite-state CSV reader,
// the size check before reading, the 2,001st-row stop and the formula-safe download cells.
// Synthetic data only: every key and value is invented.
import fc from "fast-check";
import {
  checkFileSize,
  csvCell,
  MAX_CSV_BYTES,
  MAX_DATA_ROWS,
  readCsv,
  toCsv,
} from "@/units/internal-ui/csv/readCsv";

const rowsOf = (text: string, max?: number) => {
  const read = readCsv(text, max);
  if (!read.ok) throw new Error(`refused: ${read.refusal.kind}`);
  return read.rows;
};

describe("checkFileSize", () => {
  it("refuses a file over 4 MiB from its size alone, and allows exactly 4 MiB", () => {
    expect(checkFileSize(MAX_CSV_BYTES + 1)).toEqual({ kind: "too-big" });
    expect(checkFileSize(MAX_CSV_BYTES)).toBeUndefined();
    expect(checkFileSize(0)).toBeUndefined();
  });
});

describe("readCsv", () => {
  it("reads plain cells, CRLF and LF line ends, and a final line break", () => {
    expect(rowsOf("a,b\r\n1,2\n3,4\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("drops a leading byte-order mark and skips blank lines", () => {
    expect(rowsOf("\uFEFFa,b\n\n1,2\n\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("reads quoted cells with commas, doubled quotes and line breaks as one row", () => {
    expect(rowsOf('a,b\n"x, y","say ""hi""\nthere"\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
  });

  it("keeps empty cells, including a trailing one", () => {
    expect(rowsOf("a,b,c\n1,,\n")).toEqual([
      ["a", "b", "c"],
      ["1", "", ""],
    ]);
  });

  it("refuses an unclosed quote, naming its line", () => {
    expect(readCsv('a,b\n1,"open\n')).toEqual({
      ok: false,
      refusal: { kind: "bad-quote", line: 2 },
    });
  });

  it("refuses a file with a header only, or nothing", () => {
    expect(readCsv("a,b\n")).toEqual({ ok: false, refusal: { kind: "empty" } });
    expect(readCsv("")).toEqual({ ok: false, refusal: { kind: "empty" } });
  });

  it("S5: refuses 2,001 data rows as soon as the 2,001st row begins, and reads 2,000", () => {
    const header = "itemKey,operation\n";
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `k${i},add`).join("\n");
    expect(readCsv(header + rows(MAX_DATA_ROWS + 1))).toEqual({
      ok: false,
      refusal: { kind: "too-many" },
    });
    const allowed = readCsv(header + rows(MAX_DATA_ROWS));
    expect(allowed.ok && allowed.rows.length).toBe(MAX_DATA_ROWS + 1);
  });

  it("stops before reading the rest once the limit is passed", () => {
    // The rest of the file holds an unclosed quote: it is never reached.
    expect(readCsv('h\n1\n2\n3\n"never closed', 2)).toEqual({
      ok: false,
      refusal: { kind: "too-many" },
    });
  });
});

describe("csvCell and toCsv", () => {
  it.each(["=SUM(A1)", "+1", "-2", "@cmd", "\tx"])("makes %p formula-safe", (value) => {
    expect(csvCell(value).replace(/^"|"$/g, "").startsWith("'")).toBe(true);
  });

  it("quotes cells with commas, quotes or line breaks, and leaves plain cells alone", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "x"')).toBe('"say ""x"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("writes CRLF rows", () => {
    expect(
      toCsv([
        ["a", "b"],
        ["1", "2"],
      ]),
    ).toBe("a,b\r\n1,2\r\n");
  });

  it("round-trips any safe cells through toCsv and readCsv (property)", () => {
    const cell = fc
      .string({ maxLength: 12 })
      .filter((s) => !/^[=+\-@\t\r]/.test(s) && !s.includes("\r"));
    fc.assert(
      fc.property(
        fc.array(fc.array(cell, { minLength: 2, maxLength: 2 }), { minLength: 2, maxLength: 6 }),
        (rows) => {
          // A row of only empty cells reads back as a blank line, which is skipped; keep one marker.
          const marked = rows.map((r) => ["x", ...r]);
          const read = readCsv(toCsv(marked));
          expect(read).toEqual({ ok: true, rows: marked });
        },
      ),
    );
  });
});
