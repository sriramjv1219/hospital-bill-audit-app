"use client";
// The family store's one holder (NFR8.1, NFR8.3, NFR8.5, NFR8.6; BR1.5, BR2.5, BR2.8 to BR2.10,
// BR12.3; frontend-components section 2; security design sections 8 to 10). Mounted by the family
// layout around every screen and never inside `<Activity>`, so its listeners keep running while
// Next.js keeps a page hidden. It wires the API client's 401 hook to the ending with the posting
// rule of the tab channel, wipes bill data on `pagehide`, and owns the session guards of Steps 43
// to 46: the idle watch, the leave prompt, the back-forward restore, the session cover and its
// return check, the missed-message check with the load-time file-ID rebuild, and the offline
// message. Nothing is written to browser storage and our own history state is only `null` or
// `{ hbcPanel: true }`. It also owns the tab's one upload engine (Step 24) and its one progress
// poll (Step 26), so both keep going while a page is hidden.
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
import { flushSync } from "react-dom";
import { usePathname } from "next/navigation";
import { api, observeAnswers, setUnauthorisedHook } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isFileListing, isIdleStatus } from "@/units/family-ui/api/guards";
import { changeNotice } from "@/units/family-ui/report/changeNotice";
import { UploadEngine } from "@/units/family-ui/upload/UploadEngine";
import { endTab, registerStopper, type EndView } from "./endTab";
import { IdleWatch } from "./IdleWatch";
import { LeaveGuard } from "./LeaveGuard";
import { readProgress, type LoaderDeps } from "./loadReport";
import { isOffline, noteOnline, resetOffline, setHeldMoveHandler, watchOffline } from "./offline";
import { RestoreGuard } from "./RestoreGuard";
import { ReturnCheck, type CoverState } from "./returnCheck";
import { listedIds, mayRecordIds, stillSameCheck } from "./sameCheck";
import { hasCheckData, reportUnsaved } from "./selectors";
import { SessionCover } from "./SessionCover";
import {
  INITIAL_STATE,
  journeyReducer,
  type JourneyAction,
  type JourneyState,
  type OfflineNotice,
} from "./store";
import { openTabChannel, postOn401, reactionTo, type TabChannel } from "./tabChannel";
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
  /** Ends the tab with an ending view (or `/` when the tab knew no session). Posts nothing. */
  readonly end: (view: EndView | undefined) => void;
  /**
   * An ending by the family's own action (Discard, Finish, "Start a new check"), once its call has
   * answered: posts "ended" to the other tabs, then ends this one (BR2.10).
   */
  readonly endByFamily: (view: EndView | undefined) => void;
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

/** The addresses that show check data: the load-time file-ID rebuild runs there (R-07 step 1). */
const BILL_DATA_ADDRESSES: ReadonlySet<string> = new Set([
  "/upload",
  "/progress",
  "/confirm",
  "/report",
  "/report/lines",
  "/report/desk-summary",
  "/report/letters",
  "/finish",
]);

/** The offline message for the current store (performance design section 8). */
export function offlineNoticeFor(state: JourneyState): OfflineNotice {
  return state.report ? "report-kept" : "work-kept";
}

function visibleNow(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * The props of the provider. `replace` and `reload` are for tests (the defaults are
 * `location.replace` and `location.reload`). `guards` turns the session guards of Steps 43 to 45
 * on (the idle watch, the restore guard, the cover with its return check and the load-time
 * rebuild); the family layout leaves it on, and the screen tests that test something else turn it
 * off so their request logs hold only their own screen's reads.
 */
export interface JourneyProviderProps {
  readonly children: ReactNode;
  readonly replace?: (target: string) => void;
  readonly reload?: () => void;
  readonly guards?: boolean;
}

/** The family store's provider. Each instance holds its own state: two instances share nothing. */
export function JourneyProvider({
  children,
  replace,
  reload,
  guards = true,
}: JourneyProviderProps) {
  const [state, dispatch] = useReducer(journeyReducer, INITIAL_STATE);
  const pathname = usePathname();
  const stateRef = useRef(state);
  const pathnameRef = useRef(pathname);
  const handlers = useRef(new Map<JourneyEvent, Set<Handler>>());
  const channel = useRef<TabChannel | undefined>(undefined);
  const [cover, setCover] = useState<CoverState>();
  const [restoring, setRestoring] = useState(false);

  // The latest state and address for the loaders, the hooks and the guards, as each render commits.
  useEffect(() => {
    stateRef.current = state;
    pathnameRef.current = pathname;
  }, [state, pathname]);

  // The first ending is final. Its document load is under way, and a late answer to a call the
  // wiped screen made (a 401 from the finished session) or a tab message must not start a second
  // load: that one would win on a slow device and replace the ending view with a plain `/`.
  const ended = useRef(false);
  const end = useCallback(
    (view: EndView | undefined) => {
      if (ended.current) return;
      ended.current = true;
      endTab(view, { wipe: () => dispatch({ type: "end" }), ...(replace ? { replace } : {}) });
    },
    [replace],
  );

  const endByFamily = useCallback(
    (view: EndView | undefined) => {
      if (ended.current) return;
      channel.current?.post("ended");
      end(view);
    },
    [end],
  );

  /** A 401 (BR1.4): "check-session" to the other tabs only when this tab holds check data. */
  const endOn401 = useCallback(() => {
    if (ended.current) return;
    const current = stateRef.current;
    const message = postOn401(hasCheckData(current));
    if (message) channel.current?.post(message);
    end(current.sessionKnown === "none" ? undefined : "ended");
  }, [end]);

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
      endByFamily,
      listen,
      engine,
      loaders,
      readProgress: readProgressNow,
    }),
    [state, end, endByFamily, listen, engine, loaders, readProgressNow],
  );
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  // The first effect: the screen's first reads, for the address the tab was loaded on only (a
  // later client-side move starts its screen's own reads), then the 401 hook and the listeners.
  // The file-ID rebuild (Infrastructure Design R-07 step 1): on an address that shows check data,
  // entered with an empty store, the IDs are read from `GET /uploads` in parallel with the
  // screen's own reads. `/upload` reads the list itself, so it adds no call there; any 200
  // listing while "not-read" and visible is recorded by the answer observer below (step 2).
  const rebuilding = useRef(false);
  const rebuild = useCallback(() => {
    if (rebuilding.current) return;
    rebuilding.current = true;
    void api("GET", "/api/uploads", { guard: isFileListing })
      .catch(() => undefined)
      .finally(() => {
        rebuilding.current = false;
      });
  }, []);

  const readsStarted = useRef(false);
  useEffect(() => {
    if (readsStarted.current) return;
    readsStarted.current = true;
    // A document load starts with no offline history (the module state of an earlier page in the
    // same test run, or of nothing in a browser).
    resetOffline();
    SCREEN_READS.get(pathname)?.(valueRef.current);
  }, [pathname]);

  // Step 1 applies whenever a bill-data screen mounts into a store with no check data: a document
  // load or reload there, or the first move from `/consent` to `/upload`.
  useEffect(() => {
    if (!guards || !BILL_DATA_ADDRESSES.has(pathname)) return;
    if (hasCheckData(stateRef.current)) return;
    dispatch({ type: "id-state", value: "not-read" });
    dispatch({ type: "visible", value: visibleNow() });
    if (pathname !== "/upload") rebuild();
  }, [pathname, guards, rebuild]);

  // R-07 step 3: a pending rebuild is sent again with each idle status read that answered 200,
  // from the second on (the first runs alongside the load-time read itself).
  const statusReads = useRef(0);
  const onStatusRead = useCallback(() => {
    const current = stateRef.current;
    statusReads.current += 1;
    if (current.sessionKnown === "none") dispatch({ type: "session-known", value: "empty" });
    if (statusReads.current < 2) return;
    if (mayRecordIds(current.idState, current.visibleSinceLoad) && visibleNow()) rebuild();
  }, [rebuild]);

  const checkRef = useRef<ReturnCheck | undefined>(undefined);

  useEffect(() => {
    // The return check (Step 45): status, then the missed-message check, in five classes.
    const returnCheck = new ReturnCheck({
      readStatus: async () => {
        await api("GET", "/api/session/status", { guard: isIdleStatus, quiet401: true });
      },
      sameCheck: () =>
        stillSameCheck(
          { ids: stateRef.current.checkFileIds, idState: stateRef.current.idState },
          {
            uploads: async () =>
              (await api("GET", "/api/uploads", { guard: isFileListing, quiet401: true })).value
                .files,
            progress: async () => {
              await api("GET", "/api/progress", { quiet401: true });
            },
          },
        ),
      isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
      isVisible: visibleNow,
      setCover: (next) => setCover(next),
      showOffline: () => dispatch({ type: "offline", notice: offlineNoticeFor(stateRef.current) }),
      onSame: () => dispatch({ type: "offline" }),
      onEnded: endOn401,
      // Another check: wipe and load `/` without posting (section 10).
      onOther: () => end(undefined),
      onUnproven: (files) => {
        if (pathnameRef.current !== "/upload") return end(undefined);
        // R-12: keep only never-announced local files; drop everything else as from another
        // check; draw and record the fresh list.
        const dropped = engine.keepOnlyUnannounced();
        dispatch({ type: "other-check-dropped", ids: files.map((f) => f.fileId), dropped });
        engine.applyListing(files);
        setCover(undefined);
      },
    });
    checkRef.current = returnCheck;
    const removeHook = setUnauthorisedHook(endOn401);
    // The tab channel (Step 44): only a tab holding check data acts; a tab ending because of a
    // message never posts.
    const tabs = openTabChannel((message) => {
      const reaction = reactionTo(message, hasCheckData(stateRef.current));
      if (reaction === "end") return end("ended");
      if (reaction === "check-session") {
        void api("GET", "/api/session/status", { guard: isIdleStatus, quiet401: true }).catch(
          (error: unknown) => {
            if (isFamilyError(error) && error.code === "SESSION_INVALID") end("ended");
          },
        );
      }
    });
    channel.current = tabs;
    // R-07 step 2: any 200 listing while the rebuild is pending and the tab has stayed visible.
    const removeObserver = observeAnswers((method, path, status, answer) => {
      if (method !== "GET" || path !== "/api/uploads" || status !== 200) return;
      const current = stateRef.current;
      if (!mayRecordIds(current.idState, current.visibleSinceLoad)) return;
      const ids = listedIds(answer);
      if (ids) dispatch({ type: "check-file-ids", ids });
    });
    // Step 46: a held move shows the offline message; a connection back clears it.
    const removeHeld = setHeldMoveHandler(() =>
      dispatch({ type: "offline", notice: offlineNoticeFor(stateRef.current) }),
    );
    const removeWatch = watchOffline(() => {
      if (!isOffline()) dispatch({ type: "offline" });
    });
    const run = (name: JourneyEvent) => (event: Event) => {
      if (name === "pagehide") {
        // In-flight sends stop with the wipe; the server keeps what it has (BR2.9).
        engine.reset();
        returnCheck.stop();
        dispatch({ type: "pagehide" });
      }
      if (name === "online") {
        engine.resumeAll();
        noteOnline();
        if (!isOffline()) dispatch({ type: "offline" });
        returnCheck.online();
      }
      if (name === "visibilitychange" && document.visibilityState === "hidden") {
        dispatch({ type: "visible", value: false });
        returnCheck.stop();
        // The cover goes up before the browser paints the hidden page (BR1.5).
        if (guards && hasCheckData(stateRef.current)) flushSync(() => setCover("checking"));
      }
      if (name === "visibilitychange" && document.visibilityState === "visible") {
        // R-08 step 1: the cover is put up before anything else runs, then the return check.
        if (guards && hasCheckData(stateRef.current)) {
          flushSync(() => setCover("checking"));
          returnCheck.start();
        } else {
          setCover(undefined);
        }
      }
      for (const handler of [...(handlers.current.get(name) ?? [])]) handler(event);
    };
    const bound = JOURNEY_EVENTS.map((name) => {
      const target: EventTarget = name === "visibilitychange" ? document : window;
      const listener = run(name);
      target.addEventListener(name, listener);
      return () => target.removeEventListener(name, listener);
    });
    const removeStopper = registerStopper(() => {
      engine.reset();
      returnCheck.stop();
    });
    return () => {
      removeHook();
      removeStopper();
      removeObserver();
      removeHeld();
      removeWatch();
      returnCheck.stop();
      checkRef.current = undefined;
      tabs.close();
      channel.current = undefined;
      for (const unbind of bound) unbind();
    };
  }, [end, endOn401, engine, guards]);

  useProgressPoll(state.job, readProgressNow, listen);

  // R-08 step 2: check data that arrives while the tab is hidden is covered in the same render,
  // so it is never painted uncovered.
  const covered = guards && (cover !== undefined || (hasCheckData(state) && !visibleNow()));
  const screenHidden = covered || restoring;
  return (
    <JourneyContext.Provider value={value}>
      <div
        className="contents"
        inert={screenHidden}
        aria-hidden={screenHidden ? true : undefined}
        data-testid="family-screen"
      >
        {children}
      </div>
      {covered ? (
        <SessionCover state={cover ?? "checking"} onTryAgain={() => checkRef.current?.tryAgain()} />
      ) : null}
      {guards && pathname !== "/" ? <IdleWatch onStatusRead={onStatusRead} /> : null}
      {guards ? (
        <RestoreGuard onEnded={endOn401} onActive={setRestoring} {...(reload ? { reload } : {})} />
      ) : null}
      <LeaveGuard active={reportUnsaved(state)} />
    </JourneyContext.Provider>
  );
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
