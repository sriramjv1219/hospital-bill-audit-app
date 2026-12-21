// The Group 4 database harness (code-generation Step 59): document-intake composed over the
// PostgreSQL record store (a database of its own) and the intake bucket (RustFS), with a scripted
// fake renderer and the real clock. Synthetic bytes only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { createDocumentIntake, type DocumentIntakeUnit } from "@/units/document-intake";
import type { ByteStore } from "@/units/document-intake/files/byteStore";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import { PgExpirer } from "@/units/document-intake/store/pg/expiry";
import { createIntakePool } from "@/units/document-intake/store/pg/pool";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";
import type { SessionLiveness } from "@/contracts/types/interfaces/c6";
import { FakeTransport } from "../../unit/document-intake/render/fakeRenderer";
import { okRun, sha256, syntheticFile } from "../../unit/document-intake/uploads/harness";
import type { DiTestDatabase } from "./diDbHarness";
import { intakeStoreAs } from "./s3Harness";

const unrefSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/** The unit over PostgreSQL (as `kind`) and the bucket (as `kind`). */
export async function pgUnit(
  db: DiTestDatabase,
  kind: "web" | "worker",
  options: { bytes?: ByteStore; liveness?: SessionLiveness; pages?: number } = {},
): Promise<{ unit: DocumentIntakeUnit; store: PgIntakeStore; close: () => Promise<void> }> {
  const pool = createIntakePool(kind, {
    connectionString: await db.urlFor(kind === "web" ? "di_web" : "di_worker"),
    allowPlainConnection: true,
    max: 4,
  });
  if (!pool.ok) throw new Error(pool.error.reason);
  const store = new PgIntakeStore(pool.value);
  const transport = new FakeTransport((run, request) => okRun(options.pages ?? 2)(run, request));
  const unit = createDocumentIntake({
    store,
    bytes: options.bytes ?? intakeStoreAs(kind),
    transport,
    sleep: unrefSleep,
    expirer: new PgExpirer(pool.value),
    ...(options.liveness ? { liveness: options.liveness } : {}),
  });
  return { unit, store, close: () => store.close() };
}

/**
 * The web process (uploads and cuts, with the web credential) and the worker process (release,
 * session deletion and the clean-up job, with the worker credential) over one database.
 */
export async function pgPair(
  db: DiTestDatabase,
  options: { bytes?: ByteStore; liveness?: SessionLiveness; pages?: number } = {},
) {
  const web = await pgUnit(db, "web", { ...(options.pages ? { pages: options.pages } : {}) });
  const worker = await pgUnit(db, "worker", options);
  return {
    web: web.unit,
    worker: worker.unit,
    store: worker.store,
    close: async () => {
      await web.close();
      await worker.close();
    },
  };
}

/** Announces, sends and completes one synthetic PDF. */
export async function completedFile(
  unit: DocumentIntakeUnit,
  sessionId: SessionId,
  seed: number,
  size = 3_000,
): Promise<FileId> {
  const file = syntheticFile("pdf", size, seed);
  const di = unit.service;
  const announced = await di.announceFile({
    sessionId,
    fileName: "bill.pdf",
    sizeBytes: file.byteLength,
    sha256: sha256(file),
    mediaType: "application/pdf",
    groupingKey: `g${seed}`,
  });
  if (!announced.ok) throw new Error(`announce failed: ${announced.error.code}`);
  const fileId = announced.value.fileId;
  for (let offset = 0; offset < file.byteLength; offset += INTAKE_CHUNK_SIZE) {
    const sent = await di.appendChunk({
      sessionId,
      fileId,
      offset,
      bytes: file.subarray(offset, Math.min(offset + INTAKE_CHUNK_SIZE, file.byteLength)),
    });
    if (!sent.ok) throw new Error(`chunk failed: ${sent.error.code}`);
  }
  const done = await di.completeFile({ sessionId, fileId });
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}
