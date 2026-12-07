// Preloaded (`--import`) into an accuracy-runner entry point by the top-level handler test (review
// R-03). After the entry point has started, it fails outside any awaited chain, the way a reader pipe
// or a timer could: FATAL_CANARY_MODE=timer throws from a timer, stream emits an unhandled stream
// error, rejection leaves a promise rejection unhandled. Every error carries a made-up canary, which
// must never be printed.
import { Readable } from "node:stream";

const canary = process.env.FATAL_CANARY ?? "SYNTHETIC-CANARY";
const mode = process.env.FATAL_CANARY_MODE;

setTimeout(() => {
  if (mode === "timer") throw new Error(`timer ${canary}`);
  if (mode === "stream") new Readable({ read() {} }).destroy(new Error(`stream ${canary}`));
  if (mode === "rejection") void Promise.reject(new Error(`rejection ${canary}`));
}, 0);
