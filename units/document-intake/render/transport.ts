// The streaming renderer connection the intake client uses (LC-6; code-generation Step 13). One
// connection is one fresh renderer and one file: the request is written to it as it is read from
// the store, and its answer is read as it arrives. Each transport (child process, launcher socket,
// container) lives in `render/transports/` and is chosen by the unit's facade.
import "@/units/document-intake/boundary";

/**
 * How a renderer connection ended. `unreachable` means no renderer was started at all (the
 * program could not be spawned, or the launcher socket refused the connection): a platform
 * failure, not the file's fault.
 */
export type ConnectionEnd = "normal" | "crashed" | "memory" | "killed" | "unreachable";

/** One renderer, one file. */
export interface IntakeRendererConnection {
  /** Writes request bytes, waiting while the renderer's input is full. Fails once the renderer is gone. */
  write(chunk: Uint8Array): Promise<void>;
  /** Ends the request. */
  end(): Promise<void>;
  /** The answer, as it arrives. */
  readonly output: AsyncIterable<Uint8Array>;
  /** Resolves when the renderer is gone. */
  readonly ended: Promise<ConnectionEnd>;
  /** Stops the renderer at once. */
  kill(): void;
}

/** Starts fresh renderers. */
export interface IntakeRendererTransport {
  open(): IntakeRendererConnection;
}
