// Step 42: the other units refuse late writes across processes (NFR7.8; security-design section 6;
// code-generation Q9). The app process (this Jest process) deletes a session while the worker
// process (unitChild.ts, a separate Node process) still holds work for it and calls the other units
// as a running job would: document-intake (`recordReadResults`, `recordBillModelResults`,
// `releaseOriginal`), bill-analysis (`buildBillModel`, `runChecks`) and findings-report
// (`buildFindings`, `buildReport`). Each should answer SESSION_INVALID and write nothing.
//
// Known gaps (Q9: written, marked, and reported for Build and Test; no other unit's store is built
// here). A test that shows a gap is an `it.failing` whose title starts "KNOWN GAP", so it fails the
// run the day the gap is closed and has to be turned into a plain test:
//   - document-intake shares its PostgreSQL store, and its deletion mark refuses every late write
//     while the deletion is under way. Once the deletion has ended no mark is left (the checklist row
//     goes last), so a later call finds no record and answers NOT_FOUND rather than SESSION_INVALID;
//     and a late `recordBillModelResults` is accepted and creates a new checklist row for the
//     deleted session.
//   - bill-analysis and findings-report have in-memory stores only, one per process: the worker's
//     copy never learns of the app's deletion and accepts the late write.
// A database of its own; synthetic sessions, files and pages only.
import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { createDocumentIntake, type DocumentIntakeUnit } from "@/units/document-intake";
import type { ByteStore } from "@/units/document-intake/files/byteStore";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { newFileRecord } from "@/units/document-intake/model/records";
import { createIntakePool } from "@/units/document-intake/store/pg/pool";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";
import {
  createDiTestDatabase,
  describeDb,
  type DiTestDatabase,
} from "../document-intake/diDbHarness";
import type { UnitCall } from "./unitChild";

jest.setTimeout(120_000);

const ROOT = path.resolve(__dirname, "../../..");
const CHILD = path.join(__dirname, "unitChild.ts");

/** The worker process of this file: one call at a time over IPC. */
class UnitProcess {
  private sequence = 0;
  private readonly pending = new Map<number, (result: Result<unknown>) => void>();
  readonly ready: Promise<void>;

  constructor(private readonly child: ChildProcess) {
    let isReady!: () => void;
    this.ready = new Promise((resolve) => (isReady = resolve));
    child.on("message", (message: { id: number; result: Result<unknown> }) => {
      if (message.id === 0) return isReady();
      this.pending.get(message.id)?.(message.result);
      this.pending.delete(message.id);
    });
  }

  call<T = unknown>(unit: UnitCall["unit"], method: string, input: unknown): Promise<Result<T>> {
    this.sequence += 1;
    const id = this.sequence;
    return new Promise((resolve) => {
      this.pending.set(id, (result) => resolve(result as Result<T>));
      this.child.send({ id, unit, method, input } satisfies UnitCall);
    });
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null) return;
    const exited = new Promise((resolve) => this.child.once("exit", resolve));
    this.child.kill("SIGKILL");
    await exited;
  }
}

const codeOf = (result: Result<unknown>) => (result.ok ? "OK" : result.error.code);

describeDb("other units refuse late writes from another process (NFR7.8)", () => {
  let db: DiTestDatabase;
  let worker: UnitProcess;
  let seeder: PgIntakeStore;
  let appIntake: DocumentIntakeUnit;
  let appStore: PgIntakeStore;
  /** Holds the app's deletion after its mark, before any key or record goes. */
  let holdDeletion: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    db = await createDiTestDatabase();
    const web = createIntakePool("web", {
      connectionString: await db.urlFor("di_web"),
      allowPlainConnection: true,
      max: 2,
    });
    const app = createIntakePool("worker", {
      connectionString: await db.urlFor("di_worker"),
      allowPlainConnection: true,
      max: 2,
    });
    if (!web.ok || !app.ok) throw new Error("no document-intake pools");
    seeder = new PgIntakeStore(web.value);
    appStore = new PgIntakeStore(app.value);
    const bytes = new InMemoryByteStore();
    const held: ByteStore = Object.assign(Object.create(bytes) as ByteStore, {
      listObjects: async (prefix: string) => {
        await holdDeletion?.();
        return bytes.listObjects(prefix);
      },
    });
    appIntake = createDocumentIntake({ store: appStore, bytes: held });
    worker = new UnitProcess(
      fork(CHILD, [], {
        cwd: ROOT,
        execArgv: [
          "--import",
          "tsx",
          "--conditions=react-server",
          "--import",
          "./scripts/lib/server-only-hook.mjs",
        ],
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          APP_BUILD_PROFILE: "test",
          NEXT_TELEMETRY_DISABLED: "1",
          LATE_WRITES_DI_WORKER_URL: await db.urlFor("di_worker"),
        },
        serialization: "advanced",
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }),
    );
    await worker.ready;
  });
  afterAll(async () => {
    await worker.stop();
    await seeder.close();
    await appStore.close();
    await db.drop();
  });

  /** A session with one complete two-page PDF whose pages wait for their results. */
  async function seedSession() {
    const sessionId = newId("SessionId") as SessionId;
    const documentId = newId("DocumentId") as DocumentId;
    const fileId = newId("FileId") as FileId;
    const pageIds = [newId("PageId") as PageId, newId("PageId") as PageId];
    const made = await seeder.withSessionLock(sessionId, { create: true }, async (tx) => {
      await tx.setBillStage("at-discharge", Date.now());
      await tx.insertDocument({
        documentId,
        sessionId,
        groupingKey: "g1",
        kind: "pdf",
        orderChanged: false,
      });
      const file = {
        ...newFileRecord({
          fileId,
          sessionId,
          groupingKey: "g1",
          announceSeq: await tx.takeAnnounceSeq(),
          sizeBytes: 100,
          sha256: "c".repeat(64),
          chunkSize: 4_194_304,
          now: Date.now(),
        }),
      };
      await tx.insertFile(file);
      await tx.updateFile(fileId, {
        documentId,
        format: "pdf",
        uploadState: "complete",
        receivedBytes: 100,
        splitAttempt: 1,
        pageCount: 2,
      });
      await tx.insertPages(
        pageIds.map((pageId, k) => ({
          pageId,
          fileId,
          pageNumber: k + 1,
          readState: "waiting" as const,
          reuploadRequested: false,
          reuploadSkipped: false,
        })),
      );
      return ok(undefined);
    });
    if (!made.ok) throw new Error(made.error.reason);
    return { sessionId, fileId, pageIds };
  }

  const lateIntakeWrites = (s: Awaited<ReturnType<typeof seedSession>>) =>
    Promise.all([
      worker.call("intake", "recordReadResults", {
        sessionId: s.sessionId,
        pageId: s.pageIds[0],
        readState: "read",
        legibility: 0.9,
      }),
      worker.call("intake", "recordBillModelResults", {
        sessionId: s.sessionId,
        duplicatePages: [],
        summaryBillFileIds: [s.fileId],
      }),
      worker.call("intake", "releaseOriginal", { sessionId: s.sessionId, fileId: s.fileId }),
    ]);

  const stored = async (sessionId: SessionId) => {
    const read = await appStore.read(sessionId, async (r) =>
      ok({ checklist: await r.checklist(), files: await r.files(), pages: await r.pages() }),
    );
    if (!read.ok) throw new Error(read.error.code);
    return read.value;
  };

  it("document-intake: while the app's deletion is under way the worker's three writes answer SESSION_INVALID and change nothing", async () => {
    const session = await seedSession();
    // Before the deletion the worker process's record is accepted (the set-up works).
    expect(
      codeOf(
        await worker.call("intake", "recordReadResults", {
          sessionId: session.sessionId,
          pageId: session.pageIds[1],
          readState: "read",
          legibility: 0.8,
        }),
      ),
    ).toBe("OK");
    let reach!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    holdDeletion = async () => {
      reach();
      await released;
    };
    const deleting = appIntake.service.deleteSessionData(session.sessionId);
    await reached;
    const before = await stored(session.sessionId);
    expect(before.checklist?.deletionStartedAt).toEqual(expect.any(Number));
    const answers = await lateIntakeWrites(session);
    expect(answers.map(codeOf)).toEqual(["SESSION_INVALID", "SESSION_INVALID", "SESSION_INVALID"]);
    const after = await stored(session.sessionId);
    expect(after.pages).toEqual(before.pages);
    expect(after.files).toEqual(before.files);
    expect(after.checklist).toEqual(before.checklist);
    holdDeletion = undefined;
    release();
    expect(await deleting).toEqual(ok({ deleted: true }));
  });

  it("document-intake: after the app's deletion ended the worker's record and release are refused and write nothing", async () => {
    const session = await seedSession();
    expect(await appIntake.service.deleteSessionData(session.sessionId)).toEqual(
      ok({ deleted: true }),
    );
    const [record, , release] = await lateIntakeWrites(session);
    expect([codeOf(record), codeOf(release)]).toEqual(["NOT_FOUND", "NOT_FOUND"]);
    const after = await stored(session.sessionId);
    expect(after.files).toEqual([]);
    expect(after.pages).toEqual([]);
  });

  it.failing(
    "KNOWN GAP (NFR7.8, Q9): document-intake refuses recordBillModelResults once its deletion has ended and writes nothing (today it creates a new checklist row)",
    async () => {
      const session = await seedSession();
      await appIntake.service.deleteSessionData(session.sessionId);
      const [, models] = await lateIntakeWrites(session);
      expect(codeOf(models)).not.toBe("OK");
      expect(await stored(session.sessionId)).toEqual({
        checklist: undefined,
        files: [],
        pages: [],
      });
    },
  );

  it.failing(
    "KNOWN GAP (NFR7.8, Q9): document-intake answers SESSION_INVALID, not NOT_FOUND, once its deletion has ended",
    async () => {
      const session = await seedSession();
      await appIntake.service.deleteSessionData(session.sessionId);
      const answers = await lateIntakeWrites(session);
      expect(answers.map(codeOf)).toEqual([
        "SESSION_INVALID",
        "SESSION_INVALID",
        "SESSION_INVALID",
      ]);
    },
  );

  /** The worker's bill-analysis and findings-report calls of one session, as a job makes them. */
  async function analysisAndFindings(sessionId: SessionId) {
    const snapshot = STUB_RULE_SNAPSHOT;
    const model = await worker.call("analysis", "buildBillModel", {
      sessionId,
      snapshot,
      billStage: "at-discharge",
      documents: [],
    });
    const checks = await worker.call<{
      checkRunId: string;
      purpose: "first-look" | "full";
      outcomes: unknown[];
    }>("analysis", "runChecks", { sessionId, snapshot });
    const details = await worker.call("analysis", "reportDetails", sessionId);
    const findings =
      checks.ok && details.ok
        ? await worker.call<{ revision: number }>("findings", "buildFindings", {
            sessionId,
            run: {
              checkRunId: checks.value.checkRunId,
              purpose: checks.value.purpose,
              ruleLibraryVersion: snapshot.ruleLibraryVersion,
            },
            outcomes: checks.value.outcomes,
            snapshot,
            billDetails: details.value,
          })
        : undefined;
    const report =
      checks.ok && findings?.ok
        ? await worker.call("findings", "buildReport", {
            sessionId,
            checkRunId: checks.value.checkRunId,
            revision: findings.value.revision,
            snapshot,
          })
        : undefined;
    return { model, checks, findings, report };
  }

  /** The app process's own copies of the two units: the ones its session deletion reaches. */
  async function appDeletes(sessionId: SessionId) {
    const { getContainer } = await import("@/contracts/standins/container");
    const container = getContainer();
    expect(codeOf(await container.billAnalysis.deleteSessionData(sessionId))).toBe("OK");
    expect(codeOf(await container.findingsReport.deleteSessionData(sessionId))).toBe("OK");
  }

  it("bill-analysis and findings-report: the worker process's calls work before any deletion (the set-up of the gap tests)", async () => {
    const calls = await analysisAndFindings(newId("SessionId") as SessionId);
    expect([calls.model, calls.checks, calls.findings!, calls.report!].map(codeOf)).toEqual([
      "OK",
      "OK",
      "OK",
      "OK",
    ]);
  });

  it("bill-analysis and findings-report: inside one process, a deletion does refuse the later calls", async () => {
    const sessionId = newId("SessionId") as SessionId;
    await analysisAndFindings(sessionId);
    expect(codeOf(await worker.call("analysis", "deleteSessionData", sessionId))).toBe("OK");
    expect(codeOf(await worker.call("findings", "deleteSessionData", sessionId))).toBe("OK");
    const late = await analysisAndFindings(sessionId);
    expect([late.model, late.checks].map(codeOf)).toEqual(["SESSION_INVALID", "SESSION_INVALID"]);
  });

  it.failing(
    "KNOWN GAP (NFR7.8, Q9): bill-analysis refuses buildBillModel and runChecks from the worker process after the app deleted the session",
    async () => {
      const sessionId = newId("SessionId") as SessionId;
      await analysisAndFindings(sessionId);
      await appDeletes(sessionId);
      const { model, checks } = await analysisAndFindings(sessionId);
      expect([codeOf(model), codeOf(checks)]).toEqual(["SESSION_INVALID", "SESSION_INVALID"]);
    },
  );

  it.failing(
    "KNOWN GAP (NFR7.8, Q9): findings-report refuses buildFindings and buildReport from the worker process after the app deleted the session",
    async () => {
      const sessionId = newId("SessionId") as SessionId;
      await analysisAndFindings(sessionId);
      await appDeletes(sessionId);
      const { findings, report } = await analysisAndFindings(sessionId);
      expect([findings, report].map((r) => (r ? codeOf(r) : "NOT_CALLED"))).toEqual([
        "SESSION_INVALID",
        "SESSION_INVALID",
      ]);
    },
  );
});
