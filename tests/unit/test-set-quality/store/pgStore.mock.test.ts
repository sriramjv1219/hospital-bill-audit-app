// Founder decision after Group 1 (Group 2 item 3): the PostgreSQL test-set store over a fake `pg`
// client, so its error mapping, retries, connection handling and every row mapping are checked on
// each unit run without a database (the database tests cover the SQL itself). Synthetic rows only.
import type { Pool, PoolClient } from "pg";
import type { ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import { ok, okVoid } from "@/contracts/server/errors/result";
import { PgTestSetStore } from "@/units/test-set-quality/store/pg/pgStore";
import type { TestSetTx } from "@/units/test-set-quality/store/store";
import { bill, consent, decision, file, label, upload } from "./storeContract";
import { archiveOf, withdrawalOf } from "./storeContractBolt25";

const noWait = { delays: [0, 0, 0], sleep: async () => {} };
const T = "2026-12-13T10:00:00.000Z";
const BILL = "tbl_PGMOCKAAAAAAAAAAAAAAAA" as TestBillId;
const SHA = "a".repeat(64);

type Handler = (sql: string, values: unknown[]) => unknown[] | Error;

/** A fake pool whose client answers each statement through `handler`. */
function fakePool(handler: { current: Handler }) {
  const released: boolean[] = [];
  const statements: string[] = [];
  const client = {
    query: jest.fn(async (sql: string, values: unknown[] = []) => {
      statements.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
      const answer = handler.current(sql, values);
      if (answer instanceof Error) throw answer;
      return { rows: answer };
    }),
    release: jest.fn((broken?: boolean) => void released.push(broken === true)),
  };
  const pool = {
    connect: jest.fn(async () => client as unknown as PoolClient),
    query: jest.fn(async () => ({ rows: [] })),
    end: jest.fn(async () => undefined),
  };
  return { pool: pool as unknown as Pool, raw: pool, client, released, statements };
}

const pgError = (code: string, constraint?: string, message = "pg error") =>
  Object.assign(new Error(message), { code, ...(constraint ? { constraint } : {}) });

function storeWith(handler: Handler) {
  const h = { current: handler };
  const fake = fakePool(h);
  const store = new PgTestSetStore(
    { app: { role: "app", pool: fake.pool }, job: { role: "job", pool: fake.pool } },
    { retry: noWait },
  );
  return { store, fake, h };
}

const run = <T>(store: PgTestSetStore, fn: (tx: TestSetTx) => Promise<T>) =>
  store.transaction("app", async (tx) => ok(await fn(tx)));

describe("the PostgreSQL store's error mapping (NFR3.8)", () => {
  it.each([
    [pgError("23505", "ts_residency_one_in_force"), "ALREADY_IN_FORCE"],
    [pgError("23505", "ts_reconciliation_test_bill_id_key"), "ALREADY_RECONCILED"],
    [pgError("23505", "ts_withdrawal_test_bill_id_key"), "VALIDATION_FAILED"],
    [pgError("23505", "unknown_key"), "VALIDATION_FAILED"],
    [pgError("23505"), "VALIDATION_FAILED"],
    [pgError("23503"), "NOT_FOUND"],
    [pgError("P0001"), "ALREADY_RECONCILED"],
    [pgError("23514"), "VALIDATION_FAILED"],
    [pgError("22P02"), "VALIDATION_FAILED"],
    [pgError("42501"), "STORE_UNAVAILABLE"],
  ])("answers %p as %s", async (error, code) => {
    const { store } = storeWith(() => error);
    const answer = await run(store, (tx) => tx.insertBill(bill()));
    expect(answer.ok ? "OK" : answer.error.code).toBe(code);
  });

  it.each([
    pgError("40001"),
    pgError("40P01"),
    pgError("08006"),
    pgError("57P01"),
    pgError("ECONNRESET"),
    Object.assign(new Error("Connection terminated unexpectedly"), {}),
    Object.assign(new Error("timeout exceeded when trying to connect"), {}),
  ])("retries %p three times, then answers STORE_UNAVAILABLE", async (error) => {
    const { store, fake } = storeWith(() => error);
    const answer = await run(store, (tx) => tx.insertBill(bill()));
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(fake.raw.connect).toHaveBeenCalledTimes(4);
  });

  it("commits a success, rolls back a refusal, and marks a client broken when ROLLBACK fails", async () => {
    const { store, fake } = storeWith(() => []);
    expect(await store.transaction("app", async () => okVoid())).toEqual(okVoid());
    expect(fake.statements).toContain("COMMIT");
    await store.transaction("app", async () => ({
      ok: false as const,
      error: { code: "NOT_FOUND" as const, reason: "no" },
    }));
    expect(fake.statements).toContain("ROLLBACK");
    fake.client.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("ROLLBACK")) throw new Error("gone");
      if (sql.startsWith("BEGIN") || sql.startsWith("COMMIT")) return { rows: [] };
      throw new Error("boom");
    });
    const broken = await run(store, (tx) => tx.insertBill(bill()));
    expect(!broken.ok && broken.error.code).toBe("STORE_UNAVAILABLE");
    expect(fake.released.at(-1)).toBe(true);
  });

  it("retries a refused connection, and answers for a role it does not hold", async () => {
    const { store, fake } = storeWith(() => []);
    fake.raw.connect.mockRejectedValue(pgError("ECONNREFUSED"));
    const refused = await run(store, (tx) => tx.decisionInForce());
    expect(!refused.ok && refused.error.code).toBe("STORE_UNAVAILABLE");
    expect(fake.raw.connect).toHaveBeenCalledTimes(4);
    const render = await store.transaction("render", async () => okVoid());
    expect(!render.ok && render.error.code).toBe("STORE_UNAVAILABLE");
  });

  it("pings as the app role and closes every pool", async () => {
    const { store, fake } = storeWith(() => []);
    expect(await store.ping()).toEqual(okVoid());
    fake.raw.query.mockRejectedValueOnce(new Error("down"));
    expect((await store.ping()).ok).toBe(false);
    await store.close();
    expect(fake.raw.end).toHaveBeenCalled();
    const none = new PgTestSetStore({});
    expect((await none.ping()).ok).toBe(false);
  });
});

/** Database rows of each table, as the fake answers them. */
const ROWS = {
  decision: {
    decision_id: decision().decisionId,
    decided_on: "2026-12-01",
    summary: "made-up",
    where_recorded: "test",
    recorded_by: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    recorded_at: T,
    origin: "test-setup",
    withdrawn_by: null,
    withdrawn_at: null,
  },
  consent: {
    consent_id: "ccn_PGMOCKAAAAAAAAAAAAAAAA",
    consent_kind: "beta",
    reference_code: "PGMOCK1234",
    given_on: "2026-12-01",
    collected_by: null,
    withdrawn_at: null,
  },
  bill: {
    test_bill_id: BILL,
    source: "synthetic",
    state: "in-set",
    consent_id: null,
    indian_state: "kerala",
    hospital_type: "private",
    procedure_type: "appendectomy",
    bill_type: "final",
    document_format: "pdf",
    capture_quality: "digital",
    has_discharge_summary: true,
    registered_by: null,
    registered_at: T,
    redacted_by: null,
    identifier_checked_by: null,
    identifier_checked_at: null,
    withdrawn_at: null,
  },
  file: {
    test_bill_id: BILL,
    kind: "quarantined-original",
    page_number: 1,
    file_format: "pdf",
    sha256: SHA,
    size_bytes: 10,
    stored_at: T,
    delete_by: T,
    page_count: 3,
    pages_rendered: 1,
    render_claimed_at: T,
    render_attempts: 1,
  },
  upload: {
    upload_id: "upl_PGMOCKAAAAAAAAAAAAAAAA",
    test_bill_id: BILL,
    page_number: 1,
    format: "png",
    total_bytes: 10,
    chunk_count: 1,
    chunks: {},
    state: "open",
    created_by: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    created_at: T,
    expires_at: T,
    closed_at: null,
  },
  label: {
    label_id: label(BILL, "stf_AAAAAAAAAAAAAAAAAAAAAA" as never).labelId,
    test_bill_id: BILL,
    labeller: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    labelled_bill: { schemaVersion: 1 },
    page_lines: [{ pageNumber: 1, lines: [] }],
    issue_labels: [],
    submitted_at: T,
    frozen: false,
  },
  reconciliation: {
    reconciliation_id: "rec_PGMOCKAAAAAAAAAAAAAAAA",
    test_bill_id: BILL,
    settlements: [],
    reason: "agreed",
    reconciled_by: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    reconciled_at: T,
  },
  event: {
    event_id: "del_PGMOCKAAAAAAAAAAAAAAAA",
    test_bill_id: null,
    kind: "identifier-found",
    at: T,
  },
  withdrawal: {
    withdrawal_id: "wdr_PGMOCKAAAAAAAAAAAAAAAA",
    test_bill_id: BILL,
    requested_by: "staff",
    processed_by: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    withdrawn_at: T,
    content_deleted_at: T,
    caches_cleared_at: null,
    backup_expires_at: "2027-01-12T10:00:00.000Z",
    completed_at: null,
  },
  pending: { key: "bills/x", withdrawal_id: null, test_bill_id: BILL, queued_at: T, attempts: 0 },
  key: { sha256: SHA, test_bill_id: BILL, accepted_at: T },
  archive: {
    export_id: "exp_PGMOCKAAAAAAAAAAAAAAAA",
    state: "ready",
    created_by: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    created_at: T,
    generation: 1,
    claimed_at: null,
    last_progress_at: null,
    ready_generation: 1,
    attempts: 1,
    parts_served: "",
    part_count: 1,
    size_bytes: "10",
    sha256: SHA,
    built_at: T,
    expires_at: T,
    closed_at: null,
  },
};

/** Answers a SELECT or RETURNING by the table it names; writes answer one row. */
const byTable: Handler = (sql) => {
  if (/count\(\*\)/.test(sql)) return [{ n: "2" }];
  if (/RETURNING 1/.test(sql)) return [{}, {}];
  const table = /test_set\.(ts_[a-z_]+)/.exec(sql)?.[1];
  const of: Record<string, unknown> = {
    ts_residency_decision: ROWS.decision,
    ts_consent: ROWS.consent,
    ts_test_bill: ROWS.bill,
    ts_bill_file: ROWS.file,
    ts_upload_session: ROWS.upload,
    ts_label: ROWS.label,
    ts_reconciliation: ROWS.reconciliation,
    ts_deletion_event: ROWS.event,
    ts_withdrawal: ROWS.withdrawal,
    ts_file_deletion_pending: ROWS.pending,
    ts_beta_handover_key: ROWS.key,
    ts_export_archive: ROWS.archive,
    ts_answer_key: { test_bill_id: BILL, fingerprint: SHA, generator_version: "1.0.0" },
  };
  if (/JOIN test_set\.ts_export_archive_bill/.test(sql)) return [ROWS.archive];
  if (/JOIN test_set\.ts_test_bill/.test(sql)) return [ROWS.file];
  return table && of[table] ? [of[table]] : [];
};

describe("every operation over the fake client (row mapping)", () => {
  it("maps the rows of every read and runs every write", async () => {
    const { store } = storeWith(byTable);
    const answer = await run(store, async (tx) => {
      const reads = {
        decision: await tx.decisionInForce(),
        consent: await tx.consent(ROWS.consent.consent_id as never),
        byCode: await tx.consentByCode("PGMOCK1234"),
        bill: await tx.bill(BILL, { forUpdate: true }),
        bills: await tx.listBills(undefined, 5),
        inSet: await tx.inSetBills(),
        key: await tx.answerKey(BILL),
        files: await tx.billFiles(BILL),
        upload: await tx.upload(ROWS.upload.upload_id as UploadId, { forUpdate: true }),
        open: await tx.openUploads(BILL),
        labels: await tx.labels(BILL),
        reconciliation: await tx.reconciliation(BILL),
        events: await tx.deletionEvents(),
        withdrawal: await tx.withdrawal(BILL),
        locked: await tx.lockArchivesOfBill(BILL),
        openWithdrawals: await tx.openWithdrawals(),
        withdrawals: await tx.withdrawals(),
        ofConsent: await tx.billsOfConsent(ROWS.consent.consent_id as never),
        inState: await tx.billsInState("in-set"),
        pending: await tx.pendingDeletions(5),
        pendingOf: await tx.pendingOfWithdrawal(ROWS.withdrawal.withdrawal_id),
        archive: await tx.archive(ROWS.archive.export_id as ExportId),
        expiredArchives: await tx.archivesExpiredBy(T),
        originals: await tx.expiredOriginals(T),
        expiredUploads: await tx.uploadsExpiredBy(T),
        pastDue: await tx.quarantinePastDue(T),
        gaveUp: await tx.renderGaveUp(3),
        claim: await tx.claimRender(T, 600_000, 3),
        claimOf: await tx.renderClaimOf(BILL),
        recorded: await tx.recordRendered(BILL, 2, T),
        keysDeleted: await tx.deleteHandoverKeysBefore(T),
        archivesDeleted: await tx.deleteClosedArchivesBefore(T),
        uploadsDeleted: await tx.deleteClosedUploadsBefore(T),
        facts: await tx.sweepFacts({
          testBillIds: [BILL],
          uploadIds: [ROWS.upload.upload_id as UploadId],
          exportIds: [ROWS.archive.export_id as ExportId],
        }),
        noFacts: await tx.sweepFacts({ testBillIds: [], uploadIds: [], exportIds: [] }),
        claimKey: await tx.claimHandoverKey(
          { sha256: SHA, testBillId: BILL, acceptedAt: T },
          600_000,
        ),
      };
      await tx.insertDecision(decision());
      await tx.insertConsent(consent());
      await tx.deleteConsent(ROWS.consent.consent_id as never);
      await tx.insertBill(bill());
      await tx.updateBill(bill());
      await tx.deleteBill(BILL);
      await tx.insertAnswerKey({ testBillId: BILL, fingerprint: SHA, generatorVersion: "1.0.0" });
      await tx.insertBillFile(file(BILL));
      await tx.deleteBillFiles(BILL, "redacted");
      await tx.insertUpload(upload(BILL));
      await tx.updateUpload(upload(BILL));
      await tx.putLabel(label(BILL, "stf_AAAAAAAAAAAAAAAAAAAAAA" as never));
      await tx.freezeLabels(BILL);
      await tx.insertReconciliation({
        reconciliationId: "rec_PGMOCKBBBBBBBBBBBBBBBB",
        testBillId: BILL,
        settlements: [],
        reason: "agreed",
        reconciledBy: "stf_AAAAAAAAAAAAAAAAAAAAAA" as never,
        reconciledAt: T,
      });
      await tx.insertDeletionEvent({
        eventId: "del_PGMOCKBBBBBBBBBBBBBBBB",
        kind: "lost-in-restore",
        at: T,
      });
      await tx.deleteBillContent(BILL);
      await tx.insertWithdrawal(withdrawalOf(BILL));
      await tx.completeWithdrawal(ROWS.withdrawal.withdrawal_id, { completedAt: T });
      await tx.withdrawConsent(ROWS.consent.consent_id as never, T);
      await tx.queueDeletions([{ key: "bills/y", queuedAt: T, attempts: 0 }]);
      await tx.raiseDeletionAttempts(["bills/y"]);
      await tx.raiseDeletionAttempts([]);
      await tx.removeDeletions(["bills/y"]);
      await tx.removeDeletions([]);
      await tx.replaceHandoverKey({ sha256: SHA, testBillId: BILL, acceptedAt: T });
      await tx.insertArchive(archiveOf(), [BILL]);
      await tx.closeArchive(ROWS.archive.export_id as ExportId, "expired", T);
      await tx.closeUpload(ROWS.upload.upload_id as UploadId, "abandoned", T);
      return reads;
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    const r = answer.value;
    expect(r.consent?.collectedBy).toBeUndefined();
    expect(r.files[0]).toEqual(expect.objectContaining({ pagesRendered: 1, renderAttempts: 1 }));
    expect(r.archive?.sizeBytes).toBe(10);
    expect(r.claim).toEqual(
      expect.objectContaining({ testBillId: BILL, pagesRendered: 1, renderClaimedAt: T }),
    );
    expect([r.pastDue, r.gaveUp, r.keysDeleted]).toEqual([2, 2, 2]);
    expect(r.recorded).toBe(true);
    expect(r.facts.bills.get(BILL)).toBe("in-set");
    expect(r.facts.uploads.get(ROWS.upload.upload_id as UploadId)).toBe("open");
    expect(r.noFacts.files).toEqual([]);
    expect(r.claimKey).toEqual({ claimed: true });
    expect(r.locked).toHaveLength(1);
  });

  it("answers a retry with the earlier key, and NOT_FOUND for missing rows on update", async () => {
    const { store, h } = storeWith((sql) =>
      /INSERT INTO test_set\.ts_beta_handover_key/.test(sql) ? [] : byTable(sql, []),
    );
    const retry = await run(store, (tx) =>
      tx.claimHandoverKey({ sha256: SHA, testBillId: BILL, acceptedAt: T }, 600_000),
    );
    expect(retry.ok && retry.value).toEqual({
      claimed: false,
      earlier: { sha256: SHA, testBillId: BILL, acceptedAt: T },
    });
    h.current = () => [];
    for (const call of [
      (tx: TestSetTx) => tx.updateBill(bill()),
      (tx: TestSetTx) => tx.updateUpload(upload(BILL)),
      (tx: TestSetTx) => tx.completeWithdrawal("wdr_x", {}),
      (tx: TestSetTx) => tx.withdrawConsent("ccn_x" as never, T),
      (tx: TestSetTx) => tx.closeArchive("exp_x" as never, "expired", T),
      (tx: TestSetTx) => tx.closeUpload("upl_x" as never, "abandoned", T),
    ]) {
      const answer = await run(store, call);
      expect(!answer.ok && answer.error.code).toBe("NOT_FOUND");
    }
    const vanished = await run(store, (tx) =>
      tx.claimHandoverKey({ sha256: SHA, testBillId: BILL, acceptedAt: T }, 600_000),
    );
    expect(!vanished.ok && vanished.error.code).toBe("STORE_UNAVAILABLE");
    const empty = await run(store, async (tx) => [
      await tx.decisionInForce(),
      await tx.consent("ccn_x" as never),
      await tx.bill(BILL),
      await tx.answerKey(BILL),
      await tx.upload("upl_x" as never),
      await tx.reconciliation(BILL),
      await tx.withdrawal(BILL),
      await tx.archive("exp_x" as never),
      await tx.claimRender(T, 1, 3),
      await tx.renderClaimOf(BILL),
      await tx.recordRendered(BILL, 1, T),
      await tx.quarantinePastDue(T),
    ]);
    expect(empty.ok && empty.value).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      0,
    ]);
  });
});
