// Step 6: telemetry events and label checks survive the allow-list logger (NFR8.1, NFR18.1),
// and the alert rules fire and clear on synthetic event streams (NFR18.2, NFR Design R-11).
import { clearLogValueValidators, log } from "@/contracts/server/log/logger";
import { LOG_EVENTS } from "@/contracts/server/log/events";
import { CHECK_IDS } from "@/units/bill-analysis/checks/checkIds";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import {
  AlertRules,
  firingAlerts,
  loadAlertRules,
  percentile,
  type MetricEvent,
} from "@/units/bill-analysis/telemetry/alertEvaluator";
import { BILL_ANALYSIS_EVENTS, pageEvent } from "@/units/bill-analysis/telemetry/events";
import { REASON_CODES, registerBillAnalysisLabels } from "@/units/bill-analysis/telemetry/labels";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

describe("bill-analysis log events and labels", () => {
  let logs: CapturedLogs;
  beforeEach(() => {
    const approved = loadApprovedReaders();
    if (!approved.ok) throw new Error("approved list invalid");
    registerBillAnalysisLabels(approved.value);
    logs = captureLogs();
  });
  afterEach(() => {
    logs.stop();
    clearLogValueValidators();
  });

  it("puts every event on the logger's closed list", () => {
    for (const event of BILL_ANALYSIS_EVENTS) expect(Object.hasOwn(LOG_EVENTS, event)).toBe(true);
    expect(pageEvent("pdf", true)).toBe("reader.page.pdf.ok");
    expect(pageEvent("ocr", false)).toBe("reader.page.ocr.failed");
  });

  it("keeps an approved reader name and version, a check ID and a reason code", () => {
    log("reader.page.pdf.ok", {
      durationMs: 812,
      readerName: "pdfjs-text",
      readerVersion: "6.5.438",
    });
    log("reader.page.ocr.ok", { readerName: "pdfjs-text+tesseract-js" });
    log("checks.run", { checkId: CHECK_IDS[0], reasonCode: "missing-document", count: 1 });
    expect(logs.lines()).toEqual([
      expect.objectContaining({
        event: "reader.page.pdf.ok",
        durationMs: 812,
        readerName: "pdfjs-text",
        readerVersion: "6.5.438",
      }),
      expect.objectContaining({ readerName: "pdfjs-text+tesseract-js" }),
      expect.objectContaining({ checkId: "chk_cal-01", reasonCode: "missing-document", count: 1 }),
    ]);
  });

  it("drops a free-text reader name, an unknown check ID and an unknown reason code", () => {
    log("reader.page.pdf.ok", {
      readerName: "Sample Care Hospital",
      readerVersion: "evil version",
    });
    log("checks.run", { checkId: "chk_made-up", reasonCode: "because the bill said so" });
    const [first, second] = logs.lines();
    expect(first).not.toHaveProperty("readerName");
    expect(first).not.toHaveProperty("readerVersion");
    expect(second).not.toHaveProperty("checkId");
    expect(second).not.toHaveProperty("reasonCode");
  });

  it("drops every label when no check is registered", () => {
    clearLogValueValidators();
    log("reader.probe.ok", { readerName: "pdfjs-text" });
    expect(logs.lines()[0]).not.toHaveProperty("readerName");
  });

  it("lists the could-not-run reasons and the pool's replacement causes as reason codes", () => {
    expect(REASON_CODES).toEqual(
      expect.arrayContaining(["internal-error", "no-reference-data", "crash", "recycle"]),
    );
    expect(CHECK_IDS).toHaveLength(33);
    expect(new Set(CHECK_IDS).size).toBe(33);
  });
});

const MINUTE = 60_000;
const NOW = Date.parse("2026-11-30T12:00:00Z");
const events = (
  event: string,
  n: number,
  extra: Partial<MetricEvent> = {},
  start = NOW - 10 * MINUTE,
): MetricEvent[] =>
  Array.from({ length: n }, (_, i) => ({ event, at: start + i * 1000, ...extra }));

describe("alert rules", () => {
  const loaded = loadAlertRules();
  const rules = loaded.ok ? loaded.value : [];

  it("loads the committed rules", () => {
    expect(loaded.ok).toBe(true);
    expect(rules.map((r) => r.id)).toEqual([
      "reader-slow-pdf",
      "reader-slow-ocr",
      "reader-failing",
      "probe-failing",
      "unmatched-lines-rising",
      "probe-minutes-left-out",
    ]);
    expect(
      AlertRules.safeParse({
        schemaVersion: 1,
        notice: "",
        rules: [
          {
            id: "x",
            kind: "ratio",
            numerator: ["no.such.event"],
            denominator: ["x"],
            above: 0.1,
            windowMinutes: 1,
            minEvents: 1,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("fires reader-slow when p99 PDF page time passes 18 s with 50 pages, and clears later", () => {
    const slow = [
      ...events("reader.page.pdf.ok", 49, { durationMs: 900 }),
      ...events("reader.page.pdf.ok", 2, { durationMs: 19_000 }),
    ];
    expect(firingAlerts(rules, slow, NOW)).toContain("reader-slow-pdf");
    expect(firingAlerts(rules, slow.slice(0, 48), NOW)).not.toContain("reader-slow-pdf"); // too few pages
    expect(firingAlerts(rules, slow, NOW + 16 * MINUTE)).not.toContain("reader-slow-pdf");
    expect(
      firingAlerts(rules, events("reader.page.ocr.ok", 60, { durationMs: 37_000 }), NOW),
    ).toContain("reader-slow-ocr");
  });

  it("fires reader-failing above 2% errors with at least 50 pages", () => {
    const stream = [...events("reader.page.pdf.ok", 95), ...events("reader.page.ocr.failed", 3)];
    expect(firingAlerts(rules, stream, NOW)).toContain("reader-failing");
    const fine = [...events("reader.page.pdf.ok", 99), ...events("reader.page.ocr.failed", 1)];
    expect(firingAlerts(rules, fine, NOW)).not.toContain("reader-failing");
  });

  it("fires probe-failing after three failures in a row and clears on the next success", () => {
    const failing = events("reader.probe.failed", 3);
    expect(firingAlerts(rules, failing, NOW)).toContain("probe-failing");
    const recovered = [...failing, { event: "reader.probe.ok", at: NOW - MINUTE }];
    expect(firingAlerts(rules, recovered, NOW)).not.toContain("probe-failing");
  });

  it("fires unmatched-lines-rising above 20% of lines over a day", () => {
    const day = [
      { event: "bill_model.lines", at: NOW - 3 * 60 * MINUTE, count: 100 },
      { event: "bill_model.unmatched", at: NOW - 3 * 60 * MINUTE, count: 21 },
    ];
    expect(firingAlerts(rules, day, NOW)).toContain("unmatched-lines-rising");
    expect(firingAlerts(rules, day, NOW + 24 * 60 * MINUTE)).not.toContain(
      "unmatched-lines-rising",
    );
  });

  it("fires when more than 1% of a day's probe minutes are left out (NFR Design R-11)", () => {
    const day = [
      ...events("reader.probe.ok", 980, {}, NOW - 1000 * MINUTE),
      ...events("reader.probe.left-out", 20),
    ];
    expect(firingAlerts(rules, day, NOW)).toContain("probe-minutes-left-out");
    const fewer = [
      ...events("reader.probe.ok", 990, {}, NOW - 1000 * MINUTE),
      ...events("reader.probe.left-out", 10),
    ];
    expect(firingAlerts(rules, fewer, NOW)).not.toContain("probe-minutes-left-out");
  });

  it("uses the nearest-rank percentile", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 99)).toBe(10);
    expect(percentile([5], 50)).toBe(5);
  });
});
