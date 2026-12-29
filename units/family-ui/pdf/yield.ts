// The yield between PDF pages (family-ui code generation Step 40; performance design section 4):
// `scheduler.yield()` where the browser has it, otherwise one `MessageChannel` message, so the
// "Preparing your report" message, taps and the idle warning run between steps.

interface WithScheduler {
  readonly scheduler?: { yield?(): Promise<void> };
}

/** Gives the browser a turn, then resolves. */
export function yieldToBrowser(scope: WithScheduler = globalThis as WithScheduler): Promise<void> {
  const scheduler = scope.scheduler;
  if (typeof scheduler?.yield === "function") return scheduler.yield();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}
