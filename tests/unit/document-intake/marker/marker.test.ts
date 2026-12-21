// The marker test (code-generation Step 63; BR8.7, NFR8.6, NFR20.2; security-design section 13;
// S27). Files made here by the repository's fixture script carry a marker in their bytes, their
// name and their page text; the protected one also has the marker in its password. They run
// through the upload, protection, refusal, type, checklist, reading, release, beta, sweep and
// session-end flows against the in-memory profile and the real child-process renderer (the bundle
// that the Jest job builds first). Afterwards the marker must be in none of:
//   - the record store, and the byte store, after release and after session end;
//   - logs, errors, alerts or metrics (all go through the captured logger);
//   - the renderer's answer headers (see the note on the page-1 text below);
//   - the temporary folder;
//   - any answer but the file's own parts.
// Only the parts (`pageImage`) and the beta sink receive the file's own bytes.
//
// The renderer's answer carries page 1's text after its header, by design (BR6.2: the type is read
// from the printed title in memory and the text is dropped). That text is the file's own content,
// like the parts, so this test checks the text never leaves the client: it is in no store, answer
// or log line.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import { newId } from "@/contracts/server/ids/newId";
import type { FileId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { encryptPdf, photo, textPdf, zipFile } from "@/scripts/document-intake/make-fixtures";
import { createDocumentIntake } from "@/units/document-intake";
import { systemClock } from "@/units/document-intake/boundary";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import type {
  IntakeRendererConnection,
  IntakeRendererTransport,
} from "@/units/document-intake/render/transport";
import {
  defaultIntakeChildOptions,
  IntakeChildProcessTransport,
} from "@/units/document-intake/render/transports/childProcess";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { betaOn, FakeSink } from "../deletion/betaFakes";
import { sha256 } from "../uploads/harness";

/** The marker: random per run, so no earlier run's leftovers can hide or fake a finding. */
const MARKER = `MKR${newId("JobId")
  .slice(4, 16)
  .replace(/[^A-Za-z0-9]/g, "X")
  .toUpperCase()}`;
const MARKER_BYTES = Buffer.from(MARKER, "latin1");
const PASSWORD = `pw-${MARKER}`;
const SESSION = `ses_${"M".repeat(22)}` as SessionId;

const BUNDLE = defaultIntakeChildOptions().bundlePath;

/** A transport that keeps each answer's header line, so the test can search it. */
class RecordingTransport implements IntakeRendererTransport {
  readonly headers: string[] = [];
  constructor(private readonly inner: IntakeRendererTransport) {}

  open(): IntakeRendererConnection {
    const connection = this.inner.open();
    const headers = this.headers;
    async function* output(): AsyncIterable<Uint8Array> {
      let head = Buffer.alloc(0);
      let done = false;
      for await (const chunk of connection.output) {
        if (!done) {
          head = Buffer.concat([head, Buffer.from(chunk)]);
          const at = head.indexOf(0x0a);
          if (at >= 0) {
            headers.push(head.subarray(0, at).toString("utf8"));
            done = true;
          }
        }
        yield chunk;
      }
    }
    return {
      write: (chunk) => connection.write(chunk),
      end: () => connection.end(),
      output: output(),
      ended: connection.ended,
      kill: () => connection.kill(),
    };
  }
}

/** Every file under a folder, to a bounded depth, with its modification time. */
function filesUnder(root: string, depth = 3): string[] {
  if (depth < 0 || !existsSync(root)) return [];
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const full = path.join(root, name);
    try {
      const stat = statSync(full);
      if (stat.isDirectory()) return filesUnder(full, depth - 1);
      return stat.isFile() ? [full] : [];
    } catch {
      return [];
    }
  });
}

const holdsMarker = (bytes: Uint8Array | string) =>
  typeof bytes === "string" ? bytes.includes(MARKER) : Buffer.from(bytes).includes(MARKER_BYTES);

/** The record store's contents as text (its private maps, as JSON). */
function storeText(store: InMemoryIntakeStore): string {
  return JSON.stringify(store, (_key, value: unknown) =>
    value instanceof Map ? [...value.entries()] : value,
  );
}

// Skipped only on a local machine whose renderer bundle is not built (run `npm run renderer:build`
// first). In CI it never skips: the Jest job builds the bundle before this test, and a missing
// bundle there fails the test instead.
const describeWithBundle = existsSync(BUNDLE) || process.env.CI ? describe : describe.skip;

describeWithBundle("the marker test (S27)", () => {
  let logs: CapturedLogs;
  const answers: unknown[] = [];
  const keep = <T>(r: Result<T>): Result<T> => {
    answers.push(r);
    return r;
  };

  beforeAll(() => {
    logs = captureLogs();
  });
  afterAll(() => logs.stop());

  it("finds the marker nowhere but in the file's own parts", async () => {
    const tmpBefore = new Set(filesUnder(tmpdir()));
    const startedAt = Date.now();
    const transport = new RecordingTransport(
      new IntakeChildProcessTransport(defaultIntakeChildOptions()),
    );
    const store = new InMemoryIntakeStore({
      sleep: (ms) => new Promise((r) => setTimeout(r, ms).unref()),
    });
    const bytes = new InMemoryByteStore();
    const sink = new FakeSink();
    const unit = createDocumentIntake({
      store,
      bytes,
      transport,
      clock: systemClock,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms).unref()),
      beta: betaOn(sink, [SESSION]),
    });
    const di = unit.service;

    // The files, made by the fixture script with the marker in them.
    const plain = textPdf(2, { title: `FINAL BILL ${MARKER}` });
    const locked = await encryptPdf(
      textPdf(1, { title: `PHARMACY BILL ${MARKER}` }),
      PASSWORD,
      `o-${MARKER}`,
    );
    const picture = Uint8Array.from(Buffer.concat([Buffer.from(photo("png")), MARKER_BYTES]));
    const zip = zipFile(`${MARKER}.xml`, MARKER);
    const damaged = Uint8Array.from(Buffer.from(`%PDF-1.7\n${MARKER}\n`, "latin1"));
    expect(holdsMarker(plain)).toBe(true);
    expect(holdsMarker(picture)).toBe(true);

    keep(await di.setBillStage({ sessionId: SESSION, billStage: "at-discharge" }));
    const upload = async (file: Uint8Array, name: string, mediaType: string, key: string) => {
      const announced = keep(
        await di.announceFile({
          sessionId: SESSION,
          fileName: `${name} ${MARKER}`,
          sizeBytes: file.byteLength,
          sha256: sha256(file),
          mediaType,
          groupingKey: key,
        }),
      );
      if (!announced.ok) throw new Error(`announce failed: ${announced.error.code}`);
      const fileId = announced.value.fileId;
      for (let offset = 0; offset < file.byteLength; offset += INTAKE_CHUNK_SIZE) {
        const sent = keep(
          await di.appendChunk({
            sessionId: SESSION,
            fileId,
            offset,
            bytes: file.subarray(offset, Math.min(offset + INTAKE_CHUNK_SIZE, file.byteLength)),
          }),
        );
        if (!sent.ok) break;
      }
      keep(await di.receivedOffset({ sessionId: SESSION, fileId }));
      keep(await di.completeFile({ sessionId: SESSION, fileId }));
      return fileId;
    };

    const plainId = await upload(plain, "final bill.pdf", "application/pdf", "g1");
    const lockedId = await upload(locked, "pharmacy.pdf", "application/pdf", "g2");
    const pictureId = await upload(picture, "IMG_0001.png", "image/png", "g3");
    const zipId = await upload(zip, "letter.docx", "application/pdf", "g4");
    const damagedId = await upload(damaged, "scan.pdf", "application/pdf", "g5");

    // The protected PDF: a wrong password carrying the marker, then the right one.
    const wrong = keep(
      await di.unlockPdf({ sessionId: SESSION, fileId: lockedId, password: `${PASSWORD}-x` }),
    );
    expect(!wrong.ok && wrong.error.code).toBe("PASSWORD_WRONG");
    keep(await di.unlockPdf({ sessionId: SESSION, fileId: lockedId, password: PASSWORD }));

    const listed = keep(await di.listFiles(SESSION));
    expect(listed.ok).toBe(true);
    const states = listed.ok ? listed.value.files.map((f) => f.uploadState) : [];
    expect(states.filter((s) => s === "complete").length).toBeGreaterThanOrEqual(3);
    keep(
      await di.setDocumentType({
        sessionId: SESSION,
        fileId: pictureId,
        documentType: "pharmacy-bill",
      }),
    );
    keep(await di.checklist(SESSION));
    keep(await di.billModelInputs(SESSION));
    keep(
      await di.recordBillModelResults({
        sessionId: SESSION,
        duplicatePages: [],
        summaryBillFileIds: [plainId],
      }),
    );
    keep(await di.checklist(SESSION));

    // Reading: every page's own image, then a read, an unreadable and a failed result.
    const pages = keep(await di.pagesToProcess(SESSION));
    if (!pages.ok) throw new Error("pagesToProcess failed");
    expect(pages.value.length).toBeGreaterThanOrEqual(3);
    for (const [i, page] of pages.value.entries()) {
      // The page's own part: the one answer that may carry the file's content.
      const image = await di.pageImage({ sessionId: SESSION, pageId: page.pageId });
      expect(image.ok).toBe(true);
      const readState = i === 0 ? "failed" : i === 1 ? "unreadable" : "read";
      keep(
        await di.recordReadResults({
          sessionId: SESSION,
          pageId: page.pageId,
          readState,
          ...(readState === "unreadable" ? { legibility: 0.2 } : {}),
          ...(readState === "read" ? { contentFound: true } : {}),
        }),
      );
    }
    keep(await di.checklist(SESSION));

    // Release every read file (the beta hands the unprotected originals over first).
    for (const fileId of [plainId, lockedId, pictureId, zipId, damagedId] as FileId[]) {
      keep(await di.releaseOriginal({ sessionId: SESSION, fileId }));
    }
    keep(await di.betaReferenceCodes(SESSION));
    keep(await unit.sweep.run());

    // After release: no store holds the marker, and no released file holds a byte.
    expect(holdsMarker(storeText(store))).toBe(false);
    for (const [key, value] of bytes.objects) {
      expect([key, holdsMarker(value)]).toEqual([key, false]);
    }

    // Session end.
    expect(keep(await di.deleteSessionData(SESSION))).toEqual(ok({ deleted: true }));
    expect(bytes.objects.size).toBe(0);
    expect(holdsMarker(storeText(store))).toBe(false);
    expect(await store.sweepSessions(10)).toEqual(ok([]));

    // Logs, errors, alerts and metrics: every line went through the captured logger.
    expect(logs.lines().length).toBeGreaterThan(10);
    expect(holdsMarker(logs.raw())).toBe(false);
    expect(holdsMarker(PASSWORD)).toBe(true);
    expect(logs.raw()).not.toContain(PASSWORD);

    // Every answer but the parts.
    expect(holdsMarker(JSON.stringify(answers))).toBe(false);

    // The renderer's answer headers.
    expect(transport.headers.length).toBeGreaterThanOrEqual(3);
    for (const header of transport.headers) expect(holdsMarker(header)).toBe(false);

    // The beta sink received originals (its own destination); its codes carry no marker.
    expect(sink.calls).toBeGreaterThanOrEqual(1);

    // The temporary folder: no file written during the run holds the marker.
    const written = filesUnder(tmpdir()).filter((f) => {
      if (tmpBefore.has(f)) return false;
      try {
        return statSync(f).mtimeMs >= startedAt - 1_000 && statSync(f).size < 50_000_000;
      } catch {
        return false;
      }
    });
    for (const file of written) {
      let content: Buffer;
      try {
        content = readFileSync(file);
      } catch {
        continue;
      }
      expect([file, content.includes(MARKER_BYTES)]).toEqual([file, false]);
    }
  }, 120_000);
});
