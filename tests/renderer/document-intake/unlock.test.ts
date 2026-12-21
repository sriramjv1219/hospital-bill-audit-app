// S10 with the real renderer (code-generation Step 47; W5; BR5.1 to BR5.4; NFR7.11, NFR8.7): a
// synthetic protected PDF, four wrong passwords answering 4, 3, 2, 1 attempts left, then the right
// one cutting the file. While every attempt runs, the process list (arguments and environment) is
// read again and again: no password may ever appear there, nor in a log line or an answer.
// Synthetic passwords and PDFs only.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { SessionId } from "@/contracts/types/ids";
import { createDocumentIntake } from "@/units/document-intake";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import {
  encryptPdf,
  ROUTE_OWNER_PASSWORD,
  ROUTE_USER_PASSWORD,
  textPdf,
} from "@/scripts/document-intake/make-fixtures";
import { captureLogs } from "../../unit/contracts/harness/logCapture";
import { describeForms } from "./intakeHarness";

jest.setTimeout(300_000);

const run = promisify(execFile);
const SESSION = `ses_${"P".repeat(22)}` as SessionId;
const WRONG = [
  "synthetic-wrong-a1",
  "synthetic-wrong-b2",
  "synthetic-wrong-c3",
  "synthetic-wrong-d4",
];

/** Reads the process list, with each process's arguments and environment, until `done` settles. */
async function watchProcesses(done: Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  let finished = false;
  void done.finally(() => {
    finished = true;
  });
  do {
    const { stdout } = await run("ps", ["axeww", "-o", "command="], {
      maxBuffer: 64 * 1024 * 1024,
    });
    seen.push(stdout);
  } while (!finished);
  return seen;
}

describeForms("S10: unlocking a protected PDF", (form) => {
  it("answers 4, 3, 2, 1 attempts left, then cuts, with no password in the process list, a log or an answer", async () => {
    const logs = captureLogs();
    try {
      const file = await encryptPdf(textPdf(2), ROUTE_USER_PASSWORD, ROUTE_OWNER_PASSWORD);
      const bytes = new InMemoryByteStore();
      const { service } = createDocumentIntake({ bytes, transport: form.transport() });
      await service.setBillStage({ sessionId: SESSION, billStage: "at-discharge" });
      const announced = await service.announceFile({
        sessionId: SESSION,
        fileName: "statement.pdf",
        sizeBytes: file.byteLength,
        sha256: createHash("sha256").update(file).digest("hex"),
        mediaType: "application/pdf",
        groupingKey: "g1",
      });
      if (!announced.ok) throw new Error(announced.error.code);
      const fileId = announced.value.fileId;
      for (let offset = 0; offset < file.byteLength; offset += INTAKE_CHUNK_SIZE) {
        const sent = await service.appendChunk({
          sessionId: SESSION,
          fileId,
          offset,
          bytes: file.subarray(offset, offset + INTAKE_CHUNK_SIZE),
        });
        if (!sent.ok) throw new Error(sent.error.code);
      }
      const first = await service.completeFile({ sessionId: SESSION, fileId });
      expect(!first.ok && first.error.code).toBe("PASSWORD_REQUIRED");

      const answers: unknown[] = [];
      const listings: string[] = [];
      const left: unknown[] = [];
      for (const password of [...WRONG, ROUTE_USER_PASSWORD]) {
        const call = service.unlockPdf({ sessionId: SESSION, fileId, password });
        listings.push(...(await watchProcesses(call)));
        const answer = await call;
        answers.push(answer);
        if (!answer.ok)
          left.push(answer.error.code === "PASSWORD_WRONG" && answer.error.attemptsLeft);
      }
      expect(left).toEqual([4, 3, 2, 1]);
      expect((answers.at(-1) as { ok: boolean }).ok).toBe(true);
      const listing = await service.listFiles(SESSION);
      expect(listing.ok && listing.value.files[0]).toMatchObject({
        uploadState: "complete",
        pageCount: 2,
      });

      expect(listings.length).toBeGreaterThanOrEqual(5);
      const everything = JSON.stringify({ answers, logs: logs.raw(), listing });
      for (const password of [...WRONG, ROUTE_USER_PASSWORD]) {
        for (const ps of listings) expect(ps.includes(password)).toBe(false);
        expect(everything.includes(password)).toBe(false);
      }
    } finally {
      logs.stop();
    }
  });
});
