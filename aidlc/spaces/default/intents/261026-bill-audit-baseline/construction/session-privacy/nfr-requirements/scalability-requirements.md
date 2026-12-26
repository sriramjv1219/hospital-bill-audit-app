# Scalability Requirements — session-privacy (U2)

session-privacy must carry 10 times pilot volume without slowing the family's check (NFR14). Its records are tiny and short-lived, so its scaling question is not storage but speed under many small reads: every family request resolves a session, and the progress screen does so every 3 seconds. It must also end many sessions at once, for example after an outage, without falling behind. This file sets the load model and the checks.

## Sources

- Inception requirement NFR14: `inception/requirements-analysis/requirements.md`.
- The arrival model other units used: `construction/case-processing/nfr-requirements/scalability-requirements.md` (about 55 first runs in the busy hour) and `construction/document-intake/nfr-requirements/` (the same 10,000 checks a month). The external probe every 5 minutes: `construction/document-intake/nfr-requirements/reliability-requirements.md` NFR3.1.
- D-CD2 (progress every 3 s): `inception/contract-design/contract-summary.md`.
- Rules BR1.5, BR1.6, BR5.7 and BR6.6: `construction/session-privacy/functional-design/rules.md`.
- The sizing applied directly: `nfr-requirements-questions.md` in this folder. The design check of these requirements: `reviews/review-01.md` in this folder (R-03).

## Load model

| Figure | Value | How it is derived |
|---|---|---|
| Family sessions a month at 10x | about 10,000 | NFR14: one session per check |
| Probe sessions a month | about 8,640 | one every 5 minutes (document-intake NFR3.1); each lives a few seconds |
| New family sessions in the busy hour | about 55 | 10,000 / 30 / 24 × 4 (busy hour at 4 times the average) |
| Live sessions at once, busy hour | about 60 | about 55 an hour, each live for up to about an hour (the check itself, then up to 30 minutes idle after the tab is closed) |
| Live sessions the store must hold without slowing | at least 600 | 10 times the busy hour's live sessions (applied directly) |
| `resolveSession` calls at the busy hour | about 20 a second | about 60 live sessions, most of them polling progress every 3 s while a report is prepared, plus their other requests |
| Sessions ended by the sweep in the busy hour | about 40 | most families close the tab instead of pressing "I'm done" (an estimate; the load test uses all 55) |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR14.1 | **Load.** The unit meets every target in `performance-requirements.md` at the busy-hour load above, at 10x: about 55 new family sessions and 12 probe sessions an hour, about 60 live sessions, `resolveSession` at about 20 calls a second, and every session ended within the hour (55 endings an hour). The load test runs at **twice** that request rate (40 `resolveSession` calls a second) to leave room. | Basic load test in the test environment with synthetic sessions and synthetic bills only, at that rate, with the sweep running. | NFR14; applied directly |
| NFR14.2 | **Capacity.** With at least **600 live sessions** in the store and 100 ENDING sessions, every target of `performance-requirements.md` still holds, and a sweep run still finishes within 55 s. The sweep's selections (ACTIVE sessions by last activity, ENDING sessions by claim expiry and attempt order) read only the rows they need, so their time does not grow with the number of sessions that are not due. | Load test with 600 live and 100 ENDING sessions seeded in the store; the 95th percentiles and the `session.sweep` durations are compared with the run at normal load. | NFR14; BR1.6; BR5.7; applied directly |
| NFR14.3 | **Burst of endings (review-01 R-03).** When **200** sessions become due at once (for example after a worker outage at the busy hour), with healthy owners and a healthy store: the first sweep run marks all of them ENDING within 10 s (performance NFR1.6), taking no claim (reliability NFR3.6). Every one has its first attempt within **3 minutes**, with no run over 55 s. A healthy ending takes about 2 s, so 10 slots starting work for 45 s get through about 200 endings a run; the 3 minutes leaves room for slower calls. With one owner down, each ending takes up to 15 s of a run (reliability NFR3.5), so a run starts about 30. The 200 then get their first attempts over about 7 runs, and stuck sessions wait until they have. None is lost, ended twice or left without its job cancelled. | Stress test: 200 sessions made due at once with a fake clock and healthy stub owners; check `endingSince` against the first attempt of each, and that each ends with every owner confirmed. The same with one stub owner timing out: every session has its first attempt within 8 runs, and none takes more than 15 s of one run. | NFR14; BR5.7; BR6.6; review-01 R-03 |
| NFR14.4 | **Scaling out.** The app runs as any number of processes, and the worker as any number of workers, with no change of code: they share nothing but the session store (BR1.6). The call limit is counted in the store, so it holds across processes (security NFR7.7). The sweep runs on one worker at a time through case-processing's store-held run lock (case-processing NFR3.11), and endings are fenced by the claim token, so adding workers never makes an ending run twice. | Test with two app processes and two workers: the call limit holds across both app processes; each sweep run happens once a minute; no session has two runners. | NFR14; BR1.6; BR6.6 |
| NFR14.5 | **Records stay small.** A session's rows are a few kilobytes, all deleted when it ends, so the schema stays under a few megabytes at 10x and does not grow from month to month. Expired guarded rows and closed markers are removed by the sweep (security NFR7.3). | Store-size check after the load test, and again after every session has ended: no session row and no expired marker remains. | NFR14; BR6.5 |
| NFR14.6 | **Sessions never wait for each other.** Each write is conditional on one session's own `revision` (BR1.5); there is no lock across sessions. Under the NFR14.1 load, fewer than **1%** of session writes need a second try, and none uses up its 3 tries, including two tabs of one browser writing at once. | Concurrency test: 50 sessions each sending 10 writes at once from two tabs; count the second tries. | NFR14; BR1.5 |
| NFR14.7 | **Shared server, bounded connections.** The session store shares its server with document-intake and case-processing (Q2 A). The app and the worker each use a connection pool of a fixed, configured size, and the pools of all units together stay under the server's connection limit at the NFR14.1 load, so no unit is starved of connections. NFR Design sets the pool sizes; Infrastructure Design checks the total against the chosen product's limit. | Configuration review; during the load test, no call waits more than 50 ms for a connection. | NFR14; Q2 A |

## Added beyond the answers (for the approval step)

- Counting the probe's sessions in the load (about 12 an hour), and running the load test at twice the expected request rate (NFR14.1).
- The burst test of 200 sessions due at once, with healthy owners and with one owner down (NFR14.3, review-01 R-03).
- Fewer than 1% second tries (NFR14.6) and the connection-pool bound on the shared server (NFR14.7).

## Assumptions & Open Questions

- The arrival model of case-processing and document-intake holds (about 10,000 checks a month, one session each, a busy hour at 4 times the average); the load test is the check. [assumption]
- How long a family session lives is an estimate (about an hour including the 30-minute idle tail); the live-session gauge (observability NFR18.1) shows the real figure after launch, and the 600-session capacity leaves a wide margin. [assumption]
