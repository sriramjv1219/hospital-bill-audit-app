// The fake OpenID Connect provider as a small local HTTP server, for the Playwright tests (plan
// Step 19). It listens on 127.0.0.1 only, issues invented identities only, and is started by
// playwright.config.ts beside the app. `POST /_control` sets how the next sign-in goes.
import { createServer } from "node:http";
import { FakeProvider } from "./fakeProvider";

const PORT = Number(process.env.FAKE_PROVIDER_PORT ?? "3101");
const ISSUER = `http://127.0.0.1:${PORT}`;
const provider = new FakeProvider({ issuer: ISSUER, clientId: "synthetic-internal-tools" });

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(`${ISSUER}${req.url ?? "/"}`, {
      method: req.method,
      headers,
      ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
    });
    provider
      .handle(request)
      .then(async (response) => {
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      })
      .catch(() => {
        res.writeHead(500);
        res.end();
      });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`fake provider listening on ${ISSUER}\n`);
});
