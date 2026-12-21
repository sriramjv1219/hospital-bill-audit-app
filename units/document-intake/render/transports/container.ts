import "server-only";
import { spawn } from "node:child_process";
import type {
  ConnectionEnd,
  IntakeRendererConnection,
  IntakeRendererTransport,
} from "@/units/document-intake/render/transport";
import { stopChild, streamConnection } from "@/units/document-intake/render/transports/streams";

/*
 * The container renderer transport (security-design section 6, the container form). The app never
 * holds a general container-runtime socket: the host provides one narrow command that starts the
 * renderer image with no network, 1 GiB with swap off, a read-only file system and no
 * capabilities, and pipes its standard input and output. That command is chosen with hosting; the
 * renderer tests use `docker run` with the same settings. Exit 137 is the memory limit and 134 the
 * renderer's own heap abort; both end as `memory`.
 */

/** The host's command that starts one renderer container. */
export interface IntakeContainerOptions {
  readonly command: string;
  readonly args: readonly string[];
}

/** Starts each renderer through the host's container command. */
export class IntakeContainerTransport implements IntakeRendererTransport {
  constructor(private readonly options: IntakeContainerOptions) {
    if (!options.command.startsWith("/")) {
      throw new Error("the container command must be an absolute path");
    }
  }

  open(): IntakeRendererConnection {
    const child = spawn(this.options.command, [...this.options.args], {
      env: {} as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let killed = false;
    const ended = new Promise<ConnectionEnd>((resolve) => {
      // The host's command could not be started: no renderer ran.
      child.on("error", () => resolve("unreachable"));
      child.on("close", (code) => {
        if (killed) return resolve("killed");
        // 137: the container's memory limit; 134: the renderer's own heap abort.
        if (code === 137 || code === 134) return resolve("memory");
        resolve(code === 0 ? "normal" : "crashed");
      });
    });
    return streamConnection(child.stdin, child.stdout, ended, () =>
      stopChild(child, () => {
        killed = true;
      }),
    );
  }
}
