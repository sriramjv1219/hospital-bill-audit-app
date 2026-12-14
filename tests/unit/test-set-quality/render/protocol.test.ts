// Step 16: the renderer protocol's framing and refusals (security-design section 5).
import {
  encodeAnswer,
  encodeRequest,
  isPng,
  MAX_LINE_BYTES,
  parseAnswer,
  parseRequestLine,
  pngSize,
} from "@/units/test-set-quality/render/protocol";
import { syntheticPng } from "@/scripts/test-set-quality/fixtures";

const ID = "req_AAAAAAAAAAAAAAAAAAAAAA";
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("the request line", () => {
  it("round-trips a check and a page request", () => {
    const line = text(encodeRequest({ requestId: ID, mode: "page", page: 3 }));
    expect(line.endsWith("\n")).toBe(true);
    expect(parseRequestLine(line.trim())).toEqual({
      ok: true,
      value: { requestId: ID, mode: "page", page: 3 },
    });
    expect(parseRequestLine(JSON.stringify({ requestId: ID, mode: "check" })).ok).toBe(true);
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["an extra field", JSON.stringify({ requestId: ID, mode: "check", path: "/etc" })],
    ["a bad request ID", JSON.stringify({ requestId: "req_short", mode: "check" })],
    ["an unknown mode", JSON.stringify({ requestId: ID, mode: "print" })],
    ["a page in check mode", JSON.stringify({ requestId: ID, mode: "check", page: 1 })],
    ["page 0", JSON.stringify({ requestId: ID, mode: "page", page: 0 })],
    ["page 61", JSON.stringify({ requestId: ID, mode: "page", page: 61 })],
    [
      "a line too long",
      JSON.stringify({ requestId: ID, mode: "check" }) + " ".repeat(MAX_LINE_BYTES),
    ],
  ])("refuses %s", (_name, line) => {
    expect(parseRequestLine(line).ok).toBe(false);
  });
});

describe("the answer", () => {
  const png = syntheticPng(10, 20);

  it("round-trips a header with a picture", () => {
    const bytes = encodeAnswer({ requestId: ID, outcome: "ok", pageCount: 1 }, png);
    const answer = parseAnswer(bytes, ID);
    expect(answer.ok).toBe(true);
    if (answer.ok) {
      expect(answer.value.header).toEqual({
        requestId: ID,
        outcome: "ok",
        pageCount: 1,
        pngBytes: png.byteLength,
      });
      expect(answer.value.png).toEqual(png);
    }
  });

  it("round-trips a header with flags and no picture", () => {
    const flags = {
      encrypted: true,
      embeddedFiles: false,
      javascript: false,
      launchAction: false,
      xfa: false,
    };
    const answer = parseAnswer(
      encodeAnswer({ requestId: ID, outcome: "ok", pageCount: 0, flags }),
      ID,
    );
    expect(answer.ok && answer.value.header.flags).toEqual(flags);
  });

  it("refuses another request's answer", () => {
    expect(
      parseAnswer(encodeAnswer({ requestId: ID, outcome: "ok" }), "req_BBBBBBBBBBBBBBBBBBBBBB").ok,
    ).toBe(false);
  });

  it("refuses a picture that is not a PNG, or of the wrong length", () => {
    const bytes = encodeAnswer({ requestId: ID, outcome: "ok" }, png);
    const notPng = bytes.slice();
    notPng[notPng.length - png.length] = 0;
    expect(parseAnswer(notPng, ID).ok).toBe(false);
    expect(parseAnswer(bytes.subarray(0, bytes.length - 1), ID).ok).toBe(false);
  });

  it("refuses a picture over 4,000 pixels", () => {
    const big = syntheticPng(4001, 1);
    expect(parseAnswer(encodeAnswer({ requestId: ID, outcome: "ok" }, big), ID).ok).toBe(false);
  });

  it("refuses bytes after a header with no picture, an unknown outcome, flags or fields", () => {
    const header = encodeAnswer({ requestId: ID, outcome: "ok" });
    const extra = new Uint8Array([...header, 1, 2]);
    expect(parseAnswer(extra, ID).ok).toBe(false);
    const raw = (o: object) => new TextEncoder().encode(`${JSON.stringify(o)}\n`);
    expect(parseAnswer(raw({ requestId: ID, outcome: "exploded" }), ID).ok).toBe(false);
    expect(
      parseAnswer(raw({ requestId: ID, outcome: "ok", flags: { encrypted: "yes" } }), ID).ok,
    ).toBe(false);
    expect(parseAnswer(raw({ requestId: ID, outcome: "ok", text: "secret" }), ID).ok).toBe(false);
    expect(parseAnswer(raw({ requestId: ID, outcome: "ok", pageCount: -1 }), ID).ok).toBe(false);
    expect(parseAnswer(raw({ requestId: ID, outcome: "refused", pngBytes: 10 }), ID).ok).toBe(
      false,
    );
    expect(parseAnswer(new Uint8Array([0x7b]), ID).ok).toBe(false);
    expect(parseAnswer(new TextEncoder().encode("not json\n"), ID).ok).toBe(false);
  });

  it("reads the PNG signature and size", () => {
    expect(isPng(png)).toBe(true);
    expect(pngSize(png)).toEqual({ width: 10, height: 20 });
    expect(isPng(new Uint8Array(4))).toBe(false);
    expect(pngSize(new Uint8Array(4))).toBeUndefined();
  });
});
