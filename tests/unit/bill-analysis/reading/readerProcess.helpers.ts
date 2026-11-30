// Runs the real reader program as a child process on synthetic pages (no Docker, no isolation:
// the isolation itself is tested in tests/reader). The start-up socket probe is pointed at a
// closed local port so the check passes outside a no-network container.
import { spawn } from "node:child_process";
import path from "node:path";
import { REPO_ROOT } from "../helpers";

export const READER_MAIN = path.join(REPO_ROOT, "reader/src/main.ts");

export interface ReaderRun {
  readonly hello: Record<string, unknown>;
  readonly answers: Record<string, unknown>[];
  readonly exitCode: number | null;
  readonly stderr: string;
}

function frame(pageImage: Uint8Array, pageNumber = 1, documentType = "final-bill"): Buffer {
  const header = Buffer.from(JSON.stringify({ pageNumber, documentType }));
  const out = Buffer.alloc(8 + header.length + pageImage.byteLength);
  out.writeUInt32BE(4 + header.length + pageImage.byteLength, 0);
  out.writeUInt32BE(header.length, 4);
  header.copy(out, 8);
  Buffer.from(pageImage).copy(out, 8 + header.length);
  return out;
}

/** Starts the reader, sends the pages one by one, closes its input and collects every answer. */
export function runReader(
  pages: readonly Uint8Array[],
  env: Record<string, string> = {},
): Promise<ReaderRun> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [READER_MAIN], {
      env: {
        PATH: process.env.PATH ?? "",
        READER_SOCKET_PROBE: "127.0.0.1:9",
        ...env,
      } as unknown as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffered = Buffer.alloc(0);
    let stderr = "";
    const answers: Record<string, unknown>[] = [];
    let hello: Record<string, unknown> = {};
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.stdout.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 4) {
        const length = buffered.readUInt32BE(0);
        if (buffered.length < 4 + length) break;
        const value = JSON.parse(buffered.subarray(4, 4 + length).toString("utf8"));
        buffered = buffered.subarray(4 + length);
        if (value.type === "hello") {
          hello = value;
          if (value.lockVerified && value.socketBlocked) {
            if (pages.length === 0) child.stdin.end();
            for (const page of pages) child.stdin.write(frame(page));
          }
          continue;
        }
        answers.push(value);
        if (answers.length === pages.length) child.stdin.end();
      }
    });
    child.on("exit", (exitCode) => resolve({ hello, answers, exitCode, stderr }));
  });
}
