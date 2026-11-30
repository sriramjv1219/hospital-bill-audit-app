// Session cookie attributes (NFR7.7) and the size-limited body readers (D-CD16, NFR7.1).
import {
  clearSessionCookieHeader,
  readSessionCookie,
  sessionCookieHeader,
} from "@/contracts/server/routes/cookie";
import {
  MAX_JSON_BODY_BYTES,
  readBodyLimited,
  readChunkBody,
  readJsonBody,
} from "@/contracts/server/routes/chunkBody";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";

const SESSION = `ses_${"A".repeat(22)}` as never;

describe("hbc_session cookie (NFR7.7)", () => {
  it("is HttpOnly, Secure, SameSite=Lax, path /, with no Domain, Max-Age or Expires", () => {
    const header = sessionCookieHeader(SESSION);
    const parts = header.split("; ");
    expect(parts[0]).toBe(`hbc_session=${SESSION}`);
    expect(parts).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]));
    expect(header).not.toMatch(/Domain|Max-Age|Expires/i);
  });

  it("is cleared with an empty value and Max-Age=0, keeping the same attributes", () => {
    const header = clearSessionCookieHeader();
    expect(header).toMatch(/^hbc_session=;/);
    expect(header).toContain("Max-Age=0");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
  });

  it("reads the value from a Cookie header among other cookies", () => {
    expect(readSessionCookie(`theme=dark; hbc_session=${SESSION}; x=1`)).toBe(SESSION);
    expect(readSessionCookie(`hbc_session=${SESSION}; hbc_session=other`)).toBe(SESSION);
  });

  it("gives undefined for a missing, empty or over-long value", () => {
    expect(readSessionCookie(null)).toBeUndefined();
    expect(readSessionCookie("other=1; broken")).toBeUndefined();
    expect(readSessionCookie("hbc_session=")).toBeUndefined();
    expect(readSessionCookie(`hbc_session=${"a".repeat(65)}`)).toBeUndefined();
    expect(readSessionCookie("hbc_staff=x")).toBeUndefined();
  });
});

function streamOf(sizes: number[], pulled: { count: number }) {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled.count += 1;
      if (index >= sizes.length) return controller.close();
      controller.enqueue(new Uint8Array(sizes[index++]));
    },
  });
}

function streamingRequest(sizes: number[], pulled: { count: number }, headers: HeadersInit = {}) {
  return new Request("http://localhost/x", {
    method: "PATCH",
    body: streamOf(sizes, pulled),
    headers,
    duplex: "half",
  } as RequestInit);
}

describe("upload chunk body (D-CD16)", () => {
  it("accepts a chunk of exactly 4,194,304 bytes", async () => {
    const request = new Request("http://localhost/x", {
      method: "PATCH",
      body: new Uint8Array(CHUNK_SIZE),
    });
    const read = await readChunkBody(request);
    expect(read.ok && read.value.byteLength).toBe(CHUNK_SIZE);
  });

  it("refuses a declared Content-Length over the limit without reading the body", async () => {
    const pulled = { count: 0 };
    const request = streamingRequest([10], pulled, { "Content-Length": String(CHUNK_SIZE + 1) });
    const read = await readChunkBody(request);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe("VALIDATION_FAILED");
    expect(pulled.count).toBeLessThanOrEqual(1);
  });

  it("stops reading a streamed body as soon as it passes the limit", async () => {
    const pulled = { count: 0 };
    const sizes = [CHUNK_SIZE, 1, 1_000_000, 1_000_000, 1_000_000];
    const read = await readBodyLimited(streamingRequest(sizes, pulled), CHUNK_SIZE);
    expect(!read.ok && read.error.code).toBe("VALIDATION_FAILED");
    expect(pulled.count).toBeLessThan(sizes.length);
  });

  it("refuses a malformed Content-Length and gives an empty body for no body", async () => {
    const bad = new Request("http://localhost/x", {
      method: "PATCH",
      body: "abc",
      headers: { "Content-Length": "-1" },
    });
    expect((await readChunkBody(bad)).ok).toBe(false);
    const none = await readChunkBody(new Request("http://localhost/x", { method: "PATCH" }));
    expect(none.ok && none.value.byteLength).toBe(0);
  });

  it("refuses a body whose stream fails while being read", async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("network dropped");
      },
    });
    const request = new Request("http://localhost/x", {
      method: "PATCH",
      body: broken,
      duplex: "half",
    } as RequestInit);
    const read = await readChunkBody(request);
    expect(!read.ok && read.error.code).toBe("VALIDATION_FAILED");
  });
});

describe("JSON body", () => {
  const post = (body: BodyInit) => new Request("http://localhost/x", { method: "POST", body });

  it("parses JSON and gives undefined for an empty body", async () => {
    const read = await readJsonBody(post('{"a":1}'));
    expect(read.ok && read.value).toEqual({ a: 1 });
    const empty = await readJsonBody(post(""));
    expect(empty.ok && empty.value).toBeUndefined();
  });

  it("refuses text that is not JSON or not UTF-8, with no detail", async () => {
    for (const body of ["{not json", new Uint8Array([0xff, 0xfe, 0x7b])]) {
      const read = await readJsonBody(post(body as BodyInit));
      expect(read.ok).toBe(false);
      expect(!read.ok && read.error.reason).not.toContain("not json");
    }
  });

  it("refuses a JSON body over 64 KiB", async () => {
    const read = await readJsonBody(post(`"${"a".repeat(MAX_JSON_BODY_BYTES)}"`));
    expect(!read.ok && read.error.code).toBe("VALIDATION_FAILED");
  });
});
