import "server-only";
import { createConnection } from "node:net";
import type {
  ConnectionEnd,
  IntakeRendererConnection,
  IntakeRendererTransport,
} from "@/units/document-intake/render/transport";
import { streamConnection } from "@/units/document-intake/render/transports/streams";

/*
 * The launcher-socket renderer transport (infrastructure-specification "How the host starts it";
 * R-02, R-03). The app holds none of the renderer's rights: it connects to the intake launcher's
 * socket (`hbc-renderer-intake.socket`, `Accept=yes`, `MaxConnections` equal to the permit count),
 * and systemd starts one renderer per connection with no network, a 1 GiB limit and a 35 s
 * run limit. Closing the connection ends the renderer (R-02).
 */

/** Connects to the intake launcher's socket. */
export class IntakeSocketTransport implements IntakeRendererTransport {
  constructor(private readonly socketPath: string) {
    if (!socketPath.startsWith("/"))
      throw new Error("the renderer socket must be an absolute path");
  }

  open(): IntakeRendererConnection {
    const socket = createConnection(this.socketPath);
    let killed = false;
    let failed = false;
    let connected = false;
    let received = false;
    socket.on("connect", () => {
      connected = true;
    });
    socket.on("error", () => {
      failed = true;
    });
    socket.on("data", () => {
      received = true;
    });
    const ended = new Promise<ConnectionEnd>((resolve) => {
      socket.on("close", () => {
        if (killed) return resolve("killed");
        // Refused or missing socket: no renderer was started.
        if (failed && !connected) return resolve("unreachable");
        if (failed) return resolve("crashed");
        // A renderer that ends with no answer at all was stopped by its unit's limits.
        resolve(received ? "normal" : "memory");
      });
    });
    return streamConnection(socket, socket, ended, () => {
      killed = true;
      socket.destroy();
    });
  }
}
