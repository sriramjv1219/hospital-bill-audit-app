// Step 13: the shared port suite against the in-memory session store, and its fault hook.
import { systemClock } from "@/units/session-privacy/boundary";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPrivacy } from "@/units/session-privacy";
import { sessionPrivacySettings } from "@/units/session-privacy/settings";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import { newId } from "@/contracts/server/ids/newId";
import { Deadline } from "@/contracts/server/deadline";
import { storeContract, T0 } from "./storeContract";
import { stubPeers } from "../service/harness";

const deps = { peers: stubPeers().peers, isKnownText: () => true };

const settings = sessionPrivacySettings(1);

describe("the in-memory session store", () => {
  storeContract(async () => ({
    store: new InMemorySessionStore({ clock: systemClock, settings }),
    cleanup: async () => undefined,
  }));

  it("answers a faulted operation with its code and applies nothing", async () => {
    const store = new InMemorySessionStore({
      clock: systemClock,
      settings,
      fault: (operation) => (operation === "createSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    const sessionId = newId("SessionId");
    const created = await store.createSession({ sessionId, now: T0, isProbe: false });
    expect(created.ok ? "" : created.error.code).toBe("STORE_UNAVAILABLE");
    expect(store.size()).toBe(0);
  });

  it("refuses a call whose deadline has passed, and a reused session ID", async () => {
    const store = new InMemorySessionStore({ clock: systemClock, settings });
    const sessionId = newId("SessionId");
    const late = await store.readSession(sessionId, { deadline: Deadline.after(0) });
    expect(late.ok ? "" : late.error.code).toBe("STORE_UNAVAILABLE");
    await store.createSession({ sessionId, now: T0, isProbe: false });
    const again = await store.createSession({ sessionId, now: T0, isProbe: false });
    expect(again.ok ? "" : again.error.code).toBe("INTERNAL");
  });

  it("is the facade's store outside launch, and refused in launch (Q3 A)", () => {
    const launch = readSessionPrivacyConfig(
      { SESSION_PRIVACY_APP_DATABASE_URL: "postgres://app@db.test.invalid/hbc" },
      "launch",
      "app",
    );
    if (!launch.ok) throw new Error("config");
    expect(() => createSessionPrivacy({ config: launch.value, ...deps })).toThrow("launch");
    const test = readSessionPrivacyConfig({ CASE_PROCESSING_TIME_SCALE: "0.1" }, "test", "app");
    if (!test.ok) throw new Error("config");
    const unit = createSessionPrivacy({ config: test.value, ...deps });
    expect(unit.store).toBeInstanceOf(InMemorySessionStore);
    expect(unit.settings.durations.claim).toBe(12_000);
  });
});
