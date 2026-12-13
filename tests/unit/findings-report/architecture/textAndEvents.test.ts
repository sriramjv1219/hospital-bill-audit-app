// Architecture: family-facing text lives in the text catalogues, and every log event and label the
// unit writes is on the logger's fixed lists (plan Step 23; NFR8.1, NFR19.1). The checks read
// source files only, except for the two lists, which are the logger's own exports.
import path from "node:path";
import { LOG_EVENTS } from "@/contracts/server/log/events";
import { VALIDATED_LABELS } from "@/contracts/server/log/logger";
import { read, rel, ROOT, sourceFiles, UNIT_DIR, withoutComments } from "./sources";

const CATALOGUE_DIRS = ["units/findings-report/wording/"];
const CODE_FILES = sourceFiles(UNIT_DIR).filter(
  (f) => !CATALOGUE_DIRS.some((dir) => rel(f).startsWith(dir)),
);

/** A string literal of three or more words: the shape family-facing text has. */
const SENTENCE = /(["'`])((?:(?!\1)[^\\\n]|\\.)*[A-Za-z]+ [A-Za-z,']+ [A-Za-z][^\n]*?)\1/g;
/**
 * The places a sentence may appear outside a catalogue: the internal reason of a `fail(code, …)`
 * result and the message of a thrown error. Neither reaches a family: the screens choose their
 * text from the catalogue by code (BR10.5).
 */
const INTERNAL_REASON = /(?:fail\(\s*"[A-Z_]+",\s*|new (?:Range|Type)?Error\(\s*)$/;

describe("family-facing text is only in the catalogues (NFR19.1)", () => {
  it.each(CODE_FILES.map((f) => [rel(f), f]))("%s holds no family-facing sentence", (_n, file) => {
    const code = withoutComments(read(file));
    const offenders: string[] = [];
    for (const match of code.matchAll(SENTENCE)) {
      const before = code.slice(Math.max(0, match.index - 60), match.index);
      if (!INTERNAL_REASON.test(before)) offenders.push(match[0]);
    }
    expect(offenders).toEqual([]);
  });

  it("the sentence check finds family text and lets an internal reason through", () => {
    const sample = [
      'const a = "Please ask the billing desk";',
      'return fail("NOT_FOUND", "no report yet here");',
      'throw new RangeError("not a calendar date");',
      'const b = "one-word";',
    ].join("\n");
    const hits = [...sample.matchAll(SENTENCE)].filter(
      (m) => !INTERNAL_REASON.test(sample.slice(Math.max(0, m.index - 60), m.index)),
    );
    expect(hits.map((m) => m[2])).toEqual(["Please ask the billing desk"]);
  });

  it("the catalogue folders exist and hold the wording", () => {
    const wording = sourceFiles(path.join(UNIT_DIR, "wording"));
    expect(wording.map(rel)).toEqual(
      expect.arrayContaining([
        "units/findings-report/wording/labels.ts",
        "units/findings-report/wording/disclaimers.ts",
        "units/findings-report/wording/letters/templates.ts",
      ]),
    );
    expect(read(path.join(ROOT, "text/catalogue.ts"))).toMatch(/report\.part\.summary/);
  });
});

/** Every `log("event", { … })`, `logFault("event", …)` and `writeAlert("event", …)` call. */
function logCalls(code: string) {
  return [
    ...code.matchAll(/\b(log|logFault|writeAlert)\(\s*"([^"]+)"(?:,\s*(?:\w+,\s*)?\{([^}]*)\})?/g),
  ].map((m) => ({ fn: m[1], event: m[2], fields: m[3] ?? "" }));
}

/** The field names of the logger's `LogFields` interface. */
function logFieldNames(): Set<string> {
  const logger = read(path.join(ROOT, "contracts/server/log/logger.ts"));
  const body = /export interface LogFields \{([\s\S]*?)\n\}/.exec(logger)![1];
  return new Set([...withoutComments(body).matchAll(/^\s*(\w+)\?:/gm)].map((m) => m[1]));
}

describe("log events and labels are on the logger's fixed lists (NFR8.1)", () => {
  const calls = sourceFiles(UNIT_DIR).flatMap((f) =>
    logCalls(withoutComments(read(f))).map((c) => ({ ...c, file: rel(f) })),
  );
  const fields = logFieldNames();

  it("finds the unit's log calls", () => {
    expect(calls.length).toBeGreaterThanOrEqual(10);
  });

  it("every event is a fixed event name", () => {
    for (const call of calls) expect(Object.keys(LOG_EVENTS)).toContain(call.event);
  });

  it("every field is a LogFields name, and every label field has a value check", () => {
    const labels = new Set<string>(VALIDATED_LABELS);
    const used = new Set<string>();
    for (const call of calls) {
      const names = [...call.fields.matchAll(/(?:^|,)\s*(\w+)\s*(?::|,|$)/g)].map((m) => m[1]);
      for (const name of names) {
        expect({ file: call.file, name, known: fields.has(name) }).toEqual({
          file: call.file,
          name,
          known: true,
        });
        used.add(name);
      }
    }
    for (const label of ["fieldName", "templateId", "stepKey", "runPurpose", "letterType"]) {
      expect(labels.has(label)).toBe(true);
      expect(used.has(label)).toBe(true);
    }
    const register = read(path.join(UNIT_DIR, "telemetry/labels.ts"));
    for (const label of ["fieldName", "templateId", "stepKey", "runPurpose", "letterType"])
      expect(register).toContain(`registerLogValueValidator("findings-report", "${label}"`);
  });
});
