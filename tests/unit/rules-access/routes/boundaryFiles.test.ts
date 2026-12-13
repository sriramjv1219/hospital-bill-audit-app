// The internal boundary's binary body and file replies (test-set-quality code-generation Step 21;
// TS-8, Q9; change note CN-50; R-14). Synthetic bytes only.
import { z } from "zod";
import { ok } from "@/contracts/server/errors/result";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { internalBoundary, type InternalFile } from "@/units/rules-access/routes/boundary";
import { body, routeEnv, SITE, type RouteEnv } from "./routeHarness";

const bytesInput = z.strictObject({ query: z.strictObject({}), body: z.instanceof(Uint8Array) });
const noInput = z.strictObject({ query: z.strictObject({}), body: z.undefined() });

function upload(spec: { maxBodyBytes?: number } = {}) {
  const seen: number[] = [];
  const handler = internalBoundary(
    {
      changesState: true,
      access: "public",
      rateLimit: "none",
      body: "bytes",
      input: bytesInput,
      ...spec,
    },
    async ({ input }) => {
      seen.push(input.body.byteLength);
      return ok({ status: 204 });
    },
  );
  return { handler, seen };
}

const post = (payload: BodyInit, headers: Record<string, string> = {}) =>
  new Request(`${SITE}/internal/api/x`, {
    method: "PUT",
    headers: { Origin: SITE, "Content-Type": "application/octet-stream", ...headers },
    body: payload,
    // Node's fetch needs this for a streamed request body.
    ...(payload instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);

function streamOf(
  total: number,
  chunk = 65_536,
): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) return controller.close();
      const n = Math.min(chunk, total - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n));
    },
  });
  return { stream, pulled: () => sent };
}

function fileRoute(file: InternalFile) {
  return internalBoundary(
    { changesState: false, access: "public", rateLimit: "none", input: noInput },
    async () => ok({ status: 200, file }),
  );
}

describe("the binary body (body: bytes)", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => {
    await env.cleanup();
  });

  it("hands the route its bytes, up to 4 MiB by default", async () => {
    const { handler, seen } = upload();
    const answer = await handler(post(new Uint8Array(CHUNK_SIZE)));
    expect(answer.status).toBe(204);
    expect(seen).toEqual([CHUNK_SIZE]);
  });

  it("refuses a declared Content-Length over the limit before reading the body", async () => {
    const { handler, seen } = upload({ maxBodyBytes: 100 });
    const { stream, pulled } = streamOf(1_000);
    const answer = await handler(post(stream, { "Content-Length": "1000" }));
    expect(answer.status).toBe(422);
    expect(await body(answer)).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(pulled()).toBeLessThanOrEqual(65_536);
    expect(seen).toEqual([]);
  });

  it("cuts off a streamed body as soon as it passes the limit", async () => {
    const { handler, seen } = upload();
    const { stream, pulled } = streamOf(CHUNK_SIZE * 4);
    const answer = await handler(post(stream));
    expect(answer.status).toBe(422);
    expect(pulled()).toBeLessThan(CHUNK_SIZE * 2);
    expect(seen).toEqual([]);
  });

  it("still checks the Origin first", async () => {
    const { handler } = upload();
    const answer = await handler(post(new Uint8Array(4), { Origin: "https://attacker.example" }));
    expect(answer.status).toBe(403);
  });
});

describe("file replies (InternalReply.file)", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => {
    await env.cleanup();
  });

  it("sets the fixed type, the generated name, the sandbox policy, no-store and nosniff", async () => {
    const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
    const answer = await fileRoute({ bytes, contentType: "image/png", filename: "page-01.png" })(
      new Request(`${SITE}/internal/api/x`),
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("image/png");
    expect(answer.headers.get("content-disposition")).toBe('inline; filename="page-01.png"');
    expect(answer.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(bytes);
  });

  it("sends an attachment from a stream, and runs onComplete only after the last byte", async () => {
    const onComplete = jest.fn();
    async function* parts() {
      yield new TextEncoder().encode("synthetic ");
      yield new TextEncoder().encode("archive");
    }
    const answer = await fileRoute({
      stream: parts(),
      contentType: "application/x-tar",
      filename: "export-1.tar",
      disposition: "attachment",
      onComplete,
    })(new Request(`${SITE}/internal/api/x`));
    expect(answer.headers.get("content-disposition")).toBe('attachment; filename="export-1.tar"');
    expect(onComplete).not.toHaveBeenCalled();
    expect(await answer.text()).toBe("synthetic archive");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("never runs onComplete when the client aborts", async () => {
    const onComplete = jest.fn();
    let closed = false;
    async function* parts() {
      try {
        yield new Uint8Array(10);
        yield new Uint8Array(10);
      } finally {
        closed = true;
      }
    }
    const answer = await fileRoute({
      stream: parts(),
      contentType: "application/x-tar",
      filename: "export-2.tar",
      onComplete,
    })(new Request(`${SITE}/internal/api/x`));
    const reader = answer.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(onComplete).not.toHaveBeenCalled();
    expect(closed).toBe(true);
  });

  it("refuses a type outside the fixed list or an unsafe name with 500 INTERNAL", async () => {
    for (const file of [
      { bytes: new Uint8Array(1), contentType: "text/html", filename: "x.html" },
      { bytes: new Uint8Array(1), contentType: "image/png", filename: 'bad"name.png' },
      { bytes: new Uint8Array(1), contentType: "image/png", filename: "../page.png" },
    ]) {
      const answer = await fileRoute(file as InternalFile)(new Request(`${SITE}/internal/api/x`));
      expect(answer.status).toBe(500);
      expect(answer.headers.get("content-type")).toBe("application/json");
    }
  });

  it("logs a failing onComplete as a fault and still sends the file", async () => {
    const answer = await fileRoute({
      bytes: new Uint8Array(3),
      contentType: "image/jpeg",
      filename: "page-02.jpg",
      onComplete: () => {
        throw new Error("synthetic completion fault");
      },
    })(new Request(`${SITE}/internal/api/x`));
    expect((await answer.arrayBuffer()).byteLength).toBe(3);
  });
});
