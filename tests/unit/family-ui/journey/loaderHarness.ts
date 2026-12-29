// A fake API and store for the loader tests: each "METHOD path" answers from a queue of values or
// errors (the last one repeats). Synthetic values only.
import type { Progress, ReportContent } from "@/contracts/types/shapes";
import type { ApiCall } from "@/units/family-ui/api/api";
import { FamilyError, type FamilyErrorCode } from "@/units/family-ui/api/errors";
import type { LoaderDeps } from "@/units/family-ui/journey/loadReport";
import {
  INITIAL_STATE,
  journeyReducer,
  type JourneyAction,
  type JourneyState,
} from "@/units/family-ui/journey/store";

export type Answer =
  { readonly value: unknown } | { readonly error: FamilyErrorCode; readonly status?: number };

export function progress(over: Partial<Progress> = {}): Progress {
  return {
    jobState: "running",
    steps: [{ step: "read", state: "running" }],
    reportReady: false,
    tooLong: false,
    firstLookReady: false,
    failedPages: 0,
    ...over,
  };
}

export function report(revision: number, purpose: "full" | "first-look" = "full"): ReportContent {
  return { revision, purpose } as unknown as ReportContent;
}

export class LoaderHarness {
  state: JourneyState;
  readonly actions: JourneyAction[] = [];
  readonly sent: string[] = [];
  private readonly answers = new Map<string, Answer[]>();

  constructor(state: Partial<JourneyState> = {}) {
    this.state = { ...INITIAL_STATE, ...state };
  }

  on(key: string, ...answers: Answer[]): this {
    this.answers.set(key, answers);
    return this;
  }

  readonly call: ApiCall = (async (method: string, path: string) => {
    const key = `${method} ${path}`;
    this.sent.push(key);
    const queue = this.answers.get(key);
    if (!queue || queue.length === 0) throw new FamilyError("NOT_FOUND", 404);
    const answer = queue.length > 1 ? queue.shift()! : queue[0]!;
    if ("error" in answer) throw new FamilyError(answer.error, answer.status);
    return { status: 200, value: answer.value, headers: new Headers() };
  }) as ApiCall;

  deps(extra: Partial<LoaderDeps> = {}): LoaderDeps {
    return {
      getState: () => this.state,
      dispatch: (action) => {
        this.actions.push(action);
        this.state = journeyReducer(this.state, action);
      },
      call: this.call,
      now: () => 1_000,
      ...extra,
    };
  }
}
