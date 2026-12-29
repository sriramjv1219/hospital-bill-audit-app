"use client";
// M6a Your bill lines (W15; US3.5; NFR11.3, NFR11.4; Q3 A; performance design section 3). On
// mount `GET /lines`. "Find a line" and "Show" work in memory only and send nothing (BR2.6). The
// lines are grouped by page, each group a `<section>` with `content-visibility: auto` and a
// reserved height from its visible line count (`auto` only with no search or filter). The first
// 100 lines are drawn at once, `hbc:data-shown` is set, and the rest follow in a transition. Search
// and filter read deferred values over a pre-built index; a card that does not match is hidden.
// `LINES_DRAW_MODE` "paged" is the Q3 C fallback ("Show more lines", 200 at a time, matching
// against the whole index), switched by Build and Test's decision rule (plan Q2 A).
//
// Saving from `/report` returns there with "Updating your report…" (W17); from `/confirm` it
// returns there and shows no update (BR6.4). Undo sends back the replaced value while this tab
// holds it (BR6.6).
import { useRouter } from "next/navigation";
import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LineView, LinesView } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isLinesView } from "@/units/family-ui/api/guards";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { whereCheckStands } from "@/units/family-ui/journey/loadReport";
import { POLL_INTERVAL_MS } from "@/units/family-ui/journey/useProgressPoll";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { useWide } from "@/units/family-ui/parts/useWide";
import { UnreadLines } from "@/units/family-ui/screens/confirm/ConfirmParts";
import { lineAnswers, typedAnswer } from "@/units/family-ui/screens/confirm/lineAnswers";
import { LineCard } from "./LineCard";
import type { SaveAnswer } from "./LineEditor";
import { undoEdits, type LineEdit } from "./lineEdits";
import { createLineIndexer, LINE_FILTERS, matchLines, type LineFilter } from "./lineIndex";

/** How the list is drawn: every line ("all", Q3 A) or 200 at a time ("paged", the Q3 C fallback). */
export const LINES_DRAW_MODE: "all" | "paged" = "all";
/** The lines drawn in the urgent render before the rest (review-01 R-05). */
export const FIRST_DRAW = 100;
/** The lines "Show more lines" adds in the paged mode. */
export const PAGE_SIZE = 200;
/** The reserved height of one card (phone, desktop) and of a group heading, in CSS px. */
export const CARD_HEIGHT = { phone: 260, desktop: 200 } as const;
export const GROUP_HEADING_HEIGHT = 56;

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/** The `contain-intrinsic-size` of a group (performance design section 3, review-01 R-06 a). */
export function reservedSize(visibleCount: number, filtered: boolean, wide: boolean): string {
  const height =
    GROUP_HEADING_HEIGHT + visibleCount * (wide ? CARD_HEIGHT.desktop : CARD_HEIGHT.phone);
  return filtered ? `${height}px` : `auto ${height}px`;
}

/** The lines in groups by page, in order, each with its lines' place in the whole list. */
export function groupsOf(lines: readonly LineView[]) {
  const groups: { page: number; lines: { line: LineView; number: number }[] }[] = [];
  lines.forEach((line, i) => {
    const last = groups[groups.length - 1];
    const entry = { line, number: i + 1 };
    if (last && last.page === line.sourcePage) last.lines.push(entry);
    else groups.push({ page: line.sourcePage, lines: [entry] });
  });
  return groups;
}

type Load = "loading" | "still-reading" | "failed" | "ready";

/** The props of the screen; `drawMode` is for tests (the constant decides it in the app). */
export interface LinesScreenProps {
  readonly drawMode?: "all" | "paged";
}

/** M6a. */
export function LinesScreen({ drawMode = LINES_DRAW_MODE }: LinesScreenProps) {
  const router = useRouter();
  const { state, dispatch, loaders, readProgress } = useJourney();
  const returnTo = state.linesReturnTo ?? "/report";
  const linesView = state.linesView;
  const [load, setLoad] = useState<Load>(linesView ? "ready" : "loading");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LineFilter>(state.linesFilter ?? "all");
  const [drawAll, setDrawAll] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [editing, setEditing] = useState<string | undefined>();
  const [busyLine, setBusyLine] = useState<string | undefined>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [announcement, setAnnouncement] = useState("");
  const [indexer] = useState(createLineIndexer);
  const wide = useWide();
  const deferredQuery = useDeferredValue(query);
  const deferredFilter = useDeferredValue(filter);
  const heading = useRef<HTMLHeadingElement>(null);
  useScreenMarks(load === "ready" && linesView !== undefined);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const readLines = useCallback(async (): Promise<LinesView> => {
    const { value } = await api("GET", "/api/lines", { guard: isLinesView });
    dispatch({ type: "lines-view", linesView: value });
    return value;
  }, [dispatch]);

  // The read on mount and on "Try again"; a 409 while the bill is read waits and reads again.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        await readLines();
        if (live) setLoad("ready");
      } catch (error) {
        if (!live) return;
        const code = codeOf(error);
        if (code === "GATE_NOT_PASSED") return familyGo(router, "/consent", { replace: true });
        if (code === "JOB_RUNNING") {
          setLoad("still-reading");
          timer = setTimeout(() => void read(), POLL_INTERVAL_MS);
          return;
        }
        if (code === "NOT_FOUND") {
          const where = await whereCheckStands(loaders);
          if (live && where.kind === "route") return familyGo(router, where.to, { replace: true });
        }
        if (live) setLoad("failed");
      }
    };
    void read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [attempt, readLines, router, loaders]);

  // The two-part draw: the rest of the lines in a transition, straight after the first 100.
  const lineCount = linesView?.lines.length ?? 0;
  useEffect(() => {
    if (load !== "ready" || drawAll || lineCount <= FIRST_DRAW) return;
    startTransition(() => setDrawAll(true));
  }, [load, drawAll, lineCount]);

  const lines = useMemo(() => linesView?.lines ?? [], [linesView]);
  const index = useMemo(
    () => indexer.index(lines, linesView?.toConfirm ?? []),
    [indexer, lines, linesView?.toConfirm],
  );
  const visible = useMemo(
    () => matchLines(index, deferredQuery, deferredFilter),
    [index, deferredQuery, deferredFilter],
  );
  const filtered = deferredQuery.trim() !== "" || deferredFilter !== "all";
  const settled = deferredQuery === query && deferredFilter === filter;

  // What is drawn: every line (two parts), or in the paged mode the first `shown` matches.
  const drawn = useMemo(() => {
    if (drawMode === "paged") return lines.filter((l) => visible.has(l.lineId)).slice(0, shown);
    return drawAll ? lines : lines.slice(0, FIRST_DRAW);
  }, [drawMode, lines, visible, shown, drawAll]);
  const groups = useMemo(() => groupsOf(drawn), [drawn]);
  const visibleByPage = useMemo(() => {
    const counts = new Map<number, number>();
    for (const line of lines) {
      if (visible.has(line.lineId))
        counts.set(line.sourcePage, (counts.get(line.sourcePage) ?? 0) + 1);
    }
    return counts;
  }, [lines, visible]);

  // Undo is offered only while this tab holds the value a change replaced (BR6.6).
  const replaced = state.replacedValues;

  /** Sends edits in order; a 422 names its field; any other failure keeps everything as it was. */
  const send = useCallback(async (line: LineView, edits: readonly LineEdit[]) => {
    for (const edit of edits) {
      try {
        await api("PATCH", `/api/lines/${encodeURIComponent(line.lineId)}`, {
          body: { field: edit.field, newValue: edit.newValue },
        });
      } catch (error) {
        if (codeOf(error) === "VALIDATION_FAILED") {
          const shownProblem = typedAnswer(edit.field, "");
          return {
            kind: "field",
            field: edit.field,
            problem: "problem" in shownProblem ? shownProblem.problem : "error.validation-failed",
          } as const;
        }
        return { kind: "failed" } as const;
      }
    }
    return { kind: "saved" } as const;
  }, []);

  /** After a 202: the lines read again; from the report, the report is updating (W17). */
  const afterChange = useCallback(
    async (announce: string) => {
      setAnnouncement(announce);
      await readLines().catch(() => undefined);
      if (returnTo === "/report") {
        dispatch({ type: "waiting", value: "updating" });
        await readProgress();
      }
    },
    [readLines, returnTo, dispatch, readProgress],
  );

  const onSave = useCallback(
    async (line: LineView, edits: LineEdit[]): Promise<SaveAnswer> => {
      const answer = await send(line, edits);
      if (answer.kind !== "saved") return answer;
      for (const edit of edits) {
        if (edit.replaced !== undefined) {
          dispatch({
            type: "replaced-value",
            lineId: line.lineId,
            field: edit.field,
            value: edit.replaced,
          });
        }
      }
      setEditing(undefined);
      await afterChange(t("family.lines.saved"));
      // Save returns to where the lines were opened from (W15 step 4; BR6.4).
      familyGo(router, returnTo);
      return answer;
    },
    [send, dispatch, afterChange, router, returnTo],
  );

  const onUndo = useCallback(
    async (line: LineView) => {
      const edits = undoEdits(replaced[line.lineId]);
      if (edits.length === 0) return;
      setBusyLine(line.lineId);
      setErrors((now) => ({ ...now, [line.lineId]: "" }));
      const answer = await send(line, edits);
      setBusyLine(undefined);
      if (answer.kind !== "saved") {
        return setErrors((now) => ({ ...now, [line.lineId]: t("family.lines.save-failed") }));
      }
      for (const edit of edits) {
        dispatch({ type: "replaced-value", lineId: line.lineId, field: edit.field });
      }
      await afterChange(t("family.lines.undone"));
    },
    [replaced, send, dispatch, afterChange],
  );

  const onRight = useCallback(
    async (line: LineView) => {
      const result = lineAnswers(line, {});
      if (!("answers" in result)) return;
      setBusyLine(line.lineId);
      setErrors((now) => ({ ...now, [line.lineId]: "" }));
      const answer = await send(
        line,
        result.answers.map((a) => ({ field: a.field, newValue: a.newValue })),
      );
      setBusyLine(undefined);
      if (answer.kind !== "saved") {
        return setErrors((now) => ({ ...now, [line.lineId]: t("family.lines.save-failed") }));
      }
      await afterChange(t("family.confirm.confirmed"));
    },
    [send, afterChange],
  );

  const onFix = useCallback((lineId: string) => setEditing(lineId), []);
  const onCancel = useCallback(() => setEditing(undefined), []);

  const matchCount = visible.size;
  const status =
    filtered && settled
      ? matchCount === 1
        ? t("family.lines.match-one")
        : tf("family.lines.match-count", { count: matchCount })
      : "";

  return (
    <section aria-labelledby="lines-heading">
      <Button
        variant="secondary"
        onClick={() => familyGo(router, returnTo)}
        data-testid="lines-back"
      >
        {t(returnTo === "/confirm" ? "family.lines.back-confirm" : "family.lines.back-report")}
      </Button>
      <h1
        id="lines-heading"
        ref={heading}
        tabIndex={-1}
        className="mt-4 text-2xl font-semibold"
        data-testid="lines-heading"
      >
        {t("family.lines.heading")}
      </h1>
      <StatusRegion text={announcement || status} testId="lines-status" />
      {load === "loading" ? <p className="mt-4">{t("family.common.loading")}</p> : null}
      {load === "still-reading" ? (
        <p className="mt-4" role="status" data-testid="lines-still-reading">
          {t("family.confirm.still-reading")}
        </p>
      ) : null}
      {load === "failed" ? (
        <AlertBox
          tone="error"
          text={t("family.lines.loading-failed")}
          testId="lines-load-failed"
          action={{
            label: t("family.common.try-again"),
            testId: "lines-try-again",
            onClick: () => {
              setLoad("loading");
              setAttempt((n) => n + 1);
            },
          }}
        />
      ) : null}
      {linesView ? (
        <>
          <div className="mt-4" role="search">
            <label htmlFor="lines-search" className="block font-semibold">
              {t("family.lines.search")}
            </label>
            <Input
              id="lines-search"
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShown(PAGE_SIZE);
              }}
              className="mt-1"
              autoComplete="off"
              data-testid="lines-search"
            />
          </div>
          <fieldset className="mt-4" data-testid="lines-filter">
            <legend className="font-semibold">{t("family.lines.filter.label")}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {LINE_FILTERS.map((f) => (
                <label
                  key={f}
                  htmlFor={`lines-filter-${f}`}
                  className="flex min-h-11 items-center gap-2 rounded-lg border border-border-input px-3 has-[:checked]:border-primary has-[:checked]:font-semibold"
                >
                  <input
                    id={`lines-filter-${f}`}
                    type="radio"
                    name="lines-filter"
                    checked={filter === f}
                    onChange={() => {
                      setFilter(f);
                      setShown(PAGE_SIZE);
                    }}
                    className="size-5"
                    data-testid={`lines-filter-${f}`}
                  />
                  <span>{t(`family.lines.filter.${f}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {settled && filtered && matchCount === 0 && query.trim() !== "" ? (
            <p className="mt-4" data-testid="lines-none">
              {tf("family.lines.search-none", { query: query.trim() })}
            </p>
          ) : null}
          {groups.map((group) => {
            const count = visibleByPage.get(group.page) ?? 0;
            return (
              <section
                key={group.page}
                aria-labelledby={`lines-page-${group.page}`}
                hidden={count === 0}
                className="mt-6"
                style={{
                  contentVisibility: "auto",
                  containIntrinsicSize: reservedSize(count, filtered, wide),
                }}
                data-testid="lines-group"
              >
                <h2 id={`lines-page-${group.page}`} className="text-lg font-semibold">
                  {tf("family.confirm.line-page", { page: group.page })}
                </h2>
                <ul className="mt-2 space-y-2">
                  {group.lines.map(({ line, number }) => (
                    <LineCard
                      key={line.lineId}
                      line={line}
                      number={number}
                      visible={visible.has(line.lineId)}
                      editing={editing === line.lineId}
                      canUndo={replaced[line.lineId] !== undefined}
                      busy={busyLine === line.lineId}
                      error={errors[line.lineId] || undefined}
                      onFix={onFix}
                      onCancel={onCancel}
                      onRight={onRight}
                      onUndo={onUndo}
                      onSave={onSave}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
          {drawMode === "paged" && matchCount > drawn.length ? (
            <div className="mt-4">
              <p data-testid="lines-showing">
                {tf("family.lines.showing", { shown: drawn.length, total: matchCount })}
              </p>
              <Button
                variant="secondary"
                className="mt-2"
                onClick={() => setShown((n) => n + PAGE_SIZE)}
                data-testid="lines-show-more"
              >
                {t("family.lines.show-more")}
              </Button>
            </div>
          ) : null}
          <UnreadLines lines={linesView.unreadLines} />
        </>
      ) : null}
    </section>
  );
}
