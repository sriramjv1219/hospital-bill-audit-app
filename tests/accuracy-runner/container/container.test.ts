// The accuracy-runner container test (plan Steps 17 and 20; cicd-pipeline.md section 5;
// security-design.md sections 1 and 12; NFR6.1, NFR7.1, NFR7.6, NFR16.1). It takes the isolation
// arguments from the launcher's own module, so the test and a real run cannot drift apart. Each
// probe starts the image with `--entrypoint /nodejs/bin/node`, since the distroless image has no
// shell. Run with `npx jest -c jest.reader.config.ts tests/accuracy-runner/container`. Without
// Docker it skips locally and fails in CI. Every bill is synthetic.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { writeTestSet } from "@/scripts/synthetic-bills/testset/writer";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { RunLog } from "@/units/accuracy-runner/runner/model/runLog";
import { BuildInfo } from "@/units/accuracy-runner/runner/model/buildInfo";
import { imageTag } from "@/units/accuracy-runner/launcher/isolation";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";
import { describeWithDocker } from "../../reader/docker";
import {
  REPO_ROOT,
  accuracyImage,
  clearContainerFiles,
  codeCommit,
  filesHolding,
  labelled,
  probe,
  runFolder,
  runRunner,
  tempParent,
  type Mounts,
} from "./container";

jest.setTimeout(30 * 60_000);

/** Bills 0 to 8 of the set: seven digital PDFs and two photos, so both readers run. */
const SET_SIZE = 9;
const SEED = 1207;

describeWithDocker("accuracy-runner container", () => {
  let image: string;
  let commit: string;
  let parent: string;
  let testSet: string;
  let snapshot: string;
  let n = 0;

  const mounts = (label: string): Mounts => {
    n += 1;
    const runId = `ctest-${process.pid}-${label}-${n}`;
    return { testSet, snapshot, runDir: runFolder(parent, runId), runId };
  };

  beforeAll(async () => {
    commit = codeCommit();
    image = accuracyImage();
    parent = tempParent("accuracy-container-");
    testSet = path.join(parent, "test-set");
    await writeTestSet(testSet, SET_SIZE, SEED);
    snapshot = path.join(parent, "snapshot.json");
    writeFileSync(snapshot, encodeSnapshotFile(FIXTURE_SNAPSHOT));
  });
  afterAll(() => {
    if (!parent) return;
    // The job keeps the run logs only, never pages or detailed reports (cicd-pipeline section 5).
    const keep = process.env.ACCURACY_RESULTS_DIR;
    const runs = path.join(parent, "runs");
    if (keep) {
      mkdirSync(keep, { recursive: true });
      for (const runId of existsSync(runs) ? readdirSync(runs) : []) {
        const log = path.join(runs, runId, "run-log.json");
        if (existsSync(log)) copyFileSync(log, path.join(keep, `${runId}.run-log.json`));
      }
    }
    // On a Linux runner the container's files belong to its nonroot user; remove them as that user.
    if (image) clearContainerFiles(image, runs);
    rmSync(parent, { recursive: true, force: true });
  });

  it("cannot open an outbound connection", () => {
    const run = probe(
      image,
      mounts("net"),
      "require('net').connect(443,'1.1.1.1').on('connect',()=>process.exit(1)).on('error',()=>process.exit(0))",
    );
    expect(run.status).toBe(0);
  });

  it("can write only to /out, /reader-tmp and /dev/shm; the test set and snapshot cannot change", () => {
    // Review R-04: every other place fails, the read-only mounts included (security-design
    // sections 1 and 12): a new file in /test-set, deleting or overwriting its manifest, and
    // overwriting or deleting /snapshot.json.
    const script =
      "const fs=require('fs'),p=require('path');const r={};" +
      "const t=(k,f)=>{try{f();r[k]=true}catch{r[k]=false}};" +
      "for(const d of ['/','/app','/reader','/etc','/home','/tmp','/var/tmp','/run','/test-set'," +
      "'/out','/reader-tmp','/dev/shm']){t(d,()=>fs.writeFileSync(p.join(d,'probe-write'),'x'))}" +
      "t('/test-set/manifest.json (overwrite)',()=>fs.writeFileSync('/test-set/manifest.json','x'));" +
      "t('/test-set/manifest.json (delete)',()=>fs.unlinkSync('/test-set/manifest.json'));" +
      "t('/snapshot.json (overwrite)',()=>fs.writeFileSync('/snapshot.json','x'));" +
      "t('/snapshot.json (delete)',()=>fs.unlinkSync('/snapshot.json'));" +
      "console.log(JSON.stringify(r))";
    const before = {
      manifest: readFileSync(path.join(testSet, "manifest.json")),
      snapshot: readFileSync(snapshot),
    };
    const run = probe(image, mounts("write"), script);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({
      "/": false,
      "/app": false,
      "/reader": false,
      "/etc": false,
      "/home": false,
      "/tmp": false,
      "/var/tmp": false,
      "/run": false,
      "/test-set": false,
      "/test-set/manifest.json (overwrite)": false,
      "/test-set/manifest.json (delete)": false,
      "/snapshot.json (overwrite)": false,
      "/snapshot.json (delete)": false,
      "/out": true,
      "/reader-tmp": true,
      "/dev/shm": true,
    });
    expect(readFileSync(path.join(testSet, "manifest.json")).equals(before.manifest)).toBe(true);
    expect(readFileSync(snapshot).equals(before.snapshot)).toBe(true);
    expect(existsSync(path.join(testSet, "probe-write"))).toBe(false);
  });

  it("leaves nothing of /reader-tmp and /dev/shm after --rm, and a second container starts empty", async () => {
    const m = mounts("marker");
    const marker = `MARKER-SYNTHETIC-${process.pid}-${Date.now()}`;
    const run = probe(
      image,
      m,
      `const fs=require('fs');fs.writeFileSync('/reader-tmp/marker','${marker}');` +
        `fs.writeFileSync('/dev/shm/marker','${marker}');console.log('written')`,
    );
    expect(run.stdout.trim()).toBe("written");
    let left = labelled(m.runId);
    for (let waited = 0; left.length > 0 && waited < 30; waited += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      left = labelled(m.runId);
    }
    expect(left).toEqual([]);
    expect(filesHolding(m.runDir, marker)).toEqual([]);
    expect(filesHolding(parent, marker)).toEqual([]);
    const second = probe(
      image,
      mounts("empty"),
      "const fs=require('fs');console.log(JSON.stringify([fs.readdirSync('/reader-tmp'),fs.readdirSync('/dev/shm')]))",
    );
    expect(JSON.parse(second.stdout.trim())).toEqual([[], []]);
  });

  it("runs the real reader under the settings and reads the synthetic pages", () => {
    const m = mounts("read");
    const run = runRunner(image, m, commit);
    expect(run.status).toBe(0);
    const log = RunLog.parse(JSON.parse(readFileSync(path.join(m.runDir, "run-log.json"), "utf8")));
    expect(log.complete).toBe(true);
    expect(log.counts).toMatchObject({ listed: SET_SIZE, scored: SET_SIZE, failed: 0 });
    expect(log.timing.pagesRead).toBeGreaterThan(0);
    expect(log.readerReplacements).toBe(0);
    expect(log.reader.readerName).toBe("pdfjs-text_tesseract-js");
    const result = AccuracyRunResult.parse(
      JSON.parse(readFileSync(path.join(m.runDir, "accuracy-result.json"), "utf8")),
    );
    expect(result.perBill.map((b) => b.format).sort()).toEqual([
      ...Array(SET_SIZE - 2).fill("pdf"),
      "photo",
      "photo",
    ]);
  });

  it("stops at start-up, before reading, when one model file differs", () => {
    const context = mkdtempSync(path.join(parent, "bad-model-"));
    const badImage = `accuracy-runner-bad-model:${process.pid}`;
    try {
      writeFileSync(path.join(context, "changed"), "synthetic changed model file\n");
      writeFileSync(
        path.join(context, "Dockerfile"),
        `FROM ${image}\nCOPY changed /reader/node_modules/@tesseract.js-data/eng/package.json\n`,
      );
      const build = spawnSync("docker", ["build", "-q", "-t", badImage, context], {
        encoding: "utf8",
        timeout: 10 * 60_000,
      });
      expect(build.status).toBe(0);
      const m = mounts("badmodel");
      const run = runRunner(badImage, m, commit);
      expect(run.status).toBe(1);
      const log = RunLog.parse(
        JSON.parse(readFileSync(path.join(m.runDir, "run-log.json"), "utf8")),
      );
      expect(log).toMatchObject({ complete: false, failure: "model-checksum-mismatch" });
      expect(log.timing.pagesRead).toBe(0);
      expect(existsSync(path.join(m.runDir, "accuracy-result.json"))).toBe(false);
    } finally {
      spawnSync("docker", ["rmi", "-f", badImage]);
    }
  });

  it("gives the same result file on two real-reader runs, apart from runId and ranAt (NFR6.1)", () => {
    const a = mounts("repeat-a");
    const b = mounts("repeat-b");
    expect(runRunner(image, a, commit).status).toBe(0);
    expect(runRunner(image, b, commit).status).toBe(0);
    const read = (m: Mounts) =>
      JSON.parse(readFileSync(path.join(m.runDir, "accuracy-result.json"), "utf8")) as Record<
        string,
        unknown
      >;
    const strip = (r: Record<string, unknown>) => ({ ...r, runId: "", ranAt: "" });
    expect(strip(read(a))).toEqual(strip(read(b)));
  });

  it("agrees on the commit: the run log, build-info.json and the image tag", () => {
    const m = mounts("commit");
    const info = probe(
      image,
      m,
      "process.stdout.write(require('fs').readFileSync('/app/build-info.json','utf8'))",
    );
    expect(BuildInfo.parse(JSON.parse(info.stdout)).commit).toBe(commit);
    expect(runRunner(image, m, commit).status).toBe(0);
    const log = RunLog.parse(JSON.parse(readFileSync(path.join(m.runDir, "run-log.json"), "utf8")));
    expect(log.commit).toBe(commit);
    expect(log.imageId).toBe(`accuracy-runner:${commit}`);
    const tags = spawnSync(
      "docker",
      ["image", "inspect", "--format", "{{json .RepoTags}}", image],
      {
        encoding: "utf8",
      },
    );
    expect(JSON.parse(tags.stdout.trim())).toContain(imageTag(commit));
    expect(REPO_ROOT).toBeTruthy();
  });
});
