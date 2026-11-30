// Step 2: the synthetic-bill generator is deterministic and its committed output is current
// (unit-test-instructions.md "Test data management"). Synthetic values only.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";
import { FIXTURE_DIR, generateAll, PROBE_DIR } from "@/scripts/synthetic-bills/generate";
import { crc32, adler32, storedZlib } from "@/scripts/synthetic-bills/png";
import { BitImage, rotate, seededRandom } from "@/scripts/synthetic-bills/raster";
import { sha256Hex } from "@/scripts/synthetic-bills/render";
import { REPO_ROOT, loadManifest, loadRecordings } from "../helpers";

jest.setTimeout(60_000);

describe("synthetic-bill generator", () => {
  let first: Map<string, Uint8Array>;
  beforeAll(() => {
    first = generateAll();
  });

  it("gives byte-identical output on two runs", () => {
    const second = generateAll();
    expect([...first.keys()]).toEqual([...second.keys()]);
    for (const [file, bytes] of first) expect(Buffer.compare(bytes, second.get(file)!)).toBe(0);
  });

  it("matches the committed fixtures byte for byte", async () => {
    for (const [file, bytes] of first) {
      const committed = await readFile(path.join(REPO_ROOT, file));
      expect({ file, same: Buffer.compare(committed, Buffer.from(bytes)) === 0 }).toEqual({
        file,
        same: true,
      });
    }
  });

  it("writes only under the fixture and probe folders", () => {
    for (const file of first.keys()) {
      expect(file.startsWith(`${FIXTURE_DIR}/`) || file.startsWith(`${PROBE_DIR}/`)).toBe(true);
    }
  });

  it("keys every recording by the SHA-256 of its page bytes", async () => {
    const manifest = await loadManifest();
    const recordings = await loadRecordings();
    for (const entry of manifest.filter((e) => e.pages === 1)) {
      const bytes = await readFile(path.join(REPO_ROOT, FIXTURE_DIR, entry.file));
      expect(sha256Hex(bytes)).toBe(entry.sha256);
      expect(recordings[entry.sha256]).toBeDefined();
    }
  });

  it("plants every canary in the canary page and in no other page", async () => {
    const recordings = Object.values(await loadRecordings());
    const canary = recordings.find((r) => r.id === "canary-bill")!;
    const text = JSON.stringify(canary.reading);
    for (const value of CANARY_VALUES) expect(text).toContain(value);
    for (const other of recordings.filter((r) => r.id !== "canary-bill")) {
      for (const value of CANARY_VALUES) expect(JSON.stringify(other.reading)).not.toContain(value);
    }
  });

  it("marks every page as synthetic", async () => {
    const recordings = Object.values(await loadRecordings());
    expect(recordings.length).toBeGreaterThanOrEqual(12);
    for (const { reading } of recordings) expect(reading.readerName).toBe("recorded-output");
  });
});

describe("generator building blocks", () => {
  it("computes the PNG checksums of known inputs", () => {
    const abc = new TextEncoder().encode("abc");
    expect(crc32(abc)).toBe(0x352441c2);
    expect(adler32(abc)).toBe(0x024d0127);
  });

  it("stores data in deflate blocks of at most 65,535 bytes", () => {
    const raw = new Uint8Array(70_000).fill(7);
    const stream = storedZlib(raw);
    // header + two block headers + data + adler
    expect(stream.length).toBe(2 + 5 + 5 + raw.length + 4);
    expect(storedZlib(new Uint8Array(0)).length).toBe(2 + 5 + 4);
  });

  it("repeats the same random sequence for the same seed", () => {
    const a = seededRandom(9);
    const b = seededRandom(9);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it("keeps the image size when turning it", () => {
    const image = new BitImage(40, 30);
    image.fillRect(10, 10, 5, 5);
    const turned = rotate(image, 3);
    expect([turned.width, turned.height]).toEqual([40, 30]);
    expect(turned.pixels.reduce((sum, p) => sum + p, 0)).toBeGreaterThan(0);
  });
});
