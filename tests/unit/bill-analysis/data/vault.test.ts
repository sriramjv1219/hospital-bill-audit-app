// Step 6: the identifier vault and key ring (security-design.md section 3; NFR7.2, NFR8.3, TS-3).
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { SessionId } from "@/contracts/types/ids";
import { IdentifierVault } from "@/units/bill-analysis/vault/identifierVault";
import { KeyRing, KEY_RELOAD_INTERVAL_MS } from "@/units/bill-analysis/vault/keyRing";
import { openSealed } from "@/units/bill-analysis/vault/open";
import {
  EnvSecretStore,
  InMemorySecretStore,
  type IdentifierKeyRecord,
} from "@/units/bill-analysis/vault/secretStore";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import { REPO_ROOT, throwawayKey } from "../helpers";
import { readRecord, session } from "./records";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-01T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const key = (keyId: string, activatesAt: number): IdentifierKeyRecord => ({
  keyId,
  material: throwawayKey(),
  activatesAt: iso(activatesAt),
});
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

async function ring(
  keys: IdentifierKeyRecord[],
  now = T0 + HOUR,
  usage = new InMemoryBillAnalysisStore(),
) {
  const secretStore = new InMemorySecretStore(keys);
  const started = await KeyRing.start({ secretStore, usage, now: () => now });
  if (!started.ok) throw new Error(started.error.reason);
  return { ring: started.value, secretStore, usage };
}

describe("identifier vault", () => {
  it("seals with a fresh nonce each time and never stores the clear value", async () => {
    const { ring: r } = await ring([key("key_one", T0)]);
    const vault = new IdentifierVault(r);
    const sid = session();
    const a = await vault.seal(sid, "uhid", "SYN-UH-000101");
    const b = await vault.seal(sid, "uhid", "SYN-UH-000101");
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.nonce).not.toBe(b.value.nonce);
    expect(a.value.keyId).toBe("key_one");
    expect(JSON.stringify(a.value)).not.toContain("SYN-UH-000101");
    expect(await openSealed(r, sid, "uhid", a.value)).toEqual({ ok: true, value: "SYN-UH-000101" });
  });

  it("refuses to open a value sealed for another session or another field", async () => {
    const { ring: r } = await ring([key("key_one", T0)]);
    const vault = new IdentifierVault(r);
    const sid = session();
    const sealed = await vault.seal(sid, "phone", "+91 90000 00001");
    if (!sealed.ok) throw new Error("seal failed");
    expect(code(await openSealed(r, session(), "phone", sealed.value))).toBe("NOT_FOUND");
    expect(code(await openSealed(r, sid, "address", sealed.value))).toBe("NOT_FOUND");
    const tampered = { ...sealed.value, ciphertext: `${sealed.value.ciphertext.slice(0, -2)}AA` };
    expect(code(await openSealed(r, sid, "phone", tampered))).toBe("NOT_FOUND");
  });

  it("refuses to open with a key the ring does not hold", async () => {
    const { ring: r } = await ring([key("key_one", T0)]);
    const sealed = { keyId: "key_gone", nonce: "AAAAAAAAAAAAAAAA", ciphertext: "AAAA" };
    expect(code(await openSealed(r, session(), "uhid", sealed))).toBe("NOT_FOUND");
  });

  it("is opened only by the DOC-03 comparison and the age band (architecture test)", async () => {
    const unitRoot = path.join(REPO_ROOT, "units/bill-analysis");
    const files = (await readdir(unitRoot, { recursive: true }))
      .map(String)
      .filter((f) => f.endsWith(".ts"));
    const allowed = /^(vault\/open\.ts|checks\/document\/doc03\.ts|builder\/ageBand\.ts)$/;
    for (const file of files) {
      const source = await readFile(path.join(unitRoot, file), "utf8");
      if (/bill-analysis\/vault\/open["']/.test(source)) expect(file).toMatch(allowed);
    }
  });
});

describe("key ring", () => {
  it("refuses to start without a current key (nothing is stored unsealed)", async () => {
    const usage = new InMemoryBillAnalysisStore();
    const none = await KeyRing.start({ secretStore: new InMemorySecretStore(), usage });
    expect(code(none)).toBe("INTERNAL");
    const onlyFuture = new InMemorySecretStore([key("key_next", T0 + 48 * HOUR)]);
    expect(code(await KeyRing.start({ secretStore: onlyFuture, usage, now: () => T0 }))).toBe(
      "INTERNAL",
    );
  });

  it("seals with the key that activated last and holds a published key before it is used", async () => {
    const { ring: r } = await ring([
      key("key_old", T0 - 24 * HOUR),
      key("key_new", T0),
      key("key_next", T0 + 24 * HOUR),
    ]);
    expect(r.current().keyId).toBe("key_new");
    expect(r.heldKeyIds()).toContain("key_next");
  });

  it("keeps a retired key in use and drops one no reading carries", async () => {
    const usage = new InMemoryBillAnalysisStore();
    await usage.putPageReading(readRecord(session(), { sealedWith: "key_inuse" }));
    const { ring: r } = await ring(
      [key("key_inuse", T0 - 72 * HOUR), key("key_unused", T0 - 48 * HOUR), key("key_now", T0)],
      T0 + HOUR,
      usage,
    );
    expect(r.heldKeyIds()).toEqual(["key_inuse", "key_now"]);
  });

  it("picks up a new key on reload and keeps its keys when the secret store does not answer", async () => {
    let now = T0 + HOUR;
    const secretStore = new InMemorySecretStore([key("key_one", T0)]);
    const usage = new InMemoryBillAnalysisStore();
    const started = await KeyRing.start({ secretStore, usage, now: () => now });
    if (!started.ok) throw new Error("start failed");
    const r = started.value;
    secretStore.publish(key("key_two", T0 + 2 * HOUR));
    now = T0 + 3 * HOUR;
    expect(code(await r.reload())).toBe("OK");
    expect(r.current().keyId).toBe("key_two");
    secretStore.failNextList = true;
    expect(code(await r.reload())).toBe("OK");
    expect(r.current().keyId).toBe("key_two");
  });

  it("reloads every 10 minutes on a timer", async () => {
    jest.useFakeTimers();
    try {
      const { ring: r } = await ring([key("key_one", T0)]);
      const reload = jest.spyOn(r, "reload").mockResolvedValue({ ok: true, value: undefined });
      r.startReloading();
      r.startReloading(); // a second start is ignored
      jest.advanceTimersByTime(KEY_RELOAD_INTERVAL_MS * 2);
      expect(reload).toHaveBeenCalledTimes(2);
      r.stopReloading();
      jest.advanceTimersByTime(KEY_RELOAD_INTERVAL_MS);
      expect(reload).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("never destroys a key", async () => {
    const { ring: r, secretStore } = await ring([
      key("key_old", T0 - 72 * HOUR),
      key("key_now", T0),
    ]);
    await r.reload();
    expect(secretStore.keyIds()).toEqual(["key_now", "key_old"]);
  });
});

describe("local secret store", () => {
  const material = Buffer.from(throwawayKey()).toString("base64");
  const env = (value: unknown) => ({ IDENTIFIER_KEYS: JSON.stringify(value) });

  it("reads keys from IDENTIFIER_KEYS", async () => {
    const store = new EnvSecretStore(
      env([{ keyId: "key_local", key: material, activatesAt: "2026-11-01T00:00:00Z" }]),
    );
    const listed = await store.listIdentifierKeys();
    expect(listed.ok && listed.value.map((k) => [k.keyId, k.material.byteLength])).toEqual([
      ["key_local", 32],
    ]);
  });

  it("refuses a missing, malformed, wrongly shaped or short key set", async () => {
    expect(code(await new EnvSecretStore({}).listIdentifierKeys())).toBe("NOT_FOUND");
    expect(code(await new EnvSecretStore({ IDENTIFIER_KEYS: "{" }).listIdentifierKeys())).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(await new EnvSecretStore(env([{ keyId: "x" }])).listIdentifierKeys())).toBe(
      "VALIDATION_FAILED",
    );
    const short = env([{ keyId: "key_s", key: "AAAA", activatesAt: "2026-11-01T00:00:00Z" }]);
    expect(code(await new EnvSecretStore(short).listIdentifierKeys())).toBe("VALIDATION_FAILED");
  });

  it("keeps a sealed value of one session out of another session's reach (data inventory)", async () => {
    const { ring: r } = await ring([key("key_one", T0)]);
    const vault = new IdentifierVault(r);
    const a = "ses_AAAAAAAAAAAAAAAAAAAAAA" as SessionId;
    const sealed = await vault.seal(a, "policyNumber", "SYN-POL-0001");
    expect(sealed.ok && JSON.stringify(sealed.value)).not.toContain("SYN-POL");
  });
});
