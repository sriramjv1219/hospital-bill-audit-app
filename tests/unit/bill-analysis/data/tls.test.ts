// Step 6: the TLS policy (NFR7.6; security-design.md section 14): TLS 1.1 refused, TLS 1.2
// passes, plain refused. Test certificates are made at run time with openssl and never committed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { connectTls, tlsClientOptions, TLS_MIN_VERSION } from "@/units/bill-analysis/net/tls";

jest.setTimeout(30_000);

let dir: string;
let key: Buffer;
let cert: Buffer;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "hbc-tls-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      path.join(dir, "key.pem"),
      "-out",
      path.join(dir, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  key = readFileSync(path.join(dir, "key.pem"));
  cert = readFileSync(path.join(dir, "cert.pem"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function serve(options: tls.TlsOptions): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = tls.createServer({ key, cert, ...options }, (socket) => socket.end());
    server.on("tlsClientError", () => undefined);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({ port, close: () => server.close() });
    });
  });
}

describe("TLS policy", () => {
  it("passes a TLS 1.2 server with a trusted certificate", async () => {
    const server = await serve({ minVersion: "TLSv1.2", maxVersion: "TLSv1.2" });
    try {
      const connected = await connectTls(`tls://localhost:${server.port}`, { ca: cert });
      expect(connected.ok).toBe(true);
      if (connected.ok) {
        expect(connected.value.getProtocol()).toBe("TLSv1.2");
        connected.value.destroy();
      }
    } finally {
      server.close();
    }
  });

  it("refuses a server offering only TLS 1.1", async () => {
    const server = await serve({
      minVersion: "TLSv1.1",
      maxVersion: "TLSv1.1",
      ciphers: "DEFAULT@SECLEVEL=0",
    });
    try {
      const connected = await connectTls(`tls://localhost:${server.port}`, { ca: cert });
      expect(connected).toMatchObject({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
    } finally {
      server.close();
    }
  });

  it("refuses a certificate it cannot verify", async () => {
    const server = await serve({ minVersion: "TLSv1.2" });
    try {
      expect((await connectTls(`tls://localhost:${server.port}`)).ok).toBe(false);
    } finally {
      server.close();
    }
  });

  it("refuses a plain connection and a malformed URL", () => {
    expect(tlsClientOptions("http://store.example.invalid")).toMatchObject({ ok: false });
    expect(tlsClientOptions("not a url")).toMatchObject({ ok: false });
    const options = tlsClientOptions("https://store.example.invalid");
    expect(options.ok && options.value).toMatchObject({
      minVersion: TLS_MIN_VERSION,
      rejectUnauthorized: true,
      port: 443,
    });
  });
});
