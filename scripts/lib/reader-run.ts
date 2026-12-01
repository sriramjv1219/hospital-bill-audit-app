// Runs a reader program (the image under Docker, or `node reader/src/main.ts` locally) over a
// list of pages through the reader channel, timing each page. Used by the reader trial and the
// reader test environment. Synthetic pages only.
import { spawn } from "node:child_process";

export interface PageRun {
  readonly answer: Record<string, unknown>;
  readonly ms: number;
}

export interface ReaderRun {
  readonly hello: Record<string, unknown>;
  readonly pages: PageRun[];
  readonly exitCode: number | null;
  readonly stderr: string;
}

export function requestFrame(
  pageImage: Uint8Array,
  pageNumber = 1,
  documentType = "final-bill",
): Buffer {
  const header = Buffer.from(JSON.stringify({ pageNumber, documentType }));
  const out = Buffer.alloc(8 + header.length + pageImage.byteLength);
  out.writeUInt32BE(4 + header.length + pageImage.byteLength, 0);
  out.writeUInt32BE(header.length, 4);
  header.copy(out, 8);
  Buffer.from(pageImage).copy(out, 8 + header.length);
  return out;
}

/** The Docker command that runs the reader image as the pool does: no network, read-only, memory /tmp. */
export function dockerReaderCommand(image: string, extra: readonly string[] = []): string[] {
  return [
    "docker",
    "run",
    "--rm",
    "-i",
    "--network",
    "none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=256m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    ...extra,
    image,
  ];
}

/** Sends the pages one at a time (each after the previous answer) and collects the answers. */
export function runReaderProgram(
  command: readonly string[],
  pages: readonly Uint8Array[],
  env: Record<string, string> = {},
  timeoutMs = 30 * 60_000,
): Promise<ReaderRun> {
  return new Promise((resolve) => {
    const [cmd, ...args] = command;
    const child = spawn(cmd, args, {
      env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const runs: PageRun[] = [];
    let hello: Record<string, unknown> = {};
    let buffered = Buffer.alloc(0);
    let stderr = "";
    let sentAt = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const sendNext = () => {
      if (runs.length >= pages.length) return child.stdin.end();
      sentAt = Date.now();
      child.stdin.write(requestFrame(pages[runs.length]));
    };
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
          if (value.lockVerified && value.socketBlocked) sendNext();
          continue;
        }
        runs.push({ answer: value, ms: Date.now() - sentAt });
        sendNext();
      }
    });
    child.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve({ hello, pages: runs, exitCode, stderr });
    });
  });
}
