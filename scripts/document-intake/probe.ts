// The document-intake probe (code-generation Step 58; NFR18.1; infrastructure-design review R-06;
// monitoring-design (l)). One run, from outside the app, against a running site:
//   1. POST /api/probe/session with the probe token: a synthetic, marked session;
//   2. POST /api/uploads to announce a tiny synthetic PDF made here;
//   3. PATCH /api/uploads/{fileId} with the whole file as one chunk;
//   4. POST /api/uploads/{fileId}/complete;
//   5. GET /api/uploads, which must list the file as complete;
//   6. DELETE /api/session, which runs deleteSessionData for every unit, whatever happened before.
// It logs `document-intake.probe` with the outcome and the duration only. The token comes from the
// environment (the platform's secret store), never from a file; the script refuses to run without
// it. Neither the token nor the session cookie is ever printed or logged.
//   PROBE_BASE_URL=https://staging.example DOCUMENT_INTAKE_PROBE_TOKEN=... npm run document-intake:probe
import { createHash } from "node:crypto";
import { PROBE_TOKEN_HEADER, PROBE_TOKEN_PATTERN } from "@/contracts/server/routes/probe";
import { INTAKE_PROBE_TOKEN_ENV } from "@/units/document-intake/config";
import { logProbe, registerDocumentIntakeLabels } from "@/units/document-intake/telemetry/events";

/** The notice the probe's file carries. */
export const PROBE_NOTICE = "SYNTHETIC PROBE DOCUMENT - NOT A REAL BILL";

/** The probe's one-page PDF: made here, the same bytes on every run. */
export function probePdf(): Uint8Array {
  const text = `BT /F1 12 Tf 40 700 Td (${PROBE_NOTICE}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets[i] = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(out, "latin1"));
}

/** What a run needs. */
export interface ProbeInput {
  /** The site's origin, for example `https://staging.example`; also sent as the Origin header. */
  readonly baseUrl: string;
  readonly token: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** How a run ended: `ok`, or the step that failed. Never a value from a reply. */
export type ProbeOutcome =
  | { readonly ok: true; readonly durationMs: number }
  | { readonly ok: false; readonly step: ProbeStep; readonly durationMs: number };

/** The steps a failure names. */
export type ProbeStep = "start" | "announce" | "chunk" | "complete" | "list" | "end";

/** Refuses a base URL that is not a bare http(s) origin. */
export function probeOrigin(baseUrl: string): string | undefined {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.username || url.password || url.search || url.hash) return undefined;
    if (url.pathname !== "/" && url.pathname !== "") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** The session cookie pair (`name=value`) from a Set-Cookie header, or undefined. */
export function cookiePair(setCookie: string | null): string | undefined {
  if (!setCookie) return undefined;
  const pair = setCookie.split(";")[0]?.trim();
  return pair && /^hbc_session=[^\s;]+$/.test(pair) ? pair : undefined;
}

/** One probe run (steps 1 to 6). The session is always ended once it was started. */
export async function runProbe(input: ProbeInput): Promise<ProbeOutcome> {
  const now = input.now ?? Date.now;
  const call = input.fetch ?? fetch;
  const started = now();
  const done = (step?: ProbeStep): ProbeOutcome =>
    step
      ? { ok: false, step, durationMs: now() - started }
      : { ok: true, durationMs: now() - started };
  const origin = probeOrigin(input.baseUrl);
  if (!origin || !PROBE_TOKEN_PATTERN.test(input.token)) return done("start");
  const api = (path: string) => `${origin}/api${path}`;

  let session: Response;
  try {
    session = await call(api("/probe/session"), {
      method: "POST",
      headers: { Origin: origin, [PROBE_TOKEN_HEADER]: input.token },
    });
  } catch {
    return done("start");
  }
  const cookie = session.status === 201 ? cookiePair(session.headers.get("set-cookie")) : undefined;
  if (!cookie) return done("start");
  const headers = { Origin: origin, Cookie: cookie };

  let failedAt: ProbeStep | undefined;
  try {
    const file = probePdf();
    const announced = await call(api("/uploads"), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "probe.pdf",
        sizeBytes: file.byteLength,
        sha256: createHash("sha256").update(file).digest("hex"),
        mediaType: "application/pdf",
        groupingKey: "probe",
      }),
    });
    const body = announced.status === 201 ? ((await announced.json()) as { fileId?: unknown }) : {};
    const fileId =
      typeof body.fileId === "string" && /^fil_[A-Za-z0-9_-]{22}$/.test(body.fileId)
        ? body.fileId
        : undefined;
    if (!fileId) {
      failedAt = "announce";
    } else {
      const chunk = await call(api(`/uploads/${fileId}`), {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/octet-stream", "Upload-Offset": "0" },
        body: Buffer.from(file),
      });
      if (chunk.status !== 204) failedAt = "chunk";
      else {
        const complete = await call(api(`/uploads/${fileId}/complete`), {
          method: "POST",
          headers,
        });
        if (complete.status !== 200) failedAt = "complete";
        else {
          const listed = await call(api("/uploads"), { method: "GET", headers });
          const listing =
            listed.status === 200 ? ((await listed.json()) as { files?: unknown }) : {};
          const files = Array.isArray(listing.files)
            ? (listing.files as { fileId?: unknown; uploadState?: unknown }[])
            : [];
          const mine = files.find((f) => f.fileId === fileId);
          if (!mine || mine.uploadState !== "complete") failedAt = "list";
        }
      }
    }
  } catch {
    failedAt ??= "announce";
  }
  try {
    const ended = await call(api("/session"), { method: "DELETE", headers });
    if (ended.status !== 202 && !failedAt) failedAt = "end";
  } catch {
    failedAt ??= "end";
  }
  return done(failedAt);
}

/** The command: refuses without the token or the base URL, naming the variable only. */
export async function probeCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl?: typeof fetch,
): Promise<ProbeOutcome> {
  const token = env[INTAKE_PROBE_TOKEN_ENV];
  if (!token) throw new Error(`probe: set ${INTAKE_PROBE_TOKEN_ENV} (from the secret store)`);
  if (!PROBE_TOKEN_PATTERN.test(token)) {
    throw new Error(`probe: ${INTAKE_PROBE_TOKEN_ENV} is not in the expected form`);
  }
  const baseUrl = env.PROBE_BASE_URL;
  if (!baseUrl || !probeOrigin(baseUrl))
    throw new Error("probe: set PROBE_BASE_URL to the site's origin");
  registerDocumentIntakeLabels();
  const outcome = await runProbe({ baseUrl, token, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  logProbe(outcome.ok ? "ok" : "failed", outcome.durationMs);
  return outcome;
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
if (require.main === module) {
  probeCommand()
    .then((outcome) => {
      console.log(
        outcome.ok
          ? "document-intake probe: ok"
          : `document-intake probe: failed at ${outcome.step}`,
      );
      if (!outcome.ok) process.exitCode = 1;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "failed");
      process.exitCode = 1;
    });
}
