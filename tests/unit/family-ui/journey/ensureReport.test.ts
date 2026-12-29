// family-ui code generation Step 26 (BR7.11): how a screen from /upload on learns that a full
// report exists. Synthetic values only.
import { ensureReport } from "@/units/family-ui/journey/ensureReport";
import { LoaderHarness, progress, report } from "./loaderHarness";

describe("ensureReport", () => {
  it("reads the report into the store on reportReady (happy path)", async () => {
    const ready = progress({ jobState: "completed", reportReady: true });
    const h = new LoaderHarness()
      .on("GET /api/progress", { value: ready })
      .on("GET /api/report", { value: report(2) });
    expect(await ensureReport(h.deps())).toEqual({ progress: ready, hasReport: true });
    expect(h.state.report?.revision).toBe(2);
  });

  it("reads no report when one is already held", async () => {
    const h = new LoaderHarness({ report: report(1) }).on("GET /api/progress", {
      value: progress({ jobState: "completed", reportReady: true }),
    });
    expect((await ensureReport(h.deps())).hasReport).toBe(true);
    expect(h.sent).toEqual(["GET /api/progress"]);
  });

  it("answers no report while the job runs or when there is no job", async () => {
    const running = new LoaderHarness().on("GET /api/progress", { value: progress() });
    expect(await ensureReport(running.deps())).toEqual({ progress: progress(), hasReport: false });
    const none = new LoaderHarness().on("GET /api/progress", { error: "NOT_FOUND", status: 404 });
    expect(await ensureReport(none.deps())).toEqual({ hasReport: false });
  });

  it("passes on a failed progress read", async () => {
    const h = new LoaderHarness().on("GET /api/progress", { error: "NETWORK" });
    expect(await ensureReport(h.deps())).toEqual({ hasReport: false, failed: "NETWORK" });
  });

  it("keeps no first-look report and survives a failed report read", async () => {
    const ready = progress({ jobState: "completed", reportReady: true });
    const first = new LoaderHarness()
      .on("GET /api/progress", { value: ready })
      .on("GET /api/report", { value: report(1, "first-look") });
    expect(await ensureReport(first.deps())).toEqual({ progress: ready, hasReport: false });
    expect(first.state.report).toBeUndefined();
    const down = new LoaderHarness()
      .on("GET /api/progress", { value: ready })
      .on("GET /api/report", { error: "NETWORK" });
    expect(await ensureReport(down.deps())).toEqual({ progress: ready, hasReport: false });
  });
});
