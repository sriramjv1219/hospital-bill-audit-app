// The multi-tab channel (family-ui code generation Step 44; NFR8.6; BR2.10; FD R-17; security design
// section 10). One `BroadcastChannel("hbc-family")` per tab. It posts and accepts only two literal
// strings, "ended" and "check-session"; any other message is ignored and no message carries data.
//
// Who posts: a tab that ends the check by the family's own action (Discard, Finish, "Start a new
// check") posts "ended" once its ending call has answered; a tab that gets a 401 posts
// "check-session" only when its store holds check data. A tab ending because of a message, or
// because of the missed-message check, never posts.
//
// Who acts: a tab holding check data ends itself on "ended"; on "check-session" it reads the
// session status and ends only on a 401, so a late 401 from a request sent with a replaced cookie
// cannot end a tab that holds the new check. A tab with no check data ignores both.

/** The channel's name. */
export const TAB_CHANNEL = "hbc-family";

/** The only two messages, in full. */
export const TAB_MESSAGES = ["ended", "check-session"] as const;
/** One of them. */
export type TabMessage = (typeof TAB_MESSAGES)[number];

/** True only for one of the two literal strings. */
export function isTabMessage(value: unknown): value is TabMessage {
  return typeof value === "string" && (TAB_MESSAGES as readonly string[]).includes(value);
}

/** What a tab does with a message it received. */
export type TabReaction = "end" | "check-session" | "ignore";

/** The acting rule: only a tab holding check data acts; "ended" ends it, the other checks first. */
export function reactionTo(message: unknown, holdsCheckData: boolean): TabReaction {
  if (!holdsCheckData || !isTabMessage(message)) return "ignore";
  return message === "ended" ? "end" : "check-session";
}

/** The posting rule for a 401: "check-session" only from a tab holding check data. */
export function postOn401(holdsCheckData: boolean): TabMessage | undefined {
  return holdsCheckData ? "check-session" : undefined;
}

/** A tab's end of the channel. */
export interface TabChannel {
  post(message: TabMessage): void;
  close(): void;
}

/** The part of `BroadcastChannel` the tab uses (tests give their own). */
export interface ChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

/** Makes a channel; undefined where the browser has none (the tab then simply never hears). */
export type MakeChannel = (name: string) => ChannelLike | undefined;

const makeBroadcastChannel: MakeChannel = (name) =>
  typeof BroadcastChannel === "function"
    ? (new BroadcastChannel(name) as unknown as ChannelLike)
    : undefined;

/**
 * Opens the tab's channel. `onMessage` gets only the two literal strings; nothing else passes.
 * Posting is refused for anything but the two strings, so no data can ever be posted.
 */
export function openTabChannel(
  onMessage: (message: TabMessage) => void,
  make: MakeChannel = makeBroadcastChannel,
): TabChannel {
  const channel = make(TAB_CHANNEL);
  if (channel) {
    channel.onmessage = (event: MessageEvent) => {
      if (isTabMessage(event.data)) onMessage(event.data);
    };
  }
  return {
    post(message) {
      if (!isTabMessage(message)) throw new TypeError("only the two tab messages may be posted");
      channel?.postMessage(message);
    },
    close() {
      if (channel) channel.onmessage = null;
      channel?.close();
    },
  };
}
