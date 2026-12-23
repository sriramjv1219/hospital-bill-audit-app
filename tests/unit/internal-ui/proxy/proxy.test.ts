// internal-ui code-generation Step 13 (NFR7.3; security-design section 2): the proxy sets the policy
// and the nonce on the forwarded request and the policy and robots header on the answer, with a
// fresh 16-byte nonce each time.
import { NextRequest } from "next/server";
import { newNonce, proxy } from "@/proxy";
import { buildInternalPolicy, nonceOf } from "@/units/internal-ui/policy/buildInternalPolicy";

const request = () => new NextRequest("http://localhost:3100/internal/test-set/bills");

/** The forwarded request headers Next.js reads, from the answer's override headers. */
function forwarded(response: Response): Record<string, string | null> {
  const names = (response.headers.get("x-middleware-override-headers") ?? "").split(",");
  return {
    names: names.join(","),
    nonce: response.headers.get("x-middleware-request-x-nonce"),
    policy: response.headers.get("x-middleware-request-content-security-policy"),
  };
}

describe("proxy", () => {
  it("answers the internal policy and noindex, nofollow, and passes the request on", () => {
    const response = proxy(request());
    const policy = response.headers.get("content-security-policy")!;
    const nonce = nonceOf(policy)!;
    expect(policy).toBe(buildInternalPolicy(nonce));
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("sets the same policy and the nonce on the forwarded request headers", () => {
    const response = proxy(request());
    const policy = response.headers.get("content-security-policy")!;
    const sent = forwarded(response);
    expect(sent.policy).toBe(policy);
    expect(sent.nonce).toBe(nonceOf(policy));
    expect(sent.names).toContain("x-nonce");
    expect(sent.names).toContain("content-security-policy");
  });

  it("makes a fresh nonce for every request", () => {
    const nonces = new Set(
      Array.from({ length: 50 }, () =>
        nonceOf(proxy(request()).headers.get("content-security-policy")!),
      ),
    );
    expect(nonces.size).toBe(50);
  });

  it("keeps the incoming request headers", () => {
    const incoming = new NextRequest("http://localhost:3100/internal", {
      headers: { cookie: "hbc_staff=synthetic" },
    });
    const response = proxy(incoming);
    expect(response.headers.get("x-middleware-request-cookie")).toBe("hbc_staff=synthetic");
  });

  it("makes the nonce from 16 random bytes", () => {
    const spy = jest.spyOn(crypto, "getRandomValues");
    const nonce = newNonce();
    expect(Buffer.from(nonce, "base64")).toHaveLength(16);
    expect((spy.mock.calls[0]![0] as Uint8Array).byteLength).toBe(16);
    spy.mockRestore();
  });

  it("adds 'unsafe-eval' only when running in development", () => {
    const env = process.env as Record<string, string | undefined>;
    const before = env.NODE_ENV;
    env.NODE_ENV = "development";
    try {
      expect(proxy(request()).headers.get("content-security-policy")).toContain("'unsafe-eval'");
    } finally {
      env.NODE_ENV = before;
    }
    expect(proxy(request()).headers.get("content-security-policy")).not.toContain("unsafe-eval");
  });
});
