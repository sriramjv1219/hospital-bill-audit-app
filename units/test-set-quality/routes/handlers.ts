import "@/units/test-set-quality/boundary";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { StaffRole, StoredLabelView } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { TEST_BILL_SOURCES, TEST_BILL_STATES } from "@/contracts/server/vocabulary/testSet";
import { toLabelEnvelope, type FilledLabel } from "@/units/test-set-quality/model/labels";
import {
  internalBoundary,
  type Caller,
  type InternalCall,
  type InternalHandler,
  type InternalReply,
} from "@/units/rules-access/routes/boundary";

/*
 * The Bolt 24, 25 and 26 test-set routes (C2; CN-40, CN-TQ1, CN-TQ2, CN-TQ7; code-generation Steps 22, 36 and 52). Each is built
 * with rules-access's internal boundary, which checks the Origin, the staff session, the API rate
 * limit and the body size before anything else. The role check and its access-log entry happen in
 * the unit's own `authorize` call (allowed or denied), so every route sets `authorizeInCall`. The
 * boundary's schema only shapes the request; the unit reads the body with its own strict reader, so
 * an unlisted field answers UNLISTED_FIELD and an unknown version SCHEMA_VERSION_UNKNOWN (NFR7.5).
 * The caller's staff ID and the path's IDs are added by the route: a body may not carry them.
 */

const LABELLERS: readonly StaffRole[] = ["ops", "domain-admin"];
const OPS: readonly StaffRole[] = ["ops"];

/** The body limit of label submissions (4 MiB; the default for other JSON bodies is 64 KiB). */
export const LABEL_BODY_BYTES = 4_194_304;

const NO_QUERY = z.strictObject({});
const NO_BODY = z.undefined();
const ANY_BODY = z.unknown();
const segment = z.string().min(1).max(64);
const BillParams = z.strictObject({ testBillId: segment });
const PageParams = z.strictObject({ testBillId: segment, page: segment });
const UploadParams = z.strictObject({ testBillId: segment, uploadId: segment });
const ChunkParams = z.strictObject({ testBillId: segment, uploadId: segment, n: segment });

/** `?after=&limit=` of the list route (performance design 4: at most 200 rows a page). */
const PageQuery = z.strictObject({
  after: z.string().min(1).max(64).optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .optional(),
});

/**
 * The test-bill list's query (performance design 4; internal-ui CN-IU7): the page, plus the
 * filters. An unknown value or field is VALIDATION_FAILED from the boundary.
 */
export const BillListQuery = PageQuery.extend({
  state: z.enum(TEST_BILL_STATES).optional(),
  source: z.enum(TEST_BILL_SOURCES).optional(),
  realOnly: z.enum(["true", "false"]).optional(),
  ownLabel: z.enum(["missing", "submitted"]).optional(),
});

const callerOf = (caller: Caller | undefined): Caller => {
  // The boundary only runs a session route's call with a caller; reaching here without one is a bug.
  if (!caller) throw new Error("session route without a caller");
  return caller;
};

/** A path number, or the text as it came so the unit's strict check refuses it. */
const numberOf = (text: string): number | string =>
  /^[1-9][0-9]{0,3}$/.test(text) ? Number(text) : text;

/** The body as unit input fields: an object without the fields the route itself supplies. */
function bodyFields(body: unknown, fromPath: boolean): Result<Record<string, unknown>> {
  if (body === undefined) return ok({});
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return fail("VALIDATION_FAILED", "body is not an object");
  }
  const routeFields = [
    "staffId",
    "staffSessionId",
    ...(fromPath ? ["testBillId", "uploadId"] : []),
  ];
  for (const key of routeFields) {
    if (key in body) return fail("UNLISTED_FIELD", `body.${key} is set by the route`);
  }
  return ok(body as Record<string, unknown>);
}

const json = (status: number, body?: unknown): Result<InternalReply> =>
  ok(body === undefined ? { status } : { status, json: body });

/** The unit the routes reach, from the process container. */
type Unit = InternalCall<unknown>["container"]["testSetQuality"];

interface RouteSpec<S extends z.ZodType> {
  readonly changesState: boolean;
  readonly roles: readonly StaffRole[];
  readonly input: S;
  readonly body?: "json" | "bytes";
  readonly maxBodyBytes?: number;
  readonly pathParams?: boolean;
}

/** A staff route: session, API rate limit, the unit's own authorize. */
function staffRoute<S extends z.ZodType>(
  spec: RouteSpec<S>,
  run: (unit: Unit, caller: Caller, input: z.output<S>) => Promise<Result<InternalReply>>,
): InternalHandler {
  return internalBoundary(
    {
      changesState: spec.changesState,
      access: "session",
      roles: spec.roles,
      authorizeInCall: true,
      rateLimit: "api",
      ...(spec.body ? { body: spec.body } : {}),
      ...(spec.maxBodyBytes !== undefined ? { maxBodyBytes: spec.maxBodyBytes } : {}),
      ...(spec.pathParams ? { pathParams: true } : {}),
      input: spec.input,
    },
    async ({ input, caller, container }) => run(container.testSetQuality, callerOf(caller), input),
  );
}

/** A JSON POST whose body becomes the unit input with the caller (and the bill) added. */
function postRoute(
  roles: readonly StaffRole[],
  status: number,
  call: (unit: Unit, input: Record<string, unknown>) => Promise<Result<unknown>>,
  options: {
    readonly bill?: boolean;
    readonly maxBodyBytes?: number;
    readonly stepUp?: boolean;
  } = {},
): InternalHandler {
  const input = options.bill
    ? z.strictObject({ query: NO_QUERY, body: ANY_BODY, params: BillParams })
    : z.strictObject({ query: NO_QUERY, body: ANY_BODY });
  return staffRoute(
    {
      changesState: true,
      roles,
      input,
      body: "json",
      ...(options.maxBodyBytes !== undefined ? { maxBodyBytes: options.maxBodyBytes } : {}),
      ...(options.bill ? { pathParams: true } : {}),
    },
    async (unit, caller, i) => {
      const fields = bodyFields(i.body, options.bill === true);
      if (!fields.ok) return fields;
      const params = "params" in i ? (i.params as { testBillId: string }) : undefined;
      const done = await call(unit, {
        ...fields.value,
        staffId: caller.staffId,
        ...(options.stepUp ? { staffSessionId: caller.staffSessionId } : {}),
        ...(params ? { testBillId: params.testBillId } : {}),
      });
      if (!done.ok) return done;
      return json(status, done.value ?? undefined);
    },
  );
}

/** A GET of one bill (the caller and the bill ID only). */
function billRead(
  call: (unit: Unit, input: { staffId: string; testBillId: string }) => Promise<Result<unknown>>,
) {
  return staffRoute(
    {
      changesState: false,
      roles: LABELLERS,
      input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: BillParams }),
      pathParams: true,
    },
    async (unit, caller, i) => {
      const done = await call(unit, { staffId: caller.staffId, testBillId: i.params.testBillId });
      return done.ok ? json(200, done.value) : done;
    },
  );
}

const asInput = <T>(value: unknown) => value as T;

const listBills = staffRoute(
  {
    changesState: false,
    roles: LABELLERS,
    input: z.strictObject({ query: BillListQuery, body: NO_BODY }),
  },
  async (unit, caller, i) => {
    const q = i.query;
    const done = await unit.listTestBills({
      staffId: caller.staffId,
      ...(q.after !== undefined ? { after: asInput(q.after) } : {}),
      ...(q.limit !== undefined ? { limit: Number(q.limit) } : {}),
      ...(q.state !== undefined ? { state: q.state } : {}),
      ...(q.source !== undefined ? { source: q.source } : {}),
      ...(q.realOnly !== undefined ? { realOnly: q.realOnly === "true" } : {}),
      ...(q.ownLabel !== undefined ? { ownLabel: q.ownLabel } : {}),
    });
    return done.ok ? json(200, done.value) : done;
  },
);

const coverage = staffRoute(
  {
    changesState: false,
    roles: LABELLERS,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY }),
  },
  async (unit, caller) => {
    const done = await unit.coverageReport({ staffId: caller.staffId });
    return done.ok ? json(200, done.value) : done;
  },
);

const readDecision = staffRoute(
  { changesState: false, roles: OPS, input: z.strictObject({ query: NO_QUERY, body: NO_BODY }) },
  async (unit, caller) => {
    const done = await unit.readResidencyDecision({ staffId: caller.staffId });
    return done.ok ? json(200, done.value) : done;
  },
);

const putChunk = staffRoute(
  {
    changesState: true,
    roles: OPS,
    input: z.strictObject({ query: NO_QUERY, body: z.instanceof(Uint8Array), params: ChunkParams }),
    body: "bytes",
    maxBodyBytes: CHUNK_SIZE,
    pathParams: true,
  },
  async (unit, caller, i) => {
    const done = await unit.putChunk(
      asInput({
        staffId: caller.staffId,
        testBillId: i.params.testBillId,
        uploadId: i.params.uploadId,
        n: numberOf(i.params.n),
        bytes: i.body,
      }),
    );
    return done.ok ? json(204) : done;
  },
);

const completeUpload = staffRoute(
  {
    changesState: true,
    roles: OPS,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: UploadParams }),
    pathParams: true,
  },
  async (unit, caller, i) => {
    const done = await unit.completeUpload(
      asInput({
        staffId: caller.staffId,
        testBillId: i.params.testBillId,
        uploadId: i.params.uploadId,
      }),
    );
    return done.ok ? json(200, done.value) : done;
  },
);

const readPage = staffRoute(
  {
    changesState: false,
    roles: LABELLERS,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: PageParams }),
    pathParams: true,
  },
  async (unit, caller, i) => {
    const done = await unit.readPage(
      asInput({
        staffId: caller.staffId,
        testBillId: i.params.testBillId,
        page: numberOf(i.params.page),
      }),
    );
    if (!done.ok) return done;
    return ok({
      status: 200,
      file: {
        bytes: done.value.bytes,
        contentType: done.value.contentType,
        filename: done.value.filename,
      },
    });
  },
);

const listQuarantine = staffRoute(
  { changesState: false, roles: OPS, input: z.strictObject({ query: NO_QUERY, body: NO_BODY }) },
  async (unit, caller) => {
    const done = await unit.listQuarantine({ staffId: caller.staffId });
    return done.ok ? json(200, done.value) : done;
  },
);

/** One page of a beta original, ops only: a sandboxed, never-cached file reply (BR2.5). */
const readQuarantinePage = staffRoute(
  {
    changesState: false,
    roles: OPS,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: PageParams }),
    pathParams: true,
  },
  async (unit, caller, i) => {
    const done = await unit.readQuarantinePage(
      asInput({
        staffId: caller.staffId,
        testBillId: i.params.testBillId,
        page: numberOf(i.params.page),
      }),
    );
    if (!done.ok) return done;
    return ok({
      status: 200,
      file: {
        bytes: done.value.bytes,
        contentType: done.value.contentType,
        filename: done.value.filename,
      },
    });
  },
);

const health = internalBoundary(
  {
    changesState: false,
    access: "public",
    rateLimit: "none",
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY }),
  },
  async ({ container }) => {
    const status = await container.testSetQuality.health();
    return json(status === "ok" ? 200 : 503, { status });
  },
);

// ---------- Bolt 26 (code-generation Step 52; CN-40, CN-TQ2) ----------

/** The body limit of an accuracy-runner result file (4 MiB). */
export const RESULT_FILE_BYTES = 4_194_304;

const RunParams = z.strictObject({ runId: segment });
const PromotionParams = z.strictObject({ promotionId: segment });
const ExportParams = z.strictObject({ exportId: segment });
const PartParams = z.strictObject({ exportId: segment, n: segment });

/** A GET with no query and no body that answers the unit's value as JSON. */
function plainRead(
  roles: readonly StaffRole[],
  call: (unit: Unit, caller: Caller) => Promise<Result<unknown>>,
) {
  return staffRoute(
    { changesState: false, roles, input: z.strictObject({ query: NO_QUERY, body: NO_BODY }) },
    async (unit, caller) => {
      const done = await call(unit, caller);
      return done.ok ? json(200, done.value) : done;
    },
  );
}

/** A GET of one record named by a path segment. */
function recordRead<P extends z.ZodObject>(
  roles: readonly StaffRole[],
  params: P,
  call: (unit: Unit, caller: Caller, params: z.output<P>) => Promise<Result<unknown>>,
) {
  return staffRoute(
    {
      changesState: false,
      roles,
      input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params }),
      pathParams: true,
    },
    async (unit, caller, i) => {
      const done = await call(unit, caller, (i as { params: z.output<P> }).params);
      return done.ok ? json(200, done.value) : done;
    },
  );
}

/** POST /accuracy-runs: the body is the C5 result file itself, read strictly by the unit (BR7.1). */
const importRun = staffRoute(
  {
    changesState: true,
    roles: OPS,
    input: z.strictObject({ query: NO_QUERY, body: ANY_BODY }),
    body: "json",
    maxBodyBytes: RESULT_FILE_BYTES,
  },
  async (unit, caller, i) => {
    const done = await unit.importAccuracyRun({ staffId: caller.staffId, file: i.body });
    return done.ok ? json(201, done.value) : done;
  },
);

/** GET /exports/{exportId}/parts/{n}: one part as a never-cached attachment, recorded on completion (R-14). */
const readPart = staffRoute(
  {
    changesState: false,
    roles: OPS,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: PartParams }),
    pathParams: true,
  },
  async (unit, caller, i) => {
    const done = await unit.readExportPart(
      asInput({
        staffId: caller.staffId,
        staffSessionId: caller.staffSessionId,
        exportId: i.params.exportId,
        part: numberOf(i.params.n),
      }),
    );
    if (!done.ok) return done;
    return ok({
      status: 200,
      file: {
        bytes: done.value.bytes,
        contentType: "application/x-tar",
        filename: `test-set-export-part-${String(done.value.part).padStart(3, "0")}.tar`,
        disposition: "attachment",
        onComplete: done.value.onComplete,
      },
      headers: { "X-Part-Count": String(done.value.partCount) },
    });
  },
);

const BOLT26_ROUTES = {
  "/accuracy-runs": {
    GET: plainRead(LABELLERS, (unit, caller) => unit.listAccuracyRuns({ staffId: caller.staffId })),
    POST: importRun,
  },
  "/accuracy-runs/{runId}": {
    GET: recordRead(LABELLERS, RunParams, (unit, caller, p) =>
      unit.readAccuracyRun(asInput({ staffId: caller.staffId, accuracyRunId: p.runId })),
    ),
  },
  "/promotions": {
    GET: plainRead(LABELLERS, (unit, caller) => unit.listPromotions({ staffId: caller.staffId })),
    POST: postRoute(OPS, 201, (unit, i) => unit.promote(asInput(i)), { stepUp: true }),
  },
  "/promotions/{promotionId}": {
    GET: recordRead(LABELLERS, PromotionParams, (unit, caller, p) =>
      unit.readPromotion(asInput({ staffId: caller.staffId, promotionId: p.promotionId })),
    ),
  },
  "/dashboard": {
    GET: plainRead(LABELLERS, (unit, caller) => unit.dashboard({ staffId: caller.staffId })),
  },
  "/exports": {
    POST: postRoute(OPS, 202, (unit, i) => unit.startExport(asInput(i)), { stepUp: true }),
  },
  "/exports/{exportId}": {
    GET: recordRead(OPS, ExportParams, (unit, caller, p) =>
      unit.readExport(
        asInput({
          staffId: caller.staffId,
          staffSessionId: caller.staffSessionId,
          exportId: p.exportId,
        }),
      ),
    ),
  },
  "/exports/{exportId}/parts/{n}": { GET: readPart },
};

/** The test-set routes by C2 path and method; `app/internal/api/**` re-exports them. */
// ---------- internal-ui change notes CN-IU2 and CN-IU3 (internal-ui code-generation Step 11) ----------

/** A stored label as the browser gets it: the label envelope, never a `lineId` (NFR8.3 (3)). */
function envelopeView(label: StoredLabelView) {
  return {
    labeller: label.labeller,
    submittedAt: label.submittedAt,
    frozen: label.frozen,
    label: toLabelEnvelope(label as unknown as FilledLabel),
  };
}

/** `GET …/labelling` (CN-IU2): the labelling data, the caller's own label as an envelope. */
const labellingRead = billRead(async (unit, i) => {
  const done = await unit.readLabellingData(asInput(i));
  if (!done.ok) return done;
  const { ownLabel, ...rest } = done.value;
  return ok({ ...rest, ...(ownLabel ? { ownLabel: envelopeView(ownLabel) } : {}) });
});

/** `GET …/labels` (CN-IU2): the caller's own label, or both once both exist, as envelopes. */
const labelsRead = billRead(async (unit, i) => {
  const done = await unit.readLabels(asInput(i));
  if (!done.ok) return done;
  return ok({ labels: done.value.labels.map(envelopeView) });
});

/**
 * The draft route's body limit (security-design section 9): 4 MiB like a label submission, so the
 * unit, not the boundary, answers a draft between 2 MiB and 4 MiB with DRAFT_TOO_LARGE.
 */
export const LABEL_DRAFT_BODY_BYTES = 4_194_304;

/** The `PUT …/label-draft` body: the revision last read and the draft. */
const DraftBody = z.unknown();

const draftRead = billRead((unit, i) => unit.readLabelDraft(asInput(i)));

const draftSave = staffRoute(
  {
    changesState: true,
    roles: LABELLERS,
    input: z.strictObject({ query: NO_QUERY, body: DraftBody, params: BillParams }),
    body: "json",
    maxBodyBytes: LABEL_DRAFT_BODY_BYTES,
    pathParams: true,
  },
  async (unit, caller, i) => {
    const fields = bodyFields(i.body, true);
    if (!fields.ok) return fields;
    const done = await unit.saveLabelDraft(
      asInput({
        ...fields.value,
        staffId: caller.staffId,
        staffSessionId: caller.staffSessionId,
        testBillId: i.params.testBillId,
      }),
    );
    return done.ok ? json(200, done.value) : done;
  },
);

const draftDiscard = staffRoute(
  {
    changesState: true,
    roles: LABELLERS,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: BillParams }),
    pathParams: true,
  },
  async (unit, caller, i) => {
    const done = await unit.discardLabelDraft({
      staffId: caller.staffId,
      testBillId: asInput(i.params.testBillId),
    });
    return done.ok ? json(204) : done;
  },
);

export const TEST_SET_ROUTES: Readonly<Record<string, Readonly<Record<string, InternalHandler>>>> =
  Object.freeze({
    "/test-bills": {
      GET: listBills,
      POST: postRoute(OPS, 201, (unit, i) => unit.registerTestBill(asInput(i))),
    },
    "/test-bills/coverage": { GET: coverage },
    "/test-bills/{testBillId}": { GET: billRead((unit, i) => unit.readTestBill(asInput(i))) },
    "/test-bills/{testBillId}/uploads": {
      POST: postRoute(OPS, 201, (unit, i) => unit.createUpload(asInput(i)), { bill: true }),
    },
    "/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": { PUT: putChunk },
    "/test-bills/{testBillId}/uploads/{uploadId}/complete": { POST: completeUpload },
    "/test-bills/{testBillId}/pages/{page}": { GET: readPage },
    "/test-bills/{testBillId}/identifier-check": {
      POST: postRoute(LABELLERS, 200, (unit, i) => unit.confirmIdentifierCheck(asInput(i)), {
        bill: true,
      }),
    },
    "/test-bills/{testBillId}/labels": {
      GET: labelsRead,
      POST: postRoute(LABELLERS, 201, (unit, i) => unit.submitLabels(asInput(i)), {
        bill: true,
        maxBodyBytes: LABEL_BODY_BYTES,
      }),
    },
    // internal-ui CN-IU2 and CN-IU3 (internal-ui code-generation Step 11).
    "/test-bills/{testBillId}/labelling": { GET: labellingRead },
    "/test-bills/{testBillId}/label-draft": {
      GET: draftRead,
      PUT: draftSave,
      DELETE: draftDiscard,
    },
    "/test-bills/{testBillId}/differences": {
      GET: billRead((unit, i) => unit.readDifferences(asInput(i))),
    },
    "/test-bills/{testBillId}/reconciliation": {
      POST: postRoute(LABELLERS, 201, (unit, i) => unit.reconcile(asInput(i)), { bill: true }),
    },
    "/residency-decision": {
      GET: readDecision,
      POST: postRoute(OPS, 201, (unit, i) => unit.recordResidencyDecision(asInput(i)), {
        stepUp: true,
      }),
    },
    "/test-set/health": { GET: health },
    // Bolt 25 (code-generation Step 36).
    "/test-bills/{testBillId}/withdrawal": {
      POST: postRoute(OPS, 202, (unit, i) => unit.withdraw(asInput(i)), { bill: true }),
    },
    "/withdrawals": {
      POST: postRoute(OPS, 200, (unit, i) => unit.withdrawByReferenceCode(asInput(i)), {
        stepUp: true,
      }),
    },
    "/quarantine": { GET: listQuarantine },
    "/quarantine/{testBillId}/pages/{page}": { GET: readQuarantinePage },
    "/quarantine/{testBillId}/redaction": {
      POST: postRoute(OPS, 200, (unit, i) => unit.completeRedaction(asInput(i)), { bill: true }),
    },
    ...BOLT26_ROUTES,
  });
