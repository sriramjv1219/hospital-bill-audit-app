/*
 * The sandboxed renderer's entry point (test-set-quality security-design section 5; code-generation
 * Step 15). It handles exactly one file: one request line on standard input, then the file's bytes
 * until the input ends; one answer on standard output; then it exits. It reads no environment
 * variable and no argument, opens no file and no socket of its own, and logs nothing.
 */
import { encodeAnswer, parseRequestLine } from "../../units/test-set-quality/render/protocol.ts";
import { renderFile } from "./render.ts";

/** The largest file a renderer takes: a 25,000,000-byte page plus its request line. */
const MAX_INPUT = 25_000_000 + 1024;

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

async function main(): Promise<void> {
  const input = await readInput();
  if (!input) {
    process.exitCode = 2;
    return;
  }
  const newline = input.indexOf(0x0a);
  const request =
    newline > 0
      ? parseRequestLine(new TextDecoder().decode(input.subarray(0, newline)))
      : undefined;
  if (!request || !request.ok) {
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
