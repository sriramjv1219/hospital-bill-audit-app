/**
 * @jest-environment node
 */
// The internal-ui speed job's result file (code-generation Step 50): its shape, the 95th percentile,
// and a miss marked rather than failed. Synthetic samples only.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FORMS,
  NOT_MEASURED,
  TARGETS,
  formOf,
  parseSamples,
  percentile95,
  recordSamples,
  resultFileOf,
  summaryOf,
  type Sample,
} from "@/tests/perf/internal-ui/results";

const META = { commit: "a".repeat(40), form: "short" as const, measuredAt: "2026-12-23T00:00:00Z" };

/** Every target met by one sample at half its maximum. */
const allPassing = (): Sample[] => TARGETS.map((t) => ({ id: t.id, value: t.max / 2 }));

describe("formOf and FORMS", () => {
  it("is short unless full is named", () => {
    expect(formOf(undefined)).toBe("short");
    expect(formOf("full")).toBe("full");
    expect(formOf("FULL")).toBe("short");
  });

  it("measures 20 runs at the design's sizes in the full form", () => {
    expect(FORMS.full).toEqual({ runs: 20, bills: 2000, items: 2000 });
    expect(FORMS.short.runs).toBeLessThan(FORMS.full.runs);
  });
});

describe("percentile95", () => {
  it("takes the nearest rank", () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile95(values)).toBe(19);
    expect(percentile95([5])).toBe(5);
  });

  it("refuses no samples", () => {
    expect(() => percentile95([])).toThrow("no samples");
  });
});

describe("parseSamples and recordSamples", () => {
  it("skips broken and empty lines", () => {
    const text = '{"id":"page-frame","value":10}\nnot json\n\n{"id":"x","value":"slow"}\n';
    expect(parseSamples(text)).toEqual([{ id: "page-frame", value: 10 }]);
  });

  it("appends one line per sample that parses back", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "iu-perf-"));
    try {
      const file = path.join(dir, "nested", "raw.ndjson");
      recordSamples([{ id: "page-data", value: 12.5, label: "/internal" }], file);
      recordSamples([{ id: "page-data", value: 13 }], file);
      expect(parseSamples(readFileSync(file, "utf8"))).toEqual([
        { id: "page-data", value: 12.5, label: "/internal" },
        { id: "page-data", value: 13 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("resultFileOf", () => {
  it("has the result file's shape, with every target and the not-measured figures", () => {
    const result = resultFileOf(allPassing(), META);
    expect(result).toMatchObject({ schemaVersion: 1, commit: META.commit, form: "short" });
    expect(result.figures.map((f) => f.id)).toEqual([
      ...TARGETS.map((t) => t.id),
      ...Object.keys(NOT_MEASURED),
    ]);
    for (const f of result.figures) {
      expect(f).toEqual(
        expect.objectContaining({
          nfr: expect.stringMatching(/^NFR1\.[1-7]$/),
          target: expect.any(Number),
          status: expect.stringMatching(/^(pass|miss|not-measured)$/),
        }),
      );
    }
  });

  it("passes a figure at or under its target", () => {
    const result = resultFileOf(allPassing(), META);
    const frame = result.figures.find((f) => f.id === "page-frame")!;
    expect(frame).toMatchObject({ status: "pass", p95: 500, samples: 1 });
    expect(result.misses).toBe(Object.keys(NOT_MEASURED).length);
  });

  it("marks a miss and names the worst sample", () => {
    const samples = [
      ...allPassing(),
      ...Array.from({ length: 19 }, () => ({
        id: "page-data",
        value: 2500,
        label: "/internal/admin/accounts",
      })),
    ];
    const result = resultFileOf(samples, META);
    const data = result.figures.find((f) => f.id === "page-data")!;
    expect(data.status).toBe("miss");
    expect(data.p95).toBe(2500);
    expect(data.worst).toBe("/internal/admin/accounts (2500)");
    expect(result.misses).toBe(Object.keys(NOT_MEASURED).length + 1);
  });

  it("marks a figure with no samples as not measured, with a reason", () => {
    const result = resultFileOf([], META);
    const poll = result.figures.find((f) => f.id === "poll-wrong-reads")!;
    expect(poll).toMatchObject({ status: "not-measured", samples: 0 });
    expect(poll.reason).toMatch(/no sample/);
  });

  it("keeps the draft save and the 25 MB upload as not measured, each with its NFR", () => {
    const result = resultFileOf(allPassing(), META);
    expect(result.figures.find((f) => f.id === "draft-save")).toMatchObject({
      nfr: "NFR1.5",
      status: "not-measured",
    });
    expect(result.figures.find((f) => f.id === "upload-25mb")).toMatchObject({
      nfr: "NFR1.7",
      status: "not-measured",
    });
  });
});

describe("summaryOf", () => {
  it("writes one row per figure and marks a miss in bold", () => {
    const samples = [...allPassing(), { id: "label-keystroke", value: 400 }];
    const summary = summaryOf(resultFileOf(samples, META));
    expect(summary).toContain("### internal-ui performance (short form, aaaaaaaaaaaa)");
    expect(summary).toContain(
      "| NFR1.4 | interaction to next paint per keystroke | 400 ms | 100 ms | **MISS** |",
    );
    expect(summary).toContain(
      "| NFR1.1 | page frame shown, every page | 500 ms | 1000 ms | pass |",
    );
    expect(summary).toContain("not measured");
    expect(summary).toContain("A miss is marked, not failed");
  });
});
