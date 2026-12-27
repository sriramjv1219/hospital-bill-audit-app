// The session-privacy unit (U2): the family's anonymous session, consent, declarations and the
// upload gate; the idle clock; the one way a session ends, with every owner's deletion; and the store
// that holds all of it (unit-of-work.md U2). This is the unit's composition point. It imports only
// contracts and its own modules; case-processing, feedback-insights and every owner arrive through
// the contracts interfaces, injected by the container or the worker composition.
//
// Group 1 of the code-generation plan (Steps 1 to 16) builds the foundations behind this facade: the
// configuration, the settings, the pure model, the store port with its in-memory and PostgreSQL
// stores, and the migrations. The C7 operations, the ending runner and the routes come in Group 2,
// where Step 25 makes this facade answer the C7 interface, `SessionLiveness`, `BetaConsentLookup`
// and the `idleSweep` factory, and the container wires it in place of the three stand-ins. Until
// then nothing outside the unit's own tests builds it.
import "@/units/session-privacy/boundary";
import { systemClock, type SessionClock } from "@/units/session-privacy/boundary";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import {
  sessionPrivacySettings,
  type SessionPrivacySettings,
} from "@/units/session-privacy/settings";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import type { SessionStore } from "@/units/session-privacy/store/store";

export {
  PROCESS_KINDS,
  readSessionPrivacyConfig,
  SESSION_PRIVACY_ENV_NAMES,
  type ProcessKind,
  type SessionPrivacyConfig,
} from "@/units/session-privacy/config";

/** What the unit is built with. */
export interface SessionPrivacyDeps {
  readonly config: SessionPrivacyConfig;
  /** The store; the in-memory store when absent (the test, skeleton and reader-test profiles, Q3 A). */
  readonly store?: SessionStore;
  readonly clock?: SessionClock;
}

/** The unit's parts. Step 25 adds the C7 facade, the two lookups and the sweep factory. */
export interface SessionPrivacyUnit {
  readonly config: SessionPrivacyConfig;
  readonly settings: SessionPrivacySettings;
  readonly store: SessionStore;
  readonly clock: SessionClock;
}

/**
 * Builds the unit's parts. `launch` refuses the in-memory store (Q3 A): there the PostgreSQL store
 * must be given. TODO(Step 25): answer the C7 operations, `isLive`, `betaConsentFor` and the
 * `idleSweep` factory once Group 2 builds them; until then this facade carries only the parts
 * Group 1 built, so no route can reach a half-built operation.
 */
export function createSessionPrivacy(deps: SessionPrivacyDeps): SessionPrivacyUnit {
  const clock = deps.clock ?? systemClock;
  if (!deps.store && deps.config.profile === "launch") {
    throw new Error("the launch profile needs the PostgreSQL session store (Q3 A)");
  }
  const settings = sessionPrivacySettings(deps.config.timeScale);
  const store = deps.store ?? new InMemorySessionStore({ clock, settings });
  return { config: deps.config, settings, store, clock };
}
