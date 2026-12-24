// case-processing code-generation Step 24: sharing a worker's six readers between its reading jobs
// (NFR1.6 as replaced; performance-design section 3; Infrastructure Design R-16; review R-11). The
// pages are plain numbers and each read is a fake-timer wait: no bill content exists here.
import { systemClock } from "@/units/case-processing/boundary";
import {
  PAGES_IN_FLIGHT_PER_JOB,
  READERS_PER_WORKER,
  ReaderScheduler,
} from "@/units/case-processing/reading/readerScheduler";

const TYPED_BUDGET_MS = 240_000;
const PHOTO_BUDGET_MS = 480_000;

const pages = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One job's reading with a per-page read time, keeping what it read, when and how many at once. */
function track(scheduler: ReaderScheduler, count: number, readMs: (page: number) => number) {
  const read: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let finishedAt: number | undefined;
  let budgetAt: number | undefined;
  const reading = scheduler.open(pages(count), async (page) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await after(readMs(page));
      read.push(page);
    } finally {
      inFlight -= 1;
    }
  });
  void reading.finished.then(() => void (finishedAt = Date.now()));
  void reading.budgetStart.then((at) => void (budgetAt = at));
  return {
    reading,
    read,
    get maxInFlight() {
      return maxInFlight;
    },
    get finishedAt() {
      return finishedAt;
    },
    get budgetAt() {
      return budgetAt;
    },
  };
}

let start: number;
beforeEach(() => {
  jest.useFakeTimers();
  start = Date.now();
});
afterEach(() => jest.useRealTimers());

describe("the reader scheduler", () => {
  it("uses six readers per worker and six pages in flight per job", () => {
    expect(READERS_PER_WORKER).toBe(6);
    expect(PAGES_IN_FLIGHT_PER_JOB).toBe(6);
  });

  it("never has more than six pages of one job in flight", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock, readers: 12 });
    const job = track(scheduler, 20, () => 1_000);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(job.maxInFlight).toBe(6);
    expect(job.read).toHaveLength(20);
  });

  it("never has more than six readers busy across every job", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const seen: number[] = [];
    const a = track(scheduler, 4, () => 1_000);
    const b = track(scheduler, 4, () => 1_000);
    seen.push(scheduler.readersBusy);
    await jest.advanceTimersByTimeAsync(500);
    seen.push(scheduler.readersBusy);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(Math.max(...seen)).toBe(6);
    expect(a.read).toHaveLength(4);
    expect(b.read).toHaveLength(4);
  });

  it("starts a lone job's budget the moment it opens", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const job = track(scheduler, 10, () => 1_000);
    await jest.advanceTimersByTimeAsync(0);
    expect(job.budgetAt).toBe(start);
  });

  it("reads two 60-page typed jobs side by side, each within its budget", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 60, () => 10_000);
    const b = track(scheduler, 60, () => 10_000);
    await jest.advanceTimersByTimeAsync(400_000);
    expect(a.read).toHaveLength(60);
    expect(b.read).toHaveLength(60);
    expect(a.finishedAt! - a.budgetAt!).toBeLessThanOrEqual(TYPED_BUDGET_MS);
    expect(b.finishedAt! - b.budgetAt!).toBeLessThanOrEqual(TYPED_BUDGET_MS);
    expect(a.finishedAt).toBeLessThan(b.finishedAt!);
  });

  it("reads a 30-page typed job and a 30-page photo job side by side within their budgets", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const typed = track(scheduler, 30, () => 10_000);
    const photo = track(scheduler, 30, () => 20_000);
    await jest.advanceTimersByTimeAsync(600_000);
    expect(typed.read).toHaveLength(30);
    expect(photo.read).toHaveLength(30);
    expect(typed.finishedAt! - typed.budgetAt!).toBeLessThanOrEqual(TYPED_BUDGET_MS);
    expect(photo.finishedAt! - photo.budgetAt!).toBeLessThanOrEqual(PHOTO_BUDGET_MS);
  });

  it("never slows the earliest job: it finishes as fast as it would alone", async () => {
    const alone = new ReaderScheduler({ clock: systemClock });
    const solo = track(alone, 24, () => 3_000);
    await jest.advanceTimersByTimeAsync(60_000);
    const soloTime = solo.finishedAt! - start;

    const t0 = Date.now();
    const shared = new ReaderScheduler({ clock: systemClock });
    const first = track(shared, 24, () => 3_000);
    const later = track(shared, 24, () => 1_000);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(first.finishedAt! - t0).toBe(soloTime);
    expect(later.read).toHaveLength(24);
  });

  it("gives a later job only the readers the earliest one cannot use", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 2, () => 5_000);
    const b = track(scheduler, 10, () => 5_000);
    await jest.advanceTimersByTimeAsync(1);
    expect(a.reading.inFlight).toBe(2);
    expect(b.reading.inFlight).toBe(4);
  });

  it("starts the later job's budget only once it is earliest and can have six readers; earlier pages are a head start", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 3, () => 10_000);
    const b = track(scheduler, 40, () => 2_000);
    await jest.advanceTimersByTimeAsync(9_000);
    expect(b.budgetAt).toBeUndefined();
    expect(b.read.length).toBeGreaterThan(0);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(a.finishedAt).toBe(start + 10_000);
    expect(b.budgetAt).toBe(start + 10_000);
  });

  it("holds a reader for a call that was dropped at the end of its budget until it returns [R-16]", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 6, (page) => (page === 1 ? 60_000 : 1_000));
    const b = track(scheduler, 600, () => 1_000);
    await jest.advanceTimersByTimeAsync(5_000);
    a.reading.end();
    expect(a.reading.inFlight).toBe(1);
    expect(scheduler.readersBusy).toBeLessThanOrEqual(6);
    await jest.advanceTimersByTimeAsync(10_000);
    // Five readers for b while a's slow call holds one: b's budget waits for six.
    expect(b.budgetAt).toBeUndefined();
    await jest.advanceTimersByTimeAsync(50_000);
    expect(b.budgetAt).toBe(start + 60_000);
    await jest.advanceTimersByTimeAsync(200_000);
    expect(new Set(b.read).size).toBe(600);
  });

  it("never starts a budget for a job that read every page on spare readers first", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 3, () => 20_000);
    const b = track(scheduler, 6, () => 1_000);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(b.read).toHaveLength(6);
    expect(b.finishedAt).toBeLessThan(a.finishedAt!);
    expect(b.budgetAt).toBeUndefined();
  });

  it("starts a budget with fewer than six readers when the job has fewer unread pages [R-16]", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 6, (page) => (page <= 2 ? 30_000 : 1_000));
    const b = track(scheduler, 4, () => 50_000);
    await jest.advanceTimersByTimeAsync(2_000);
    a.reading.end();
    // b has four pages and four free readers at once.
    await jest.advanceTimersByTimeAsync(0);
    expect(b.budgetAt).toBe(start + 2_000);
  });

  it("loses no page when the earliest job ends early: the next job reads every one of its pages", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 30, () => 4_000);
    const b = track(scheduler, 30, () => 4_000);
    await jest.advanceTimersByTimeAsync(6_000);
    a.reading.end();
    await jest.advanceTimersByTimeAsync(200_000);
    expect([...b.read].sort((x, y) => x - y)).toEqual(pages(30));
    expect(new Set(b.read).size).toBe(30);
  });

  it("hands out no page after end, while calls in flight keep their readers", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const job = track(scheduler, 20, () => 1_000);
    await jest.advanceTimersByTimeAsync(500);
    job.reading.end();
    expect(scheduler.readersBusy).toBe(6);
    expect(scheduler.readingJobs).toBe(0);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(job.read).toHaveLength(6);
    expect(scheduler.readersBusy).toBe(0);
  });

  it("resolves finished once every page settled, and forgets the job", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const job = track(scheduler, 7, () => 1_000);
    expect(scheduler.readingJobs).toBe(1);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(job.finishedAt).toBe(start + 2_000);
    expect(scheduler.readingJobs).toBe(0);
  });

  it("frees the reader of a call that throws, and keeps reading", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const settled: number[] = [];
    const reading = scheduler.open(pages(8), async (page) => {
      await after(1_000);
      if (page % 2 === 0) throw new Error("synthetic");
      settled.push(page);
    });
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(reading.finished).resolves.toBeUndefined();
    expect(settled).toEqual([1, 3, 5, 7]);
    expect(scheduler.readersBusy).toBe(0);
  });

  it("finishes a reading with no pages at once and starts its budget", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const reading = scheduler.open<number>([], async () => undefined);
    await expect(reading.budgetStart).resolves.toBe(start);
    await expect(reading.finished).resolves.toBeUndefined();
    expect(scheduler.readingJobs).toBe(0);
  });

  it("treats a second end, or an end after finishing, as nothing", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 2, () => 1_000);
    await jest.advanceTimersByTimeAsync(1_000);
    a.reading.end();
    a.reading.end();
    const b = track(scheduler, 3, () => 1_000);
    b.reading.end();
    b.reading.end();
    expect(scheduler.readingJobs).toBe(0);
    expect(a.read).toHaveLength(2);
  });

  it("serves three jobs in the order they opened", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock });
    const a = track(scheduler, 12, () => 1_000);
    const b = track(scheduler, 12, () => 1_000);
    const c = track(scheduler, 12, () => 1_000);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(a.finishedAt).toBeLessThan(b.finishedAt!);
    expect(b.finishedAt).toBeLessThan(c.finishedAt!);
    expect(a.read.length + b.read.length + c.read.length).toBe(36);
  });

  it("honours a smaller reader count", async () => {
    const scheduler = new ReaderScheduler({ clock: systemClock, readers: 2 });
    const job = track(scheduler, 6, () => 1_000);
    await jest.advanceTimersByTimeAsync(1);
    expect(scheduler.readersBusy).toBe(2);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(job.maxInFlight).toBe(2);
    expect(job.read).toHaveLength(6);
  });
});
