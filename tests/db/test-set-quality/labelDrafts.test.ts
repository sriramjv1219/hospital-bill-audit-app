// internal-ui code-generation Step 10 (CN-IU3; NFR8.3; BR4.2, BR4.3): label drafts on the
// PostgreSQL test-set store. The shared draft store suite under each production role, the grants
// of migration 0005, and the unit's draft operations over this store: create-only, stale, too large,
// author-only, deletion with submission, the freeze, withdrawal and the bill's deletion, the sweep,
// and one access-log entry per staff session. Synthetic data only.
import type { StaffSessionId, TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { LABEL_DRAFT_MAX_BYTES } from "@/contracts/server/schemas/operations";
import type { TestSetRole } from "@/units/test-set-quality/config";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { LABEL_DRAFT_KEEP_MS } from "@/units/test-set-quality/model/drafts";
import { createTestSetPool } from "@/units/test-set-quality/store/pg/pool";
import { PgTestSetStore } from "@/units/test-set-quality/store/pg/pgStore";
import type { Harness } from "../../unit/test-set-quality/harness";
import { bill } from "../../unit/test-set-quality/store/storeContract";
import {
  ADMIN,
  decide,
  inSetBill,
  labelFor,
  OPS_A,
  OPS_B,
  scenario,
} from "../../unit/test-set-quality/scenario";
import {
  draftRecord,
  storeContractDrafts,
} from "../../unit/test-set-quality/store/storeContractDrafts";
import { createTsTestDatabase, describeDb, sqlState, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const noWait = { delays: [0, 0, 0], sleep: async () => {} };
const SESSION_1 = "sts_SESSIONAAAAAAAAAAAAAAA" as StaffSessionId;
const SESSION_2 = "sts_SESSIONBBBBBBBBBBBBBBB" as StaffSessionId;
const DRAFT = { labelledBill: { caseType: "made-up" }, pageLines: [], issueLabels: [] };

const TRUNCATE = `TRUNCATE test_set.ts_label_draft, test_set.ts_reconciliation, test_set.ts_label,
  test_set.ts_upload_session, test_set.ts_bill_file, test_set.ts_answer_key, test_set.ts_test_bill,
  test_set.ts_consent, test_set.ts_residency_decision, test_set.ts_deletion_event,
  test_set.ts_withdrawal, test_set.ts_file_deletion_pending, test_set.ts_beta_handover_key,
  test_set.ts_export_archive, test_set.ts_export_archive_bill, test_set.ts_promotion_record,
  test_set.ts_accuracy_run, test_set.ts_accuracy_export`;

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? undefined : r.error?.code);

describeDb("PostgreSQL label drafts (CN-IU3)", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  async function poolOf(role: TestSetRole) {
    const held = createTestSetPool(role, {
      connectionString: await db.urlFor(`hbc_ts_${role}`),
      allowPlainConnection: true,
      max: 2,
    });
    if (!held.ok) throw new Error(held.error.reason);
    return held.value;
  }

  async function pgStore(): Promise<PgTestSetStore> {
    await db.admin().query(TRUNCATE);
    return new PgTestSetStore(
      {
        app: await poolOf("app"),
        job: await poolOf("job"),
        export: await poolOf("export"),
        render: await poolOf("render"),
      },
      { retry: noWait },
    );
  }

  describe("shared draft store suite (each call under its production role)", () => {
    storeContractDrafts(async () => {
      const store = await pgStore();
      return { store, close: () => store.close() };
    });
  });

  describe("grants of migration 0005", () => {
    it("the job role sees only the saved time; the export and render roles see nothing", async () => {
      const admin = db.admin();
      await admin.query(TRUNCATE);
      const job = await db.as("hbc_ts_job");
      const exporter = await db.as("hbc_ts_export");
      const render = await db.as("hbc_ts_render");
      expect(await sqlState(job, "SELECT saved_at FROM test_set.ts_label_draft")).toBe("ok");
      expect(await sqlState(job, "SELECT draft FROM test_set.ts_label_draft")).toBe("42501");
      expect(await sqlState(job, "SELECT labeller FROM test_set.ts_label_draft")).toBe("42501");
      expect(
        await sqlState(job, "DELETE FROM test_set.ts_label_draft WHERE saved_at < now()"),
      ).toBe("ok");
      expect(await sqlState(job, "UPDATE test_set.ts_label_draft SET saved_at = now()")).toBe(
        "42501",
      );
      for (const pool of [exporter, render]) {
        expect(await sqlState(pool, "SELECT saved_at FROM test_set.ts_label_draft")).toBe("42501");
        expect(await sqlState(pool, "DELETE FROM test_set.ts_label_draft")).toBe("42501");
      }
    });

    it("the table refuses a cookie-like marker, a non-object draft and revision 0", async () => {
      const admin = db.admin();
      await admin.query(TRUNCATE);
      const store = await pgStore();
      try {
        const scenarioBill = await store.transaction("app", async (tx) => {
          const b = bill();
          await tx.insertBill(b);
          return ok(b.testBillId);
        });
        if (!scenarioBill.ok) throw new Error(scenarioBill.error.code);
        const id = scenarioBill.value;
        const insert = `INSERT INTO test_set.ts_label_draft (test_bill_id, labeller, revision, draft,
          logged_for_session, saved_at) VALUES ($1, $2, $3, $4::jsonb, $5, now())`;
        const staff = draftRecord(id).labeller;
        expect(await sqlState(admin, insert, [id, staff, 1, "{}", "not-a-session-id"])).toBe(
          "23514",
        );
        expect(await sqlState(admin, insert, [id, staff, 1, "[]", SESSION_1])).toBe("23514");
        expect(await sqlState(admin, insert, [id, staff, 0, "{}", SESSION_1])).toBe("23514");
        expect(await sqlState(admin, insert, [id, staff, 1, "{}", SESSION_1])).toBe("ok");
      } finally {
        await store.close();
      }
    });
  });

  describe("the draft operations over PostgreSQL", () => {
    let h: Harness;
    let store: PgTestSetStore;
    let id: TestBillId;
    beforeEach(async () => {
      store = await pgStore();
      h = scenario({ store });
      await decide(h);
      id = await inSetBill(h);
    });
    afterEach(async () => {
      await store.close();
    });

    const save = (
      revision: number,
      staffId = OPS_A,
      staffSessionId = SESSION_1,
      draft: Record<string, unknown> = DRAFT,
    ) => h.unit.saveLabelDraft({ staffId, staffSessionId, testBillId: id, revision, draft });
    const rows = async () =>
      (
        await db
          .admin()
          .query("SELECT labeller, revision FROM test_set.ts_label_draft ORDER BY labeller")
      ).rows;
    const writes = () =>
      h.access.entries.filter((e) => e.targetType === "label" && e.action === "write").length;

    it("two first saves at once: one is accepted, the other is DRAFT_STALE", async () => {
      const [a, b] = await Promise.all([save(0), save(0)]);
      expect([code(a), code(b)].sort()).toEqual(["DRAFT_STALE", undefined].sort());
      expect(await rows()).toEqual([{ labeller: OPS_A, revision: 1 }]);
    });

    it("a stale revision is DRAFT_STALE; a draft over 2 MiB is DRAFT_TOO_LARGE", async () => {
      expect((await save(0)).ok).toBe(true);
      expect((await save(1)).ok).toBe(true);
      expect(code(await save(1))).toBe("DRAFT_STALE");
      const big = { labelledBill: { note: "x".repeat(LABEL_DRAFT_MAX_BYTES) } };
      expect(code(await save(2, OPS_A, SESSION_1, big))).toBe("DRAFT_TOO_LARGE");
      expect(await rows()).toEqual([{ labeller: OPS_A, revision: 2 }]);
    });

    it("only the author reads a draft", async () => {
      expect((await save(0)).ok).toBe(true);
      const other = await h.unit.readLabelDraft({ staffId: ADMIN, testBillId: id });
      expect(other).toEqual({ ok: true, value: { revision: 0 } });
      const mine = await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id });
      expect(mine.ok && mine.value.draft).toEqual(DRAFT);
    });

    it("ten saves in one session and one in another write two access-log entries", async () => {
      for (let n = 0; n < 10; n += 1) expect((await save(n)).ok).toBe(true);
      expect((await save(10, OPS_A, SESSION_2)).ok).toBe(true);
      expect(writes()).toBe(2);
      const marker = await db
        .admin()
        .query("SELECT logged_for_session FROM test_set.ts_label_draft");
      expect(marker.rows).toEqual([{ logged_for_session: SESSION_2 }]);
    });

    it("submission deletes the submitter's draft and the freeze deletes every draft", async () => {
      await save(0);
      await save(0, ADMIN, SESSION_2);
      expect(
        (await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) })).ok,
      ).toBe(true);
      expect(await rows()).toEqual([{ labeller: ADMIN, revision: 1 }]);
      await save(0);
      expect(
        (await h.unit.submitLabels({ staffId: ADMIN, testBillId: id, labels: labelFor(id) })).ok,
      ).toBe(true);
      expect(await rows()).toEqual([]);
      expect(code(await save(0))).toBe("LABELS_COMPLETE");
    });

    it("a withdrawal deletes every draft and a later save is NOT_FOUND", async () => {
      await save(0);
      await save(0, ADMIN, SESSION_2);
      expect((await h.unit.withdraw({ staffId: OPS_B, testBillId: id })).ok).toBe(true);
      expect(await rows()).toEqual([]);
      expect(code(await save(0))).toBe("NOT_FOUND");
    });

    it("deleting the bill deletes its drafts (the foreign key's cascade)", async () => {
      await save(0);
      await store.transaction("app", async (tx) => ok(await tx.deleteBill(id)));
      expect(await rows()).toEqual([]);
    });

    it("the sweep deletes a draft 30 days after its last save", async () => {
      await save(0);
      h.clock.advance(LABEL_DRAFT_KEEP_MS - 1);
      await runQuarantineSweep({ store, files: h.files, clock: h.clock });
      expect(await rows()).toHaveLength(1);
      h.clock.advance(1);
      await runQuarantineSweep({ store, files: h.files, clock: h.clock });
      expect(await rows()).toEqual([]);
    });
  });
});
