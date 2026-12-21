// A fake renderer transport and clock for the permit and client tests (code-generation Step 14).
// The fake reads the whole request, then answers what the test scripts. Synthetic bytes only.
import type {
  ConnectionEnd,
  IntakeRendererConnection,
  IntakeRendererTransport,
} from "@/units/document-intake/render/transport";
import {
  encodeIntakeAnswerHeader,
  parseIntakeRequestLine,
  type IntakeAnswerHeader,
  type IntakeRequest,
} from "@/contracts/server/renderer/protocol";

/** A clock the test moves; `sleep` moves it forward and yields to other work. */
export class FakeClock {
  constructor(public time = 1_000_000) {}
  now = () => this.time;
  sleep = async (ms: number) => {
    this.time += ms;
    await new Promise((r) => setImmediate(r));
  };
}

/** What the fake saw of one request. */
export interface SeenRequest {
  readonly header: IntakeRequest;
  readonly password: string;
  readonly file: Uint8Array;
}

/** What one run answers. */
export type FakeRun =
  | { readonly answer: Uint8Array[]; readonly end?: ConnectionEnd }
  | { readonly hang: true }
  | { readonly memory: true };

/** Builds an answer: header line, text, parts. */
export function answerBytes(
  header: Omit<IntakeAnswerHeader, "textLength" | "partLengths"> & {
    readonly textLength?: number;
    readonly partLengths?: readonly number[];
  },
  text = "",
  parts: readonly Uint8Array[] = [],
): Uint8Array[] {
  const textBytes = new TextEncoder().encode(text);
  const full: IntakeAnswerHeader = {
    ...header,
    textLength: header.textLength ?? textBytes.byteLength,
    partLengths: header.partLengths ?? parts.map((p) => p.byteLength),
  };
  return [encodeIntakeAnswerHeader(full), textBytes, ...parts];
}

function parseRequest(bytes: Uint8Array): SeenRequest {
  const nl = bytes.indexOf(0x0a);
  const header = parseIntakeRequestLine(new TextDecoder().decode(bytes.subarray(0, nl)));
  if (!header.ok) throw new Error(header.reason);
  const length = new DataView(bytes.buffer, bytes.byteOffset + nl + 1, 4).getUint32(0);
  const password = new TextDecoder().decode(bytes.subarray(nl + 5, nl + 5 + length));
  return { header: header.value, password, file: bytes.slice(nl + 5 + length) };
}

/** A transport whose runs follow a script: one entry per renderer started. */
export class FakeTransport implements IntakeRendererTransport {
  readonly seen: SeenRequest[] = [];
  opened = 0;
  killed = 0;

  constructor(private readonly script: (run: number, request: SeenRequest) => FakeRun) {}

  open(): IntakeRendererConnection {
    const run = ++this.opened;
    const input: Uint8Array[] = [];
    let endedResolve!: (e: ConnectionEnd) => void;
    const ended = new Promise<ConnectionEnd>((r) => {
      endedResolve = r;
    });
    let inputDone!: () => void;
    const inputEnded = new Promise<void>((r) => {
      inputDone = r;
    });
    let gone = false;
    const seen = this.seen;
    const script = this.script;
    const countKill = () => {
      this.killed += 1;
    };
    let killResolve: (() => void) | undefined;
    const output = (async function* () {
      await inputEnded;
      const total = input.reduce((n, c) => n + c.byteLength, 0);
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const c of input) {
        bytes.set(c, at);
        at += c.byteLength;
      }
      const request = parseRequest(bytes);
      seen.push(request);
      const plan = script(run, request);
      if ("hang" in plan) {
        await new Promise<void>((r) => {
          killResolve = r;
        });
        return;
      }
      if ("memory" in plan) {
        gone = true;
        endedResolve("memory");
        return;
      }
      for (const chunk of plan.answer) yield chunk;
      gone = true;
      endedResolve(plan.end ?? "normal");
    })();
    return {
      async write(chunk) {
        if (gone) throw new Error("renderer input closed");
        input.push(chunk.slice());
      },
      async end() {
        inputDone();
      },
      output,
      ended,
      kill() {
        if (gone) return;
        gone = true;
        countKill();
        killResolve?.();
        inputDone();
        endedResolve("killed");
      },
    };
  }
}
