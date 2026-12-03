// A test-only OpenID Connect provider (plan Step 18). It issues signed ID tokens and, on request, bad
// ones: a wrong signature, a wrong issuer or audience, an expired token, a wrong nonce, no second
// factor in `amr`, a stale `auth_time`. Codes are single-use and bound to the PKCE challenge. It runs
// in process (as the `customFetch` of openid-client) for Jest, and as a small HTTP server for
// Playwright (fakeProviderServer.ts). Every identity it hands out is invented; it never talks to a
// real provider and holds no real key.
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";

/** How the next sign-in at the provider goes. */
export interface NextSignIn {
  subject: string;
  amr: string[];
  /** Seconds before now that the person authenticated (`auth_time`). */
  authAgeSeconds: number;
  /** The fault to put in the ID token, if any. */
  fault?:
    | "bad-signature"
    | "wrong-issuer"
    | "wrong-audience"
    | "expired"
    | "wrong-nonce"
    | "no-auth-time";
}

interface IssuedCode {
  clientId: string;
  redirectUri: string;
  challenge: string;
  nonce?: string;
  next: NextSignIn;
  used: boolean;
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

/** One code per call, never reused: a counter plus a hash keeps them unique without randomness here. */
let codeCounter = 0;

export class FakeProvider {
  readonly issuer: string;
  readonly clientId: string;
  private readonly key: KeyObject;
  private readonly otherKey: KeyObject;
  private readonly kid = "synthetic-key-1";
  private readonly codes = new Map<string, IssuedCode>();
  /** The `amr` and subject of the next sign-in; tests change it before each. */
  next: NextSignIn = { subject: "synthetic-subject-ops", amr: ["pwd", "mfa"], authAgeSeconds: 5 };
  /** Every authorization request's parameters, for tests that check what the app asked for. */
  readonly requests: URLSearchParams[] = [];
  /** Token requests seen, by outcome. */
  readonly tokenCalls: { ok: number; refused: number } = { ok: 0, refused: 0 };

  constructor(options: { issuer?: string; clientId?: string } = {}) {
    this.issuer = options.issuer ?? "https://fake-provider.test";
    this.clientId = options.clientId ?? "synthetic-internal-tools";
    this.key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    this.otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  }

  /**
   * The `customFetch` for openid-client: every provider call is answered here, in process. Its options
   * are a `RequestInit` whose body may be a `Uint8Array`.
   */
  readonly fetch = async (
    url: string,
    options: Omit<RequestInit, "body"> & { body?: unknown },
  ): Promise<Response> => this.handle(new Request(url, options as RequestInit));

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(new URL(this.issuer).pathname.replace(/\/$/, ""), "");
    if (path === "/.well-known/openid-configuration") return json(this.metadata());
    if (path === "/jwks") return json(this.jwks());
    if (path === "/authorize") return this.authorizeResponse(url);
    if (path === "/token" && request.method === "POST")
      return this.token(new URLSearchParams(await request.text()));
    if (path === "/end-session") return new Response("signed out", { status: 200 });
    if (path === "/_control" && request.method === "POST") {
      this.next = { ...this.next, ...((await request.json()) as Partial<NextSignIn>) };
      return json({ ok: true });
    }
    return new Response("not found", { status: 404 });
  }

  metadata() {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/authorize`,
      token_endpoint: `${this.issuer}/token`,
      jwks_uri: `${this.issuer}/jwks`,
      end_session_endpoint: `${this.issuer}/end-session`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      authorization_response_iss_parameter_supported: true,
    };
  }

  jwks() {
    const jwk = createPublicKey(this.key).export({ format: "jwk" });
    return { keys: [{ ...jwk, kid: this.kid, alg: "RS256", use: "sig" }] };
  }

  /**
   * What a browser would do at the provider: answers the callback address with a code, the `state` and
   * the issuer, as if the person signed in as {@link next}. Refuses a request without PKCE S256.
   */
  authorize(authorizationUrl: URL | string): URL {
    const params = new URL(authorizationUrl).searchParams;
    this.requests.push(params);
    const redirectUri = params.get("redirect_uri");
    const challenge = params.get("code_challenge");
    if (!redirectUri || !challenge || params.get("code_challenge_method") !== "S256")
      throw new Error("fake provider: PKCE S256 is required");
    if (params.get("client_id") !== this.clientId) throw new Error("fake provider: unknown client");
    codeCounter += 1;
    const code = createHash("sha256")
      .update(`${codeCounter}:${Date.now()}:${challenge}`)
      .digest("base64url");
    this.codes.set(code, {
      clientId: this.clientId,
      redirectUri,
      challenge,
      ...(params.get("nonce") ? { nonce: params.get("nonce") as string } : {}),
      next: structuredClone(this.next),
      used: false,
    });
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", params.get("state") ?? "");
    callback.searchParams.set("iss", this.issuer);
    return callback;
  }

  private authorizeResponse(url: URL): Response {
    try {
      return new Response(null, { status: 302, headers: { location: this.authorize(url).href } });
    } catch {
      return new Response("bad request", { status: 400 });
    }
  }

  private token(form: URLSearchParams): Response {
    const code = this.codes.get(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const refused =
      !code ||
      code.used ||
      form.get("grant_type") !== "authorization_code" ||
      form.get("client_id") !== code.clientId ||
      form.get("redirect_uri") !== code.redirectUri ||
      challenge !== code.challenge;
    if (code) code.used = true; // a second use of the same code is refused, even after a refusal
    if (refused || !code) {
      this.tokenCalls.refused += 1;
      return json({ error: "invalid_grant" }, 400);
    }
    this.tokenCalls.ok += 1;
    return json({
      access_token: b64url(`synthetic-access-${codeCounter}`),
      token_type: "Bearer",
      expires_in: 300,
      id_token: this.idToken(code),
    });
  }

  private idToken(code: IssuedCode): string {
    const now = Math.floor(Date.now() / 1000);
    const fault = code.next.fault;
    const claims: Record<string, unknown> = {
      iss: fault === "wrong-issuer" ? "https://other-provider.test" : this.issuer,
      sub: code.next.subject,
      aud: fault === "wrong-audience" ? "someone-else" : code.clientId,
      iat: fault === "expired" ? now - 3_600 : now,
      exp: fault === "expired" ? now - 1_800 : now + 300,
      amr: code.next.amr,
      ...(fault === "no-auth-time" ? {} : { auth_time: now - code.next.authAgeSeconds }),
      ...(code.nonce ? { nonce: fault === "wrong-nonce" ? "not-the-nonce" : code.nonce } : {}),
    };
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: this.kid }));
    const payload = b64url(JSON.stringify(claims));
    const signingKey = fault === "bad-signature" ? this.otherKey : this.key;
    const signature = sign("sha256", Buffer.from(`${header}.${payload}`), signingKey);
    return `${header}.${payload}.${b64url(signature)}`;
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
