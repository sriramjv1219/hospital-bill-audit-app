// The intake renderer tests' harness (document-intake code-generation Steps 15 and 16): one cut of a
// synthetic file through the unit's own client (permits, framing and bounds checks) and a chosen
// transport, with the original and the parts in the in-memory byte store. Synthetic files only.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { IntakeMode } from "@/contracts/server/renderer/protocol";
import { realSleep, systemClock } from "@/units/document-intake/boundary";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { originalKey, partKey } from "@/units/document-intake/files/keys";
import { IntakeRendererClient, type CutAnswer } from "@/units/document-intake/render/intakeClient";
import { InMemoryPermits } from "@/units/document-intake/render/permits";
import type { IntakeRendererTransport } from "@/units/document-intake/render/transport";
import {
  defaultIntakeChildOptions,
  IntakeChildProcessTransport,
} from "@/units/document-intake/render/transports/childProcess";
import { IntakeContainerTransport } from "@/units/document-intake/render/transports/container";
import {
  bundleMissing,
  CONTAINER_FLAGS,
  describeIf,
  dockerMissing,
  ensureImage,
  IMAGE,
} from "../rendererHarness";

export const SESSION = `ses_${"S".repeat(22)}` as SessionId;
export const FILE = `fil_${"F".repeat(22)}` as FileId;

let n = 0;
/** A fresh request ID. */
export function requestId(): string {
  n += 1;
  return `req_${String(n).padStart(22, "0")}`;
}

/** The child-process form, as the unit starts it. */
export function childTransport(): IntakeRendererTransport {
  return new IntakeChildProcessTransport(defaultIntakeChildOptions());
}

/** The container form: `docker run` with the renderer's settings, the image's own entry point. */
export function containerTransport(): IntakeRendererTransport {
  const docker = execFileSync("/usr/bin/which", ["docker"], { encoding: "utf8" }).trim();
  return new IntakeContainerTransport({
    command: docker,
    args: ["run", ...CONTAINER_FLAGS, IMAGE],
  });
}

/** One cut's answer and the parts it stored, in page order. */
export interface CutResult {
  readonly answer: CutAnswer;
  readonly parts: Uint8Array[];
  readonly store: InMemoryByteStore;
}

/** Runs one cut of `file` and reads its parts back. */
export async function cut(
  transport: IntakeRendererTransport,
  file: Uint8Array,
  options: {
    readonly mode?: IntakeMode;
    readonly password?: string;
    readonly maxPages?: number;
    readonly workingLimitMs?: number;
    readonly cutStopMs?: number;
  } = {},
): Promise<CutResult> {
  const store = new InMemoryByteStore();
  const key = originalKey(SESSION, FILE);
  store.objects.set(key, file);
  const client = new IntakeRendererClient({
    permits: new InMemoryPermits(systemClock, realSleep),
    transport,
    bytes: store,
    clock: systemClock,
    sleep: realSleep,
    ...(options.workingLimitMs ? { workingLimitMs: options.workingLimitMs } : {}),
    ...(options.cutStopMs ? { cutStopMs: options.cutStopMs } : {}),
  });
  const answered = await client.cut({
    sessionId: SESSION,
    fileId: FILE,
    requestId: requestId(),
    mode: options.mode ?? "intake-cut",
    maxPages: options.maxPages ?? 60,
    originalKey: key,
    partKey: (k) => partKey(SESSION, FILE, 1, k),
    ...(options.password !== undefined
      ? { password: new TextEncoder().encode(options.password) }
      : {}),
  });
  if (!answered.ok) throw new Error(`cut refused: ${answered.error.code}`);
  const parts: Uint8Array[] = [];
  if (answered.value.outcome.kind === "ok") {
    for (const part of answered.value.outcome.parts) {
      const bytes = store.objects.get(part.key);
      if (!bytes) throw new Error("a written part is missing");
      parts.push(bytes);
    }
  }
  return { answer: answered.value, parts, store };
}

/** Every key the store holds besides the original. */
export function keysBesidesOriginal(store: InMemoryByteStore): string[] {
  const original = originalKey(SESSION, FILE);
  return [...store.objects.keys()].filter((k) => k !== original);
}

/** The forms every intake renderer test runs in: what each needs, and its transport. */
export interface RendererForm {
  readonly name: "child process" | "container";
  readonly missing: string | undefined;
  readonly transport: () => IntakeRendererTransport;
  readonly setUp: () => void;
}

/** The child-process and container forms (the launcher form has its own file). */
export function rendererForms(): RendererForm[] {
  return [
    {
      name: "child process",
      missing: bundleMissing(),
      transport: childTransport,
      setUp: () => undefined,
    },
    {
      name: "container",
      missing: dockerMissing(),
      transport: containerTransport,
      setUp: ensureImage,
    },
  ];
}

/** Runs `body` once per form, each skipping with its reason when its needs are missing. */
export function describeForms(name: string, body: (form: RendererForm) => void): void {
  for (const form of rendererForms()) {
    describeIf(`${name} (${form.name})`, form.missing, () => {
      beforeAll(() => form.setUp(), 600_000);
      body(form);
    });
  }
}

/** The page count and page texts of each PDF, read with pdf.js outside the sandbox. */
export function pdfTexts(parts: readonly Uint8Array[]): { pages: number; texts: string[] }[] {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "di-parts-")));
  try {
    const files = parts.map((part, i) => {
      const file = path.join(dir, `part-${i + 1}.pdf`);
      writeFileSync(file, part);
      return file;
    });
    const stdout = execFileSync(
      process.execPath,
      [path.join(process.cwd(), "tests", "renderer", "document-intake", "pdfText.mjs"), ...files],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return JSON.parse(stdout) as { pages: number; texts: string[] }[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
