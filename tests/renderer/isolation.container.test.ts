// Step 16: the container form's isolation (security-design section 5; infra "renderer becomes its
// own image"): `docker run --network none --memory 1g --memory-swap 1g --read-only --cap-drop ALL
// --pids-limit 64` on the built image. Synthetic PDFs only.
import {
  embeddedFilePdf,
  embeddedFontPdf,
  javascriptPdf,
  launchActionPdf,
  memoryBombPdf,
  onePagePdf,
  slowPagePdf,
  xfaPdf,
} from "@/scripts/test-set-quality/fixtures";
import { RendererPool } from "@/units/test-set-quality/render/pool";
import { isPng } from "@/units/test-set-quality/render/protocol";
import { DockerTransport } from "./dockerTransport";
import { describeIf, dockerMissing, ensureImage, probe, requestId } from "./rendererHarness";

let n = 1000;
const next = () => requestId((n += 1));

describeIf("renderer isolation, container form", dockerMissing(), () => {
  beforeAll(() => ensureImage(), 600_000);

  const pool = (pageLimitMs?: number) =>
    new RendererPool({
      transport: new DockerTransport(),
      warm: 0,
      ...(pageLimitMs ? { pageLimitMs } : {}),
    });

  it("renders a one-page PDF in the container", async () => {
    const out = await pool().check(onePagePdf(), next());
    expect(out.ok && out.value.outcome === "ok" && out.value.png && isPng(out.value.png)).toBe(
      true,
    );
  });

  it("has no DNS", () => {
    const r = probe(
      "require('node:dns').lookup('example.com',(e)=>{console.log(e?'blocked':'resolved');process.exit(0)})",
    );
    expect(r.stdout.trim()).toBe("blocked");
  });

  it("has no TCP", () => {
    const r = probe(
      "const s=require('node:net').connect(53,'1.1.1.1');s.on('connect',()=>{console.log('connected');process.exit(0)});s.on('error',()=>{console.log('blocked');process.exit(0)});setTimeout(()=>{console.log('blocked');process.exit(0)},3000)",
    );
    expect(r.stdout.trim()).toBe("blocked");
  });

  it("has no UDP", () => {
    const r = probe(
      "const s=require('node:dgram').createSocket('udp4');s.send(Buffer.from('x'),53,'1.1.1.1',(e)=>{console.log(e?'blocked':'sent');process.exit(0)})",
    );
    expect(r.stdout.trim()).toBe("blocked");
  });

  it("has an environment with no credential, secret or address", () => {
    const r = probe("console.log(JSON.stringify(Object.keys(process.env).sort()))");
    const keys = JSON.parse(r.stdout) as string[];
    for (const k of keys) expect(k).not.toMatch(/KEY|SECRET|TOKEN|PASSWORD|DATABASE|S3|AWS|URL/i);
  });

  it("cannot write a file anywhere", () => {
    const r = probe(
      "const fs=require('node:fs');const out=[];for(const p of ['/app/x','/tmp/x','/x']){try{fs.writeFileSync(p,'x');out.push('wrote')}catch{out.push('refused')}}console.log(out.join(','))",
    );
    expect(r.stdout.trim()).toBe("refused,refused,refused");
  });

  it("cannot start a child process", () => {
    const r = probe(
      "try{require('node:child_process').spawnSync('/nodejs/bin/node',['-v']);console.log('spawned')}catch{console.log('refused')}",
    );
    expect(r.stdout.trim()).toBe("refused");
  });

  it.each([
    ["JavaScript", javascriptPdf, "javascript"],
    ["launch action", launchActionPdf, "launchAction"],
    ["embedded file", embeddedFilePdf, "embeddedFiles"],
    ["XFA", xfaPdf, "xfa"],
  ] as const)("refuses a %s PDF in check mode without running anything", async (_n, make, flag) => {
    const out = await pool().check(make(), next());
    expect(out.ok).toBe(true);
    if (out.ok && out.value.outcome === "ok") {
      expect(out.value.flags?.[flag]).toBe(true);
      expect(out.value.png).toBeUndefined();
    }
  });

  it("renders an embedded-font PDF without running anything", async () => {
    const out = await pool().check(embeddedFontPdf(), next());
    expect(out.ok && ["ok", "refused"].includes(out.value.outcome)).toBe(true);
  });

  it("ends a memory bomb at the 1 GiB limit as memory", async () => {
    const out = await pool().page(await memoryBombPdf(), 1, next());
    expect(out.ok && out.value.outcome).toBe("memory");
  });

  it("ends a slow page at the page limit as timeout", async () => {
    const out = await pool(1_000).page(slowPagePdf(1_000_000), 1, next());
    expect(out.ok && out.value.outcome).toBe("timeout");
  });
});
