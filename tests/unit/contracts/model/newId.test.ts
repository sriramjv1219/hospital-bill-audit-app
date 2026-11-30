// Step 6: the ID generator (BR3.2, NFR7.3; TS-4).
import crypto from "node:crypto";
import { newCorrelationId, newId, newOpaqueName, parseId } from "@/contracts/server/ids/newId";
import { ID_KINDS } from "@/contracts/server/ids/kinds";

describe("newId", () => {
  afterEach(() => jest.restoreAllMocks());

  it("generates 10,000 distinct IDs, each 22 URL-safe characters after the prefix", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i += 1) {
      const id = newId("SessionId");
      expect(id.startsWith("ses_")).toBe(true);
      expect(id.slice(4)).toMatch(/^[A-Za-z0-9_-]{22}$/);
      seen.add(id);
    }
    expect(seen.size).toBe(10_000);
  });

  it("draws 16 bytes from the secure random source for every ID", () => {
    const spy = jest.spyOn(crypto, "randomBytes");
    newId("FileId");
    newId("ReportId");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, 16);
  });

  it("uses the secure source's bytes and not Math.random", () => {
    const random = jest.spyOn(Math, "random");
    jest.spyOn(crypto, "randomBytes").mockImplementation(() => Buffer.alloc(16, 0xff) as never);
    expect(newId("LineId")).toBe(`lin_${"_".repeat(21)}w`);
    expect(random).not.toHaveBeenCalled();
  });

  it("gives each kind its own prefix", () => {
    expect(newId("FindingId").startsWith(ID_KINDS.FindingId.prefix)).toBe(true);
    expect(newId("BetaConsentId").startsWith("bcn_")).toBe(true);
  });

  it("makes correlation IDs and opaque names from the same source", () => {
    expect(newCorrelationId()).toMatch(/^req_[A-Za-z0-9_-]{22}$/);
    expect(newOpaqueName()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe("parseId (BR3.1)", () => {
  it("accepts an ID of the expected kind", () => {
    const id = newId("CaseId");
    expect(parseId("CaseId", id)).toEqual({ ok: true, value: id });
  });

  it("refuses an ID of another kind, a wrong length and a non-string", () => {
    expect(parseId("CaseId", newId("JobId")).ok).toBe(false);
    expect(parseId("CaseId", "cas_short")).toEqual({
      ok: false,
      error: { code: "VALIDATION_FAILED", reason: "not an ID of the expected kind" },
    });
    expect(parseId("CaseId", undefined).ok).toBe(false);
  });
});
