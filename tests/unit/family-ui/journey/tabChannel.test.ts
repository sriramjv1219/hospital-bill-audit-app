// family-ui code generation Step 44 (NFR8.6; BR2.10; FD R-17; security design section 10): the
// tab channel's posting and acting rules over a fake channel. No message carries data.
import {
  TAB_CHANNEL,
  isTabMessage,
  openTabChannel,
  postOn401,
  reactionTo,
  type ChannelLike,
} from "@/units/family-ui/journey/tabChannel";

class FakeChannel implements ChannelLike {
  static all: FakeChannel[] = [];
  readonly posted: unknown[] = [];
  closed = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
    for (const other of FakeChannel.all) {
      if (other !== this && other.name === this.name && !other.closed) {
        other.onmessage?.({ data: message } as MessageEvent);
      }
    }
  }
  close(): void {
    this.closed = true;
  }
}

beforeEach(() => {
  FakeChannel.all = [];
});

const make = (name: string) => new FakeChannel(name);

describe("the two messages", () => {
  it("accepts only the two literal strings", () => {
    expect(isTabMessage("ended")).toBe(true);
    expect(isTabMessage("check-session")).toBe(true);
    for (const other of ["END", "ended ", { kind: "ended" }, 1, null, undefined, ["ended"]]) {
      expect(isTabMessage(other)).toBe(false);
    }
  });

  it("acts only in a tab holding check data", () => {
    expect(reactionTo("ended", true)).toBe("end");
    expect(reactionTo("check-session", true)).toBe("check-session");
    expect(reactionTo("ended", false)).toBe("ignore");
    expect(reactionTo("check-session", false)).toBe("ignore");
    expect(reactionTo({ data: "x" }, true)).toBe("ignore");
  });

  it("posts check-session on a 401 only from a tab holding check data", () => {
    expect(postOn401(true)).toBe("check-session");
    expect(postOn401(false)).toBeUndefined();
  });
});

describe("openTabChannel", () => {
  it("uses the hbc-family channel and delivers only the two strings", () => {
    const heard: string[] = [];
    const a = openTabChannel((m) => heard.push(m), make);
    const b = openTabChannel(() => undefined, make);
    expect(FakeChannel.all.map((c) => c.name)).toEqual([TAB_CHANNEL, TAB_CHANNEL]);
    b.post("ended");
    b.post("check-session");
    // A foreign sender on the same channel: ignored.
    FakeChannel.all[1]!.postMessage({ report: "synthetic" });
    FakeChannel.all[1]!.postMessage("something-else");
    expect(heard).toEqual(["ended", "check-session"]);
    a.close();
  });

  it("refuses to post anything but the two strings, so no data can be posted", () => {
    const tab = openTabChannel(() => undefined, make);
    expect(() => tab.post("report" as never)).toThrow(TypeError);
    expect(FakeChannel.all[0]!.posted).toEqual([]);
    tab.post("ended");
    expect(FakeChannel.all[0]!.posted).toEqual(["ended"]);
  });

  it("stops hearing once closed", () => {
    const heard: string[] = [];
    const a = openTabChannel((m) => heard.push(m), make);
    const b = openTabChannel(() => undefined, make);
    a.close();
    b.post("ended");
    expect(heard).toEqual([]);
    expect(FakeChannel.all[0]!.closed).toBe(true);
  });

  it("does nothing where the browser has no channel", () => {
    const tab = openTabChannel(
      () => undefined,
      () => undefined,
    );
    expect(() => tab.post("ended")).not.toThrow();
    expect(() => tab.close()).not.toThrow();
  });
});
