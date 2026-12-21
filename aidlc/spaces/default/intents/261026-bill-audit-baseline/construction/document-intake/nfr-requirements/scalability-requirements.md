# Scalability Requirements — document-intake (U3)

document-intake grows with the number of families, because every check starts with an upload. NFR14 asks for 10 times pilot volume, about 10,000 checks a month, without missing NFR1 or NFR2. Everything this unit holds lives for a session only and is deleted after reading or at session end. So it grows with the number of sessions running at once, not over time.

## Sources

- Inception requirements NFR14 and FR4.4: `inception/requirements-analysis/requirements.md`.
- bill-analysis's sizing (about 15 pages a check, a busy hour at 4 times the average): `construction/bill-analysis/nfr-requirements/security-requirements.md`, NFR14.1.
- What the unit holds: `construction/document-intake/functional-design/entities.md`. The clean-up job: `functional-spec.md` W16.
- Answer Q3 and the sizing applied directly: `nfr-requirements-questions.md` in this folder. This stage's design review: `reviews/review-01.md` in this folder.

## Arrival model

| Figure | Value | How it is derived |
|---|---|---|
| Checks a month | 10,000 | NFR14: 10 times pilot volume |
| Average checks an hour | about 14 | 10,000 / 30 days / 24 hours |
| Busy-hour checks | about 56, or about 1 a minute | 4 times the average, as bill-analysis sized it |
| Files and pages a check | about 5 files and 15 pages [assumption] | bill-analysis's sizing |
| Time a family spends uploading | about 5 to 10 minutes on 4G [assumption] | Taking photos and sending about 20 MB |
| Sessions uploading at once in the busy hour | about 5 to 10, so **10** is the requirement | 1 a minute × 5 to 10 minutes |
| Files one session sends at once | at most 3 | family-ui's choice (performance assumptions) |
| File completions | about 280 in the busy hour, about 5 a minute; bursts of up to 10 within 10 s | 56 checks × 5 files; a burst is 10 sessions each finishing a file at once |
| Stress figure | 50 sessions uploading at once | 5 times the requirement, used only to show the unit degrades safely |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR14.1 | **Load.** The unit meets `performance-requirements.md` with 10 sessions uploading at once, as in the arrival model. Each session sends 5 files of about 3 pages, at most 3 at once, while case-processing reads the completed ones. | Load test in the test environment with that model and synthetic files: every 95th-percentile target of performance NFR1.1 to NFR1.6 is met. | NFR14; review-01 R-04 |
| NFR14.2 | **Renderer capacity.** The service runs at least 4 renderer calls at once across its server processes, at most 2 per process. At a typical cut of about 2 s, that clears a burst of 10 completions within about 5 s, which meets NFR1.2's 5 s for typical files. A call that cannot start within 10 s answers `STORE_UNAVAILABLE`, and family-ui retries. | Burst test: 10 completions of typical synthetic files started within 1 s all meet NFR1.2. | NFR14; NFR1; review-01 R-04 |
| NFR14.3 | **Stress.** With 50 sessions uploading at once, the unit may answer some calls `STORE_UNAVAILABLE`, but: <br>• no file is lost, corrupted or left stuck; <br>• every retried call succeeds once the load drops; <br>• no original outlives its time. | Stress test at 50 sessions, then a check of every file's state and of the object-store area after all sessions end. | NFR14; review-01 R-04 |
| NFR14.4 | **Bytes held.** <br>• One session holds at most about 2.5 GB in the worst case: 20 files of 25,000,000 bytes, plus up to 100,000,000 bytes of parts each (security NFR7.16). <br>• The planning figure is about 40 MB a session [assumption]: 15 pages of about 1.3 MB, held as original and parts. That gives about 400 MB at the 10 sessions of NFR14.1, and about 2 GB at the stress figure. <br>• The object-store area's use is a metric, with an alert at 80% of the chosen plan's quota (observability NFR18.2), so growth is seen before uploads fail. | Metric and alert test with a lowered quota in the test environment. | NFR14; Q3 A; review-01 R-02 |
| NFR14.5 | **Records.** One session has at most 20 files (plus re-uploads), 60 pages, its documents, one checklist and its rate counts, which is a few kilobytes. Records are deleted at session end, so the store stays under a few megabytes and does not grow from month to month. | Store-size check after the load test of NFR14.1, and again after every session has ended: no intake record remains. | NFR14; FR2.4 |
| NFR14.6 | **Locks.** The one-at-a-time intake lock (BR3.11) is per session, so sessions never wait for each other. Holding the lock never includes the renderer call (functional-spec section 2), so one session's 30-second cut does not block its own chunk receipts or other files' announcements. | Concurrency test: during a 60-page cut, another file of the same session is announced and receives chunks within NFR1.1. | NFR14; BR3.11; R-20 |
| NFR14.7 | **Clean-up job.** One sweep run handles up to 200 sessions with records or bytes within NFR1.6. Above that, it handles the oldest 200 first and continues on the next run. The 24-hour cap (BR9.3) is checked on every file each run, whatever the session count. | Sweep test with 300 synthetic sessions: two runs clear them, and no file passes 24 hours. | NFR14; BR9.1 to BR9.3 |
| NFR14.8 | The server side scales out by adding processes. Nothing is kept in a process's memory between requests: the lock, the split-attempt marker and every file's state live in the shared record store, and the bytes live in the object store (reliability NFR3.5, Q3 A). | Test with two server processes serving one session: chunks, completion and the lock work across them. | NFR14; Q1 A (R-20); Q3 A |

## Assumptions & Open Questions

- The figures of about 15 pages and 5 files a check, about 1.3 MB a page, and 5 to 10 minutes of uploading are planning assumptions. They are measured once live. [assumption]
- If the chosen object store's free plan does not cover the peak bytes held, the paid need is stated when it is chosen with hosting (OQ2). [assumption]
- The number of server processes, and whether the renderer runs as a child process or in its own container (security NFR7.7), are chosen with hosting in Infrastructure Design.
