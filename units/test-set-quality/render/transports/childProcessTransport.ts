import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import type {
  ProcessEnd,
  RendererProcess,
  RendererTransport,
} from "@/units/test-set-quality/render/pool";
import { MAX_PNG_BYTES } from "@/units/test-set-quality/render/protocol";

/*
 * The child-process renderer transport (code-generation Q14 A; security-design section 5): the
 * form used on a developer machine, in the automatic checks' unit and end-to-end tests. The child
 * gets an empty environment, Node's permission model with read access to the renderer bundle and
 * its two dependencies only, no file writes and no child processes, native add-ons allowed (the
 * canvas), and a 512 MiB JavaScript heap. It is a guard rail, not the isolation: the container and
 * launcher forms add the network block and the 1 GiB memory limit, tested in renderer-checks.
 */

/** Where the built renderer is and what it may read. */
export interface ChildTransportOptions {
  /** The built renderer program (`renderer/dist/renderer.mjs`). */
  readonly bundlePath: string;
  /** Folders the child may read: the bundle's folder and its dependencies. */
  readonly readPaths: readonly string[];
  /** The Node program; this process's own by default. */
  readonly nodePath?: string;
}

/** The default bundle location and read paths, from the repository root. */
export function defaultChildTransportOptions(root: string = process.cwd()): ChildTransportOptions {
  return {
    bundlePath: path.join(root, "renderer", "dist", "renderer.mjs"),
    readPaths: [
      path.join(root, "renderer"),
      path.join(root, "node_modules", "pdfjs-dist"),
      path.join(root, "node_modules", "@napi-rs"),
    ],
  };
}

/** The arguments the child is started with (tests check them). */
export function childArguments(options: ChildTransportOptions): string[] {
  return [
    "--permission",
    ...options.readPaths.map((p) => `--allow-fs-read=${p}`),
    "--allow-addons",
    "--max-old-space-size=512",
    options.bundlePath,
  ];
}

/** Starts renderers as child processes of this one. */
export class ChildProcessTransport implements RendererTransport {
  constructor(private readonly options: ChildTransportOptions) {}

  spawn(): RendererProcess {
    const child = spawn(this.options.nodePath ?? process.execPath, childArguments(this.options), {
      // An empty environment: no credentials, secrets or addresses reach the renderer.
      env: {} as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let killedByParent = false;
    const parts: Uint8Array[] = [];
    let size = 0;
    let overflow = false;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_PNG_BYTES + 4096) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      parts.push(new Uint8Array(chunk));
    });
    child.stdin.on("error", () => undefined);
    const ended = new Promise<ProcessEnd>((resolve) => {
      child.on("error", () => resolve({ stdout: new Uint8Array(), exit: "crashed" }));
      child.on("close", (code, signal) => {
        const stdout = Buffer.concat(parts);
        if (overflow) return resolve({ stdout: new Uint8Array(), exit: "crashed" });
        if (killedByParent) return resolve({ stdout, exit: "killed" });
        // A heap exhausted aborts (134 / SIGABRT); an outside memory limit kills (SIGKILL).
        if (code === 134 || signal === "SIGABRT" || signal === "SIGKILL") {
          return resolve({ stdout, exit: "memory" });
        }
        resolve({ stdout: new Uint8Array(stdout), exit: code === 0 ? "normal" : "crashed" });
      });
    });
    return {
      run(requestLine, file) {
        child.stdin.write(requestLine);
        child.stdin.end(file);
        return ended;
      },
      kill() {
        if (child.exitCode === null && child.signalCode === null) {
          killedByParent = true;
          child.kill("SIGKILL");
        }
      },
    };
  }
}
