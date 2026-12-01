// A fake reader process for the pool tests (unit-test-instructions.md "Mocking"). It speaks the
// reader channel and behaves as FAKE_MODE says: ok, crash, crash-once, hang, malformed, refuse,
// echo (answers with the page bytes themselves, not JSON), echo-reading (a reading carrying the
// page text from an unwired reader), socket-open (its self-check reports an open socket) or
// no-start. Synthetic answers only.
import { writeFileSync } from "node:fs";

const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "no-start") process.exit(3);

function send(value) {
  const payload = Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8");
  const frame = Buffer.alloc(4 + payload.length);
  frame.writeUInt32BE(payload.length, 0);
  payload.copy(frame, 4);
  process.stdout.write(frame);
}

const position = { page: 1, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.02 } };
function reading(pageNumber) {
  return {
    readerName: process.env.FAKE_READER_NAME ?? "tesseract-js",
    readerVersion: process.env.FAKE_READER_VERSION ?? "7.0.0",
    pageNumber,
    legibility: 0.9,
    headerFields: [
      { field: "pid", text: String(process.pid), confidence: 1, position },
      {
        field: "sawKeys",
        text: String(process.env.IDENTIFIER_KEYS !== undefined),
        confidence: 1,
        position,
      },
    ],
    lineItems: [],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
  };
}

send({ type: "hello", lockVerified: true, socketBlocked: mode !== "socket-open" });

let buffered = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffered = Buffer.concat([buffered, chunk]);
  while (buffered.length >= 4) {
    const length = buffered.readUInt32BE(0);
    if (buffered.length < 4 + length) return;
    const payload = buffered.subarray(4, 4 + length);
    buffered = buffered.subarray(4 + length);
    const headerLength = payload.readUInt32BE(0);
    const header = JSON.parse(payload.subarray(4, 4 + headerLength).toString("utf8"));
    answer(header, payload.subarray(4 + headerLength));
  }
});

function answer(header, page) {
  if (mode === "echo") return send(page.toString("latin1"));
  if (mode === "echo-reading") {
    const echoed = reading(header.pageNumber);
    echoed.readerName = "unwired-reader";
    echoed.headerFields.push({
      field: "patientName",
      text: page.toString("latin1").slice(0, 1900),
      confidence: 1,
      position,
    });
    return send({ ok: true, reading: echoed });
  }
  if (mode === "crash") process.exit(1);
  if (mode === "crash-once") {
    const marker = process.env.FAKE_STATE_FILE;
    if (marker) {
      // Create the marker atomically ("wx" fails if it exists), so there is no
      // check-then-write race: only the first run crashes.
      let first = false;
      try {
        writeFileSync(marker, "crashed", { flag: "wx" });
        first = true;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      if (first) process.exit(1);
    }
  }
  if (mode === "hang") return;
  if (mode === "malformed") return send("this is not json");
  if (mode === "refuse") return send({ ok: false, code: "VALIDATION_FAILED" });
  send({ ok: true, reading: reading(header.pageNumber) });
}
