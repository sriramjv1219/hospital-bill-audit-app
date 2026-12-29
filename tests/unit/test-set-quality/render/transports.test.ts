// Step 16: the two transports: the child-process arguments and empty environment, a real child on a
// stand-in program, and the socket transport against a local socket server.
import { createServer, type Server } from "node:net";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ChildProcessTransport,
  childArguments,
  defaultChildTransportOptions,
} from "@/units/test-set-quality/render/transports/childProcessTransport";
import { SocketTransport } from "@/units/test-set-quality/render/transports/socketTransport";

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "ts-render-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the child-process transport (Q14 A)", () => {
  it("starts the bundle with the permission model, read access to the bundle and its two packages, add-ons and a 512 MiB heap", () => {
    const options = defaultChildTransportOptions("/repo");
    expect(childArguments(options)).toEqual([
      "--permission",
      "--allow-fs-read=/repo/renderer",
      "--allow-fs-read=/repo/node_modules/pdfjs-dist",
      "--allow-fs-read=/repo/node_modules/@napi-rs",
      "--allow-addons",
      "--max-old-space-size=512",
      "/repo/renderer/dist/renderer.mjs",
    ]);
  });

  function program(name: string, source: string) {
    const file = path.join(dir, name);
    writeFileSync(file, source);
    return new ChildProcessTransport({ bundlePath: file, readPaths: [dir] });
  }

  it("gives the child an empty environment and passes its answer back", async () => {
    const transport = program(
      "env.cjs",
      "let n=0;process.stdin.on('data',d=>n+=d.length);process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({keys:Object.keys(process.env),n}));})",
    );
    const end = await transport.spawn().run(new TextEncoder().encode("line\n"), new Uint8Array(5));
    expect(end.exit).toBe("normal");
    const seen = JSON.parse(new TextDecoder().decode(end.stdout)) as { keys: string[]; n: number };
    // macOS adds __CF_USER_TEXT_ENCODING to every process; nothing else may be there.
    expect(seen.keys.filter((k) => !k.startsWith("__CF_"))).toEqual([]);
    expect(seen.n).toBe(10);
  });

  it("reports a crash, an abort as memory and a kill by the parent", async () => {
    const crash = await program("crash.cjs", "process.exit(3)")
      .spawn()
      .run(new Uint8Array(), new Uint8Array());
    expect(crash.exit).toBe("crashed");
    const abort = await program("abort.cjs", "process.abort()")
      .spawn()
      .run(new Uint8Array(), new Uint8Array());
    expect(abort.exit).toBe("memory");
    const slow = program("slow.cjs", "setTimeout(()=>{},60000)").spawn();
    const ended = slow.run(new Uint8Array(), new Uint8Array());
    slow.kill();
    expect((await ended).exit).toBe("killed");
    // Three real child processes, one writing a core on abort: on a loaded CI runner this takes
    // longer than Jest's 5 s default, so the test gets its own budget (the assertions are unchanged).
  }, 30_000);
});

describe("the socket transport (Q4 A)", () => {
  let server: Server;
  const socket = path.join(dir, "r.sock");
  let reply: (input: Buffer) => Buffer | undefined = (input) => input;

  beforeAll(async () => {
    server = createServer((conn) => {
      const parts: Buffer[] = [];
      conn.on("data", (c) => parts.push(c));
      conn.on("end", () => {
        const out = reply(Buffer.concat(parts));
        if (out) conn.end(out);
        else conn.end();
      });
    });
    await new Promise<void>((r) => server.listen(socket, r));
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("sends the request line and the file on one connection and reads the answer", async () => {
    reply = (input) => Buffer.from(`echo:${input.toString()}`);
    const end = await new SocketTransport(socket)
      .spawn()
      .run(new TextEncoder().encode("L\n"), new TextEncoder().encode("F"));
    expect(end.exit).toBe("normal");
    expect(new TextDecoder().decode(end.stdout)).toBe("echo:L\nF");
  });

  it("treats a connection closed with no answer as a renderer stopped by its limits", async () => {
    reply = () => undefined;
    const end = await new SocketTransport(socket)
      .spawn()
      .run(new Uint8Array(), new Uint8Array([1]));
    expect(end.exit).toBe("memory");
  });

  it("reports a missing socket as a crash and a kill as killed", async () => {
    const missing = await new SocketTransport(path.join(dir, "none.sock"))
      .spawn()
      .run(new Uint8Array(), new Uint8Array());
    expect(missing.exit).toBe("crashed");
    const killed = new SocketTransport(socket).spawn();
    killed.kill();
    expect((await killed.run(new Uint8Array(), new Uint8Array())).exit).toBe("killed");
  });
});
