/*
 * The sandboxed renderer's entry point (test-set-quality security-design section 5; code-generation
 * Step 15; document-intake code-generation Step 15). It handles exactly one file: one request on
 * standard input, then the file's bytes until the input ends; one answer on standard output; then
 * it exits. It reads no environment variable and no argument, opens no file and no socket of its
 * own, and writes nothing to standard error.
 *
 * The request line's mode picks the protocol: test-set-quality's `check` and `page`, or
 * document-intake's `intake-inspect` and `intake-cut` (a 4 KiB header line, a 4-byte password
 * length, the password, then the file). A memory failure of the intake route exits with 134, as
 * V8 does on a heap abort, so the caller counts it as `memory`.
 */
import {
  encodeAnswer,
  encodeIntakeAnswerHeader,
  MAX_INTAKE_HEADER_BYTES,
  MAX_INTAKE_REQUEST_BYTES,
  parseIntakeRequestLine,
  parsePasswordLength,
  parseRequestLine,
} from "../../contracts/server/renderer/protocol.ts";
import { isMemoryError } from "./intake/cut.ts";
import { handleIntake } from "./intake/inspect.ts";
import { renderFile } from "./render.ts";

// Nothing a library prints may reach the answer on standard output or appear on standard error
// (R-02): libheif-js, for one, prints decode errors with console.log. The renderer itself never
// logs; it writes only its answer, through process.stdout.write.
const silent = () => undefined;
console.log = silent;
console.info = silent;
console.warn = silent;
console.error = silent;
console.debug = silent;

/** The largest test-set request: a 25,000,000-byte page plus its request line. */
const MAX_TEST_SET_INPUT = 25_000_000 + 1024;
/** The largest input read at all. */
const MAX_INPUT = Math.max(MAX_TEST_SET_INPUT, MAX_INTAKE_REQUEST_BYTES);

async function readInput(): Promise<Uint8Array | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).byteLength;
    if (size > MAX_INPUT) return undefined;
    parts.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(parts));
}

function write(bytes: Uint8Array): Promise<void> {
  return new Promise((resolve) => process.stdout.write(bytes, () => resolve()));
}

/** True when the request line asks for an intake mode. */
function isIntakeLine(line: string): boolean {
  try {
    const value: unknown = JSON.parse(line);
    return (
      typeof value === "object" &&
      value !== null &&
      typeof (value as { mode?: unknown }).mode === "string" &&
      (value as { mode: string }).mode.startsWith("intake-")
    );
  } catch {
    return false;
  }
}

async function intake(input: Uint8Array, newline: number): Promise<void> {
  if (newline > MAX_INTAKE_HEADER_BYTES) {
    process.exitCode = 2;
    return;
  }
  const request = parseIntakeRequestLine(new TextDecoder().decode(input.subarray(0, newline)));
  const length = parsePasswordLength(input.subarray(newline + 1, newline + 5));
  if (!request.ok || !length.ok || input.byteLength < newline + 5 + length.value) {
    process.exitCode = 2;
    return;
  }
  const password = input.slice(newline + 5, newline + 5 + length.value);
  input.fill(0, newline + 5, newline + 5 + length.value);
  const file = input.subarray(newline + 5 + length.value);
  let result;
  try {
    result = await handleIntake(request.value, password, file);
  } catch (error) {
    password.fill(0);
    process.exitCode = isMemoryError(error) ? 134 : 3;
    return;
  }
  const header = encodeIntakeAnswerHeader({
    requestId: request.value.requestId,
    ...result.header,
    textLength: result.text.byteLength,
    partLengths: result.parts.map((p) => p.byteLength),
  });
  await write(header);
  if (result.text.byteLength > 0) await write(result.text);
  for (const part of result.parts) await write(part);
}

async function main(): Promise<void> {
  const input = await readInput();
  if (!input) {
    process.exitCode = 2;
    return;
  }
  const newline = input.indexOf(0x0a);
  if (newline <= 0) {
    process.exitCode = 2;
    return;
  }
  const firstLine = new TextDecoder().decode(
    input.subarray(0, Math.min(newline, MAX_INTAKE_HEADER_BYTES + 1)),
  );
  if (isIntakeLine(firstLine)) {
    await intake(input, newline);
    return;
  }
  if (input.byteLength > MAX_TEST_SET_INPUT) {
    process.exitCode = 2;
    return;
  }
  const request = parseRequestLine(new TextDecoder().decode(input.subarray(0, newline)));
  if (!request.ok) {
    process.exitCode = 2;
    return;
  }
  const result = await renderFile(request.value, input.subarray(newline + 1));
  await write(encodeAnswer({ requestId: request.value.requestId, ...result.header }, result.png));
}

main().then(
  () => process.exit(),
  () => process.exit(3),
);
