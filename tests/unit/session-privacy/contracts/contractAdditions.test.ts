// Step 5: the contract additions of Step 3 (CN-SP1 to CN-SP7, CN-SP10 to CN-SP13): the logger's
// closed lists, the error registry, the session-keyed registry and the new schemas.
import { mapFailure } from "@/contracts/server/routes/errorResponse";
import { fail } from "@/contracts/server/errors/result";
import { ERROR_REGISTRY } from "@/contracts/server/errors/registry";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { ALERT_EVENTS, LOG_EVENTS, LOG_STEPS, type LogEvent } from "@/contracts/server/log/events";
import { log, SESSION_END_REASONS } from "@/contracts/server/log/logger";
import { deletionList, entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import {
  CHECK_CHUNK_FIRST_BYTES,
  CHUNK_SIZE,
  CheckChunkInput,
  LockAnswersInput,
  PreparationStatus,
  RecordBetaConsentInput,
  RecordConsentInput,
  ResolveSessionInput,
  StartSessionInput,
} from "@/contracts/server/schemas/operations";
import { BetaConsentBody, ConsentBody, DeclarationBody } from "@/contracts/server/schemas/requests";
import { parseInput } from "@/contracts/server/schemas/parse";
import { TEXT, TEXT_VERSIONS } from "@/text/catalogue";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

const SESSION = `ses_${"B".repeat(22)}`;
const FILE = `fil_${"C".repeat(22)}`;

const code = (schema: Parameters<typeof parseInput>[0], value: unknown) => {
  const parsed = parseInput(schema, value);
  return parsed.ok ? "OK" : parsed.error.code;
};

let logs: CapturedLogs;
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());

describe("logger lists (CN-SP13; observability-design)", () => {
  const NEW_EVENTS: LogEvent[] = [
    "session.idle-warning",
    "session.keep-going",
    "session.answers-locked",
    "session.storage-answer",
    "session.discard-override",
    "session.sweep",
    "session-privacy.active",
    "session-privacy.ending",
    "session-privacy.ending-over-1h",
    "session-privacy.calls",
    "session-privacy.expired-rows",
  ];

  it("keeps each new event and gauge at info level", () => {
    for (const event of NEW_EVENTS) {
      expect(LOG_EVENTS[event]).toBe("info");
      log(event);
    }
    expect(logs.lines().map((l) => l.event)).toEqual(NEW_EVENTS);
  });

  it("raises each new alert", () => {
    const alerts = [
      "alert.session-privacy.preparation-unknown",
      "alert.session-privacy.deletion-pending",
      "alert.session-privacy.ending-stuck",
      "alert.session-privacy.start-surge",
    ] as const;
    for (const alert of alerts) {
      expect(ALERT_EVENTS).toContain(alert);
      raiseAlert(alert, { count: 1 });
    }
    expect(logs.alerts().map((l) => l.event)).toEqual([...alerts]);
  });

  it("keeps the count, failed and processed fields and every reason value", () => {
    log("session-privacy.calls", { count: 12, failed: 1 });
    log("session.sweep", { processed: 4, durationMs: 30 });
    for (const reason of SESSION_END_REASONS) log("session.ending", { reason });
    expect(logs.lines()).toEqual([
      expect.objectContaining({ event: "session-privacy.calls", count: 12, failed: 1 }),
      expect.objectContaining({ event: "session.sweep", processed: 4, durationMs: 30 }),
      expect.objectContaining({ reason: "finished" }),
      expect.objectContaining({ reason: "idle" }),
      expect.objectContaining({ reason: "discarded" }),
    ]);
    expect(LOG_STEPS).toContain("after-response");
  });

  it("drops an unknown reason, an unknown field and an unknown event", () => {
    log("session.ending", { reason: "a patient name" as never });
    log("session.ending", { sessionId: SESSION } as never);
    log("session.made-up" as LogEvent);
    const [first, second, third] = logs.lines();
    expect(first).not.toHaveProperty("reason");
    expect(second).not.toHaveProperty("sessionId");
    expect(third?.event).toBe("log.rejected-event");
    expect(logs.raw()).not.toContain(SESSION);
  });
});

describe("errors and registries (CN-SP5; R-08)", () => {
  it("maps ANSWERS_LOCKED to 409 with its catalogue text", () => {
    expect(ERROR_REGISTRY.ANSWERS_LOCKED).toMatchObject({ browserCode: "ANSWERS_LOCKED" });
    const mapped = mapFailure(fail("ANSWERS_LOCKED", "synthetic").error, "default");
    expect(mapped.status).toBe(409);
    expect(mapped.body).toEqual({
      code: "ANSWERS_LOCKED",
      message: TEXT["error.answers-locked"],
    });
  });

  it("lists SessionRateCount for session-privacy and keeps the deletion list's owners", () => {
    expect(entitiesOwnedBy("session-privacy")).toEqual(["SessionRateCount", "Session"]);
    expect(deletionList()).not.toContain("session-privacy");
  });
});

describe("C7, C8 and C9 schemas (CN-SP3, CN-SP4, CN-SP7, CN-SP10, CN-SP11, CN-SP15)", () => {
  const consent = {
    noticeShown: true,
    processingConsent: true,
    noticeVersion: TEXT_VERSIONS.notice,
    consentWordingVersion: TEXT_VERSIONS.consentWording,
  };

  it("needs both version IDs on consent and refuses the old beta field", () => {
    expect(code(ConsentBody, consent)).toBe("OK");
    expect(code(RecordConsentInput, { sessionId: SESSION, ...consent })).toBe("OK");
    expect(code(ConsentBody, { ...consent, noticeVersion: undefined })).toBe("VALIDATION_FAILED");
    expect(code(ConsentBody, { ...consent, betaConsent: true })).toBe("VALIDATION_FAILED");
  });

  it("takes adultDeclaration on the declaration and refuses the old fields", () => {
    const adult = {
      relationship: "spouse",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-cannot-decide",
    };
    expect(code(DeclarationBody, adult)).toBe("OK");
    expect(code(DeclarationBody, { ...adult, adultDeclaration: "maybe" })).toBe(
      "VALIDATION_FAILED",
    );
    for (const old of [{ adultConsentOrAuthorityDeclared: true }, { patientDeceased: true }]) {
      expect(code(DeclarationBody, { ...adult, ...old })).toBe("VALIDATION_FAILED");
    }
  });

  it("checks the beta answer, the start, resolve and lock inputs", () => {
    expect(code(BetaConsentBody, { agree: true, betaTextVersion: TEXT_VERSIONS.beta })).toBe("OK");
    expect(code(RecordBetaConsentInput, { sessionId: SESSION, agree: "yes" })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(StartSessionInput, { replaceExisting: true, probe: false })).toBe("OK");
    expect(code(StartSessionInput, undefined)).toBe("OK");
    expect(code(ResolveSessionInput, { cookieValue: SESSION, purpose: "finish" })).toBe("OK");
    expect(code(ResolveSessionInput, { cookieValue: SESSION, purpose: "upload" })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(LockAnswersInput, SESSION)).toBe("OK");
    expect(code(LockAnswersInput, "ses_short")).toBe("VALIDATION_FAILED");
  });

  it("bounds checkChunk's first bytes and size, and checks preparationStatus", () => {
    const chunk = {
      sessionId: SESSION,
      fileId: FILE,
      offset: 0,
      firstBytes: new Uint8Array(CHECK_CHUNK_FIRST_BYTES),
      size: CHUNK_SIZE,
    };
    expect(code(CheckChunkInput, chunk)).toBe("OK");
    expect(
      code(CheckChunkInput, { ...chunk, firstBytes: new Uint8Array(CHECK_CHUNK_FIRST_BYTES + 1) }),
    ).toBe("VALIDATION_FAILED");
    expect(code(CheckChunkInput, { ...chunk, firstBytes: new Uint8Array(0) })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(CheckChunkInput, { ...chunk, size: CHUNK_SIZE + 1 })).toBe("VALIDATION_FAILED");
    expect(code(PreparationStatus, { preparing: false })).toBe("OK");
    expect(
      code(PreparationStatus, { preparing: false, preparationEndedAt: "2026-12-27T00:00:00.000Z" }),
    ).toBe("OK");
    expect(code(PreparationStatus, { preparing: "no" })).toBe("VALIDATION_FAILED");
  });
});
