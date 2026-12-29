"use client";
// The family store's one holder (NFR8.1, NFR8.3; BR2.5, BR2.8, BR2.9, BR12.3; frontend-components
// section 2). Mounted by the family layout around every screen and never inside `<Activity>`, so
// its listeners keep running while Next.js keeps a page hidden. It wires the API client's 401 hook
// to `endTab("ended")`, wipes bill data on `pagehide`, and offers the listener slots that Steps 43
// to 46 fill (`pageshow`, `visibilitychange`, `online`). Nothing is written to browser storage and
// our own history state is only `null` or `{ hbcPanel: true }`. It also owns the tab's one upload
// engine (Step 24) and its one progress poll (Step 26), so both keep going while a page is hidden.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { setUnauthorisedHook } from "@/units/family-ui/api/api";
import { changeNotice } from "@/units/family-ui/report/changeNotice";
import { UploadEngine } from "@/units/family-ui/upload/UploadEngine";
import { endTab, registerStopper, type EndView } from "./endTab";
import { readProgress, type LoaderDeps } from "./loadReport";
import { INITIAL_STATE, journeyReducer, type JourneyAction, type JourneyState } from "./store";
import { useProgressPoll, type ProgressReader } from "./useProgressPoll";

/** The page events the provider listens to; screens and later steps add handlers. */
export const JOURNEY_EVENTS = ["pagehide", "pageshow", "visibilitychange", "online"] as const;
/** One of the provider's page events. */
export type JourneyEvent = (typeof JOURNEY_EVENTS)[number];
type Handler = (event: Event) => void;

/** What the provider gives its screens. */
export interface JourneyContextValue {
  readonly state: JourneyState;
  readonly dispatch: Dispatch<JourneyAction>;
  /** Ends the tab with an ending view (or `/` when the tab knew no session). */
  readonly end: (view: EndView | undefined) => void;
  /** Adds a handler to one page event; returns the function that removes it. */
  readonly listen: (event: JourneyEvent, handler: Handler) => () => void;
  /** The tab's one upload engine (Step 24). */
  readonly engine: UploadEngine;
  /** What the loaders need: the current state, read at call time, and `dispatch` (Step 26). */
  readonly loaders: LoaderDeps;
  /** One `GET /progress` into the store; the poll then runs while the job is active. */
  readonly readProgress: ProgressReader;
}

const JourneyContext = createContext<JourneyContextValue | null>(null);

/** A screen's first reads, started by the provider's first effect (in parallel with hydration). */
export type ScreenReads = (context: JourneyContextValue) => void;
const SCREEN_READS = new Map<string, ScreenReads>();

/**
 * Registers the first reads of the screen at `address` (each screen module calls it once, Steps 21
 * to 38). The provider's first effect runs them for the address it was loaded on, so they start in
 * parallel with hydration rather than after the screen's own effects. Returns the unregister call.
 */
export function registerScreenReads(address: string, reads: ScreenReads): () => void {
  SCREEN_READS.set(address, reads);
  return () => {
    if (SCREEN_READS.get(address) === reads) SCREEN_READS.delete(address);
  };
}

/** The props of the provider; `replace` is for tests (the default is `location.replace`). */
export interface JourneyProviderProps {
  readonly children: ReactNode;
  readonly replace?: (target: string) => void;
}

/** The family store's provider. Each instance holds its own state: two instances share nothing. */
export function JourneyProvider({ children, replace }: JourneyProviderProps) {
  const [state, dispatch] = useReducer(journeyReducer, INITIAL_STATE);
  const pathname = usePathname();
  const stateRef = useRef(state);
  const handlers = useRef(new Map<JourneyEvent, Set<Handler>>());

  // The latest state for the loaders and the 401 hook, updated as each render commits.
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const end = useCallback(
    (view: EndView | undefined) =>
      endTab(view, { wipe: () => dispatch({ type: "end" }), ...(replace ? { replace } : {}) }),
    [replace],
  );

  const listen = useCallback((event: JourneyEvent, handler: Handler) => {
    const set = handlers.current.get(event) ?? new Set<Handler>();
    set.add(handler);
    handlers.current.set(event, set);
    return () => {
      set.delete(handler);
    };
  }, []);

  const [engine] = useState(
    () =>
      new UploadEngine({
        onChange: (files, knowsAllFiles) =>
          dispatch({ type: "uploads", uploads: { files, knowsAllFiles } }),
        onFileId: ({ added, removed }) => {
          if (added) dispatch({ type: "file-id-added", fileId: added });
          if (removed) dispatch({ type: "file-id-removed", fileId: removed });
        },
      }),
  );
  // The loaders read the latest state at call time; a newer full report gets the change notice
  // worked out on the device (Step 32, BR6.5).
  const loaders = useMemo<LoaderDeps>(
    () => ({ getState: () => stateRef.current, dispatch, changeNotice }),
    [],
  );
  const readProgressNow = useCallback(() => readProgress(loaders), [loaders]);

  const value = useMemo(
    () => ({
      state,
      dispatch,
      end,
      listen,
      engine,
      loaders,
      readProgress: readProgressNow,
    }),
    [state, end, listen, engine, loaders, readProgressNow],
  );
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  // The first effect: the screen's first reads, for the address the tab was loaded on only (a
  // later client-side move starts its screen's own reads), then the 401 hook and the listeners.
  const readsStarted = useRef(false);
  useEffect(() => {
    if (readsStarted.current) return;
    readsStarted.current = true;
    SCREEN_READS.get(pathname)?.(valueRef.current);
  }, [pathname]);

  useEffect(() => {
    const removeHook = setUnauthorisedHook(() =>
      end(stateRef.current.sessionKnown === "none" ? undefined : "ended"),
    );
    const run = (name: JourneyEvent) => (event: Event) => {
      if (name === "pagehide") {
        // In-flight sends stop with the wipe; the server keeps what it has (BR2.9).
        engine.reset();
        dispatch({ type: "pagehide" });
      }
      if (name === "online") engine.resumeAll();
      if (name === "visibilitychange" && document.visibilityState === "hidden") {
        dispatch({ type: "visible", value: false });
      }
      for (const handler of [...(handlers.current.get(name) ?? [])]) handler(event);
    };
    const bound = JOURNEY_EVENTS.map((name) => {
      const target: EventTarget = name === "visibilitychange" ? document : window;
      const listener = run(name);
      target.addEventListener(name, listener);
      return () => target.removeEventListener(name, listener);
    });
    const removeStopper = registerStopper(() => engine.reset());
    return () => {
      removeHook();
      removeStopper();
      for (const unbind of bound) unbind();
    };
  }, [end, engine]);

  useProgressPoll(state.job, readProgressNow, listen);

  return <JourneyContext.Provider value={value}>{children}</JourneyContext.Provider>;
}

/** The store, for a component inside the family layout. */
export function useJourney(): JourneyContextValue {
  const value = useContext(JourneyContext);
  if (!value) throw new Error("useJourney() must be used inside JourneyProvider");
  return value;
}

/** The store when inside the family layout, else null (the shell's parts render in tests alone). */
export function useJourneyOptional(): JourneyContextValue | null {
  return useContext(JourneyContext);
}

/** Adds a handler to a page event for as long as the calling component is mounted. */
export function useJourneyEvent(event: JourneyEvent, handler: Handler): void {
  const { listen } = useJourney();
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  }, [handler]);
  useEffect(() => listen(event, (e) => latest.current(e)), [listen, event]);
}
