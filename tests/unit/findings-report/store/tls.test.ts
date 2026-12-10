// The findings-report store TLS policy (plan Step 7; NFR7.3, R-06): a local test server on
// 127.0.0.1 with a throwaway self-signed certificate made at run time and never committed. Plain
// connections and a server offering only TLS 1.1 are refused; TLS 1.2 and 1.3 pass.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import {
  connectStoreTls,
  storeTlsOptions,
  TLS_MIN_VERSION,
} from "@/units/findings-report/store/tls";

jest.setTimeout(30_000);

let dir: string;
let key: Buffer;
let cert: Buffer;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "hbc-fr-tls-"));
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

function serveTls(options: tls.TlsOptions): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = tls.createServer({ key, cert, ...options }, (socket) => socket.end());
    server.on("tlsClientError", () => undefined);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({ port, close: () => server.close() });
    });
  });
}

function servePlain(): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.end("plain\n"));
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({ port, close: () => server.close() });
    });
  });
}

describe("findings-report store TLS policy (NFR7.3)", () => {
  it("is TLS 1.2 or later with verified certificates", () => {
    expect(TLS_MIN_VERSION).toBe("TLSv1.2");
    const options = storeTlsOptions("tls://store.example.test:6380");
    expect(options).toMatchObject({
      ok: true,
      value: { minVersion: "TLSv1.2", rejectUnauthorized: true, servername: "store.example.test" },
    });
  });

  it("refuses a plain URL and something that is not a URL", () => {
    expect(storeTlsOptions("redis://127.0.0.1:6379")).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(storeTlsOptions("not a url")).toMatchObject({ ok: false });
  });

  it("connects to a TLS 1.2 and a TLS 1.3 server with a trusted certificate", async () => {
    for (const version of ["TLSv1.2", "TLSv1.3"] as const) {
      const server = await serveTls({ minVersion: version, maxVersion: version });
      try {
        const connected = await connectStoreTls(`tls://127.0.0.1:${server.port}`, { ca: cert });
        expect(connected.ok).toBe(true);
        if (connected.ok) connected.value.destroy();
      } finally {
        server.close();
      }
    }
  });

  it("refuses a server that offers only TLS 1.1", async () => {
    const server = await serveTls({
      minVersion: "TLSv1",
      maxVersion: "TLSv1.1",
      ciphers: "DEFAULT@SECLEVEL=0",
    });
    try {
      const connected = await connectStoreTls(`tls://127.0.0.1:${server.port}`, { ca: cert });
      expect(connected).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    } finally {
      server.close();
    }
  });

  it("refuses a plain server and an untrusted certificate", async () => {
    const plain = await servePlain();
    try {
      const connected = await connectStoreTls(`tls://127.0.0.1:${plain.port}`, { ca: cert }, 2_000);
      expect(connected).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    } finally {
      plain.close();
    }
    const server = await serveTls({ minVersion: "TLSv1.2" });
    try {
      const untrusted = await connectStoreTls(`tls://127.0.0.1:${server.port}`);
      expect(untrusted).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    } finally {
      server.close();
    }
  });
});
