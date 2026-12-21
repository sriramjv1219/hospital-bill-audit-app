# Observability Design — document-intake (U3)

This file says how document-intake shows that uploads work and that originals are being deleted, without showing any family's data (`nfr-requirements/observability-requirements.md`, NFR18.1 to NFR10.1). Its health signal is "bytes held past their time", and its alerts are aimed at deletion as much as at errors.

## Sources

- Requirements: `construction/document-intake/nfr-requirements/observability-requirements.md` (NFR18.1 to NFR18.5, NFR10.1, and the alert table) and `reliability-requirements.md` (NFR3.1, the probe).
- The open point R-17: `nfr-requirements/reviews/review-02.md`.
- The contracts logger, event registry and job runner: `inception/contract-design/contract-summary.md`, `contracts/server/log/logger`, `contracts/server/jobs/scheduledJobs.ts`.
- The operation phase rules (one health metric and one error-rate metric per component): `aidlc/spaces/default/memory/phases/operation.md`.
- Answers Q1 and Q2: `nfr-design-questions.md` in this folder.
- The first review of this stage, finding R-10: `reviews/review-01.md` in this folder.

## 1. Metrics (NFR18.1)

Every metric is a count, a time or a gauge. Its labels come only from closed lists (`operation`, `outcome`, `mode`, `code`, `reason`, `kind`, `state`, `waited`, `burst`), and never a session, file, document or page ID.

| Metric | Kind | Labels | Meaning |
|---|---|---|---|
| `document_intake_oldest_byte_age_seconds` | gauge | — | **Health:** age of the oldest byte held in the area, set by each sweep run; should stay under 1 hour |
| `document_intake_files_past_cap` | gauge | — | **Health:** files past the 24-hour cap found in the last run |
| `document_intake_last_sweep_success_seconds` | gauge | — | **Health:** time since the last successful sweep run |
| `document_intake_calls_total` | count | `operation`, `outcome` (`ok`, `refused`, `busy`, `unavailable`, `internal`) | **Error rate:** failed is `busy`, `unavailable` or `internal`; the monthly complement is the good-call ratio of NFR3.1 |
| `document_intake_call_duration_seconds` | histogram | `operation`, `waited` (`yes`, `no`) | Times per operation; `waited` separates calls that waited on a cut (R-15) |
| `document_intake_completion_duration_seconds` | histogram | `burst` (`yes`, `no`), `outcome` | Completion time. `burst` is `yes` when the service saw at least 5 completions in the 10 s before this one arrived (scalability-design section 2). A completion refused `busy` at the permit wait is counted here with its outcome, so a refused file is not lost from the measure (R-10) |
| `document_intake_refusals_total` | count | `code` | Refusals by code |
| `document_intake_busy_total` | count | `reason` (`renderer-queue-full`, `renderer-wait`, `cut-wait`, `lock-wait`) | **Designed busy answers (R-17):** a capacity signal |
| `document_intake_render_permits_held` | gauge | — | Renderer permits held across the service, of 4, read from the permit table |
| `document_intake_cut_reverted_total` | count | `reason` (`renderer-unreachable`, `store-error`, `commit-lost`) | Started cuts put back to their state before the cut (reliability-design section 3, step 9) |
| `document_intake_files` | gauge | `state` | Files by state, from the sweep |
| `document_intake_render_total` | count | `mode`, `outcome` (`ok`, `damaged`, `timeout`, `memory`, `wrong-password`, `too-many-pages`, `encrypted`) | Renderer calls |
| `document_intake_render_duration_seconds` | histogram | `mode` | Cut time; the step-up rule of scalability-design section 2 reads this |
| `document_intake_render_queue_wait_seconds` | histogram | — | Time waiting for a permit |
| `document_intake_bytes_held` | gauge | — | Bytes in the area, from the sweep's listing |
| `document_intake_deletions_total` | count | `kind` (`release`, `removal`, `refusal`, `session`, `cap`, `stuck-reset`), `outcome` (`confirmed`, `retried`) | Deletions |
| `document_intake_beta_handover_total` | count | `outcome` | Beta hand-overs (closed beta only) |
| `document_intake_sweep_duration_seconds`, `document_intake_sweep_sessions_deleted_total` | histogram, count | — | Clean-up runs |
| `document_intake_probe_total`, `document_intake_probe_duration_seconds` | count, histogram | `outcome` | The external probe's results |

The metric test runs scenarios S1 to S26 and checks that each metric moves as expected and carries no ID label.

## 2. Alerts (NFR18.2, NFR18.3, R-17)

Alerts page the builder, who owns them, through the alerting service chosen with hosting. The founder gets a weekly summary of stale originals, failed hand-overs and failed sweep runs.

| Alert | Raised by | Threshold | Severity |
|---|---|---|---|
| `alert.document-intake.stale-original` | The sweep (BR9.3) | Any file past the 24-hour cap in a run, with the count | page; in the weekly summary |
| `alert.scheduled-job-failed` | The contracts job runner | A failed `document-intake-sweep` run | page; in the weekly summary |
| Sweep missing | The log and alert service, absence rule | No `scheduled-job.ran` line for `document-intake-sweep` for 15 minutes | page |
| `alert.beta-handover-failed` | Release or session end | Each failed or abandoned hand-over | page; in the weekly summary |
| Session deletion not confirmed | session-privacy, after its 5 retries | Each session left `ENDING` | page |
| Renderer failing | The log and alert service | Over 20% of `document_intake_render_total` not `ok` or `wrong-password` over 15 minutes, with at least 10 calls | page |
| Area near its quota | The log and alert service | `document_intake_bytes_held` at 80% of the plan's quota | page |
| Error rate, slow burn | The log and alert service | Over 0.5% of **all** the unit's calls failed over 1 hour, with at least 200 calls | page |
| Error rate, fast burn | The log and alert service | Over 2% of **all** the unit's calls failed over 15 minutes, with at least 50 calls | page |
| Error rate, low volume | The log and alert service | 5 or more failed calls within 15 minutes when the unit has fewer than 50 calls in that time | page |
| Upload probe failing | The external probe | Two probe uploads in a row fail, so within 10 minutes | page |

**How the error-rate alerts change (R-17).** They are counted over the whole unit, not per operation.
- At the sized busy hour (about 280 completions, so a few thousand calls an hour), the slow-burn and fast-burn alerts work.
- At pilot volume, the low-volume rule and the probe are the signals.
- Designed `busy` answers count as failed, so a capacity problem pages through the same alerts. `document_intake_busy_total` on the dashboard shows which kind it is.

This change to the alert table is listed for the founder at the approval step. The alert test fires each row in the test environment, and checks that the weekly summary arrives once.

## 3. Logs (NFR18.4)

- Logs go only through the contracts logger, with its closed lists. This unit registers the following lists:
  - its operation names;
  - its outcome labels;
  - its refusal codes;
  - the renderer modes and outcomes;
  - the busy reasons;
  - the sweep's counts.
- No line carries a session, file, document or page ID, a reference code, a file name, a password, a title or page text (BR1.2).
- **Request IDs.** Each request gets a random request ID, which goes in its log lines and the renderer's request header, so a renderer failure can be tied to its request. The ID is not derived from any session or file ID.
- **The renderer** writes nothing. Its standard error is discarded in every form. The intake renderer client (LC-6) logs `mode`, `outcome`, duration, page count and request ID.
- **Tests.** The log-capture test over every scenario, and the marker test (security-design section 13), check this.

## 4. Dashboard (NFR18.5)

One dashboard, owned by the builder, in the alerting service:
- calls and failed calls by outcome;
- busy answers by reason;
- files by state;
- refusals by code;
- renderer outcomes, cut time, permit wait, permits held and reverted cuts;
- completion time by `burst`;
- bytes held and the oldest byte's age;
- sweep runs, duration and sessions deleted;
- probe results.

It is set up with the alerting service and shown working on synthetic test traffic.

## 5. SLI and SLO

| SLI | SLO | Window | Alerting below breach |
|---|---|---|---|
| Good-call ratio: calls not `busy`, `unavailable` or `internal`, over all calls | at least 99.5% | calendar month | Slow burn at 0.5% over 1 hour, fast burn at 2% over 15 minutes, low-volume rule, probe |
| Typical completion time, outside a burst: `document_intake_completion_duration_seconds` with `burst="no"` | 95% within 5 s | rolling 7 days | Dashboard; the step-up rule reads cut time |
| Typical completion time, inside a burst: the same metric with `burst="yes"` | 95% within 7 s (Q2 C, Q2a A) | rolling 7 days | Dashboard; the step-up rule reads cut time |
| Bytes held past their time | 0 files past the 24-hour cap | every sweep run | Page on any |

## 6. Incidents (NFR10.1)

The incident plan names `alert.document-intake.stale-original` and "session deletion not confirmed" as possible personal-data incidents. For each it says:
- how to check whether a real bill was involved: the session's records and key space, by count only, without opening any file;
- when the CERT-In 6-hour report applies.

The walk-through before launch covers one of these alerts.

## Assumptions & Open Questions

- The thresholds of the renderer alert and of the low-volume rule (5 failures in 15 minutes) are starting values, tuned after the first month of real use. The slow-burn alert is never raised above the 0.5% budget, and the "bytes held" alerts are never weakened. [assumption]
- The alerting service, its absence alerts and the probe runner are chosen with hosting (OQ2). If its free plan cannot page or keep the dashboard, the paid need is stated then.
