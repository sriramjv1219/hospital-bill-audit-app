// Memory and time limits in both forms (document-intake code-generation Step 16; BR3.7; security-
// design section 6): a file that needs more memory than the renderer has ends `memory` (after the
// one retry), a hanging file ends `timeout` at the working limit, the renderer process is gone
// afterwards, and a request whose header is over 4 KiB is refused. In the container form, the
// renderer has no network and no inherited environment. Synthetic files only.
import { execFileSync, spawnSync } from "node:child_process";
import { createDeflate } from "node:zlib";
import { pdfFromObjects } from "@/scripts/document-intake/make-fixtures";
import {
  defaultIntakeChildOptions,
  intakeChildArguments,
} from "@/units/document-intake/render/transports/childProcess";
import { bundleMissing, describeIf, probe } from "../rendererHarness";
import { cut, describeForms, keysBesidesOriginal } from "./intakeHarness";

jest.setTimeout(600_000);

/** A flate stream object of `pieces` copies of `piece`, compressed as it is made. */
async function deflatedStream(
  piece: string,
  pieces: number,
  around: { readonly before: string; readonly after: string },
): Promise<string> {
  const deflate = createDeflate({ level: 9 });
  const out: Buffer[] = [];
  deflate.on("data", (c: Buffer) => out.push(c));
  const done = new Promise((r) => deflate.on("end", r));
  deflate.write(Buffer.from(around.before, "latin1"));
  const block = Buffer.from(
    piece.repeat(Math.max(1, Math.floor(4_000_000 / piece.length))),
    "latin1",
  );
  const perBlock = Math.max(1, Math.floor(4_000_000 / piece.length));
  for (let made = 0; made < pieces; made += perBlock) {
    const take = Math.min(perBlock, pieces - made);
    const chunk = take === perBlock ? block : block.subarray(0, take * piece.length);
    if (!deflate.write(chunk)) await new Promise((r) => deflate.once("drain", r));
  }
  deflate.end(Buffer.from(around.after, "latin1"));
  await done;
  const data = Buffer.concat(out);
  return Buffer.concat([
    Buffer.from(`<< /Filter /FlateDecode /Length ${data.byteLength} >>\nstream\n`, "latin1"),
    data,
    Buffer.from("\nendstream", "latin1"),
  ]).toString("latin1");
}

/**
 * A one-page PDF (about 300 KB) whose page holds one text array of `count` numbers: reading its
 * text needs over 1 GB, past the renderer's 512 MB heap and the container's 1 GiB limit.
 */
async function memoryHungryPdf(count = 150_000_000): Promise<Uint8Array> {
  const content = await deflatedStream("0 ", count, {
    before: "BT /F1 1 Tf [",
    after: "] TJ ET\n",
  });
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    content,
  ]);
}

/**
 * A small one-page PDF that hangs a reader: forms nested `depth` deep, each drawing the next one
 * `fanout` times, so reading the page's text visits fanout^depth forms.
 */
function hangingPdf(depth = 8, fanout = 12): Uint8Array {
  const forms: string[] = [];
  for (let level = 1; level <= depth; level += 1) {
    const object = 5 + level;
    const body =
      level === depth
        ? "BT /F1 1 Tf (A) Tj ET"
        : Array.from({ length: fanout }, () => `/X${level + 1} Do`).join(" ");
    const resources =
      level === depth ? "/Font << /F1 3 0 R >>" : `/XObject << /X${level + 1} ${object + 1} 0 R >>`;
    forms.push(
      `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << ${resources} >> /Length ${body.length} >>\nstream\n${body}\nendstream`,
    );
  }
  const page = Array.from({ length: fanout }, () => "/X1 Do").join(" ");
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /X1 6 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
    ...forms,
  ]);
}

/** Renderer processes running now (the child form's bundle path in their command line). */
function rendererProcesses(): number {
  const out = execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8" });
  return out
    .split("\n")
    .filter((l) => l.includes("renderer/dist/renderer.mjs") && l.includes("--permission")).length;
}

describeForms("limits", (form) => {
  it("ends `memory` when a file needs more memory than the renderer has, and keeps no part", async () => {
    const { answer, store } = await cut(form.transport(), await memoryHungryPdf());
    expect(answer.outcome).toEqual({ kind: "memory" });
    expect(answer.runs).toBe(2);
    expect(keysBesidesOriginal(store)).toEqual([]);
  });

  it("ends `timeout` for a hanging file at the working limit, and the renderer is gone", async () => {
    const before = form.name === "child process" ? rendererProcesses() : 0;
    const { answer, store } = await cut(form.transport(), hangingPdf(), {
      workingLimitMs: 1_500,
    });
    expect(answer.outcome).toEqual({ kind: "timeout" });
    expect(answer.runs).toBe(2);
    expect(keysBesidesOriginal(store)).toEqual([]);
    if (form.name === "child process") {
      await new Promise((r) => setTimeout(r, 500));
      expect(rendererProcesses()).toBe(before);
    }
  });

  it("stops at the cut's own stop time, whatever the retries", async () => {
    const { answer } = await cut(form.transport(), hangingPdf(), {
      workingLimitMs: 1_500,
      cutStopMs: 2_000,
    });
    expect(answer.outcome).toEqual({ kind: "timeout" });
    expect(answer.stopped).toBe(true);
  });

  if (form.name === "container") {
    it("has no network and no inherited environment inside the container", () => {
      const run = probe(
        "const net=require('net');const s=net.connect(53,'1.1.1.1');s.on('error',e=>{console.log(JSON.stringify({net:e.code,env:Object.keys(process.env).filter(k=>!['PATH','HOSTNAME','HOME','NODE_ENV','NEXT_TELEMETRY_DISABLED','SSL_CERT_FILE','NODE_VERSION','YARN_VERSION'].includes(k))}));process.exit(0)});s.on('connect',()=>{console.log('connected');process.exit(1)});",
      );
      expect(run.status).toBe(0);
      const out = JSON.parse(run.stdout.trim()) as { net: string; env: string[] };
      expect([
        "ENETUNREACH",
        "EHOSTUNREACH",
        "EAI_AGAIN",
        "ECONNREFUSED",
        "ERR_ACCESS_DENIED",
      ]).toContain(out.net);
      expect(out.env).toEqual([]);
    });
  }
});

describeIf("request bounds (child process)", bundleMissing(), () => {
  const runWith = (input: Buffer) =>
    spawnSync(process.execPath, intakeChildArguments(defaultIntakeChildOptions()), {
      env: {} as NodeJS.ProcessEnv,
      input,
      timeout: 60_000,
    });

  it("refuses a request header over 4 KiB with no answer", () => {
    const header = JSON.stringify({
      requestId: `req_${"a".repeat(22)}`,
      mode: "intake-cut",
      maxPages: 60,
      pad: "x".repeat(4200),
    });
    const run = runWith(
      Buffer.concat([Buffer.from(`${header}\n`), Buffer.alloc(4), Buffer.from("%PDF-1.7")]),
    );
    expect(run.status).toBe(2);
    expect(run.stdout.byteLength).toBe(0);
  });

  it("refuses a password length over 1,024 bytes with no answer", () => {
    const header = JSON.stringify({
      requestId: `req_${"a".repeat(22)}`,
      mode: "intake-cut",
      maxPages: 60,
    });
    const length = Buffer.alloc(4);
    length.writeUInt32BE(1_025);
    const run = runWith(Buffer.concat([Buffer.from(`${header}\n`), length, Buffer.alloc(1_025)]));
    expect(run.status).toBe(2);
    expect(run.stdout.byteLength).toBe(0);
  });

  it("refuses an unknown field in the request header", () => {
    const header = JSON.stringify({
      requestId: `req_${"a".repeat(22)}`,
      mode: "intake-cut",
      maxPages: 60,
      extra: 1,
    });
    const run = runWith(
      Buffer.concat([Buffer.from(`${header}\n`), Buffer.alloc(4), Buffer.from("%PDF-1.7")]),
    );
    expect(run.status).toBe(2);
  });
});
