import "server-only";
import { createConnection } from "node:net";
import type {
  ProcessEnd,
  RendererProcess,
  RendererTransport,
} from "@/units/test-set-quality/render/pool";
import { MAX_PNG_BYTES } from "@/units/test-set-quality/render/protocol";

/*
 * The launcher-socket renderer transport (code-generation Q4 A; infrastructure-specification "How
 * the host starts it", process form). The app holds none of the renderer's rights: it only connects
 * to the launcher's socket (`hbc-renderer.socket`, `Accept=yes`), and systemd starts one renderer per
 * connection under its own user, with no network, a 1 GiB memory limit and no capabilities. One
 * connection is one file. The container form's host transport comes with hosting.
 */

/** Connects to the renderer launcher's socket. */
export class SocketTransport implements RendererTransport {
  constructor(private readonly socketPath: string) {}

  spawn(): RendererProcess {
    // In the process form start-up is fast, so nothing is started ahead: the connection is made
    // when the file is sent (infrastructure-specification "Warm pool").
    let socket: ReturnType<typeof createConnection> | undefined;
    let killed = false;
    const socketPath = this.socketPath;
    return {
      run(requestLine, file) {
        return new Promise<ProcessEnd>((resolve) => {
          if (killed) return resolve({ stdout: new Uint8Array(), exit: "killed" });
          const parts: Uint8Array[] = [];
          let size = 0;
          let failed = false;
          socket = createConnection(socketPath);
          socket.on("connect", () => {
            socket!.write(requestLine);
            socket!.end(file);
          });
          socket.on("data", (chunk: Buffer) => {
            size += chunk.byteLength;
            if (size > MAX_PNG_BYTES + 4096) {
              failed = true;
              socket!.destroy();
              return;
            }
            parts.push(new Uint8Array(chunk));
          });
          socket.on("error", () => {
            failed = true;
          });
          socket.on("close", () => {
            if (killed) return resolve({ stdout: new Uint8Array(), exit: "killed" });
            if (failed) return resolve({ stdout: new Uint8Array(), exit: "crashed" });
            const stdout = new Uint8Array(Buffer.concat(parts));
            // A renderer that ends with no answer at all was stopped by its unit's limits (memory,
            // tasks); the parent's own 20 s timer handles a slow page before that.
            resolve({ stdout, exit: stdout.byteLength === 0 ? "memory" : "normal" });
          });
        });
      },
      kill() {
        killed = true;
        socket?.destroy();
      },
    };
  }
}
