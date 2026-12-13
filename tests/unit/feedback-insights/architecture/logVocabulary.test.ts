// Architecture: every event, step and reason code feedback-insights logs is on the logger's closed
// lists (plan Step 22; NFR8.1, NFR18.4; change notes CN-29 and CN-38). The calls are read from the
// source files; the lists are the contracts' own.
import { ALERT_EVENTS, LOG_EVENTS, LOG_STEPS } from "@/contracts/server/log/events";
import { FEEDBACK_REASON_CODES } from "@/units/feedback-insights/telemetry/labels";
import { DELETION_JOB_NAME } from "@/units/feedback-insights/deletion/deletionJob";
import { read, rel, sourceFiles, UNIT_DIR, withoutComments } from "./sources";

const UNIT_FILES = sourceFiles(UNIT_DIR).map((file) => ({
  name: rel(file),
  code: withoutComments(read(file)),
}));

/** The string constants a `step:` field may name instead of a literal. */
const STEP_CONSTANTS: Record<string, string> = { DELETION_JOB_NAME };

describe("feedback-insights log vocabulary (NFR8.1)", () => {
  const calls = UNIT_FILES.flatMap((f) =>
    [...f.code.matchAll(/\b(log|logFault|writeAlert)\(\s*"([^"]+)"/g)].map((m) => ({
      file: f.name,
      fn: m[1],
      event: m[2],
    })),
  );

  it("finds the unit's log calls", () => {
    const events = new Set(calls.map((c) => c.event));
    expect([...events]).toEqual(
      expect.arrayContaining(["feedback.call", "record-store.gauges", "unit.failure"]),
    );
  });

  it("every event is on LOG_EVENTS, and every alert on ALERT_EVENTS", () => {
    for (const call of calls) {
      if (call.fn === "writeAlert") expect(ALERT_EVENTS).toContain(call.event);
      else expect(Object.keys(LOG_EVENTS)).toContain(call.event);
    }
  });

  it("every step is on LOG_STEPS", () => {
    const steps = UNIT_FILES.flatMap((f) =>
      [...f.code.matchAll(/\bstep:\s*(?:"([^"]+)"|([A-Z_]+)\b)/g)].map((m) => ({
        file: f.name,
        step: m[1] ?? STEP_CONSTANTS[m[2]] ?? `unknown constant ${m[2]}`,
      })),
    );
    expect(steps.length).toBeGreaterThan(0);
    for (const { file, step } of steps)
      expect({ file, step, listed: (LOG_STEPS as readonly string[]).includes(step) }).toEqual({
        file,
        step,
        listed: true,
      });
  });

  it("every reason code is one of the five registered spellings", () => {
    const codes = UNIT_FILES.flatMap((f) =>
      [
        ...f.code.matchAll(/\breasonCode:\s*[^,}\n]*/g),
        ...f.code.matchAll(/new\s+\w*Failure\(\s*"([^"]+)"/g),
      ].flatMap((m) =>
        [...m[0].matchAll(/"([a-z-]+)"/g)].map((q) => ({ file: f.name, code: q[1] })),
      ),
    );
    expect(codes.length).toBeGreaterThan(0);
    for (const { file, code } of codes)
      expect({
        file,
        code,
        listed: (FEEDBACK_REASON_CODES as readonly string[]).includes(code),
      }).toEqual({ file, code, listed: true });
  });

  it("the deletion job's step name is on LOG_STEPS", () => {
    expect(LOG_STEPS).toContain(DELETION_JOB_NAME);
    expect(LOG_STEPS).toContain("consented-record");
  });
});
