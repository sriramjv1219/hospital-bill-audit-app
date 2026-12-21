// Step 59: deletion against PostgreSQL and the intake bucket (W10, W15; BR8.1, BR8.4; NFR1.5,
// NFR8.3): the release of a read file, session deletion with keys first and records last, a write
// after the deletion mark refused, and a full synthetic session deleted within 10 s. A database of
// its own; synthetic bytes only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { ByteStore } from "@/units/document-intake/files/byteStore";
import { filePrefix, sessionPrefix } from "@/units/document-intake/files/keys";
import { createDiTestDatabase, describeDb, type DiTestDatabase } from "./diDbHarness";
import { completedFile, pgPair, pgUnit } from "./group4Harness";
import { describeIntakeS3, intakeStoreAs } from "./s3Harness";

jest.setTimeout(120_000);

describeDb("document-intake deletion against PostgreSQL", () => {
  describeIntakeS3("and the intake bucket", () => {
    let db: DiTestDatabase;

    beforeAll(async () => {
      db = await createDiTestDatabase();
    });
    afterAll(async () => {
      await db.drop();
    });

    const stage = async (
      unit: Awaited<ReturnType<typeof pgUnit>>["unit"],
      sessionId: SessionId,
    ) => {
      const staged = await unit.service.setBillStage({ sessionId, billStage: "at-discharge" });
      if (!staged.ok) throw new Error("stage failed");
    };

    it("releases a read file: no key under it remains, and its row says released", async () => {
      const { web, worker: unit, store, close } = await pgPair(db);
      try {
        const sessionId = newId("SessionId") as SessionId;
        await stage(web, sessionId);
        const fileId = await completedFile(web, sessionId, 1);
        const before = await intakeStoreAs("worker").list(filePrefix(sessionId, fileId));
        expect(before.ok && before.value.length).toBeGreaterThan(0);
        expect(await unit.service.releaseOriginal({ sessionId, fileId })).toEqual(
          ok({ deleted: true }),
        );
        expect(await intakeStoreAs("worker").list(filePrefix(sessionId, fileId))).toEqual(ok([]));
        const row = await store.read(sessionId, async (r) => ok(await r.file(fileId)));
        expect(row.ok && row.value?.uploadState).toBe("released");
        expect(row.ok && row.value?.originalDeletedAt).toBeGreaterThan(0);
        await unit.service.deleteSessionData(sessionId);
      } finally {
        await close();
      }
    });

    it("deletes every key before any record, then every row of the session", async () => {
      const seen: boolean[] = [];
      const worker = intakeStoreAs("worker");
      let check: () => Promise<boolean> = async () => true;
      const watching: ByteStore = Object.assign(Object.create(worker) as ByteStore, {
        deleteKeys: async (keys: readonly string[]) => {
          seen.push(await check());
          return worker.deleteKeys(keys);
        },
      });
      const { web, worker: unit, store, close } = await pgPair(db, { bytes: watching });
      try {
        const sessionId = newId("SessionId") as SessionId;
        await stage(web, sessionId);
        const fileId = await completedFile(web, sessionId, 2);
        await completedFile(web, sessionId, 3);
        check = async () => {
          const r = await store.read(sessionId, async (x) => ok(await x.file(fileId)));
          return r.ok && r.value !== undefined;
        };
        seen.length = 0;
        expect(await unit.service.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every(Boolean)).toBe(true);
        expect(await worker.list(sessionPrefix(sessionId))).toEqual(ok([]));
        const rows = await db.admin().query(
          `SELECT (SELECT count(*) FROM document_intake.uploaded_file WHERE session_id = $1)
                  + (SELECT count(*) FROM document_intake.page WHERE session_id = $1)
                  + (SELECT count(*) FROM document_intake.uploaded_document WHERE session_id = $1)
                  + (SELECT count(*) FROM document_intake.document_checklist WHERE session_id = $1)
                  + (SELECT count(*) FROM document_intake.intake_rate_count WHERE session_id = $1)
                  AS n`,
          [sessionId],
        );
        expect(Number(rows.rows[0].n)).toBe(0);
      } finally {
        await close();
      }
    });

    it("refuses a chunk and a completion after the deletion mark", async () => {
      const { unit, close } = await pgUnit(db, "web");
      try {
        const sessionId = newId("SessionId") as SessionId;
        await stage(unit, sessionId);
        const done = await completedFile(unit, sessionId, 4);
        await db
          .admin()
          .query(
            "UPDATE document_intake.document_checklist SET deletion_started_at = now() WHERE session_id = $1",
            [sessionId],
          );
        const release = await unit.service.releaseOriginal({ sessionId, fileId: done });
        expect(!release.ok && release.error.code).toBe("SESSION_INVALID");
        const announce = await unit.service.announceFile({
          sessionId,
          fileName: "x.pdf",
          sizeBytes: 10,
          sha256: "a".repeat(64),
          mediaType: "application/pdf",
          groupingKey: "g9",
        });
        expect(!announce.ok && announce.error.code).toBe("SESSION_INVALID");
        const worker = await pgUnit(db, "worker");
        try {
          expect(await worker.unit.service.deleteSessionData(sessionId)).toEqual(
            ok({ deleted: true }),
          );
        } finally {
          await worker.close();
        }
      } finally {
        await close();
      }
    });

    it("deletes a full synthetic session (20 files, 60 pages) within 10 s", async () => {
      const { web, worker: unit, close } = await pgPair(db, { pages: 3 });
      try {
        const sessionId = newId("SessionId") as SessionId;
        await stage(web, sessionId);
        const files: FileId[] = [];
        for (let i = 0; i < 20; i += 1) files.push(await completedFile(web, sessionId, 100 + i));
        const listed = await intakeStoreAs("worker").list(sessionPrefix(sessionId));
        expect(listed.ok && listed.value.length).toBeGreaterThanOrEqual(60);
        const started = Date.now();
        expect(await unit.service.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(await intakeStoreAs("worker").list(sessionPrefix(sessionId))).toEqual(ok([]));
      } finally {
        await close();
      }
    });
  });
});
