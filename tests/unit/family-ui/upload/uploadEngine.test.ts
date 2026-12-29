// family-ui code generation Step 24 (NFR11.8, NFR8.6; BR4.2 to BR4.8; W6, W7): the upload engine
// against a fake of the C1 upload routes. Synthetic files only; no name is ever logged.
import type { FileRowModel } from "@/units/family-ui/upload/fileStatus";
import {
  CHUNK_BYTES,
  MAX_IN_FLIGHT,
  RATE_LIMIT_WAIT_MS,
  RETRY_DELAYS_MS,
  UploadEngine,
  announcedName,
  isPhoto,
  mediaTypeOf,
  newGroupingKey,
  statusOfListed,
} from "@/units/family-ui/upload/UploadEngine";
import { FakeServer, fakeFile } from "./fakeServer";

interface Harness {
  readonly server: FakeServer;
  readonly engine: UploadEngine;
  readonly changes: { rows: readonly FileRowModel[]; knowsAll: boolean }[];
  readonly events: string[];
}

function harness(hash: (f: unknown) => Promise<string> = async () => "a".repeat(64)): Harness {
  const server = new FakeServer();
  const changes: Harness["changes"] = [];
  const events: string[] = [];
  const engine = new UploadEngine({
    onChange: (rows, knowsAll) => changes.push({ rows, knowsAll }),
    onFileId: (c) => events.push(c.added ? `added:${c.added}` : `removed:${c.removed}`),
    onCompleted: () => events.push("completed"),
    onGateClosed: () => events.push("gate"),
    onStageRequired: () => events.push("stage"),
    onStatus: (row) => events.push(`status:${row.status.kind}`),
    call: server.call,
    hash,
    randomKey: () => "group-key-1",
  });
  return { server, engine, changes, events };
}

/** Lets every pending promise run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error("condition not reached");
}

afterEach(() => {
  jest.useRealTimers();
});

describe("the engine's small helpers", () => {
  it("makes a 22-character URL-safe grouping key", () => {
    const key = newGroupingKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newGroupingKey()).not.toBe(key);
  });

  it("announces a known media type and a generic one otherwise", () => {
    expect(mediaTypeOf(fakeFile("a.pdf", 1))).toBe("application/pdf");
    expect(mediaTypeOf(fakeFile("a", 1, ""))).toBe("application/octet-stream");
    expect(mediaTypeOf(fakeFile("a", 1, "Image/JPEG"))).toBe("application/octet-stream");
  });

  it("announces a name of 1 to 255 characters", () => {
    expect(announcedName(fakeFile("  ", 1))).toBe("document");
    expect(announcedName({ ...fakeFile("x", 1), name: undefined })).toBe("document");
    expect(announcedName(fakeFile("b".repeat(300), 1))).toHaveLength(255);
  });

  it("tells a photo from a PDF", () => {
    expect(isPhoto(fakeFile("p.jpg", 1, "image/jpeg"))).toBe(true);
    expect(isPhoto(fakeFile("b.pdf", 1))).toBe(false);
  });

  it.each([
    ["announced", { kind: "unfinished" }],
    ["receiving", { kind: "unfinished" }],
    ["splitting", { kind: "splitting" }],
    ["locked", { kind: "locked" }],
    ["complete", { kind: "done", pages: 3, type: "final-bill" }],
    ["released", { kind: "released", pages: 3, type: "final-bill" }],
    ["refused", { kind: "refused", code: "FILE_DAMAGED" }],
    ["removed", { kind: "refused", code: "NOT_FOUND" }],
  ] as const)("draws a listed %s file as %j", (uploadState, status) => {
    expect(
      statusOfListed({
        fileId: "f",
        uploadState,
        sizeBytes: 1,
        documentType: "final-bill",
        pageCount: 3,
      }),
    ).toEqual(status);
  });

  it("keeps a file this tab still sends, and the attempts left of a locked file", () => {
    const listed = { fileId: "f", sizeBytes: 1, documentType: "x" } as const;
    expect(
      statusOfListed({ ...listed, uploadState: "receiving" }, { kind: "sending", percent: 40 }),
    ).toEqual({
      kind: "sending",
      percent: 40,
    });
    expect(statusOfListed({ ...listed, uploadState: "locked", attemptsLeft: 2 })).toEqual({
      kind: "locked",
      attemptsLeft: 2,
    });
    expect(
      statusOfListed({ ...listed, uploadState: "refused", refusalCode: "UNSUPPORTED_FORMAT" }),
    ).toEqual({
      kind: "refused",
      code: "UNSUPPORTED_FORMAT",
    });
  });
});

describe("sending a file", () => {
  it("hashes, announces, sends each 4 MiB chunk in order and completes (happy path)", async () => {
    const { server, engine, events } = harness();
    const size = CHUNK_BYTES * 2 + 10;
    const key = engine.add([fakeFile("synthetic-bill.pdf", size)]);
    expect(key).toBe("group-key-1");
    await until(() => events.includes("completed"));

    const announce = server.calls("POST", "/api/uploads")[0]!;
    expect(announce.path).toBe("/api/uploads");
    expect(announce.options?.body).toEqual({
      fileName: "synthetic-bill.pdf",
      sizeBytes: size,
      sha256: "a".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "group-key-1",
    });
    const patches = server.calls("PATCH");
    expect(
      patches.map((p) => (p.options?.headers as Record<string, string>)["Upload-Offset"]),
    ).toEqual(["0", String(CHUNK_BYTES), String(CHUNK_BYTES * 2)]);
    expect(server.calls("POST", "/api/uploads/file-1/complete")).toHaveLength(1);
    expect(events).toContain("added:file-1");
    const row = engine.rows[0]!;
    expect(row.status).toEqual({ kind: "done", pages: 2, type: "final-bill" });
    expect(row.documentType).toBe("final-bill");
    expect(events.filter((e) => e.startsWith("status:"))).toEqual([
      "status:hashing",
      "status:sending",
      "status:done",
    ]);
  });

  it("sends a retaken page with the page it replaces and does not count it", async () => {
    const { server, engine, events } = harness();
    engine.add([fakeFile("retake.jpg", 10, "image/jpeg")], {
      replacesPageId: "page-9",
      groupingKey: "g",
    });
    await until(() => events.includes("completed"));
    expect(server.calls("POST", "/api/uploads")[0]!.options?.body).toMatchObject({
      replacesPageId: "page-9",
      groupingKey: "g",
      mediaType: "image/jpeg",
    });
  });

  it("refuses a file over 25,000,000 bytes without sending anything", () => {
    const { server, engine } = harness();
    engine.add([fakeFile("big.pdf", 25_000_001)]);
    expect(engine.rows[0]!.status).toEqual({ kind: "refused", code: "LIMIT_FILE_SIZE" });
    expect(server.sent).toHaveLength(0);
  });

  it("refuses the 21st counted file but not a replacement", () => {
    const { engine } = harness(() => new Promise(() => undefined));
    engine.add(Array.from({ length: 21 }, (_, i) => fakeFile(`f${i}.pdf`, 1)));
    expect(engine.rows.filter((r) => r.status.kind === "refused")).toHaveLength(1);
    engine.add([fakeFile("retake.jpg", 1, "image/jpeg")], { replacesPageId: "p" });
    expect(engine.rows.at(-1)!.status.kind).toBe("queued");
  });

  it("keeps at most three files in flight", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { engine } = harness(async () => {
      await gate;
      return "b".repeat(64);
    });
    engine.add([1, 2, 3, 4, 5].map((n) => fakeFile(`f${n}.pdf`, 1)));
    await settle();
    expect(engine.rows.filter((r) => r.status.kind === "hashing")).toHaveLength(MAX_IN_FLIGHT);
    expect(engine.rows.filter((r) => r.status.kind === "queued")).toHaveLength(2);
    release();
  });

  it("marks the row failed when hashing fails", async () => {
    const { engine, events } = harness(async () => {
      throw new Error("read failed");
    });
    engine.add([fakeFile("f.pdf", 1)]);
    await until(() => events.includes("status:failed"));
    expect(engine.rows[0]!.status).toEqual({ kind: "failed" });
  });
});

describe("resends (BR4.5)", () => {
  it("resends a 503 after 1, 2, 4 and 8 s and then pauses the file", async () => {
    jest.useFakeTimers();
    const { server, engine, events } = harness();
    const unavailable = { code: "INTERNAL", status: 503 } as const;
    server.fail(
      "POST /api/uploads",
      unavailable,
      unavailable,
      unavailable,
      unavailable,
      unavailable,
    );
    engine.add([fakeFile("f.pdf", 1)]);
    await jest.advanceTimersByTimeAsync(0);
    expect(server.calls("POST", "/api/uploads")).toHaveLength(1);
    for (const [i, delay] of RETRY_DELAYS_MS.entries()) {
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(server.calls("POST", "/api/uploads")).toHaveLength(i + 1);
      await jest.advanceTimersByTimeAsync(1);
      expect(server.calls("POST", "/api/uploads")).toHaveLength(i + 2);
    }
    expect(engine.rows[0]!.status).toEqual({ kind: "paused" });
    expect(events).toContain("status:paused");
  });

  it("goes on after a network failure that recovers", async () => {
    jest.useFakeTimers();
    const { server, engine, events } = harness();
    server.fail("PATCH /api/uploads/", { code: "NETWORK" });
    engine.add([fakeFile("f.pdf", 5)]);
    await jest.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    await jest.advanceTimersByTimeAsync(0);
    expect(events).toContain("completed");
    expect(server.calls("PATCH")).toHaveLength(2);
  });

  it("waits 60 s after a 429 without counting it as a failure", async () => {
    jest.useFakeTimers();
    const { server, engine, events } = harness();
    const limited = { code: "RATE_LIMITED", status: 429 } as const;
    server.fail("POST /api/uploads", limited, limited, limited, limited, limited);
    engine.add([fakeFile("f.pdf", 1)]);
    await jest.advanceTimersByTimeAsync(RATE_LIMIT_WAIT_MS * 5 - 1);
    expect(server.calls("POST", "/api/uploads")).toHaveLength(5);
    await jest.advanceTimersByTimeAsync(1);
    await jest.advanceTimersByTimeAsync(0);
    expect(events).toContain("completed");
  });

  it("continues a paused file from the server's offset on retry and on resumeAll", async () => {
    jest.useFakeTimers();
    const { server, engine, events } = harness();
    const down = { code: "TIMEOUT" } as const;
    server.fail("PATCH /api/uploads/", down, down, down, down, down);
    engine.add([fakeFile("f.pdf", CHUNK_BYTES + 5)]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(engine.rows[0]!.status.kind).toBe("paused");
    server.offsets.set("file-1", CHUNK_BYTES);
    engine.retry(engine.rows[0]!.localKey);
    await jest.advanceTimersByTimeAsync(0);
    expect(events).toContain("completed");
    const last = server.calls("PATCH").at(-1)!;
    expect((last.options?.headers as Record<string, string>)["Upload-Offset"]).toBe(
      String(CHUNK_BYTES),
    );

    const second = harness();
    second.server.fail("POST /api/uploads", down, down, down, down, down);
    second.engine.add([fakeFile("g.pdf", 1)]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(second.engine.rows[0]!.status.kind).toBe("paused");
    second.engine.resumeAll();
    await jest.advanceTimersByTimeAsync(0);
    expect(second.events).toContain("completed");
  });

  it("follows an offset mismatch with HEAD and sends from the server's offset", async () => {
    const { server, engine, events } = harness();
    server.fail("PATCH /api/uploads/", { code: "UPLOAD_OFFSET_MISMATCH", status: 409 });
    engine.add([fakeFile("f.pdf", 8)]);
    await until(() => events.includes("completed"));
    expect(server.calls("HEAD")).toHaveLength(2);
  });

  it("sends the whole file again once after a checksum mismatch, then refuses it", async () => {
    const { server, engine, events } = harness();
    const mismatch = { code: "CHECKSUM_MISMATCH", status: 422 } as const;
    server.fail("POST /api/uploads/file-1/complete", mismatch, mismatch);
    engine.add([fakeFile("f.pdf", 8)]);
    await until(() => events.includes("status:refused"));
    expect(server.calls("PATCH")).toHaveLength(2);
    expect(engine.rows[0]!.status).toEqual({ kind: "refused", code: "CHECKSUM_MISMATCH" });
    expect(events).not.toContain("completed");
  });
});

describe("settled refusals", () => {
  it.each([
    ["GATE_NOT_PASSED", 403, "paused", "gate"],
    ["BILL_STAGE_REQUIRED", 409, "paused", "stage"],
    ["SESSION_INVALID", 401, "paused", undefined],
    ["UNSUPPORTED_FORMAT", 415, "refused", undefined],
  ] as const)("a %s on announce makes the row %s", async (code, status, kind, event) => {
    const { server, engine, events } = harness();
    server.fail("POST /api/uploads", { code, status });
    engine.add([fakeFile("f.pdf", 1)]);
    await until(() => events.includes(`status:${kind}`));
    if (event) expect(events).toContain(event);
    expect(server.calls("POST", "/api/uploads")).toHaveLength(1);
  });

  it("locks a password-protected PDF and reads the listing", async () => {
    const { server, engine, events } = harness();
    server.fail("POST /api/uploads/file-1/complete", { code: "PASSWORD_REQUIRED", status: 422 });
    engine.add([fakeFile("f.pdf", 1)]);
    await until(() => events.includes("status:locked"));
    await until(() => server.calls("GET", "/api/uploads").length > 0);
  });
});

describe("unlock, remove, listing and reset", () => {
  async function lockedRow(h: Harness): Promise<string> {
    h.server.fail("POST /api/uploads/file-1/complete", { code: "PASSWORD_REQUIRED", status: 422 });
    h.engine.add([fakeFile("f.pdf", 1)]);
    await until(() => h.events.includes("status:locked"));
    await settle();
    Object.assign(h.server.listing[0]!, { uploadState: "locked", attemptsLeft: 2 });
    return h.engine.rows[0]!.localKey;
  }

  it("sends the password once and marks the row done", async () => {
    const h = harness();
    const key = await lockedRow(h);
    h.server.answers.set("GET /api/uploads", () => ({
      files: [{ ...h.server.listing[0]!, uploadState: "complete", pageCount: 4 }],
    }));
    expect(await h.engine.unlock(key, "synthetic-pass")).toBe("unlocked");
    expect(h.server.calls("POST", "/api/uploads/file-1/password")[0]!.options?.body).toEqual({
      password: "synthetic-pass",
    });
    expect(h.engine.rows[0]!.status).toEqual({ kind: "done", pages: 4, type: "unclassified-bill" });
    expect(h.events).toContain("completed");
  });

  it("answers wrong with the attempts left read again, and used when none are left", async () => {
    const h = harness();
    const key = await lockedRow(h);
    h.server.fail("POST /api/uploads/file-1/password", { code: "PASSWORD_WRONG", status: 422 });
    expect(await h.engine.unlock(key, "nope")).toBe("wrong");
    expect(h.engine.rows[0]!.status).toEqual({ kind: "locked", attemptsLeft: 2 });
    h.server.fail("POST /api/uploads/file-1/password", {
      code: "PASSWORD_ATTEMPTS_USED",
      status: 422,
    });
    expect(await h.engine.unlock(key, "nope")).toBe("used");
    expect(h.engine.rows[0]!.status).toEqual({ kind: "refused", code: "PASSWORD_ATTEMPTS_USED" });
    h.server.fail("POST /api/uploads/file-1/password", { code: "NETWORK" });
    expect(await h.engine.unlock(key, "x")).toBe("failed");
    expect(await h.engine.unlock("no-such-row", "x")).toBe("failed");
  });

  it("removes a known file with DELETE and keeps the row when that fails", async () => {
    const h = harness();
    h.engine.add([fakeFile("f.pdf", 1)]);
    await until(() => h.events.includes("completed"));
    const key = h.engine.rows[0]!.localKey;
    h.server.fail("DELETE /api/uploads/file-1", { code: "NETWORK" });
    expect(await h.engine.remove(key)).toBe("NETWORK");
    expect(h.engine.rows).toHaveLength(1);
    expect(await h.engine.remove(key)).toBeUndefined();
    expect(h.engine.rows).toHaveLength(0);
    expect(h.events).toContain("removed:file-1");
    expect(await h.engine.remove("gone")).toBeUndefined();
  });

  it("draws a file it did not add and no longer knows every file (reload)", () => {
    const h = harness();
    h.engine.applyListing([
      {
        fileId: "old-1",
        uploadState: "complete",
        sizeBytes: 9,
        documentType: "pharmacy-bill",
        documentId: "d1",
        pageCount: 1,
      },
      { fileId: "old-2", uploadState: "removed", sizeBytes: 9, documentType: "x" },
    ]);
    expect(h.engine.knowsAllFiles).toBe(false);
    expect(h.engine.rows).toHaveLength(1);
    expect(h.engine.rows[0]).toMatchObject({ fileId: "old-1", documentId: "d1", announced: true });
    expect(h.changes.at(-1)!.knowsAll).toBe(false);
    h.engine.applyListing([]);
    expect(h.engine.rows).toHaveLength(0);
  });

  it("answers false when the listing cannot be read", async () => {
    const h = harness();
    h.server.fail("GET /api/uploads", { code: "NETWORK" });
    expect(await h.engine.refresh()).toBe(false);
  });

  it("reset stops every send and forgets every row", async () => {
    jest.useFakeTimers();
    const h = harness();
    h.server.fail("POST /api/uploads", { code: "NETWORK" });
    h.engine.add([fakeFile("f.pdf", 1)]);
    await jest.advanceTimersByTimeAsync(0);
    h.engine.reset();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(h.engine.rows).toHaveLength(0);
    expect(h.server.calls("POST", "/api/uploads")).toHaveLength(1);
    expect(h.engine.knowsAllFiles).toBe(true);
  });

  it("passes events to the screen's handlers until they are removed", async () => {
    const h = harness();
    const seen: string[] = [];
    const remove = h.engine.setHandlers({
      completed: () => seen.push("completed"),
      status: (row) => seen.push(row.status.kind),
      gateClosed: () => seen.push("gate"),
      stageRequired: () => seen.push("stage"),
    });
    h.server.fail("POST /api/uploads", { code: "GATE_NOT_PASSED", status: 403 });
    h.engine.add([fakeFile("a.pdf", 1)]);
    await until(() => seen.includes("gate"));
    h.server.fail("POST /api/uploads", { code: "BILL_STAGE_REQUIRED", status: 409 });
    h.engine.add([fakeFile("b.pdf", 1)]);
    await until(() => seen.includes("stage"));
    h.engine.add([fakeFile("c.pdf", 1)]);
    await until(() => seen.includes("completed"));
    remove();
    const count = seen.length;
    h.engine.add([fakeFile("d.pdf", 1)]);
    await until(() => h.events.filter((e) => e === "completed").length === 2);
    expect(seen).toHaveLength(count);
    const other = h.engine.setHandlers({});
    remove();
    other();
  });

  it("treats a re-chosen unfinished file as the same row", async () => {
    const h = harness();
    h.engine.applyListing([
      { fileId: "file-1", uploadState: "receiving", sizeBytes: 1, documentType: "x" },
    ]);
    expect(h.engine.rows[0]!.status.kind).toBe("unfinished");
    h.server.listing.length = 0;
    h.engine.add([fakeFile("again.pdf", 1)]);
    await until(() => h.events.includes("completed"));
    expect(h.engine.rows.filter((r) => r.fileId === "file-1")).toHaveLength(1);
  });
});
