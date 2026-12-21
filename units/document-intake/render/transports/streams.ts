import "server-only";
import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type {
  IntakeRendererConnection,
  ConnectionEnd,
} from "@/units/document-intake/render/transport";

/*
 * The connection over a pair of Node streams, shared by the three transports (code-generation
 * Step 13). Writes wait for `drain`, so a slow renderer holds the sender back rather than the
 * process buffering a whole file. `kill` also discards any unread answer, so a renderer whose
 * answer was refused part-way still ends.
 */

/** Builds a connection from a renderer's input and output streams. */
export function streamConnection(
  input: Writable,
  output: Readable,
  ended: Promise<ConnectionEnd>,
  kill: () => void,
): IntakeRendererConnection {
  let gone = false;
  void ended.then(() => {
    gone = true;
  });
  input.on("error", () => {
    gone = true;
  });
  return {
    write(chunk) {
      if (gone || input.destroyed) return Promise.reject(new Error("renderer input closed"));
      return new Promise<void>((resolve, reject) => {
        const onError = () => reject(new Error("renderer input closed"));
        input.once("error", onError);
        const fits = input.write(chunk, (error) => {
          input.off("error", onError);
          if (error) reject(new Error("renderer input closed"));
          else if (fits) resolve();
        });
        if (!fits) {
          input.once("drain", () => {
            input.off("error", onError);
            resolve();
          });
        }
      });
    },
    end() {
      if (gone || input.destroyed) return Promise.resolve();
      return new Promise<void>((resolve) => input.end(() => resolve()));
    },
    output: (async function* () {
      try {
        for await (const chunk of output as AsyncIterable<Buffer>) yield new Uint8Array(chunk);
      } catch {
        // A broken pipe ends the answer; the framing check makes it damaged.
      }
    })(),
    ended,
    // Stopping also drops whatever answer is still unread: a child process only reports `close`
    // once its output has ended, so an answer refused part-way must not keep it open.
    kill() {
      kill();
      input.destroy();
      output.destroy();
    },
  };
}

/** How long a renderer that has closed its output may take to exit before it is killed. */
export const EXIT_GRACE_MS = 1_000;

/**
 * Stops a renderer child process. One that has already closed its output is exiting by itself
 * (for example the heap abort that ends as `memory`), so it is given {@link EXIT_GRACE_MS} to go
 * before it is killed; `markKilled` runs only when this side really kills it.
 */
export function stopChild(child: ChildProcess, markKilled: () => void): void {
  const running = () => child.exitCode === null && child.signalCode === null;
  if (!running()) return;
  const kill = () => {
    if (!running()) return;
    markKilled();
    child.kill("SIGKILL");
  };
  if (child.stdout?.readableEnded) {
    const timer = setTimeout(kill, EXIT_GRACE_MS);
    child.once("exit", () => clearTimeout(timer));
    return;
  }
  kill();
}
