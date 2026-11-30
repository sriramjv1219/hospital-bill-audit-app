/**
 * The reader program (bill-analysis security-design.md section 2; NFR7.5, NFR16.1): run as its
 * own process, in a container with network mode "none". At start-up it checks every pinned file
 * against `reader-image.lock.json` and tries one outbound connection, which must fail; it reports
 * both in its first answer (the hello) and exits if either check fails. It then reads one page at
 * a time from standard input and writes one answer to standard output. Its standard error carries
 * only an allow-listed code. Run with `node reader/src/main.ts`.
 */
import path from "node:path";
import { FrameReader, decodeRequest, encodeAnswer } from "./channel.ts";
import { createEngines } from "./engines.ts";
import { reportCode } from "./errors.ts";
import { handlePage, type ReaderVersions } from "./reader.ts";
import { readLock, socketBlocked, socketTarget, verifyLock } from "./selfCheck.ts";
import { createTempArea } from "./tempDir.ts";

const here = import.meta.dirname;
const lockFile = process.env.READER_LOCK_FILE ?? path.join(here, "..", "reader-image.lock.json");

function send(answer: unknown): void {
  process.stdout.write(encodeAnswer(answer));
}

function versionsFrom(
  readers: readonly { name: string; version: string }[],
): ReaderVersions | undefined {
  const pdf = readers.find((r) => r.name === "pdfjs-text");
  const ocr = readers.find((r) => r.name === "tesseract-js");
  return pdf && ocr ? { pdf, ocr } : undefined;
}

async function main(): Promise<void> {
  const lock = readLock(lockFile);
  const versions = lock ? versionsFrom(lock.readers) : undefined;
  const lockVerified = Boolean(lock && versions && verifyLock(lock, here));
  const blocked = await socketBlocked(socketTarget(process.env.READER_SOCKET_PROBE));
  send({ type: "hello", lockVerified, socketBlocked: blocked });
  if (!lockVerified) {
    reportCode("LOCK_MISMATCH");
    process.exit(10);
  }
  if (!blocked) {
    reportCode("SOCKET_OPEN");
    process.exit(11);
  }
  const temp = createTempArea(process.env.READER_TMP);
  process.env.TMPDIR = temp.path;
  const engines = await createEngines(here, temp.path);
  const frames = new FrameReader();
  let queue: Promise<void> = Promise.resolve();

  process.stdin.on("data", (chunk: Buffer) => {
    const payloads = frames.push(chunk);
    if (payloads === "malformed") {
      reportCode("BAD_FRAME");
      process.exit(12);
    }
    for (const payload of payloads) {
      queue = queue.then(async () => {
        const request = decodeRequest(payload);
        if (!request) {
          send({ ok: false, code: "VALIDATION_FAILED" });
          return;
        }
        send(await handlePage(request, engines, versions!, temp));
        if (!temp.isEmpty()) {
          reportCode("TEMP_NOT_EMPTY");
          process.exit(13);
        }
      });
    }
  });
  process.stdin.on("end", () => {
    void queue.then(async () => {
      await engines.close();
      temp.remove();
      process.exit(0);
    });
  });
}

main().catch(() => {
  reportCode("ENGINE_FAILED");
  process.exit(1);
});
