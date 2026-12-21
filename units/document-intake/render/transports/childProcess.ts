import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import type {
  ConnectionEnd,
  IntakeRendererConnection,
  IntakeRendererTransport,
} from "@/units/document-intake/render/transport";
import { stopChild, streamConnection } from "@/units/document-intake/render/transports/streams";

/*
 * The child-process renderer transport (dev, the automatic checks' unit and end-to-end tests;
 * security-design section 6). As test-set-quality's: an empty environment, Node's permission model
 * reading only the renderer program and its dependencies, no writes, no child processes, and a
 * 512 MiB heap. Standard error is ignored: the renderer writes nothing there, and whatever a
 * library prints is never read (R-02). This is a guard rail; the launcher and container forms add
 * the network block and the 1 GiB limit.
 */

/** Where the built renderer is and what it may read. */
export interface IntakeChildOptions {
  readonly bundlePath: string;
  readonly readPaths: readonly string[];
  readonly nodePath?: string;
}

/** The default renderer bundle and read paths, from the repository root. */
export function defaultIntakeChildOptions(root: string = process.cwd()): IntakeChildOptions {
  return {
    bundlePath: path.join(root, "renderer", "dist", "renderer.mjs"),
    readPaths: [
      path.join(root, "renderer"),
      path.join(root, "node_modules", "pdfjs-dist"),
      path.join(root, "node_modules", "@napi-rs"),
      path.join(root, "node_modules", "@neslinesli93", "qpdf-wasm"),
      path.join(root, "node_modules", "libheif-js"),
    ],
  };
}

/** The child's arguments (tests check them). */
export function intakeChildArguments(options: IntakeChildOptions): string[] {
  return [
    "--permission",
    ...options.readPaths.map((p) => `--allow-fs-read=${p}`),
    "--allow-addons",
    "--max-old-space-size=512",
    options.bundlePath,
  ];
}

/** Starts each renderer as a child process of this one. */
export class IntakeChildProcessTransport implements IntakeRendererTransport {
  constructor(private readonly options: IntakeChildOptions) {}

  open(): IntakeRendererConnection {
    const child = spawn(
      this.options.nodePath ?? process.execPath,
      intakeChildArguments(this.options),
      {
        env: {} as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    let killedByParent = false;
    const ended = new Promise<ConnectionEnd>((resolve) => {
      // A spawn failure: no renderer ran (the error comes before any exit).
      child.on("error", () => resolve("unreachable"));
      child.on("close", (code, signal) => {
        if (killedByParent) return resolve("killed");
        if (code === 134 || signal === "SIGABRT" || signal === "SIGKILL") return resolve("memory");
        resolve(code === 0 ? "normal" : "crashed");
      });
    });
    return streamConnection(child.stdin, child.stdout, ended, () =>
      stopChild(child, () => {
        killedByParent = true;
      }),
    );
  }
}
