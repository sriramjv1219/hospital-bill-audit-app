// family-ui code generation Step 24 (BR4.3): the file's SHA-256 read in slices with a yield.
import { createHash, subtle as nodeSubtle } from "node:crypto";
import {
  HASH_SLICE_BYTES,
  HashError,
  hexOf,
  sha256OfFile,
  type Hashable,
} from "@/units/family-ui/upload/hash";

function fileOf(bytes: Uint8Array, slices: [number, number][] = []): Hashable {
  return {
    size: bytes.byteLength,
    slice: (start, end) => {
      slices.push([start, end]);
      return { arrayBuffer: async () => bytes.slice(start, end).buffer };
    },
  };
}

const subtle = nodeSubtle as unknown as SubtleCrypto;

describe("sha256OfFile", () => {
  it("gives the same digest as node's SHA-256 (happy path)", async () => {
    const bytes = new TextEncoder().encode("Synthetic bill 4471, made up for tests");
    const expected = createHash("sha256").update(bytes).digest("hex");
    expect(await sha256OfFile(fileOf(bytes), subtle)).toBe(expected);
  });

  it("reads the file in slices of the given size, in order", async () => {
    const bytes = new Uint8Array(25).map((_, i) => i);
    const slices: [number, number][] = [];
    const digest = await sha256OfFile(fileOf(bytes, slices), subtle, 10);
    expect(slices).toEqual([
      [0, 10],
      [10, 20],
      [20, 25],
    ]);
    expect(digest).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("hashes an empty file", async () => {
    expect(await sha256OfFile(fileOf(new Uint8Array(0)), subtle)).toBe(
      createHash("sha256").update(new Uint8Array(0)).digest("hex"),
    );
  });

  it("throws HashError when a slice cannot be read", async () => {
    const broken: Hashable = {
      size: 5,
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error("unreadable")) }),
    };
    await expect(sha256OfFile(broken, subtle)).rejects.toBeInstanceOf(HashError);
  });

  it("throws HashError when the digest fails", async () => {
    const failing = {
      digest: () => Promise.reject(new Error("no crypto")),
    } as unknown as SubtleCrypto;
    await expect(sha256OfFile(fileOf(new Uint8Array(3)), failing)).rejects.toThrow("HASH_FAILED");
  });

  it("uses the 4 MiB upload chunk as the default slice and writes lower-case hex", () => {
    expect(HASH_SLICE_BYTES).toBe(4_194_304);
    expect(hexOf(new Uint8Array([0, 15, 255]).buffer)).toBe("000fff");
  });
});
