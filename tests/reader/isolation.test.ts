// Stage 5 isolation tests on the reader image (bill-analysis Infrastructure Design section 3;
// NFR7.4, NFR7.5, NFR16.1): no outbound socket, temporary folder empty after each page, a changed
// model file refused at start, a multi-page PDF refused. Run in reader-checks with Docker.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dockerReaderCommand, requestFrame, runReaderProgram } from "@/scripts/lib/reader-run";
import { describeWithDocker } from "./docker";
import { readerImage, REPO_ROOT } from "./image";

const FIXTURES = path.join(REPO_ROOT, "tests/fixtures/synthetic/bill-analysis/pages");
const page = (file: string) => new Uint8Array(readFileSync(path.join(FIXTURES, file)));

describeWithDocker("reader image isolation", () => {
  let image: string;
  beforeAll(() => {
    image = readerImage();
  });

  it("starts with its self-check passed: pinned files verified, no socket can open", async () => {
    const run = await runReaderProgram(dockerReaderCommand(image), [page("final-bill-p1.pdf")]);
    expect(run.hello).toEqual({ type: "hello", lockVerified: true, socketBlocked: true });
    expect(run.pages[0].answer).toMatchObject({ ok: true, reading: { readerName: "pdfjs-text" } });
  });

  it("cannot open any outbound socket from inside the container", () => {
    const probe = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--entrypoint",
        "node",
        image,
        "-e",
        "require('net').connect(443,'1.1.1.1').on('connect',()=>process.exit(1)).on('error',()=>process.exit(0))",
      ],
      { timeout: 60_000 },
    );
    expect(probe.status).toBe(0);
  });

  it("leaves its private temporary folder empty after each page", async () => {
    const name = `hbc-reader-tmp-${process.pid}`;
    const child = spawn("docker", [...dockerReaderCommand(image, ["--name", name]).slice(1)], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const answers: unknown[] = [];
    let buffered = Buffer.alloc(0);
    const done = new Promise<void>((resolve) => {
      child.stdout.on("data", (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32BE(0)) {
          const length = buffered.readUInt32BE(0);
          const value = JSON.parse(buffered.subarray(4, 4 + length).toString("utf8"));
          buffered = buffered.subarray(4 + length);
          if (value.type === "hello")
            child.stdin.write(requestFrame(page("photo-pharmacy-bill.png")));
          else {
            answers.push(value);
            resolve();
          }
        }
      });
    });
    await done;
    const listing = spawnSync(
      "docker",
      ["exec", name, "sh", "-c", "find /tmp -mindepth 2 | wc -l"],
      { encoding: "utf8" },
    );
    child.stdin.end();
    await new Promise((resolve) => child.on("exit", resolve));
    expect(answers).toHaveLength(1);
    expect(listing.stdout.trim()).toBe("0");
  });

  it("refuses to start when a pinned model file's checksum differs", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-lock-"));
    try {
      const lock = JSON.parse(
        readFileSync(path.join(REPO_ROOT, "reader/reader-image.lock.json"), "utf8"),
      );
      const model = lock.files.find((f: { path: string }) => f.path.endsWith("eng.traineddata.gz"));
      model.sha256 = "0".repeat(64);
      writeFileSync(path.join(dir, "lock.json"), JSON.stringify(lock));
      const run = await runReaderProgram(
        dockerReaderCommand(image, [
          "-v",
          `${dir}/lock.json:/lock.json:ro`,
          "-e",
          "READER_LOCK_FILE=/lock.json",
        ]),
        [],
      );
      expect(run.hello).toMatchObject({ lockVerified: false });
      expect(run.exitCode).toBe(10);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a multi-page PDF with VALIDATION_FAILED", async () => {
    const run = await runReaderProgram(dockerReaderCommand(image), [
      page("final-bill-two-pages.pdf"),
    ]);
    expect(run.pages[0].answer).toEqual({ ok: false, code: "VALIDATION_FAILED" });
  });
});
