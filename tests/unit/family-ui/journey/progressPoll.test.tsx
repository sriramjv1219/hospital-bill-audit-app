/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 26 (BR5.1; NFR2.1 to NFR2.3): the one progress poll of a tab,
// with fake timers. Never closer than 3 s; 10 s after a 429; stops when hidden or when the job ends.
import { act, render } from "@testing-library/react";
import type { Progress } from "@/contracts/types/shapes";
import {
  POLL_INTERVAL_MS,
  POLL_RATE_LIMIT_WAIT_MS,
  isActive,
  resetPollClock,
  startProgressPoll,
  useProgressPoll,
  type ProgressRead,
} from "@/units/family-ui/journey/useProgressPoll";
import { progress } from "./loaderHarness";

beforeEach(() => {
  jest.useFakeTimers();
  resetPollClock();
});
afterEach(() => {
  jest.useRealTimers();
});

function reads(...answers: ProgressRead[]) {
  let i = 0;
  return jest.fn(async () => answers[Math.min(i++, answers.length - 1)]!);
}

const running: ProgressRead = { kind: "progress", progress: progress() };
const done: ProgressRead = { kind: "progress", progress: progress({ jobState: "completed" }) };

describe("isActive", () => {
  it("is true only for a queued or running job", () => {
    expect(isActive(progress({ jobState: "queued" }))).toBe(true);
    expect(isActive(progress())).toBe(true);
    expect(isActive(progress({ jobState: "completed" }))).toBe(false);
    expect(isActive(undefined)).toBe(false);
  });
});

describe("startProgressPoll", () => {
  it("reads every 3 s while the job runs and stops when it ends (happy path)", async () => {
    const read = reads(running, running, done);
    startProgressPoll({ read }, false);
    await jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
    expect(read).toHaveBeenCalledTimes(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("waits 10 s after a 429", async () => {
    const read = reads({ kind: "rate-limited" }, done);
    startProgressPoll({ read }, true);
    await jest.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(POLL_RATE_LIMIT_WAIT_MS - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops on not-found and goes on after a failed read", async () => {
    const gone = reads({ kind: "not-found" });
    startProgressPoll({ read: gone }, true);
    await jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    expect(gone).toHaveBeenCalledTimes(1);

    resetPollClock();
    const flaky = reads({ kind: "failed", code: "NETWORK" }, done);
    startProgressPoll({ read: flaky }, true);
    await jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it("never reads closer than 3 s, even when restarted at once", async () => {
    const read = reads(running);
    const first = startProgressPoll({ read }, true);
    await jest.advanceTimersByTimeAsync(0);
    first.stop();
    startProgressPoll({ read }, true);
    await jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("sends nothing after stop", async () => {
    const read = reads(running);
    const poll = startProgressPoll({ read }, false);
    poll.stop();
    await jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("useProgressPoll", () => {
  function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  }

  function Harness({ job, read }: { job?: Progress; read: () => Promise<ProgressRead> }) {
    useProgressPoll(job, read, (event, handler) => {
      document.addEventListener(event, handler);
      return () => document.removeEventListener(event, handler);
    });
    return null;
  }

  afterEach(() => setVisibility("visible"));

  it("polls while the job is active and stops when it is not", async () => {
    const read = reads(running);
    const view = render(<Harness job={progress()} read={read} />);
    await act(() => jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    expect(read).toHaveBeenCalledTimes(1);
    view.rerender(<Harness job={progress({ jobState: "completed" })} read={read} />);
    await act(() => jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(read).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("stops while hidden and reads at once on return to view", async () => {
    const read = reads(running);
    render(<Harness job={progress()} read={read} />);
    setVisibility("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(() => jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(read).toHaveBeenCalledTimes(0);
    setVisibility("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(() => jest.advanceTimersByTimeAsync(0));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not poll without a job", async () => {
    const read = reads(running);
    render(<Harness read={read} />);
    await act(() => jest.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(read).not.toHaveBeenCalled();
  });
});
