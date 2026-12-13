// The C11 facade (W1 to W8 through `createFindingsReport`; contract-summary C11, CN-19, R-10):
// strict inputs, the section 13 error codes, cross-session reads, deletion, reproducibility and the
// log scan (findings-report plan Step 20). Synthetic scenarios only.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { BuildFindingsInput, FindingsReport } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import { ReportContent } from "@/contracts/server/schemas/reportContent";
import {
  createFindingClassifier,
  createFindingsReport,
  InMemoryReportStore,
  registerFindingsReportLabels,
} from "@/units/findings-report";
import { revisionOf } from "@/units/findings-report/store/keys";
import { CANARIES, CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";
import { crn, sid } from "@/tests/fixtures/synthetic/findings-report/builders";
import {
  ALL_TIMELINES,
  allScenarios,
  s1Gloves,
  s2DrugDays,
  s4NoFindings,
  s21FirstLook,
  type Scenario,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { FakeClock, FakeStore } from "@/tests/unit/findings-report/publish/fakeStore";

const SESSION = sid("facade");
const OTHER = sid("facade-other");
const NOW = () => "2026-03-12T09:30:00.000Z";

type Timelines = ReturnType<typeof timelinesOk>;
function timelinesOk() {
  return {
    grievanceTimelines: async (): Promise<Result<readonly { step: string; days: number }[]>> =>
      ok(ALL_TIMELINES),
  };
}

function unit(timelines: Timelines = timelinesOk(), store = new InMemoryReportStore()) {
  return { store, fr: createFindingsReport({ store, rulesAccess: timelines, now: NOW }) };
}

let runs = 0;
function buildInput(s: Scenario, session: SessionId = SESSION): BuildFindingsInput {
  runs += 1;
  return {
    sessionId: session,
    run: {
      checkRunId: crn(`facade-${runs}`),
      purpose: s.purpose,
      ruleLibraryVersion: s.snapshot.ruleLibraryVersion,
    },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    billDetails: s.details,
  };
}

/** W1 then W2 through the facade; returns the published revision. */
async function publish(fr: FindingsReport, s: Scenario, session: SessionId = SESSION) {
  const input = buildInput(s, session);
  const built = await fr.buildFindings(input);
  if (!built.ok) throw new Error(`buildFindings refused: ${built.error.code}`);
  const report = await fr.buildReport({
    sessionId: session,
    checkRunId: input.run.checkRunId,
    revision: built.value.revision,
    snapshot: s.snapshot,
  });
  if (!report.ok) throw new Error(`buildReport refused: ${report.error.code}`);
  return { input, built: built.value, report: report.value };
}

const content = (fr: FindingsReport, session: SessionId = SESSION, includeDisputePack = false) =>
  fr.reportContent({
    sessionId: session,
    audience: { patientDeceased: false },
    includeDisputePack,
  });

const code = (r: Result<unknown>) => (r.ok ? "OK" : r.error.code);

beforeAll(() => {
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});
afterAll(() => clearLogValueValidators());

describe("W1 and W2: buildFindings then buildReport (R-10)", () => {
  it("opens revision 1, publishes it and serves schema-valid content", async () => {
    const { fr } = unit();
    const { built, report } = await publish(fr, s1Gloves());
    expect(built.revision).toBe(1);
    expect(built.findingIds.length).toBeGreaterThan(0);
    expect(report.revision).toBe(1);
    const served = await content(fr);
    expect(served.ok && ReportContent.safeParse(served.value).success).toBe(true);
    expect(served.ok && served.value.nextSteps.ladder.steps).toHaveLength(6);
  });

  it("logs no timeline-missing when every step has a timeline (the alert must not fire, NFR18.2)", async () => {
    const logs = captureLogs();
    try {
      await publish(unit().fr, s1Gloves());
      expect(logs.lines().filter((l) => l.event === "timeline-missing")).toEqual([]);
      expect(logs.lines().some((l) => l.event === "report-build-completed")).toBe(true);
    } finally {
      logs.stop();
    }
  });

  it("refuses an unknown field and a missing billDetails with VALIDATION_FAILED, storing nothing", async () => {
    const { fr, store } = unit();
    const input = buildInput(s1Gloves());
    expect(code(await fr.buildFindings({ ...input, extra: 1 } as never))).toBe("VALIDATION_FAILED");
    const { billDetails: _dropped, ...partial } = input;
    void _dropped;
    expect(code(await fr.buildFindings(partial as never))).toBe("VALIDATION_FAILED");
    expect(store.storedItemsFor(SESSION)).toEqual([]);
  });

  it("refuses a run whose rule version differs from the snapshot's (BR1.4), keeping the current revision", async () => {
    const { fr } = unit();
    await publish(fr, s1Gloves());
    const input = buildInput(s2DrugDays());
    const mismatched = await fr.buildFindings({
      ...input,
      run: { ...input.run, ruleLibraryVersion: "9.2099-01-01" },
    });
    expect(code(mismatched)).toBe("VALIDATION_FAILED");
    const served = await content(fr);
    expect(served.ok && served.value.revision).toBe(1);
  });

  it("refuses buildReport for a check run with no building revision", async () => {
    const { fr } = unit();
    const s = s1Gloves();
    const input = buildInput(s);
    const built = await fr.buildFindings(input);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const wrongRun = await fr.buildReport({
      sessionId: SESSION,
      checkRunId: crn("not-this-run"),
      revision: built.value.revision,
      snapshot: s.snapshot,
    });
    expect(code(wrongRun)).toBe("VALIDATION_FAILED");
    const noRevision = await fr.buildReport({
      sessionId: SESSION,
      checkRunId: input.run.checkRunId,
      revision: built.value.revision + 5,
      snapshot: s.snapshot,
    });
    expect(code(noRevision)).toBe("VALIDATION_FAILED");
    expect(code(await content(fr))).toBe("NOT_FOUND");
  });

  it("fails the build with STORE_UNAVAILABLE when the timelines call fails, and serves nothing half-built", async () => {
    const { fr } = unit({
      grievanceTimelines: async () => fail("STORE_UNAVAILABLE", "rules library down"),
    });
    const s = s1Gloves();
    const input = buildInput(s);
    const built = await fr.buildFindings(input);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const report = await fr.buildReport({
      sessionId: SESSION,
      checkRunId: input.run.checkRunId,
      revision: built.value.revision,
      snapshot: s.snapshot,
    });
    expect(code(report)).toBe("STORE_UNAVAILABLE");
    expect(code(await content(fr))).toBe("NOT_FOUND");
  });

  it("fails with STORE_UNAVAILABLE when the store does not answer", async () => {
    const clock = new FakeClock();
    const store = new FakeStore(clock).die();
    const fr = createFindingsReport({ store, rulesAccess: timelinesOk(), clock, now: NOW });
    const built = await fr.buildFindings(buildInput(s1Gloves()));
    clock.stop();
    expect(code(built)).toBe("STORE_UNAVAILABLE");
  });

  it("a step retry with the same checkRunId publishes only the retry's revision (R-10)", async () => {
    const { fr, store } = unit();
    const s = s1Gloves();
    const input = buildInput(s);
    const first = await fr.buildFindings(input);
    const retry = await fr.buildFindings(input);
    expect(first.ok && retry.ok).toBe(true);
    if (!first.ok || !retry.ok) return;
    expect(retry.value.revision).toBe(first.value.revision + 1);
    const late = await fr.buildReport({
      sessionId: SESSION,
      checkRunId: input.run.checkRunId,
      revision: first.value.revision,
      snapshot: s.snapshot,
    });
    expect(code(late)).not.toBe("OK");
    const published = await fr.buildReport({
      sessionId: SESSION,
      checkRunId: input.run.checkRunId,
      revision: retry.value.revision,
      snapshot: s.snapshot,
    });
    expect(published.ok && published.value.revision).toBe(retry.value.revision);
    const revisions = store
      .storedItemsFor(SESSION)
      .map((i) => revisionOf((JSON.parse(i) as { key: string }).key))
      .filter((r) => r !== undefined);
    expect(new Set(revisions)).toEqual(new Set([retry.value.revision]));
  });
});

describe("W3 and W4: firstLook and reportContent", () => {
  it("gives NOT_FOUND for every read before any revision (section 13)", async () => {
    const { fr } = unit();
    expect(code(await fr.firstLook(SESSION))).toBe("NOT_FOUND");
    expect(code(await content(fr))).toBe("NOT_FOUND");
    expect(
      code(await fr.generateLetter({ sessionId: SESSION, letterType: "grievance-escalation" })),
    ).toBe("NOT_FOUND");
  });

  it("serves the first look of a first-look run, with a count and no class or amount (BR7.4)", async () => {
    const { fr } = unit();
    await publish(fr, s21FirstLook());
    const look = await fr.firstLook(SESSION);
    expect(look.ok && look.value.count).toBe(4);
    expect(JSON.stringify(look)).not.toMatch(/likely-error|worth-asking|affectedAmount/);
  });

  it("adds the dispute pack only when asked, and refuses a malformed request", async () => {
    const { fr } = unit();
    await publish(fr, s1Gloves());
    const plain = await content(fr);
    const pack = await content(fr, SESSION, true);
    expect(plain.ok && plain.value.disputePack).toBeUndefined();
    expect(pack.ok && pack.value.disputePack?.letters.length).toBeGreaterThan(0);
    expect(code(await fr.reportContent({ sessionId: SESSION } as never))).toBe("VALIDATION_FAILED");
  });
});

describe("W5 and W6: setMark and generateLetter", () => {
  it("sets a mark on a current finding and shows it; refuses one outside the revision", async () => {
    const { fr } = unit();
    const { built } = await publish(fr, s1Gloves());
    const findingId = built.findingIds[0];
    expect(code(await fr.setMark({ sessionId: SESSION, findingId, mark: "will-ask" }))).toBe("OK");
    const extract = await fr.consentedExtract(SESSION);
    expect(extract.ok && extract.value.findings[0]).toMatchObject({ findingId, mark: "will-ask" });
    const outside = `fnd_${"Z".repeat(22)}` as typeof findingId;
    expect(
      code(await fr.setMark({ sessionId: SESSION, findingId: outside, mark: "will-ask" })),
    ).toBe("NOT_FOUND");
    expect(code(await fr.setMark({ sessionId: SESSION, findingId, mark: "maybe" } as never))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("returns an offered letter and refuses one not offered", async () => {
    const { fr } = unit();
    await publish(fr, s1Gloves());
    const letter = await fr.generateLetter({
      sessionId: SESSION,
      letterType: "grievance-escalation",
    });
    expect(letter.ok && letter.value.title.length).toBeGreaterThan(0);
    const noFindings = unit();
    await publish(noFindings.fr, s4NoFindings());
    expect(
      code(
        await noFindings.fr.generateLetter({
          sessionId: SESSION,
          letterType: "grievance-escalation",
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(await fr.generateLetter({ sessionId: SESSION, letterType: "query" } as never)),
    ).toBe("VALIDATION_FAILED");
  });
});

describe("W7: checkWording through the facade", () => {
  it("passes plain text, finds a banned term and refuses a non-string", async () => {
    const { fr } = unit();
    const clean = await fr.checkWording({ text: "Please explain this charge." });
    expect(clean).toEqual(ok({ passes: true, problems: [] }));
    const flagged = await fr.checkWording({ text: "This is fraud." });
    expect(flagged.ok && flagged.value.passes).toBe(false);
    expect(code(await fr.checkWording({ text: 7 } as never))).toBe("VALIDATION_FAILED");
  });
});

describe("W8: session data, cross-session reads and late writes (NFR7.1, BR1.6)", () => {
  it("lists the registry entries and deletes repeatably; later builds give SESSION_INVALID", async () => {
    const { fr, store } = unit();
    const { input } = await publish(fr, s1Gloves());
    expect(fr.listSessionKeyedEntities()).toEqual(entitiesOwnedBy("findings-report"));
    expect(await fr.deleteSessionData(SESSION)).toEqual(ok({ deleted: true }));
    expect(await fr.deleteSessionData(SESSION)).toEqual(ok({ deleted: true }));
    expect(store.storedItemsFor(SESSION)).toEqual([]);
    expect(code(await fr.buildFindings(buildInput(s1Gloves())))).toBe("SESSION_INVALID");
    expect(
      code(
        await fr.buildReport({
          sessionId: SESSION,
          checkRunId: input.run.checkRunId,
          revision: 1,
          snapshot: input.snapshot,
        }),
      ),
    ).not.toBe("OK");
    expect(store.storedItemsFor(SESSION)).toEqual([]);
  });

  it("answers another session's reads and marks as if nothing existed", async () => {
    const { fr } = unit();
    const { built } = await publish(fr, s1Gloves());
    expect(code(await content(fr, OTHER))).toBe("NOT_FOUND");
    expect(code(await fr.firstLook(OTHER))).toBe("NOT_FOUND");
    expect(
      code(
        await fr.setMark({ sessionId: OTHER, findingId: built.findingIds[0], mark: "will-ask" }),
      ),
    ).toBe("NOT_FOUND");
    expect(await fr.consentedExtract(OTHER)).toEqual(ok({ findings: [] }));
  });
});

describe("reproducibility (BR1.7, NFR6.1)", () => {
  /** Drops the times and the random report ID: everything else must match byte for byte. */
  function timeless(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(timeless);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([k]) => !["generatedAt", "generatedAtText", "reportId", "builtAt"].includes(k))
          .map(([k, v]) => [k, timeless(v)]),
      );
    }
    return value;
  }

  it.each(allScenarios().map((s) => [s.name, s] as const))(
    "%s builds the same content twice",
    async (_name, s) => {
      const a = unit();
      const b = unit();
      await publish(a.fr, s);
      await publish(b.fr, s);
      const [ca, cb] = [await content(a.fr, SESSION, true), await content(b.fr, SESSION, true)];
      expect(ca.ok && cb.ok).toBe(true);
      expect(JSON.stringify(timeless(ca))).toBe(JSON.stringify(timeless(cb)));
    },
  );
});

describe("the log scan (BR1.5, NFR8.1)", () => {
  /** S1 with the canaries planted in a line description, the hospital name and the bill number. */
  function canaryScenario(): Scenario {
    const s = s1Gloves();
    return {
      ...s,
      details: {
        ...s.details,
        hospitalName: CANARIES.address,
        lines: s.details.lines.map((l, i) =>
          i === 0 ? { ...l, descriptionAsRead: CANARIES.lineDescription } : l,
        ),
      },
    };
  }

  it("writes no canary to any log across the happy path and every failure path", async () => {
    const logs = captureLogs();
    try {
      const s = canaryScenario();
      const { fr } = unit();
      await publish(fr, s);
      await content(fr, SESSION, true);
      await fr.generateLetter({ sessionId: SESSION, letterType: "grievance-escalation" });
      const late = buildInput(s);
      const opened = await fr.buildFindings(late);
      await fr.buildFindings(late); // overtakes `opened`: its publish is refused
      if (opened.ok) {
        await fr.buildReport({
          sessionId: SESSION,
          checkRunId: late.run.checkRunId,
          revision: opened.value.revision,
          snapshot: s.snapshot,
        });
      }
      const down = unit({
        grievanceTimelines: async () => fail("STORE_UNAVAILABLE", "down"),
      });
      const failing = buildInput(s);
      const b = await down.fr.buildFindings(failing);
      if (b.ok) {
        await down.fr.buildReport({
          sessionId: SESSION,
          checkRunId: failing.run.checkRunId,
          revision: b.value.revision,
          snapshot: s.snapshot,
        });
      }
      await fr.buildFindings({ ...buildInput(s), run: { ...late.run, ruleLibraryVersion: "x" } });
      await fr.deleteSessionData(SESSION);
      await fr.buildFindings(buildInput(s));
      expect(logs.lines().length).toBeGreaterThan(0);
      for (const canary of CANARY_VALUES) expect(logs.raw()).not.toContain(canary);
    } finally {
      logs.stop();
    }
  });
});

describe("the FindingClassifier export (CN-22)", () => {
  it("classifies the same findings the build publishes", async () => {
    const s = s1Gloves();
    const classified = await createFindingClassifier().classify({
      outcomes: s.outcomes,
      billDetails: s.details,
      snapshot: s.snapshot,
    });
    const { fr } = unit();
    const { built } = await publish(fr, s);
    expect(classified.ok && classified.value.findings).toHaveLength(built.findingIds.length);
  });
});
