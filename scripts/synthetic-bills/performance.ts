/**
 * Synthetic pages for the reader performance runs (Infrastructure Design section 3): `count`
 * distinct pages of a long made-up bill, as digital-PDF pages or photographed pages. Generated
 * in memory, never committed; every value is invented.
 */
import { columns, header, line, pageMarker, title, type PageSpec } from "./layout";
import { renderPage } from "./render";

const LINES_PER_PAGE = 30;

export function performancePage(kind: "pdf" | "photo", index: number, count: number): PageSpec {
  const rows = [
    title("SYNTHETIC PERFORMANCE BILL - NOT A REAL BILL"),
    header(["billNumber", "Bill No", `PERF-${String(index + 1).padStart(4, "0")}`]),
    columns(),
    ...Array.from({ length: LINES_PER_PAGE }, (_, i) => {
      const n = index * LINES_PER_PAGE + i + 1;
      const rupees = 100 + (n % 37) * 25;
      return line(
        `PF${String(n).padStart(4, "0")}`,
        `Synthetic item ${n}`,
        "1",
        `${rupees}.00`,
        `${rupees}.00`,
      );
    }),
    pageMarker(index + 1, count),
  ];
  return kind === "pdf"
    ? {
        id: `perf-pdf-${index}`,
        fileName: "",
        documentType: "final-bill",
        format: "pdf-text",
        rows,
        legibility: 1,
        confidence: 1,
      }
    : {
        id: `perf-photo-${index}`,
        fileName: "",
        documentType: "final-bill",
        format: "photo",
        rows,
        image: { skewDegrees: 0.7, specks: 0.002, dropout: 0.01, seed: 900 + index },
        legibility: 0.85,
        confidence: 0.9,
      };
}

/** `count` pages of one synthetic bill. */
export function performanceBill(kind: "pdf" | "photo", count: number): Uint8Array[] {
  return Array.from({ length: count }, (_, i) => renderPage(performancePage(kind, i, count)));
}
