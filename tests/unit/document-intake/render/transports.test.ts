// The three streaming renderer transports (code-generation Step 14), each driven against a tiny
// stand-in renderer program written for the test: it reads its whole input and answers it back
// reversed, or crashes, hangs, or exits as the memory limit does. Synthetic bytes only.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IntakeRendererConnection } from "@/units/document-intake/render/transport";
import {
  defaultIntakeChildOptions,
  intakeChildArguments,
  IntakeChildProcessTransport,
} from "@/units/document-intake/render/transports/childProcess";
import { IntakeContainerTransport } from "@/units/document-intake/render/transports/container";
import { IntakeSocketTransport } from "@/units/document-intake/render/transports/socket";

jest.setTimeout(60_000);

const ECHO = `
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  const all = Buffer.concat(chunks);
  const mode = all.subarray(0, 1).toString();
  if (mode === "C") process.exit(3);
  if (mode === "M") process.exit(134);
  if (mode === "K") process.exit(137);
  if (mode === "H") { setInterval(() => {}, 1000); return; }
  process.stdout.write(Buffer.from(all).reverse());
});
`;

let dir: string;
let script: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "di-transport-")));
  script = path.join(dir, "echo.cjs");
  writeFileSync(script, ECHO);
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function exchange(
  connection: IntakeRendererConnection,
  input: Uint8Array,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const reading = (async () => {
    for await (const c of connection.output) parts.push(c);
  })();
  for (let at = 0; at < input.byteLength; at += 65_536)
    await connection.write(input.subarray(at, at + 65_536));
  await connection.end();
  await reading;
  return Uint8Array.from(Buffer.concat(parts));
}

const payload = (mode: string, size = 300_000) => {
  const out = new Uint8Array(size).map((_, i) => i % 199);
  out[0] = mode.charCodeAt(0);
  return out;
};

describe("child-process transport", () => {
  const transport = () => new IntakeChildProcessTransport({ bundlePath: script, readPaths: [dir] });

  it("starts the renderer with the permission flags and an empty environment", () => {
    const defaults = defaultIntakeChildOptions("/repo");
    expect(intakeChildArguments(defaults)).toEqual([
      "--permission",
      "--allow-fs-read=/repo/renderer",
      "--allow-fs-read=/repo/node_modules/pdfjs-dist",
      "--allow-fs-read=/repo/node_modules/@napi-rs",
      "--allow-fs-read=/repo/node_modules/@neslinesli93/qpdf-wasm",
      "--allow-fs-read=/repo/node_modules/libheif-js",
      "--allow-addons",
      "--max-old-space-size=512",
      "/repo/renderer/dist/renderer.mjs",
    ]);
  });

  it("streams a large input in and the answer out, ending normally", async () => {
    const connection = transport().open();
    const input = payload("E");
    const answer = await exchange(connection, input);
    expect(answer).toEqual(Uint8Array.from(Buffer.from(input).reverse()));
    expect(await connection.ended).toBe("normal");
  });

  it("ends after a kill even when its answer was never read", async () => {
    const connection = transport().open();
    const input = payload("E", 400_000);
    for (let at = 0; at < input.byteLength; at += 65_536)
      await connection.write(input.subarray(at, at + 65_536));
    await connection.end();
    await new Promise((r) => setTimeout(r, 300));
    connection.kill();
    await expect(connection.ended).resolves.toMatch(/^(normal|killed)$/);
  });

  it("reports a crash, a heap abort as memory, and a kill", async () => {
    const crash = transport().open();
    await exchange(crash, payload("C", 10));
    expect(await crash.ended).toBe("crashed");
    const heavy = transport().open();
    await exchange(heavy, payload("M", 10));
    expect(await heavy.ended).toBe("memory");
    const hang = transport().open();
    await hang.write(payload("H", 10));
    await hang.end();
    hang.kill();
    expect(await hang.ended).toBe("killed");
    await expect(hang.write(new Uint8Array(1))).rejects.toThrow();
    await hang.end();
  });
});

describe("container transport", () => {
  const transport = () =>
    new IntakeContainerTransport({ command: process.execPath, args: [script] });

  it("needs an absolute command", () => {
    expect(() => new IntakeContainerTransport({ command: "docker", args: [] })).toThrow();
  });

  it("streams through the host's command and maps exit 137 to memory", async () => {
    const ok = transport().open();
    const input = payload("E", 100_000);
    expect(await exchange(ok, input)).toEqual(Uint8Array.from(Buffer.from(input).reverse()));
    expect(await ok.ended).toBe("normal");
    const oom = transport().open();
    await exchange(oom, payload("K", 10));
    expect(await oom.ended).toBe("memory");
    const crash = transport().open();
    await exchange(crash, payload("C", 10));
    expect(await crash.ended).toBe("crashed");
    const heap = transport().open();
    await exchange(heap, payload("M", 10));
    expect(await heap.ended).toBe("memory");
    const hang = transport().open();
    await hang.write(payload("H", 10));
    hang.kill();
    expect(await hang.ended).toBe("killed");
  });
});

describe("launcher-socket transport", () => {
  let server: Server;
  let socketPath: string;

  beforeAll(async () => {
    socketPath = path.join(dir, "intake.sock");
    server = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (c: Buffer) => chunks.push(c));
      socket.on("end", () => {
        const all = Buffer.concat(chunks);
        if (all[0] === "N".charCodeAt(0)) socket.end();
        else socket.end(Buffer.from(all).reverse());
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((r) => server.listen(socketPath, r));
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("needs an absolute socket path", () => {
    expect(() => new IntakeSocketTransport("relative.sock")).toThrow();
  });

  it("streams over one connection per file", async () => {
    const connection = new IntakeSocketTransport(socketPath).open();
    const input = payload("E", 200_000);
    expect(await exchange(connection, input)).toEqual(
      Uint8Array.from(Buffer.from(input).reverse()),
    );
    expect(await connection.ended).toBe("normal");
  });

  it("treats a connection closed with no answer as the unit's limit, and a kill as killed", async () => {
    const silent = new IntakeSocketTransport(socketPath).open();
    await exchange(silent, payload("N", 10));
    expect(await silent.ended).toBe("memory");
    const killed = new IntakeSocketTransport(socketPath).open();
    killed.kill();
    expect(await killed.ended).toBe("killed");
  });

  it("reports a missing launcher as unreachable", async () => {
    const missing = new IntakeSocketTransport(path.join(dir, "absent.sock")).open();
    for await (const chunk of missing.output) void chunk;
    expect(await missing.ended).toBe("unreachable");
    await expect(missing.write(new Uint8Array(1))).rejects.toThrow();
  });
});
