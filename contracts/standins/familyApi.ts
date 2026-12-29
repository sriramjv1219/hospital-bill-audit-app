import "server-only";
import { z } from "zod";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  boundary,
  replyEmpty,
  replyJson,
  routeInput,
  type BoundaryHandler,
  type GateLevel,
  type RouteOutcome,
} from "@/contracts/server/routes/boundary";
import type { Deadline } from "@/contracts/server/deadline";
import { clearSessionCookieHeader, sessionCookieHeader } from "@/contracts/server/routes/cookie";
import { afterResponse } from "@/contracts/server/routes/afterResponse";
import { takePassword } from "@/contracts/server/routes/passwordBody";
import {
  BetaReferenceCodes,
  CHECK_CHUNK_FIRST_BYTES,
  CHUNK_SIZE,
  FileListing,
  LetterType,
  MAX_PASSWORD_BYTES,
} from "@/contracts/server/schemas/operations";
import { PROBE_TOKEN_HEADER } from "@/contracts/server/routes/probe";
import { ids } from "@/contracts/server/schemas/primitives";
import {
  AnnounceUploadBody,
  BetaCodesShownBody,
  BetaConsentBody,
  BillStageBody,
  CaseConfirmationBody,
  ConsentBody,
  DeclarationBody,
  DocumentTypeBody,
  LineCorrectionBody,
  MarkBody,
  PasswordBody,
  PlanBody,
  RatingBody,
  StartSessionBody,
  StorageConsentBody,
} from "@/contracts/server/schemas/requests";
import {
  CaseView,
  Checklist,
  FirstLook,
  LinesView,
  Progress,
  GeneratedLetter,
  ReportContent,
} from "@/contracts/server/schemas/shapes";
import type { StandInContainer } from "@/contracts/standins/container";
import { checkRate, probeTokenMatches } from "@/units/document-intake";
import type { RateGroup } from "@/units/case-processing";
import type { RateMode } from "@/units/session-privacy";
import { TEXT_VERSIONS } from "@/text/catalogue";

/*
 * The family-ui stand-in's C1 routes (functional-spec.md section 7, family-ui row; BR10.5).
 * Each entry pairs the handler, built with the shared boundary wrapper, with what the
 * OpenAPI generator documents about it, so the two cannot drift (TS-2). Since family-ui W26
 * (CN-FU2; code generation Step 10) every C1 route is built: the last seven are thin handlers
 * that only call the owning unit and map its answer. No route returns an original file, accepts
 * a PDF of the report, or carries a session or case ID in its URL (ADR-007, US7.9).
 */

/** What the OpenAPI document says about one route. */
export interface RouteDoc {
  readonly summary: string;
  readonly implemented: boolean;
  readonly security: "none" | "session";
  readonly changesState: boolean;
  readonly gates: GateLevel;
  readonly success: {
    readonly status: number;
    readonly description: string;
    readonly schema?: z.ZodType;
    /** Response headers the route sets, by name, with their description. */
    readonly headers?: Readonly<Record<string, string>>;
  };
  /** The route-specific error codes, on top of the ones every route can return. */
  readonly errors: readonly ErrorCode[];
  readonly params?: z.ZodObject;
  /** Optional query parameters, each a string (for example `disputePack=true`). */
  readonly query?: z.ZodObject;
  readonly body?: z.ZodType;
  readonly bodyType?: "json" | "bytes";
  /** Request headers the route reads, by name, with their description. */
  readonly requestHeaders?: Readonly<Record<string, string>>;
}

/** One C1 route: its handler and its documentation. */
export interface FamilyRoute {
  readonly doc: RouteDoc;
  readonly handler: BoundaryHandler;
}

const fileParams = z.strictObject({ fileId: ids.FileId });
const pageParams = z.strictObject({ pageId: ids.PageId });
const lineParams = z.strictObject({ lineId: ids.LineId });
const findingParams = z.strictObject({ findingId: ids.FindingId });
const letterParams = z.strictObject({ letterType: LetterType });

/** `Upload-Offset`: the byte offset of the chunk, as a decimal integer. */
const uploadOffsetHeader = z.strictObject({
  "upload-offset": z
    .string()
    .regex(/^(0|[1-9]\d{0,9})$/)
    .transform(Number),
});

const AnnounceResponse = z.strictObject({
  fileId: ids.FileId,
  chunkSize: z.literal(CHUNK_SIZE),
});

const clearCookie = { "Set-Cookie": clearSessionCookieHeader() };

// ---------- Feedback (feedback-insights U7; CN-26, CN-37, CN-38) ----------

/** The largest body a feedback route reads (security-design section 4; CN-37). */
export const FEEDBACK_MAX_BODY_BYTES = 1024;

/** The feedback operations a `feedback.call` line names (CN-38). */
type FeedbackRouteOperation = "rateFinding" | "clearRating" | "recordPlan" | "addInsuranceInterest";

/** Counts the call against the session's feedback rate limit (NFR7.5; CN-37). */
const feedbackRateLimit = (sessionId: SessionId, container: StandInContainer) =>
  container.feedbackRateLimiter.check(sessionId);

/** Runs a feedback call and logs `feedback.call` with its operation and duration only (CN-38). */
async function timedFeedback<T>(
  operation: FeedbackRouteOperation,
  call: () => Promise<Result<T>>,
): Promise<Result<T>> {
  const started = Date.now();
  let code: ErrorCode | undefined = "INTERNAL";
  try {
    const result = await call();
    code = result.ok ? undefined : result.error.code;
    return result;
  } finally {
    // The outcome code feeds the feedback error-rate alert (monitoring-design); success has none.
    log("feedback.call", {
      feedbackOperation: operation,
      durationMs: Date.now() - started,
      ...(code === undefined ? {} : { code }),
    });
  }
}

const FEEDBACK_ERRORS: readonly ErrorCode[] = ["RATE_LIMITED"];

const rateFinding: FamilyRoute = {
  doc: {
    summary: "Rate a finding with an optional fixed reason; replaces an earlier rating (FR12.1).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "rating saved" },
    errors: [...FEEDBACK_ERRORS, "NOT_FOUND"],
    params: findingParams,
    body: RatingBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      maxBodyBytes: FEEDBACK_MAX_BODY_BYTES,
      rateLimit: feedbackRateLimit,
      input: routeInput({ params: findingParams, body: RatingBody }),
    },
    async ({ sessionId, input, container }) => {
      const saved = await timedFeedback("rateFinding", () =>
        container.feedbackInsights.rateFinding({
          sessionId,
          findingId: input.params.findingId,
          ...input.body,
        }),
      );
      return saved.ok ? ok(replyEmpty(204)) : saved;
    },
  ),
};

const clearRating: FamilyRoute = {
  doc: {
    summary: "Clear the rating of a finding; succeeds whether or not one was saved (CN-26).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "no rating is kept" },
    errors: [...FEEDBACK_ERRORS, "NOT_FOUND"],
    params: findingParams,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      maxBodyBytes: FEEDBACK_MAX_BODY_BYTES,
      rateLimit: feedbackRateLimit,
      input: routeInput({ params: findingParams }),
    },
    async ({ sessionId, input, container }) => {
      const cleared = await timedFeedback("clearRating", () =>
        container.feedbackInsights.clearRating({ sessionId, findingId: input.params.findingId }),
      );
      return cleared.ok ? ok(replyEmpty(204)) : cleared;
    },
  ),
};

const recordPlan: FamilyRoute = {
  doc: {
    summary:
      '"What do you plan to do next": one of five codes; replaces an earlier answer (FR12.2).',
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "answer saved" },
    errors: FEEDBACK_ERRORS,
    body: PlanBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      maxBodyBytes: FEEDBACK_MAX_BODY_BYTES,
      rateLimit: feedbackRateLimit,
      input: routeInput({ body: PlanBody }),
    },
    async ({ sessionId, input, container }) => {
      const saved = await timedFeedback("recordPlan", () =>
        container.feedbackInsights.recordPlan({ sessionId, answer: input.body.answer }),
      );
      return saved.ok ? ok(replyEmpty(204)) : saved;
    },
  ),
};

const insuranceInterest: FamilyRoute = {
  doc: {
    summary:
      "Add one to the anonymous Insurance Check total, once per session; 204 whether counted or already counted (FR12.4).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "counted or already counted" },
    errors: FEEDBACK_ERRORS,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      maxBodyBytes: FEEDBACK_MAX_BODY_BYTES,
      rateLimit: feedbackRateLimit,
      input: routeInput(),
    },
    async ({ sessionId, container }) => {
      const counted = await timedFeedback("addInsuranceInterest", () =>
        container.feedbackInsights.addInsuranceInterest(sessionId),
      );
      // The same answer for counted and not counted, so eligibility cannot be told (W3).
      return counted.ok ? ok(replyEmpty(204)) : counted;
    },
  ),
};

// ---------- Session, consent and declarations (session-privacy U2; code-generation Step 26) ----------

/** The end routes' overall deadline (session-privacy NFR1.5; performance-design section 3). */
const END_ROUTE_DEADLINE_MS = 10_000;

/** `POST /api/session` with `replaceExisting`: whether the old session's deletion was confirmed. */
const StartedResponse = z.strictObject({ previousDeleted: z.boolean() });

/** The end routes' answer (CN-SP12): whether every owner confirmed its deletion by the answer. */
const EndedResponse = z.strictObject({ deleted: z.boolean() });

/** `GET /api/session/status` (CN-SP9): the idle seconds, the warning and the pause. */
const IdleStatusResponse = z.strictObject({
  idleSeconds: z.int().min(0),
  warn: z.boolean(),
  paused: z.boolean(),
});

/**
 * session-privacy's call limit (NFR7.7): 60 calls a minute per session across its seven
 * state-changing routes. The five refusable routes answer `429 RATE_LIMITED` from the 61st call;
 * Discard and "I'm done" are counted and never refused (BR1.2).
 */
const sessionRate =
  (mode: RateMode) => (sessionId: SessionId, container: StandInContainer, deadline?: Deadline) =>
    container.sessionPrivacyUnit.routes.countCall(sessionId, mode, deadline);

/** Adds the request's outcome to session-privacy's call count (NFR3.1, NFR18.1; R-16). */
const countOutcome = async (outcome: RouteOutcome, container: StandInContainer | undefined) =>
  container ? container.sessionPrivacyUnit.routes.recordOutcome(outcome) : undefined;

const SESSION_RATE_ERRORS: readonly ErrorCode[] = ["RATE_LIMITED"];

const startSession: FamilyRoute = {
  doc: {
    summary:
      'Start a session (sets the cookie). Keeps an existing live session; with `replaceExisting` ("Start a new check") the old session is discarded first (CN-SP11).',
    implemented: true,
    security: "none",
    changesState: true,
    gates: "none",
    success: {
      status: 201,
      description:
        "session started (200 when an existing live session is kept); with `replaceExisting`, " +
        "`previousDeleted` says whether the old session's deletion was confirmed",
      schema: StartedResponse,
      headers: { "Set-Cookie": "hbc_session; HttpOnly, Secure, SameSite=Lax, path /" },
    },
    errors: [],
    body: StartSessionBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "none",
      body: "json",
      deadlineMs: END_ROUTE_DEADLINE_MS,
      activity: false,
      onOutcome: countOutcome,
      input: routeInput({ body: StartSessionBody.optional() }),
    },
    async ({ cookieValue, input, container, deadline }) => {
      const replaceExisting = input.body?.replaceExisting === true;
      const started = await container.sessionPrivacy.startSession(
        {
          ...(cookieValue ? { cookieValue } : {}),
          ...(replaceExisting ? { replaceExisting: true } : {}),
        },
        deadline,
      );
      if (!started.ok) return started;
      if (!started.value.isNew) return ok(replyEmpty(200));
      const cookie = { "Set-Cookie": sessionCookieHeader(started.value.sessionId) };
      const previousDeleted = started.value.previousDeleted;
      return ok(
        previousDeleted === undefined
          ? replyEmpty(201, cookie)
          : replyJson(201, { previousDeleted }, cookie),
      );
    },
  ),
};

const discardSession: FamilyRoute = {
  doc: {
    summary:
      "Discard everything (FR1.8; BR7.1): ends the session as discarded, also an over-idle or ending one; the cookie is cleared. `deleted` says whether every owner confirmed by the answer.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "none",
    success: {
      status: 202,
      description: "deletion started",
      schema: EndedResponse,
      headers: { "Set-Cookie": "cleared" },
    },
    errors: [],
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      resolvePurpose: "discard",
      deadlineMs: END_ROUTE_DEADLINE_MS,
      activity: false,
      rateLimit: sessionRate("never-refused"),
      onOutcome: countOutcome,
      input: routeInput(),
    },
    async ({ sessionId, container, deadline }) => {
      const discarded = await container.sessionPrivacy.discardEverything(sessionId, deadline);
      return discarded.ok
        ? ok(replyJson(202, { deleted: discarded.value.deletionConfirmed }, clearCookie))
        : discarded;
    },
  ),
};

const finishSession: FamilyRoute = {
  doc: {
    summary:
      'The "I\'m done" step (D-CD13): ends the session as finished; the cookie is cleared. A repeat answers the current state. `deleted` says whether every owner confirmed by the answer.',
    implemented: true,
    security: "session",
    changesState: true,
    gates: "none",
    success: {
      status: 202,
      description: "session ending",
      schema: EndedResponse,
      headers: { "Set-Cookie": "cleared" },
    },
    errors: [],
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      resolvePurpose: "finish",
      deadlineMs: END_ROUTE_DEADLINE_MS,
      activity: false,
      rateLimit: sessionRate("never-refused"),
      onOutcome: countOutcome,
      input: routeInput(),
    },
    async ({ sessionId, container, deadline }) => {
      const ended = await container.sessionPrivacy.endSession(
        { sessionId, reason: "finished" },
        deadline,
      );
      return ended.ok
        ? ok(replyJson(202, { deleted: ended.value.deletionConfirmed }, clearCookie))
        : ended;
    },
  ),
};

const keepAlive: FamilyRoute = {
  doc: {
    summary:
      'The "Keep going" button at 25 minutes and real interaction: resets the idle timer (FR2.8; CN-SP9).',
    implemented: true,
    security: "session",
    changesState: true,
    gates: "none",
    success: { status: 204, description: "idle timer reset" },
    errors: SESSION_RATE_ERRORS,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      // The call itself is the activity, answered with its own result.
      activity: false,
      rateLimit: sessionRate("refusable"),
      onOutcome: countOutcome,
      input: routeInput(),
    },
    async ({ sessionId, container }) => {
      const touched = await container.sessionPrivacy.touchActivity(sessionId);
      return touched.ok ? ok(replyEmpty(204)) : touched;
    },
  ),
};

const sessionStatus: FamilyRoute = {
  doc: {
    summary:
      "Idle state for the warning (CN-SP9, CN-SP10): paused while a report is prepared; read-only and not activity.",
    implemented: true,
    security: "session",
    changesState: false,
    gates: "none",
    success: { status: 200, description: "OK", schema: IdleStatusResponse },
    errors: [],
  },
  handler: boundary(
    {
      changesState: false,
      session: "required",
      activity: false,
      onOutcome: countOutcome,
      input: routeInput(),
    },
    async ({ sessionId, container }) => {
      const status = await container.sessionPrivacy.idleStatus(sessionId);
      return status.ok ? ok(replyJson(200, status.value)) : status;
    },
  ),
};

const consent: FamilyRoute = {
  doc: {
    summary:
      "Record notice shown and processing consent, or decline, with the version IDs of the texts shown (FR1.2, FR1.3, FR1.11; CN-SP4). Refused once the answers are locked (CN-SP5).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "none",
    success: { status: 204, description: "recorded" },
    errors: ["ANSWERS_LOCKED", ...SESSION_RATE_ERRORS],
    body: ConsentBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      body: "json",
      rateLimit: sessionRate("refusable"),
      onOutcome: countOutcome,
      input: routeInput({ body: ConsentBody }),
    },
    async ({ sessionId, input, container }) => {
      const recorded = await container.sessionPrivacy.recordConsent({ sessionId, ...input.body });
      return recorded.ok ? ok(replyEmpty(204)) : recorded;
    },
  ),
};

const declaration: FamilyRoute = {
  doc: {
    summary:
      "Relationship and authority declarations for the chosen path (FR1.5 to FR1.7; CN-SP3). Refused once the answers are locked (CN-SP5).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "consent",
    success: { status: 204, description: "recorded" },
    errors: ["DECLARATION_INCOMPLETE", "ANSWERS_LOCKED", ...SESSION_RATE_ERRORS],
    body: DeclarationBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "consent",
      body: "json",
      rateLimit: sessionRate("refusable"),
      onOutcome: countOutcome,
      input: routeInput({ body: DeclarationBody }),
    },
    async ({ sessionId, input, container }) => {
      const recorded = await container.sessionPrivacy.recordDeclaration({
        sessionId,
        ...input.body,
      });
      return recorded.ok ? ok(replyEmpty(204)) : recorded;
    },
  ),
};

const betaConsent: FamilyRoute = {
  doc: {
    summary:
      "The closed-beta answer, agree or decline, with the beta text's version ID (CN-SP7; BR9.2). Only while the beta switch is on; refused once the answers are locked.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "consent",
    success: { status: 204, description: "recorded" },
    errors: ["ANSWERS_LOCKED", ...SESSION_RATE_ERRORS],
    body: BetaConsentBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "consent",
      body: "json",
      rateLimit: sessionRate("refusable"),
      onOutcome: countOutcome,
      input: routeInput({ body: BetaConsentBody }),
    },
    async ({ sessionId, input, container }) => {
      const recorded = await container.sessionPrivacy.recordBetaConsent({
        sessionId,
        ...input.body,
      });
      return recorded.ok ? ok(replyEmpty(204)) : recorded;
    },
  ),
};

const storageConsent: FamilyRoute = {
  doc: {
    summary:
      "The optional storage choice after the report (FR1.4; CN-SP8): accepted only once the full report is ready; the latest answer counts.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "recorded" },
    errors: SESSION_RATE_ERRORS,
    body: StorageConsentBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      rateLimit: sessionRate("refusable"),
      onOutcome: countOutcome,
      input: routeInput({ body: StorageConsentBody }),
    },
    async ({ sessionId, input, container }) => {
      const recorded = await container.sessionPrivacy.recordStorageConsent({
        sessionId,
        keep: input.body.keep,
      });
      return recorded.ok ? ok(replyEmpty(204)) : recorded;
    },
  ),
};

// ---------- Uploads (document-intake C8; Group 1, code-generation Step 21) ----------

/**
 * Counts the call against the session's upload rate count: 300 calls a minute, then
 * `429 RATE_LIMITED` (document-intake NFR7.4; security-design section 3). Every upload,
 * bill-stage, listing and checklist route counts.
 */
const intakeRateLimit = (sessionId: SessionId, container: StandInContainer) =>
  checkRate(container.intakeRateCounter, sessionId);

/**
 * CN-CP6: after a change route stored its change, it queues the session's follow-up run itself, on
 * the server, and only once processing has started (`progress` does not answer `NOT_FOUND`): before
 * the family starts the check, a change queues nothing and the first run reads every page then. A
 * failed `startJob` is answered with its code; the change is already stored and the route is safe
 * to repeat. These calls are not rate-counted by case-processing (security-design section 2).
 */
async function queueFollowUp(
  container: StandInContainer,
  sessionId: SessionId,
  start:
    | { readonly from: "read"; readonly onlyFileId: FileId }
    | { readonly from: "bill-model" }
    | { readonly from: "checks" },
): Promise<Result<void>> {
  const shown = await container.caseProcessing.progress(sessionId);
  if (!shown.ok) return shown.error.code === "NOT_FOUND" ? okVoid() : shown;
  const started = await container.caseProcessing.startJob({ sessionId, ...start });
  return started.ok ? okVoid() : started;
}

/** Answers `reply` once the stored change's follow-up is queued (CN-CP6). */
async function withFollowUp<T>(
  container: StandInContainer,
  sessionId: SessionId,
  start: Parameters<typeof queueFollowUp>[2],
  reply: T,
): Promise<Result<T>> {
  const queued = await queueFollowUp(container, sessionId, start);
  return queued.ok ? ok(reply) : queued;
}

const billStage: FamilyRoute = {
  doc: {
    summary: 'Answer "When are you checking?"; asked before any file (US2.11, BR1.4).',
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "recorded" },
    errors: ["RATE_LIMITED"],
    body: BillStageBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      rateLimit: intakeRateLimit,
      input: routeInput({ body: BillStageBody }),
    },
    async ({ sessionId, input, container }) => {
      const set = await container.documentIntake.setBillStage({ sessionId, ...input.body });
      return set.ok
        ? withFollowUp(container, sessionId, { from: "bill-model" }, replyEmpty(204))
        : set;
    },
  ),
};

const listUploads: FamilyRoute = {
  doc: {
    summary:
      "Every file not removed, without names, so a reloaded screen shows what arrived (BR3.9).",
    implemented: true,
    security: "session",
    changesState: false,
    gates: "all",
    success: { status: 200, description: "OK", schema: FileListing },
    errors: ["RATE_LIMITED"],
  },
  handler: boundary(
    {
      changesState: false,
      session: "required",
      gates: "all",
      rateLimit: intakeRateLimit,
      input: routeInput(),
      activity: false,
    },
    async ({ sessionId, container }) => {
      const listed = await container.documentIntake.listFiles(sessionId);
      return listed.ok ? ok(replyJson(200, listed.value)) : listed;
    },
  ),
};

const announce: FamilyRoute = {
  doc: {
    summary: "Announce a file before sending chunks; checks the file and size limits (FR4.4).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 201, description: "file announced", schema: AnnounceResponse },
    errors: [
      "BILL_STAGE_REQUIRED",
      "LIMIT_FILES",
      "LIMIT_FILE_SIZE",
      "ALREADY_UPLOADED",
      "RATE_LIMITED",
    ],
    body: AnnounceUploadBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      flowPoint: "announce",
      rateLimit: intakeRateLimit,
      input: routeInput({ body: AnnounceUploadBody }),
    },
    async ({ sessionId, input, container }) => {
      const announced = await container.documentIntake.announceFile({ sessionId, ...input.body });
      return announced.ok ? ok(replyJson(201, announced.value)) : announced;
    },
  ),
};

const uploadOffset: FamilyRoute = {
  doc: {
    summary: "How many bytes the server already has (resume after a drop or reload, D-US16).",
    implemented: true,
    security: "session",
    changesState: false,
    gates: "all",
    success: {
      status: 200,
      description: "the received byte count is in the Upload-Offset header",
      headers: { "Upload-Offset": "bytes received so far" },
    },
    errors: ["NOT_FOUND", "RATE_LIMITED"],
    params: fileParams,
  },
  handler: boundary(
    {
      changesState: false,
      session: "required",
      gates: "all",
      rateLimit: intakeRateLimit,
      input: routeInput({ params: fileParams }),
    },
    async ({ sessionId, input, container }) => {
      const received = await container.documentIntake.receivedOffset({
        sessionId,
        fileId: input.params.fileId,
      });
      if (!received.ok) return received;
      return ok(replyEmpty(200, { "Upload-Offset": String(received.value.offset) }));
    },
  ),
};

const appendChunk: FamilyRoute = {
  doc: {
    summary: "Send the next chunk (at most 4,194,304 bytes) at the given offset (D-CD3, D-CD16).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "chunk stored" },
    errors: [
      "UPLOAD_OFFSET_MISMATCH",
      "UNSUPPORTED_FORMAT",
      "NOT_FOUND",
      "RATE_LIMITED",
      "GATE_NOT_PASSED",
    ],
    params: fileParams,
    bodyType: "bytes",
    requestHeaders: { "Upload-Offset": "the byte offset of this chunk" },
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "bytes",
      rateLimit: intakeRateLimit,
      input: routeInput({
        params: fileParams,
        body: z.instanceof(Uint8Array),
        headers: uploadOffsetHeader,
      }),
    },
    async ({ sessionId, session, input, container }) => {
      const fileId = input.params.fileId;
      const offset = input.headers["upload-offset"];
      // W6 (security-design section 6): while the answers are unlocked, the chunk is checked as
      // appendChunk would check it, then the answers are locked, and only then is it passed on.
      if (!session.answersLocked) {
        const checked = await container.documentIntake.checkChunk({
          sessionId,
          fileId,
          offset,
          firstBytes: input.body.subarray(0, CHECK_CHUNK_FIRST_BYTES),
          size: input.body.byteLength,
        });
        if (!checked.ok) return checked;
        const locked = await container.sessionPrivacy.lockAnswers(sessionId);
        if (!locked.ok) return locked;
      }
      const appended = await container.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset,
        bytes: input.body,
      });
      return appended.ok ? ok(replyEmpty(204)) : appended;
    },
  ),
};

const removeFile: FamilyRoute = {
  doc: {
    summary: "Remove a file: its original and any chunks are deleted (BR10.2).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "removed" },
    errors: ["NOT_FOUND", "RATE_LIMITED"],
    params: fileParams,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      rateLimit: intakeRateLimit,
      input: routeInput({ params: fileParams }),
    },
    async ({ sessionId, input, container }) => {
      const removed = await container.documentIntake.removeFile({
        sessionId,
        fileId: input.params.fileId,
      });
      return removed.ok
        ? withFollowUp(container, sessionId, { from: "bill-model" }, replyEmpty(204))
        : removed;
    },
  ),
};

const documentType: FamilyRoute = {
  doc: {
    summary:
      "Correct a file's document type (FR4.5, BR6.4): scope `document` (the default for a photo) " +
      "sets every photo of its document, `file` this file only; a PDF is always set alone.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "type set as the family's choice" },
    errors: ["NOT_FOUND", "RATE_LIMITED"],
    params: fileParams,
    body: DocumentTypeBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      rateLimit: intakeRateLimit,
      input: routeInput({ params: fileParams, body: DocumentTypeBody }),
    },
    async ({ sessionId, input, container }) => {
      const set = await container.documentIntake.setDocumentType({
        sessionId,
        fileId: input.params.fileId,
        ...input.body,
      });
      return set.ok
        ? withFollowUp(container, sessionId, { from: "bill-model" }, replyEmpty(204))
        : set;
    },
  ),
};

const keepFile: FamilyRoute = {
  doc: {
    summary: 'Keep on the "not a hospital document" prompt; the file stays in the check (BR6.5).',
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "kept" },
    errors: ["NOT_FOUND", "RATE_LIMITED"],
    params: fileParams,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      rateLimit: intakeRateLimit,
      input: routeInput({ params: fileParams }),
    },
    async ({ sessionId, input, container }) => {
      const kept = await container.documentIntake.keepFile({
        sessionId,
        fileId: input.params.fileId,
      });
      return kept.ok ? ok(replyEmpty(204)) : kept;
    },
  ),
};

const completeFile: FamilyRoute = {
  doc: {
    summary: "Finish a file; the server checks the SHA-256 against the announced value.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "upload",
    success: { status: 200, description: "file accepted" },
    errors: [
      "CHECKSUM_MISMATCH",
      "LIMIT_PAGES",
      "PASSWORD_REQUIRED",
      "FILE_DAMAGED",
      "REPLACEMENT_NOT_ONE_PAGE",
      "UPLOAD_OFFSET_MISMATCH",
      "NOT_FOUND",
      "RATE_LIMITED",
    ],
    params: fileParams,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "upload",
      flowPoint: "complete",
      rateLimit: intakeRateLimit,
      input: routeInput({ params: fileParams }),
    },
    async ({ sessionId, input, container }) => {
      const completed = await container.documentIntake.completeFile({
        sessionId,
        fileId: input.params.fileId,
      });
      const fileId = input.params.fileId;
      return completed.ok
        ? withFollowUp(container, sessionId, { from: "read", onlyFileId: fileId }, replyEmpty(200))
        : completed;
    },
  ),
};

/** The raw password body: a password of 1,024 UTF-8 bytes may be escaped up to six bytes each. */
const MAX_PASSWORD_BODY_BYTES = 8_192;

/** The password body as the strict schema sees it once the password is taken out: its length. */
const PasswordLengthBody = z.strictObject({ password: z.int().min(1).max(MAX_PASSWORD_BYTES) });

const unlockPdf: FamilyRoute = {
  doc: {
    summary:
      "Unlock a protected PDF; the password is used once, never stored or logged. A wrong one " +
      "answers PASSWORD_WRONG with attemptsLeft; the fifth refuses the file (BR5.1 to BR5.3).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "upload",
    success: { status: 204, description: "unlocked" },
    errors: [
      "PASSWORD_WRONG",
      "PASSWORD_ATTEMPTS_USED",
      "LIMIT_PAGES",
      "FILE_DAMAGED",
      "NOT_FOUND",
      "RATE_LIMITED",
    ],
    params: fileParams,
    body: PasswordBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "upload",
      flowPoint: "complete",
      rateLimit: intakeRateLimit,
      // Raw bytes, so the password is taken out before anything is decoded (security-design
      // section 10, R-09); it never becomes a string.
      body: "bytes",
      maxBodyBytes: MAX_PASSWORD_BODY_BYTES,
      input: routeInput({ params: fileParams, body: z.instanceof(Uint8Array) }),
    },
    async ({ sessionId, input, container }) => {
      const taken = takePassword(input.body);
      input.body.fill(0);
      if (!taken.ok) return taken;
      const password = taken.value.password;
      try {
        if (!PasswordLengthBody.safeParse(taken.value.rest).success) {
          return fail("VALIDATION_FAILED", "body is not a password body");
        }
        const unlocked = await container.documentIntake.unlockPdf({
          sessionId,
          fileId: input.params.fileId,
          password,
        });
        if (!unlocked.ok) return unlocked;
        const fileId = input.params.fileId;
        return withFollowUp(
          container,
          sessionId,
          { from: "read", onlyFileId: fileId },
          replyEmpty(204),
        );
      } finally {
        password.fill(0);
      }
    },
  ),
};

const skipReupload: FamilyRoute = {
  doc: {
    summary:
      "Go on without a better copy of an unreadable or failed page; its prompt goes and the " +
      "checks that needed it are listed as not run (BR7.7).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "skipped" },
    errors: ["NOT_FOUND", "RATE_LIMITED"],
    params: pageParams,
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      rateLimit: intakeRateLimit,
      input: routeInput({ params: pageParams }),
    },
    async ({ sessionId, input, container }) => {
      const skipped = await container.documentIntake.skipReupload({
        sessionId,
        pageId: input.params.pageId,
      });
      return skipped.ok ? ok(replyEmpty(204)) : skipped;
    },
  ),
};

// ---------- The closed beta's reference codes (document-intake Step 60; BR8.5, LC-10) ----------

const betaReferenceCodes: FamilyRoute = {
  doc: {
    summary:
      "The reference codes of originals handed to the closed beta and not yet confirmed shown " +
      "(BR8.5); empty when the beta is off.",
    implemented: true,
    security: "session",
    changesState: false,
    gates: "all",
    success: { status: 200, description: "OK", schema: BetaReferenceCodes },
    errors: ["RATE_LIMITED"],
  },
  handler: boundary(
    {
      changesState: false,
      session: "required",
      gates: "all",
      input: routeInput(),
      activity: false,
      rateLimit: intakeRateLimit,
    },
    async ({ sessionId, container }) => {
      const codes = await container.documentIntake.betaReferenceCodes(sessionId);
      return codes.ok ? ok(replyJson(200, codes.value)) : codes;
    },
  ),
};

const betaReferenceCodesShown: FamilyRoute = {
  doc: {
    summary:
      "Confirms the listed reference codes were shown to the family; only those are cleared " +
      "(BR8.5). Codes the session does not hold are ignored.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "confirmed" },
    errors: ["RATE_LIMITED"],
    body: BetaCodesShownBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      rateLimit: intakeRateLimit,
      input: routeInput({ body: BetaCodesShownBody }),
    },
    async ({ sessionId, input, container }) => {
      const confirmed = await container.documentIntake.confirmBetaReferenceCodesShown({
        sessionId,
        referenceCodes: input.body.referenceCodes,
      });
      return confirmed.ok ? ok(replyEmpty(204)) : confirmed;
    },
  ),
};

// ---------- The probe session (document-intake Step 58; infrastructure-design review R-06) ----------

/** The probe token header; any string is read, so a wrong one answers NOT_FOUND, never 400. */
const probeHeaders = z.object({ [PROBE_TOKEN_HEADER]: z.string().max(256).optional() });

/**
 * Starts a probe-only session: a new session with a synthetic consent, declaration and bill stage,
 * marked as a probe so its calls are labelled `intakeProbe: yes` and left out of the good-call ratio. Without
 * the token, with a wrong one, or with none configured it answers NOT_FOUND, as if the route did
 * not exist. The probe ends its session with `DELETE /api/session`, which runs deleteSessionData.
 */
const probeSession: FamilyRoute = {
  doc: {
    summary:
      "Probe only: starts a synthetic, marked session behind the probe token (R-06); " +
      "NOT_FOUND without the token.",
    implemented: true,
    security: "none",
    changesState: true,
    gates: "none",
    success: {
      status: 201,
      description: "probe session started",
      headers: { "Set-Cookie": "hbc_session; HttpOnly, Secure, SameSite=Lax, path /" },
    },
    errors: ["NOT_FOUND"],
    requestHeaders: { [PROBE_TOKEN_HEADER]: "the probe token from the secret store" },
  },
  handler: boundary(
    {
      changesState: true,
      session: "none",
      input: routeInput({ headers: probeHeaders }),
      activity: false,
    },
    async ({ input, container }) => {
      if (!probeTokenMatches(container.intakeProbeToken, input.headers[PROBE_TOKEN_HEADER])) {
        return fail("NOT_FOUND", "no such route");
      }
      const started = await container.sessionPrivacy.startSession({ probe: true });
      if (!started.ok) return started;
      const sessionId = started.value.sessionId;
      const steps: (() => Promise<Result<void>>)[] = [
        () =>
          container.sessionPrivacy.recordConsent({
            sessionId,
            noticeShown: true,
            processingConsent: true,
            noticeVersion: TEXT_VERSIONS.notice,
            consentWordingVersion: TEXT_VERSIONS.consentWording,
          }),
        () =>
          container.sessionPrivacy.recordDeclaration({
            sessionId,
            relationship: "self",
            authorisedToShare: true,
          }),
        () => container.documentIntake.markProbeSession(sessionId),
        // The probe's bill stage, so its upload can be announced (W2).
        () => container.documentIntake.setBillStage({ sessionId, billStage: "at-discharge" }),
      ];
      for (const step of steps) {
        const done = await step();
        if (!done.ok) {
          // A half-made probe session is deleted at once, never left for the idle timeout.
          await container.sessionPrivacy.discardEverything(sessionId);
          return done;
        }
      }
      return ok(replyEmpty(201, { "Set-Cookie": sessionCookieHeader(sessionId) }));
    },
  ),
};

// ---------- Checklist, processing, progress and report ----------

function sessionRead<T>(
  summary: string,
  schema: z.ZodType,
  errors: ErrorCode[],
  read: (container: StandInContainer, sessionId: SessionId) => Promise<Result<T>>,
  rateLimit?: (sessionId: SessionId, container: StandInContainer) => Promise<Result<void>>,
): FamilyRoute {
  return {
    doc: {
      summary,
      implemented: true,
      security: "session",
      changesState: false,
      gates: "all",
      success: { status: 200, description: "OK", schema },
      errors,
    },
    handler: boundary(
      // Reads are not activity: GET /api/progress in particular never is (D-CD2).
      {
        changesState: false,
        session: "required",
        gates: "all",
        input: routeInput(),
        activity: false,
        ...(rateLimit ? { rateLimit } : {}),
      },
      async ({ sessionId, container }) => {
        const value = await read(container, sessionId);
        return value.ok ? ok(replyJson(200, value.value)) : value;
      },
    ),
  };
}

const checklist = sessionRead(
  "Present, missing and optional documents, plus page prompts (FR4.6, FR4.7, FR4.10).",
  Checklist,
  ["RATE_LIMITED"],
  (c, sessionId) => c.documentIntake.checklist(sessionId),
  intakeRateLimit,
);

/**
 * The rate count of the three processing routes (security-design section 2; NFR7.3, NFR7.4): 30
 * calls a minute for the two `POST` routes together and 60 for `GET /progress`, taken after the
 * session check and before the operation.
 */
const processingRateLimit =
  (group: RateGroup) => (sessionId: SessionId, container: StandInContainer) =>
    container.caseProcessing.checkRate(sessionId, group);

/**
 * After the response, flush case-processing's call counts when 60 s have passed since the last
 * flush (case-processing Step 45; R-16 via Q4 A), so a short-lived instance still reports.
 */
const flushCallCountsAfterResponse = (container: StandInContainer) =>
  afterResponse(() => void container.caseProcessing.callCounts.flushIfDue());

const progress = sessionRead(
  "Poll every 3 seconds; read-only; never counts as activity (D-CD2).",
  Progress,
  ["NOT_FOUND", "RATE_LIMITED"],
  (c, sessionId) => {
    flushCallCountsAfterResponse(c);
    return c.caseProcessing.progress(sessionId);
  },
  processingRateLimit("progress"),
);

/** `GET /report?disputePack=true` adds the dispute pack (CN-19); no other query is accepted. */
const reportQuery = z.strictObject({ disputePack: z.literal("true").optional() });

/**
 * The report (findings-report W4; CN-19). Built on every call, never cached. The audience's
 * `patientDeceased` comes from `resolveSession` (session-privacy CN-SP1, BR3.7).
 * No revision yet gives NOT_FOUND, answered as 409 JOB_RUNNING while the session's job runs.
 */
const report: FamilyRoute = {
  doc: {
    summary:
      "Report content for on-device rendering and PDF, with rule, reference and content versions (ADR-007).",
    implemented: true,
    security: "session",
    changesState: false,
    gates: "all",
    success: { status: 200, description: "OK", schema: ReportContent },
    errors: ["JOB_RUNNING", "NOT_FOUND"],
    query: reportQuery,
  },
  handler: boundary(
    {
      changesState: false,
      session: "required",
      gates: "all",
      input: routeInput({ query: reportQuery }),
      activity: false,
    },
    async ({ sessionId, session, input, container }) => {
      const content = await container.findingsReport.reportContent({
        sessionId,
        audience: { patientDeceased: session.patientDeceased },
        includeDisputePack: input.query.disputePack === "true",
      });
      const answered = await orPreparing(container, sessionId, content);
      return answered.ok ? ok(replyJson(200, answered.value)) : answered;
    },
  ),
};

/**
 * A read whose unit answers `NOT_FOUND` before the job has built what it reads: answered as
 * `409 JOB_RUNNING` while the session's job runs, else the `NOT_FOUND` itself (as `/report`).
 */
async function orPreparing<T>(
  container: StandInContainer,
  sessionId: SessionId,
  value: Result<T>,
): Promise<Result<T>> {
  if (value.ok || value.error.code !== "NOT_FOUND") return value;
  const preparing = await container.caseProcessing.isPreparing(sessionId);
  return preparing.ok && preparing.value ? fail("JOB_RUNNING", "still being prepared") : value;
}

// ---------- The thin routes of family-ui W26 (CN-FU2; NFR7.1, NFR7.2, NFR7.6) ----------
//
// Each is built with the boundary: a live session, every gate, a strict input schema, and on the
// three writes the Origin check, activity and `no-store`. None takes a `rateLimit` hook (NFR7.6):
// they are bounded by the session, the Origin check, small strict bodies and case-processing
// merging re-runs into one follow-up (CN-CP2). A change route queues the follow-up run only once
// processing has started (CN-CP6) and answers 202 with no body, never `JOB_RUNNING`. No handler
// logs or returns bill content or a unit's reason (CN-2).

/** A gate-all read of the owning unit with no parameters, answered 200 with its schema (W26). */
function thinRead<T>(
  summary: string,
  schema: z.ZodType,
  read: (container: StandInContainer, sessionId: SessionId) => Promise<Result<T>>,
): FamilyRoute {
  return {
    doc: {
      summary,
      implemented: true,
      security: "session",
      changesState: false,
      gates: "all",
      success: { status: 200, description: "OK", schema },
      errors: ["JOB_RUNNING", "NOT_FOUND"],
    },
    handler: boundary(
      {
        changesState: false,
        session: "required",
        gates: "all",
        input: routeInput(),
        activity: false,
      },
      async ({ sessionId, container }) => {
        const answered = await orPreparing(container, sessionId, await read(container, sessionId));
        return answered.ok ? ok(replyJson(200, answered.value)) : answered;
      },
    ),
  };
}

const viewCase = thinRead(
  "Case details read from the documents, for confirmation (FR3.2).",
  CaseView,
  (c, sessionId) => c.billAnalysis.viewCase(sessionId),
);

const viewLines = thinRead(
  "Lines as read, unread lines, items to confirm and the fields that hold each (FR5.6 to FR5.8; CN-FU8).",
  LinesView,
  (c, sessionId) => c.billAnalysis.viewLines(sessionId),
);

const firstLook = thinRead(
  "Number of things worth a look and their topics only (D-US14).",
  FirstLook,
  (c, sessionId) => c.findingsReport.firstLook(sessionId),
);

/**
 * A letter (findings-report `generateLetter`; W26): the audience's `patientDeceased` comes from
 * `resolveSession`, as for `/report`. 422 for a first-look revision or a letter not offered.
 */
const generateLetter: FamilyRoute = {
  doc: {
    summary:
      "Generate a letter for the current findings; returned, never stored (FR9.4). 422 for a " +
      "first-look revision or a letter not offered.",
    implemented: true,
    security: "session",
    changesState: false,
    gates: "all",
    success: { status: 200, description: "OK", schema: GeneratedLetter },
    errors: ["JOB_RUNNING", "NOT_FOUND"],
    params: letterParams,
  },
  handler: boundary(
    {
      changesState: false,
      session: "required",
      gates: "all",
      input: routeInput({ params: letterParams }),
      activity: false,
    },
    async ({ sessionId, session, input, container }) => {
      const letter = await container.findingsReport.generateLetter({
        sessionId,
        letterType: input.params.letterType,
        audience: { patientDeceased: session.patientDeceased },
      });
      const answered = await orPreparing(container, sessionId, letter);
      return answered.ok ? ok(replyJson(200, answered.value)) : answered;
    },
  ),
};

const confirmCase: FamilyRoute = {
  doc: {
    summary:
      "Confirm or correct case details; re-runs from the check step (from the bill model when " +
      "the stay answer changes). 202 with no body.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 202, description: "recorded; the follow-up run is queued" },
    errors: ["NOT_FOUND"],
    body: CaseConfirmationBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      input: routeInput({ body: CaseConfirmationBody }),
    },
    async ({ sessionId, input, container }) => {
      const applied = await container.billAnalysis.applyCaseConfirmation({
        sessionId,
        fields: input.body,
      });
      if (!applied.ok) return applied;
      const from = input.body.billStage !== undefined ? "bill-model" : "checks";
      return withFollowUp(container, sessionId, { from }, replyEmpty(202));
    },
  ),
};

const correctLine: FamilyRoute = {
  doc: {
    summary:
      "Fix or confirm a line value (money in whole paise as a decimal string, CN-FU6); recorded " +
      "and re-runs from the check step. 202 with no body.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 202, description: "recorded; the follow-up run is queued" },
    errors: ["NOT_FOUND"],
    params: lineParams,
    body: LineCorrectionBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      input: routeInput({ params: lineParams, body: LineCorrectionBody }),
    },
    async ({ sessionId, input, container }) => {
      // `newValue` goes to bill-analysis unchanged: it parses the paise (W26 step 4).
      const applied = await container.billAnalysis.applyLineCorrection({
        sessionId,
        lineId: input.params.lineId,
        field: input.body.field,
        newValue: input.body.newValue,
      });
      if (!applied.ok) return applied;
      return withFollowUp(container, sessionId, { from: "checks" }, replyEmpty(202));
    },
  ),
};

const markFinding: FamilyRoute = {
  doc: {
    summary: "Will ask / Not pursuing (FR11.1). 204 with no body; no re-run.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 204, description: "recorded" },
    errors: ["NOT_FOUND"],
    params: findingParams,
    body: MarkBody,
    bodyType: "json",
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      body: "json",
      input: routeInput({ params: findingParams, body: MarkBody }),
    },
    async ({ sessionId, input, container }) => {
      const set = await container.findingsReport.setMark({
        sessionId,
        findingId: input.params.findingId,
        mark: input.body.mark,
      });
      return set.ok ? ok(replyEmpty(204)) : set;
    },
  ),
};

const startProcessing: FamilyRoute = {
  doc: {
    summary:
      "Start processing; the job runs read, bill model, checks, findings and report (US3.9).",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 202, description: "queued" },
    // CN-CP4: 401 and 403 come from the boundary, 503 as every route; 422 when nothing is left to read.
    errors: ["JOB_RUNNING", "VALIDATION_FAILED", "RATE_LIMITED"],
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      rateLimit: processingRateLimit("start"),
      input: routeInput(),
    },
    async ({ sessionId, container }) => {
      flushCallCountsAfterResponse(container);
      const started = await container.caseProcessing.startJob({ sessionId, from: "read" });
      return started.ok ? ok(replyEmpty(202)) : started;
    },
  ),
};

const retryProcessing: FamilyRoute = {
  doc: {
    summary:
      "Retry from the failed step (FR7.3, BR2.9); 422 when the latest job completed or was " +
      "cancelled and there is nothing to retry.",
    implemented: true,
    security: "session",
    changesState: true,
    gates: "all",
    success: { status: 202, description: "queued" },
    errors: ["NOT_FOUND", "JOB_RUNNING", "VALIDATION_FAILED", "RATE_LIMITED"],
  },
  handler: boundary(
    {
      changesState: true,
      session: "required",
      gates: "all",
      rateLimit: processingRateLimit("start"),
      input: routeInput(),
    },
    async ({ sessionId, container }) => {
      flushCallCountsAfterResponse(container);
      const retried = await container.caseProcessing.retryJob(sessionId);
      return retried.ok ? ok(replyEmpty(202)) : retried;
    },
  ),
};

/**
 * Every C1 route by OpenAPI path and method (contract-summary.md, C1). The `app/api`
 * route files export these handlers and nothing else.
 */
export const FAMILY_API = {
  "/session": { POST: startSession, DELETE: discardSession },
  "/session/finish": { POST: finishSession },
  "/session/keep-alive": { POST: keepAlive },
  "/session/status": { GET: sessionStatus },
  "/consent": { POST: consent },
  "/declaration": { POST: declaration },
  "/beta-consent": { POST: betaConsent },
  "/storage-consent": { POST: storageConsent },
  "/case/bill-stage": { PUT: billStage },
  "/uploads": { GET: listUploads, POST: announce },
  "/uploads/{fileId}": { HEAD: uploadOffset, PATCH: appendChunk, DELETE: removeFile },
  "/uploads/{fileId}/complete": { POST: completeFile },
  "/uploads/{fileId}/password": { POST: unlockPdf },
  "/uploads/{fileId}/type": { PUT: documentType },
  "/uploads/{fileId}/keep": { POST: keepFile },
  "/pages/{pageId}/skip": { POST: skipReupload },
  "/beta/reference-codes": { GET: betaReferenceCodes },
  "/beta/reference-codes/shown": { POST: betaReferenceCodesShown },
  "/probe/session": { POST: probeSession },
  "/checklist": { GET: checklist },
  "/processing": { POST: startProcessing },
  "/processing/retry": { POST: retryProcessing },
  "/progress": { GET: progress },
  "/case": { GET: viewCase, PUT: confirmCase },
  "/lines": { GET: viewLines },
  "/lines/{lineId}": { PATCH: correctLine },
  "/first-look": { GET: firstLook },
  "/report": { GET: report },
  "/findings/{findingId}/mark": { PUT: markFinding },
  "/findings/{findingId}/rating": { PUT: rateFinding, DELETE: clearRating },
  "/letters/{letterType}": { GET: generateLetter },
  "/plan": { PUT: recordPlan },
  "/insurance-interest": { POST: insuranceInterest },
} as const satisfies Record<string, Partial<Record<HttpMethod, FamilyRoute>>>;

/** The HTTP methods C1 uses. */
export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
