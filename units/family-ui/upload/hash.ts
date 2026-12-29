// The file's SHA-256 in the browser (BR4.3; performance design section 7). Web Crypto has no
// incremental digest, so the file is read in 4 MiB slices with a yield between slices (the page
// stays responsive while a 25 MB photo is read), the slices are joined, and one `digest` is
// taken. The joined bytes are dropped as soon as the digest is known: the engine reads each chunk
// again from the `File` when it sends it, so no copy of the file is kept after sending.

/** The slice size: the upload chunk size (D-CD16). */
export const HASH_SLICE_BYTES = 4_194_304;

/** What hashing needs from a chosen file. */
export interface Hashable {
  readonly size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** Thrown when a slice cannot be read or the digest fails (M3's hashing error). */
export class HashError extends Error {
  constructor() {
    super("HASH_FAILED");
    this.name = "HashError";
  }
}

/** Gives the browser a turn between slices. */
function yieldToPage(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Lower-case hex of a digest. */
export function hexOf(digest: ArrayBuffer): string {
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The SHA-256 of a file as lower-case hex, read in slices with a yield between them. */
export async function sha256OfFile(
  file: Hashable,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
  sliceBytes: number = HASH_SLICE_BYTES,
): Promise<string> {
  try {
    const joined = new Uint8Array(file.size);
    for (let start = 0; start < file.size; start += sliceBytes) {
      const end = Math.min(start + sliceBytes, file.size);
      joined.set(new Uint8Array(await file.slice(start, end).arrayBuffer()), start);
      if (end < file.size) await yieldToPage();
    }
    return hexOf(await subtle.digest("SHA-256", joined));
  } catch {
    throw new HashError();
  }
}
