// Step 18 (business logic, Bolt 12): the staff sign-in settings (security-design.md section 7) and the
// log scan (NFR7.8, NFR18.4; BR12.3): canary tokens, subjects and names never reach a log line, an
// error reason or the access log. Synthetic data only.
import { readStaffAuthSettings } from "@/units/rules-access/auth/config";
import { seal, sha256Hex, unseal } from "@/units/rules-access/auth/tokens";
import { captureLogs } from "../../contracts/harness/logCapture";
import { authHarness, cookieOf } from "./authHarness";

const SITE = "http://localhost:3000";
const KEY = Buffer.alloc(32, 9).toString("base64url");

describe("staff sign-in settings", () => {
  it("is off without a provider, with a throwaway cookie key outside launch", () => {
    const s = readStaffAuthSettings({}, "skeleton", SITE);
    expect(s.ok && s.value.oidc).toBeUndefined();
    expect(s.ok && s.value.cookieKey.length).toBe(32);
  });

  it("reads the provider, defaults the callback address and the second-factor value", () => {
    const s = readStaffAuthSettings(
      {
        STAFF_OIDC_ISSUER: "https://provider.test/realm",
        STAFF_OIDC_CLIENT_ID: "synthetic",
        STAFF_COOKIE_KEY: KEY,
        STAFF_CLIENT_ADDRESS_HEADER: "X-Forwarded-For",
      },
      "launch",
      "https://site.test",
    );
    expect(s).toMatchObject({
      ok: true,
      value: {
        oidc: {
          clientId: "synthetic",
          redirectUri: "https://site.test/internal/api/auth/callback",
          secondFactorAmr: ["mfa"],
          allowHttp: false,
        },
      },
    });
  });

  it.each([
    [
      { STAFF_OIDC_ISSUER: "https://p.test", STAFF_OIDC_CLIENT_ID: "c" },
      "launch",
      "STAFF_COOKIE_KEY",
    ],
    [
      { STAFF_OIDC_ISSUER: "http://p.test", STAFF_OIDC_CLIENT_ID: "c", STAFF_COOKIE_KEY: KEY },
      "test",
      "https",
    ],
    [
      {
        STAFF_OIDC_ISSUER: "http://p.test",
        STAFF_OIDC_CLIENT_ID: "c",
        STAFF_COOKIE_KEY: KEY,
        STAFF_OIDC_ALLOW_HTTP: "1",
        STAFF_CLIENT_ADDRESS_HEADER: "x-real-ip",
      },
      "launch",
      "never",
    ],
    [{ STAFF_OIDC_ISSUER: "https://p.test" }, "test", "CLIENT_ID"],
    [{ STAFF_OIDC_ISSUER: "not a url", STAFF_OIDC_CLIENT_ID: "c" }, "test", "address"],
    [{ STAFF_COOKIE_KEY: "short" }, "test", "32 bytes"],
    [{ STAFF_CLIENT_ADDRESS_HEADER: "bad header!" }, "test", "header"],
    [
      {
        STAFF_OIDC_ISSUER: "https://p.test",
        STAFF_OIDC_CLIENT_ID: "c",
        STAFF_OIDC_SECOND_FACTOR_AMR: " , ",
      },
      "test",
      "names no value",
    ],
  ] as const)("refuses %j in the %s profile", (env, profile, reason) => {
    const s = readStaffAuthSettings(env, profile, SITE);
    expect(s.ok).toBe(false);
    expect(!s.ok && s.error.reason).toContain(reason);
  });

  // Step 24 (Bolt 12 choice 1): the launch profile never uses the shared sign-in rate-limit bucket.
  it("refuses to start in the launch profile without STAFF_CLIENT_ADDRESS_HEADER, with or without a provider", () => {
    for (const env of [
      {},
      { STAFF_OIDC_ISSUER: "https://p.test", STAFF_OIDC_CLIENT_ID: "c", STAFF_COOKIE_KEY: KEY },
      { STAFF_CLIENT_ADDRESS_HEADER: "" },
    ]) {
      const s = readStaffAuthSettings(env, "launch", SITE);
      expect(s).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
      expect(!s.ok && s.error.reason).toContain("STAFF_CLIENT_ADDRESS_HEADER");
    }
  });

  it("starts in the launch profile with the header set, and keeps the fallback in the other profiles", () => {
    const launch = readStaffAuthSettings(
      { STAFF_CLIENT_ADDRESS_HEADER: "X-Forwarded-For" },
      "launch",
      SITE,
    );
    expect(launch).toMatchObject({
      ok: true,
      value: { clientAddressHeader: "x-forwarded-for", requireClientAddress: true },
    });
    for (const profile of ["skeleton", "test", "reader-test"] as const) {
      const s = readStaffAuthSettings({}, profile, SITE);
      expect(s.ok).toBe(true);
      expect(s.ok && s.value.clientAddressHeader).toBeUndefined();
      expect(s.ok && s.value.requireClientAddress).toBeUndefined();
    }
  });

  it("allows plain HTTP for the local fake provider outside launch only when asked", () => {
    const s = readStaffAuthSettings(
      {
        STAFF_OIDC_ISSUER: "http://127.0.0.1:3101",
        STAFF_OIDC_CLIENT_ID: "c",
        STAFF_OIDC_ALLOW_HTTP: "1",
        STAFF_CLIENT_ADDRESS_HEADER: "X-Real-IP",
      },
      "skeleton",
      SITE,
    );
    expect(s).toMatchObject({
      ok: true,
      value: { clientAddressHeader: "x-real-ip", oidc: { allowHttp: true } },
    });
  });
});

describe("sealed cookie values", () => {
  it("round-trips, and refuses another purpose, another key and an altered value", () => {
    const key = Buffer.alloc(32, 1);
    const sealed = seal(key, "a", "payload");
    expect(unseal(key, "a", sealed)).toBe("payload");
    expect(unseal(key, "b", sealed)).toBeUndefined();
    expect(unseal(Buffer.alloc(32, 2), "a", sealed)).toBeUndefined();
    expect(unseal(key, "a", sealed.replace("payload", "paylaod"))).toBeUndefined();
    expect(unseal(key, "a", "no-dot")).toBeUndefined();
    expect(unseal(key, "a", "x".repeat(5000))).toBeUndefined();
    expect(sha256Hex("x")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the log scan (NFR7.8, NFR18.4; BR12.3)", () => {
  it("keeps tokens, subjects and names out of every log line, error reason and access-log entry", async () => {
    const h = authHarness();
    const name = "Canary Person Name";
    const ops = h.account(["ops"], { name });
    const logs = captureLogs();
    const reasons: string[] = [];
    let cookie = "";
    try {
      cookie = cookieOf(await h.signIn(ops.subject));
      const stepped = await h.stepUp(cookie, ops.subject);
      if (!stepped.ok) reasons.push(stepped.error.reason);
      for (const fault of ["bad-signature", "wrong-nonce"] as const) {
        h.provider.next = { ...h.provider.next, fault };
        const r = await h.signIn(ops.subject);
        if (!r.ok) reasons.push(r.error.reason);
      }
      h.provider.next = { ...h.provider.next, fault: undefined };
      const unknown = await h.signIn("canary-subject-of-nobody");
      if (!unknown.ok) reasons.push(unknown.error.reason);
      await h.access.relay.run();
      await h.access.signOut(cookie, "http://localhost:3000/internal");
    } finally {
      logs.stop();
    }
    const token = cookie.split(".")[0];
    const everything = [logs.raw(), reasons.join("\n"), JSON.stringify(h.store.dumpLog())].join(
      "\n",
    );
    for (const canary of [ops.subject, "canary-subject-of-nobody", name, token, cookie]) {
      expect(everything).not.toContain(canary);
    }
    expect(logs.lines().some((l) => l.event === "accesslog.entry")).toBe(true);
  });
});
