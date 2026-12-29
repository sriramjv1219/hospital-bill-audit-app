// family-ui code generation Step 45 (NFR8.5, NFR3.2; BR1.5; security design section 9; NFR Design
// R-08; Infrastructure Design R-07 and R-12): the return check's five classes and its retry
// schedule on fake timers, and the R-12 resend rule in the upload engine. Synthetic files only.
import { FamilyError } from "@/units/family-ui/api/errors";
import type { GuardedFile } from "@/units/family-ui/api/guards";
import type { ApiCall } from "@/units/family-ui/api/api";
import {
  OFFLINE_RECHECK_MS,
  RETRY_DELAYS_MS,
  RETRY_EVERY_MS,
  ReturnCheck,
  UNANSWERED_TEXT_MS,
  type CoverState,
  type ReturnCheckDeps,
} from "@/units/family-ui/journey/returnCheck";
import type { SameResult } from "@/units/family-ui/journey/sameCheck";
import { UploadEngine } from "@/units/family-ui/upload/UploadEngine";
import type { FileRowModel } from "@/units/family-ui/upload/fileStatus";
import { FakeServer, fakeFile } from "../upload/fakeServer";

type StatusAnswer = "ok" | FamilyError;

interface Harness {
  readonly check: ReturnCheck;
  readonly deps: ReturnCheckDeps;
  readonly covers: CoverState[];
  readonly events: string[];
  status: StatusAnswer[];
  same: SameResult[];
  online: boolean;
  visible: boolean;
}

function harness(status: StatusAnswer[], same: SameResult[] = [{ verdict: "same" }]): Harness {
  const h = { covers: [] as CoverState[], events: [] as string[], status, same } as Harness;
  h.online = true;
  h.visible = true;
  const take = <T>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
  const deps: ReturnCheckDeps = {
    readStatus: jest.fn(async () => {
      const answer = take(h.status);
      if (answer !== "ok") throw answer;
    }),
    sameCheck: jest.fn(async () => take(h.same)),
    isOnline: () => h.online,
    isVisible: () => h.visible,
    setCover: (c) => h.covers.push(c),
    showOffline: () => h.events.push("offline"),
    onSame: () => h.events.push("same"),
    onEnded: () => h.events.push("ended"),
    onOther: () => h.events.push("other"),
    onUnproven: (files) => h.events.push(`unproven:${files.length}`),
  };
  Object.assign(h, { deps, check: new ReturnCheck(deps) });
  return h;
}

const lastCover = (h: Harness) => h.covers[h.covers.length - 1];

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

async function advance(ms: number): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms);
  await flush();
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("the five classes", () => {
  it("same: the cover lifts and nothing else happens", async () => {
    const h = harness(["ok"], [{ verdict: "same" }]);
    h.check.start();
    expect(lastCover(h)).toBe("checking");
    await flush();
    expect(lastCover(h)).toBeUndefined();
    expect(h.events).toEqual(["same"]);
    await advance(RETRY_EVERY_MS * 2);
    expect(h.deps.readStatus).toHaveBeenCalledTimes(1);
  });

  it("ended: a 401 from the status read ends the tab; the cover stays", async () => {
    const h = harness([new FamilyError("SESSION_INVALID", 401)]);
    h.check.start();
    await flush();
    expect(h.events).toEqual(["ended"]);
    expect(lastCover(h)).toBe("checking");
    expect(h.deps.sameCheck).not.toHaveBeenCalled();
  });

  it("ended and other from the same-check read; the cover stays", async () => {
    const ended = harness(["ok"], [{ verdict: "ended" }]);
    ended.check.start();
    await flush();
    expect(ended.events).toEqual(["ended"]);
    const other = harness(["ok"], [{ verdict: "other" }]);
    other.check.start();
    await flush();
    expect(other.events).toEqual(["other"]);
    expect(lastCover(other)).toBe("checking");
  });

  it("unproven: hands the fresh files to the caller", async () => {
    const files: GuardedFile[] = [
      { fileId: "f-1", uploadState: "complete", sizeBytes: 1, documentType: "final-bill" },
    ];
    const h = harness(["ok"], [{ verdict: "unproven", files }]);
    h.check.start();
    await flush();
    expect(h.events).toEqual(["unproven:1"]);
  });

  it("offline (navigator.onLine false): lifts at once with the message and sends nothing", async () => {
    const h = harness(["ok"]);
    h.online = false;
    h.check.start();
    await flush();
    expect(lastCover(h)).toBeUndefined();
    expect(h.events).toEqual(["offline"]);
    expect(h.deps.readStatus).not.toHaveBeenCalled();
  });

  it("offline (a network failure): re-runs every 30 s while visible and on `online`", async () => {
    const h = harness([new FamilyError("NETWORK")]);
    h.check.start();
    await flush();
    expect(h.events).toEqual(["offline"]);
    await advance(OFFLINE_RECHECK_MS);
    expect(h.deps.readStatus).toHaveBeenCalledTimes(2);
    h.status = ["ok"];
    h.check.online();
    await flush();
    expect(h.events).toEqual(["offline", "offline", "same"]);
  });

  it("no answer: the cover stays and its text changes after 5 s", async () => {
    const h = harness([new FamilyError("STORE_UNAVAILABLE", 503)]);
    h.check.start();
    await flush();
    expect(lastCover(h)).toBe("checking");
    await advance(UNANSWERED_TEXT_MS);
    expect(lastCover(h)).toBe("unanswered");
    expect(h.events).toEqual([]);
  });

  it("a status 403 is no answer, not 'other' (only the uploads read's 403 is)", async () => {
    const h = harness([new FamilyError("GATE_NOT_PASSED", 403)]);
    h.check.start();
    await flush();
    expect(h.events).toEqual([]);
    expect(h.deps.sameCheck).not.toHaveBeenCalled();
  });
});

describe("the retry schedule after no answer", () => {
  it("retries after 10, 20 and 40 s, then every 60 s, and lifts on the first 200", async () => {
    const h = harness([new FamilyError("RATE_LIMITED", 429)]);
    h.check.start();
    await flush();
    const calls = () => (h.deps.readStatus as jest.Mock).mock.calls.length;
    expect(calls()).toBe(1);
    await advance(RETRY_DELAYS_MS[0] - 1);
    expect(calls()).toBe(1);
    await advance(1);
    expect(calls()).toBe(2);
    await advance(RETRY_DELAYS_MS[1]);
    expect(calls()).toBe(3);
    await advance(RETRY_DELAYS_MS[2]);
    expect(calls()).toBe(4);
    await advance(RETRY_EVERY_MS);
    expect(calls()).toBe(5);
    h.status = ["ok"];
    await advance(RETRY_EVERY_MS);
    expect(calls()).toBe(6);
    expect(lastCover(h)).toBeUndefined();
    await advance(RETRY_EVERY_MS * 3);
    expect(calls()).toBe(6);
  });

  it("'Try again' runs the whole check at once", async () => {
    const h = harness([new FamilyError("INTERNAL", 500), "ok"]);
    h.check.start();
    await flush();
    h.check.tryAgain();
    await flush();
    expect(h.deps.readStatus).toHaveBeenCalledTimes(2);
    expect(h.events).toEqual(["same"]);
  });

  it("retries only while visible, and a hide stops everything", async () => {
    const h = harness([new FamilyError("INTERNAL", 500)]);
    h.check.start();
    await flush();
    h.visible = false;
    await advance(RETRY_DELAYS_MS[0]);
    expect(h.deps.readStatus).toHaveBeenCalledTimes(1);
    h.check.stop();
    await advance(RETRY_EVERY_MS * 5);
    expect(h.deps.readStatus).toHaveBeenCalledTimes(1);
  });

  it("drops an answer that arrives after a new start", async () => {
    let release!: () => void;
    const h = harness(["ok"], [{ verdict: "other" }]);
    (h.deps.readStatus as jest.Mock).mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    h.check.start();
    h.check.start();
    h.same = [{ verdict: "same" }];
    await flush();
    release();
    await flush();
    expect(h.events).toEqual(["same"]);
  });
});

describe("R-08 step 3: no answer after an offline lift raises the cover again", () => {
  it("re-raises with the 'can't check' text, then the retries apply", async () => {
    const h = harness([new FamilyError("NETWORK"), new FamilyError("STORE_UNAVAILABLE", 503)]);
    h.check.start();
    await flush();
    expect(lastCover(h)).toBeUndefined();
    h.check.online();
    await flush();
    expect(lastCover(h)).toBe("unanswered");
    h.status = ["ok"];
    await advance(RETRY_DELAYS_MS[0]);
    expect(lastCover(h)).toBeUndefined();
    expect(h.events).toEqual(["offline", "same"]);
  });
});

describe("R-12: only never-announced files are kept and sent again", () => {
  it("drops announced files (complete or not), keeps the local one, sends nothing old", async () => {
    jest.useRealTimers();
    const server = new FakeServer();
    let heldPatches = 0;
    const call = (async (method: string, path: string, options?: unknown) => {
      // The second file's chunk is held back: announced, never completed.
      if (method === "PATCH" && path === "/api/uploads/file-2") {
        heldPatches += 1;
        return new Promise(() => undefined);
      }
      return (server.call as (m: string, p: string, o?: unknown) => Promise<unknown>)(
        method,
        path,
        options,
      );
    }) as ApiCall;
    let releaseHash!: (sha: string) => void;
    let hashCalls = 0;
    const rows: (readonly FileRowModel[])[] = [];
    const engine = new UploadEngine({
      onChange: (r) => rows.push(r),
      call,
      hash: async (file) => {
        hashCalls += 1;
        if ((file as { name?: string }).name === "local.pdf" && hashCalls <= 3) {
          return new Promise<string>((resolve) => (releaseHash = resolve));
        }
        return "a".repeat(64);
      },
      randomKey: () => "group-key-1",
    });
    engine.add([fakeFile("done.pdf", 100), fakeFile("held.pdf", 100), fakeFile("local.pdf", 100)]);
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 2000 && !check(); i += 1) await new Promise((r) => setTimeout(r, 0));
      expect(check()).toBe(true);
    };
    await until(() => engine.rows.find((r) => r.name === "done.pdf")?.status.kind === "done");
    await until(() => heldPatches > 0);
    expect(engine.rows.find((r) => r.name === "local.pdf")?.status.kind).toBe("hashing");

    // A new session: the server forgets the old files and lists one of its own.
    server.listing.splice(0, server.listing.length, {
      fileId: "file-new",
      uploadState: "complete",
      sizeBytes: 5,
      documentType: "final-bill",
    });
    const before = server.sent.length;
    const dropped = engine.keepOnlyUnannounced();
    expect(dropped).toBe(true);
    expect(engine.rows.map((r) => r.name)).toEqual(["local.pdf"]);
    expect(engine.rows[0]!.fileId).toBeUndefined();
    engine.applyListing([...server.listing]);
    // The old hash finishing late changes nothing: its send was stopped.
    releaseHash("b".repeat(64));
    await until(() => engine.rows.find((r) => r.name === "local.pdf")?.status.kind === "done");
    const after = server.sent.slice(before);
    for (const sent of after) {
      expect(sent.path).not.toMatch(/file-1|file-2/);
    }
    // The local file was announced to the new session from the start.
    expect(after.filter((s) => s.method === "POST" && s.path === "/api/uploads")).toHaveLength(1);
    expect(engine.rows.map((r) => r.fileId).sort()).toEqual(["file-3", "file-new"]);
  });

  it("answers false when nothing announced was dropped", () => {
    const engine = new UploadEngine({
      onChange: () => undefined,
      call: new FakeServer().call,
      hash: () => new Promise(() => undefined),
    });
    engine.add([fakeFile("local.pdf", 100)]);
    expect(engine.keepOnlyUnannounced()).toBe(false);
    expect(engine.rows).toHaveLength(1);
  });
});
