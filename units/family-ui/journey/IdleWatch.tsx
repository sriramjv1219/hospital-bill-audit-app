"use client";
// The idle watch (family-ui code generation Step 43; W23; US7.4 part; BR3.1 to BR3.7; S20 to S22).
// It reads `GET /session/status` on load, every 60 s, every 10 s once `idleSeconds` reaches 1,380
// and the session is not paused, at 30:00 and on return to view. The server's answer alone opens
// and closes the warning, so one "Keep going" in any tab closes it in every tab within 10 s. Real
// interaction (`pointerdown`, `keydown`) sends `{"kind":"interaction"}` at most once a minute;
// "Keep going" and Escape send `{"kind":"keep-going"}`. No body carries any data. A 401 goes
// through the API client's hook (BR1.4). Each status 200 also lets the provider resend a pending
// file-ID rebuild read (Infrastructure Design R-07 step 3).
import { useEffect, useRef, useState } from "react";
import { api } from "@/units/family-ui/api/api";
import { isIdleStatus } from "@/units/family-ui/api/guards";
import { registerStopper } from "./endTab";
import { IdleWarning } from "./IdleWarning";

/** The usual cadence of status reads. */
export const STATUS_EVERY_MS = 60_000;
/** The faster cadence once the session nears the warning. */
export const STATUS_NEAR_MS = 10_000;
/** From this many idle seconds (and not paused), reads run every 10 s. */
export const NEAR_FROM_S = 1_380;
/** The idle end: a read is also sent at 30:00. */
export const IDLE_END_S = 1_800;
/** Keep-alive for real interaction: at most once per this long. */
export const INTERACTION_EVERY_MS = 60_000;

/** The status the watch acts on. */
export interface IdleStatus {
  readonly idleSeconds: number;
  readonly warn: boolean;
  readonly paused: boolean;
}

/** The delay to the next status read after `status` (undefined status: a failed read). */
export function nextReadDelay(status: IdleStatus | undefined): number {
  if (!status || status.paused) return STATUS_EVERY_MS;
  const toEnd = Math.max(0, IDLE_END_S - status.idleSeconds) * 1000;
  const cadence = status.idleSeconds >= NEAR_FROM_S ? STATUS_NEAR_MS : STATUS_EVERY_MS;
  // The read at 30:00 itself; once past it, the near cadence.
  return toEnd > 0 ? Math.min(cadence, toEnd) : STATUS_NEAR_MS;
}

/** Whole minutes left before the idle end, for the warning text. */
export function minutesLeft(idleSeconds: number): number {
  return Math.max(1, Math.ceil((IDLE_END_S - idleSeconds) / 60));
}

/** The props of the watch. */
export interface IdleWatchProps {
  /** Called after every status 200 (the provider's R-07 resend and the session-known flag). */
  readonly onStatusRead?: () => void;
  /** The clock for the keep-alive throttle (tests give their own). */
  readonly now?: () => number;
}

/** The idle watch and its warning. */
export function IdleWatch({ onStatusRead, now = Date.now }: IdleWatchProps) {
  const [status, setStatus] = useState<IdleStatus | undefined>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastInteraction = useRef<number | undefined>(undefined);
  const stopped = useRef(false);
  const onRead = useRef(onStatusRead);
  useEffect(() => {
    onRead.current = onStatusRead;
  }, [onStatusRead]);

  const readRef = useRef<{ (): Promise<void> }>(async () => undefined);

  useEffect(() => {
    stopped.current = false;
    const read = async (): Promise<void> => {
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = undefined;
      let answer: IdleStatus | undefined;
      try {
        answer = (await api("GET", "/api/session/status", { guard: isIdleStatus })).value;
      } catch {
        answer = undefined;
      }
      if (stopped.current) return;
      if (answer) {
        setStatus(answer);
        onRead.current?.();
      }
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = setTimeout(() => void read(), nextReadDelay(answer));
    };
    readRef.current = read;
    void read();
    const onReturn = () => {
      if (document.visibilityState === "visible") void read();
    };
    const onInteraction = () => {
      const at = now();
      if (
        lastInteraction.current !== undefined &&
        at - lastInteraction.current < INTERACTION_EVERY_MS
      ) {
        return;
      }
      lastInteraction.current = at;
      void api("POST", "/api/session/keep-alive", { body: { kind: "interaction" } }).catch(
        () => undefined,
      );
    };
    document.addEventListener("visibilitychange", onReturn);
    document.addEventListener("pointerdown", onInteraction, true);
    document.addEventListener("keydown", onInteraction, true);
    const stop = () => {
      stopped.current = true;
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = undefined;
    };
    const unregister = registerStopper(stop);
    return () => {
      stop();
      unregister();
      document.removeEventListener("visibilitychange", onReturn);
      document.removeEventListener("pointerdown", onInteraction, true);
      document.removeEventListener("keydown", onInteraction, true);
    };
  }, [now]);

  async function keepGoing() {
    // Closed at once on this device; the status read then confirms it for every tab.
    setStatus((s) => (s ? { ...s, warn: false } : s));
    lastInteraction.current = now();
    try {
      await api("POST", "/api/session/keep-alive", { body: { kind: "keep-going" } });
    } catch {
      // The next status read shows the warning again if the session still needs it.
    }
    void readRef.current();
  }

  const open = status !== undefined && status.warn && !status.paused;
  return (
    <IdleWarning
      open={open}
      minutes={status ? minutesLeft(status.idleSeconds) : 1}
      onKeepGoing={() => void keepGoing()}
    />
  );
}
