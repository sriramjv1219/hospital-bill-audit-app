// A fake reader process for the accuracy runner's pool tests (plan Step 10). It speaks the reader
// channel (length-prefixed frames on standard input and output) and does what each page asks, by
// the page's text: answer, crash, hang, garbage or stderr. Every value is made up for tests.
//
// Environment: FAKE_HELLO=bad sends a failing self-check; FAKE_DELAY_MS delays each answer;
// FAKE_TEMP_AREA=1 makes its own folder under READER_TMP at start, as the real reader's
// createTempArea does, writes each page's scratch file there and exits when the folder is gone.
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";

const send = (value) => {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const frame = Buffer.alloc(4 + payload.length);
  frame.writeUInt32BE(payload.length, 0);
  payload.copy(frame, 4);
  process.stdout.write(frame);
};

const area =
  process.env.FAKE_TEMP_AREA === "1" && process.env.READER_TMP
    ? mkdtempSync(path.join(process.env.READER_TMP, "reader-"))
    : undefined;

send({ type: "hello", lockVerified: process.env.FAKE_HELLO !== "bad", socketBlocked: true });

let buffered = Buffer.alloc(0);
let pages = 0;
process.stdin.on("data", (chunk) => {
  buffered = Buffer.concat([buffered, chunk]);
  while (buffered.length >= 4) {
    const length = buffered.readUInt32BE(0);
    if (buffered.length < 4 + length) break;
    const payload = buffered.subarray(4, 4 + length);
    buffered = buffered.subarray(4 + length);
    const headerLength = payload.readUInt32BE(0);
    const header = JSON.parse(payload.subarray(4, 4 + headerLength).toString("utf8"));
    const text = payload.subarray(4 + headerLength).toString("utf8");
    pages += 1;
    if (area) {
      if (!existsSync(area)) process.exit(13);
      writeFileSync(path.join(area, `scratch-${pages}`), "x");
    } else if (process.env.READER_TMP) {
      writeFileSync(path.join(process.env.READER_TMP, `scratch-${pages}`), "x");
    }
    const answer = () => {
      if (text.includes("crash")) process.exit(3);
      if (text.includes("hang")) return;
      if (text.includes("garbage")) {
        const bad = Buffer.alloc(4);
        bad.writeUInt32BE(0xffffffff, 0);
        process.stdout.write(bad);
        return;
      }
      if (text.includes("stderr")) process.stderr.write(`reader said ${text}\n`);
      if (text.includes("refuse")) return send({ ok: false, code: "READ_REJECTED" });
      send({ ok: true, reading: { pid: process.pid, pages, pageNumber: header.pageNumber, text } });
    };
    const delay = Number(process.env.FAKE_DELAY_MS ?? 0);
    if (delay > 0) setTimeout(answer, delay);
    else answer();
  }
});
