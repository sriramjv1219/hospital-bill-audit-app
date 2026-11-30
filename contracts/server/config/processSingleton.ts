import "server-only";

/** The `globalThis` key under which process-wide singletons live. */
const SINGLETONS_KEY = Symbol.for("hbc.contracts.process-singletons");

type SingletonHolder = { [SINGLETONS_KEY]?: Map<string, unknown> };

function holder(): Map<string, unknown> {
  const global = globalThis as SingletonHolder;
  global[SINGLETONS_KEY] ??= new Map();
  return global[SINGLETONS_KEY];
}

/**
 * One instance per Node.js process, held on `globalThis` under a `Symbol.for` key, so every
 * route handler in the process (even across separately bundled route modules) sees the
 * same stand-in instances. `create` runs once; if it throws, nothing is kept.
 */
export function processSingleton<T>(name: string, create: () => T): T {
  const singletons = holder();
  if (!singletons.has(name)) singletons.set(name, create());
  return singletons.get(name) as T;
}

/** Forgets a singleton so the next call creates it again (tests only). */
export function resetProcessSingleton(name: string): void {
  holder().delete(name);
}
