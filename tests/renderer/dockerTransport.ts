// A renderer transport over `docker run` with the container form's settings, for the isolation
// tests only. The host's own container-form transport is a hosting follow-up (code-generation
// Step 15); this one proves the image and its settings.
import { spawn } from "node:child_process";
import type {
  ProcessEnd,
  RendererProcess,
  RendererTransport,
} from "@/units/test-set-quality/render/pool";
import { CONTAINER_FLAGS, IMAGE } from "./rendererHarness";

let seq = 0;

export class DockerTransport implements RendererTransport {
  spawn(): RendererProcess {
    const name = `hbc-renderer-test-${process.pid}-${(seq += 1)}`;
    const child = spawn("docker", ["run", "--name", name, ...CONTAINER_FLAGS, IMAGE], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const parts: Buffer[] = [];
    let killed = false;
    child.stdout.on("data", (c: Buffer) => parts.push(c));
    child.stdin.on("error", () => undefined);
    const ended = new Promise<ProcessEnd>((resolve) => {
      child.on("close", (code) => {
        const stdout = new Uint8Array(Buffer.concat(parts));
        if (killed) return resolve({ stdout, exit: "killed" });
        // 137: the container's 1 GiB memory limit ended it (SIGKILL by the kernel's OOM killer).
        if (code === 137) return resolve({ stdout, exit: "memory" });
        resolve({ stdout, exit: code === 0 ? "normal" : "crashed" });
      });
    });
    return {
      run(line, file) {
        child.stdin.write(line);
        child.stdin.end(file);
        return ended;
      },
      kill() {
        if (child.exitCode !== null) return;
        killed = true;
        spawn("docker", ["rm", "-f", name], { stdio: "ignore" });
        child.kill("SIGKILL");
      },
    };
  }
}
