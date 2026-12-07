import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

/*
 * The safe listing of one bill folder (security-design.md section 2.2; plan Step 5). It never follows
 * a link: every entry is looked at with `lstat`, and anything that is not a regular file or a folder
 * refuses the bill with `not-regular-file`. Names the Mac adds by itself (`.DS_Store` and anything
 * starting with `._`) are skipped at any depth, never read, and counted.
 */

/** True for a name the Mac's Finder adds by itself (section 2.2). */
export function isMacFile(name: string): boolean {
  return name === ".DS_Store" || name.startsWith("._");
}

/** A bill folder's files, by path relative to the folder with `/` separators, sorted. */
export type Listing =
  | { readonly ok: true; readonly files: readonly string[]; readonly macFilesSkipped: number }
  | { readonly ok: false; readonly reason: "not-regular-file" | "missing-file" };

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** Walks one folder; false at the first entry that is neither a regular file nor a folder. */
async function walk(
  root: string,
  relative: string,
  out: string[],
  skipped: { n: number },
): Promise<boolean> {
  const entries = (await readdir(path.join(root, relative), { withFileTypes: true })).sort(byName);
  for (const entry of entries) {
    if (isMacFile(entry.name)) {
      skipped.n += 1;
      continue;
    }
    const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
    // lstat, never stat: a link is seen as a link and never followed.
    const info = await lstat(path.join(root, child));
    if (info.isDirectory()) {
      if (!(await walk(root, child, out, skipped))) return false;
    } else if (info.isFile()) {
      out.push(child);
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Lists the files of the bill folder at `dir`. A folder that is itself a link, or that holds a link
 * or any other kind of entry at any depth, is `not-regular-file`; a folder that does not exist is
 * `missing-file`.
 */
export async function listBillFolder(dir: string): Promise<Listing> {
  let top;
  try {
    top = await lstat(dir);
  } catch {
    return { ok: false, reason: "missing-file" };
  }
  if (!top.isDirectory()) return { ok: false, reason: "not-regular-file" };
  const files: string[] = [];
  const skipped = { n: 0 };
  if (!(await walk(dir, "", files, skipped))) return { ok: false, reason: "not-regular-file" };
  return { ok: true, files: files.sort(), macFilesSkipped: skipped.n };
}
