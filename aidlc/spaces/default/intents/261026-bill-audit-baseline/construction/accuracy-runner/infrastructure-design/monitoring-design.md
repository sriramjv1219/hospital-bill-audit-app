# Monitoring Design — accuracy-runner (U12)

The runner has no server and nothing watches it between runs. Its monitoring is what each run reports: the run log (`runs/<runId>/run-log.json`), the launcher's summary on the screen and the launcher's exit code. All three hold counts, figures, IDs, reason codes, versions and the fingerprint only, never bill content (NFR8.1).

## Sources

- Run log fields, write order, failure handling and safe output: `construction/accuracy-runner/nfr-design/security-design.md` (sections 5, 6, 7 and 8).
- Requirements NFR4.5, NFR4.6, NFR6.1, NFR7.5, NFR7.6, NFR8.1 and NFR16.1: `construction/accuracy-runner/nfr-requirements/security-requirements.md`.
- The decisions applied directly: `infrastructure-design-questions.md` in this folder.

## Metrics & KPIs

Most rows below are run-log fields that NFR Design section 5.3 already lists. Four are added by this stage for Code Generation, and are marked "(added)": pages read per minute, reader process replacements, the model checksum set, and the check-logic digest with the generator version (`cicd-pipeline.md` section 9). The exit codes are 0 for a complete run, 2 for a run that completed with refused or failed bills, and 1 for a failed run. They are this stage's decision applied directly, and they extend NFR Design section 6.

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| Bills listed, admitted, refused and failed, each with its reason code | Run log | Any refused or failed bill means exit code 2 | Shows whether the whole set was scored (security-design section 6) |
| Run time in total, regeneration and reading | Run log | 8 hours for 500 bills | The run-time target (NFR4.5) |
| Pages read per minute and reader process replacements (added) | Run log | Regular replacements after crashes mean the reader is unstable | First sign of a reader problem |
| Extra lines per bill | Run log | — | Context for reading accuracy (NFR4.1) |
| Empty-figure notes ("not measured") | Run log and launcher summary | Any figure not measured is listed | No zero is mistaken for a result (NFR4.6) |
| Result-file fingerprint | Run log, checked again by the launcher | The launcher's own hash must equal the logged one | The value compared at promotion (NFR7.5) |
| Commit, image ID, clean flag, reader and rule versions, manifest SHA-256; model checksum set, check-logic digest and generator version (added) | Run log, with the digest and generator version read from the image's `build-info.json` | — | Ties every figure to exactly what was measured (NFR7.6, NFR16.1) |

## Alerts

There is no alerting service. The launcher's exit code and summary are the alert, seen by the person who started the run.

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Run failed (exit code 1) | Bad snapshot, bad manifest, model checksum mismatch, nothing scored, an internal error, a container that did not exit 0, or a run log that is not complete. No result file is kept | High | The builder, on the screen |
| Run incomplete (exit code 2) | The result file is written, but some bills were refused or failed. The summary lists the counts by reason | Medium | The builder, on the screen. The founder decides whether to carry the file |
| Run over time | Total run time is over 8 hours | Low | The builder, through the summary. Remedy: raise the pool size (security-design section 7) |
| Fingerprint mismatch (exit code 1) | The launcher's hash differs from the run log | High | The builder. The result file is deleted, as for a failed run |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Run time for 500 bills | 8 hours or less | Each full run [assumption until the first full synthetic run] |
| Repeatability: two runs on the same inputs give the same file apart from `runId` and `ranAt` | 100% | Each container test run in the automatic checks, with the real reader (NFR6.1) |

Availability and latency targets do not apply: nothing is served.

## Logs & Tracing

- **Logs.** The run log is the only log. It is written with sorted keys, through the contracts unit's allow-list logger, and as the last file of a run (security-design section 5.2). Schema errors and uncaught exceptions are reduced to codes (security-design section 8). Docker's own container log is not kept, because the container is started with `--rm`.
- **Tracing.** None is needed. Each run is one process tree in one container, and the run ID ties together the run folder, the run log and the result file.
- **Dashboards.** None. The launcher's summary is the one view. It shows the counts, the timing, the figures marked "not measured", the path of the result file and its fingerprint.

## Assumptions & Open Questions

- The person running the tool reads the launcher's summary at the end of each run. Nothing else reports a failed overnight run. [assumption]
