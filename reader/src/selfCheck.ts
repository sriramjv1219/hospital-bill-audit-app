import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

/** One pinned program or model file of the reader image (`reader-image.lock.json`, TS-8). */
export interface LockedFile {
  readonly package: string;
  readonly path: string;
  readonly sha256: string;
}

/** The part of the lock file the reader reads at start-up. */
export interface ReaderLock {
  readonly schemaVersion: number;
  readonly readers: readonly { readonly name: string; readonly version: string }[];
  readonly files: readonly LockedFile[];
}

/** Reads and checks the lock file's shape; `undefined` when it is missing or malformed. */
export function readLock(file: string): ReaderLock | undefined {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as Partial<ReaderLock>;
    if (doc.schemaVersion !== 1 || !Array.isArray(doc.files) || !Array.isArray(doc.readers))
      return undefined;
    if (doc.files.length === 0) return undefined;
    const fileOk = (f: LockedFile) =>
      typeof f.package === "string" &&
      typeof f.path === "string" &&
      /^[0-9a-f]{64}$/.test(f.sha256);
    if (!doc.files.every(fileOk)) return undefined;
    return doc as ReaderLock;
  } catch {
    return undefined;
  }
}

/** The folder of an installed package, found by walking up from `from` through `node_modules`. */
export function packageDir(from: string, name: string): string | undefined {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** SHA-256 of a file in hex. */
export function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/**
 * Checks every pinned file against its recorded SHA-256 (TS-8, NFR16.1). A missing file or any
 * difference fails the check, and the reader then refuses to start.
 */
export function verifyLock(
  lock: ReaderLock,
  from: string,
  hash: (file: string) => string = sha256File,
): boolean {
  for (const file of lock.files) {
    const dir = packageDir(from, file.package);
    if (!dir) return false;
    const target = path.resolve(dir, file.path);
    if (!target.startsWith(dir + path.sep) || !existsSync(target)) return false;
    try {
      if (hash(target) !== file.sha256) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Where the start-up probe tries to connect: `host:port`, an outside address by default. */
export function socketTarget(raw: string | undefined): { host: string; port: number } {
  const match = /^([A-Za-z0-9.:-]+):(\d{1,5})$/.exec(raw ?? "");
  return match ? { host: match[1], port: Number(match[2]) } : { host: "1.1.1.1", port: 443 };
}

/**
 * Tries one outbound connection, which must fail (NFR7.5): true when it is blocked (an error or
 * no answer in time), false when it connected.
 */
export function socketBlocked(
  target: { host: string; port: number },
  timeoutMs = 3_000,
  connect: typeof net.connect = net.connect,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (blocked: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(blocked);
    };
    const socket = connect({ host: target.host, port: target.port });
    const timer = setTimeout(() => done(true), timeoutMs);
    socket.once("connect", () => done(false));
    socket.once("error", () => done(true));
  });
}
