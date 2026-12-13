**Architecture Review:** Code Generation, feedback-insights (U7), iteration 1
**Reviewer:** aidlc-architecture-reviewer-agent
**Iteration:** 1

### Summary

I found no Critical or Major problems. I read the plan, the code and the checked-in tests, but did not re-run any of the builder's reported results. The privacy promise holds in the code:
- **Stored hour:** records carry only a whole-hour `storedHour`, and `delete_by` is exactly 90 days after it.
- **Time bounds:** the SQL functions reject a `delete_by` outside +89 days to +90 days 1 hour of the store's own clock, and a `now` more than 5 minutes off.
- **Reads and deletion:** the reader never returns expired rows, and the deletion job runs every minute.
- **Hardening and grants:** every function is `SECURITY DEFINER` with `pg_temp` last on its search path. `EXECUTE` is revoked from `PUBLIC` and granted per role, and no role has table rights. The role-matrix and hardening tests check all of this.
- **Guarded store and deletion budget:** every session-store write checks the closed marker. The 2 s `markClosed`, 5 s guard wait and 10 s total budget are implemented as designed (R-07).
- **Route order and body limit:** the routes check Origin, then the session, then the rate limit, then the schema. The 1 KB body limit is tested.
- **Logging:** `feedback.call` carries only the operation, duration and failure code. The log-scan test checks for session IDs, record IDs, tokens, stored times and canary values.
- **Boundaries and released units:** the unit imports only contracts, enforced by lint, and the changes to released units match CN-29 to CN-31. Traceability and manifest paths all resolve, and no changed file is missing from the manifest.

The five findings below are Minor.

### Findings

| ID | Severity | Status | Location | Finding | Evidence | Suggested fix |
|---|---|---|---|---|---|---|
| R-01 | Minor | New | units/feedback-insights/consent/consentedRecordWriter.ts, `newRecordId` | The record ID is built from `newId("JobId")`, not from `newOpaqueName()` as the approved plan says. `JobId` is the one ID kind the logger lets through (`contracts/server/log/logger.ts`: "non-session kinds, plus JobId"). So a record ID is the same kind of value as a job ID that is allowed in log lines. | Plan line 171: "16 secure random bytes from `newOpaqueName()` ... No ID kind is added." Code: `newId("JobId").slice("job_".length)`. The deviation is listed in code-summary.md with no reason. The 22-character format is identical, so the SQL check `^[A-Za-z0-9_-]{22}$` is unaffected. | Use `newOpaqueName()` as planned. Add a test that a record ID never passes the logger's ID filter. |
| R-02 | Minor | New | units/feedback-insights/insurance/insuranceCounter.ts, `count` | If `increment_insurance_total` times out on the client, the outcome is unknown, since the database may have committed. The code treats every failure as "not counted" and removes the flag, so a retry can count the same session twice. BR3.3 and AC6.6.3 treat over-counting as the failure to avoid. The pool destroys the timed-out connection but does not cancel the statement. | `raised.ok` is false for `STORE_UNAVAILABLE`, which leads to `removeIfOpen`. `pool.ts` maps "Query read timeout" to `STORE_UNAVAILABLE`. The writer's server limit is 4 s and the client limit is 5 s, so a late commit is unlikely but possible. | Keep the flag when the failure is `STORE_UNAVAILABLE` and remove it only on a definite refusal. Otherwise record the undercount-versus-overcount trade-off as an accepted risk in the design. |
| R-03 | Minor | New | contracts/server/guard/lateWriteGuard.ts, `closeWithin` | `closeWithin` stamps the closed marker with the injected clock, but `beginWrite`, `close` and `purgeExpired()` use `Date.now()`. In production both are `Date.now()`, so nothing breaks. With a fake clock far from real time, `beginWrite` would purge the marker at once, and the unit tests could pass or fail for the wrong reason. | `closeWithin` calls `this.purgeExpired(now)` and `this.closed.set(sessionId, now)` with the injected value. `close` uses `Date.now()` and `purgeExpired()` defaults to `Date.now()`. | Use one clock source in the guard, or document that the injected clock must track `Date.now()` and add a test with a skewed clock. |
| R-04 | Minor | New | code-generation/code-summary.md, "Digest and accuracy run"; code-generation-plan.md, Q12 | The summary says the check-logic digest changed because of `vocabulary.ts` (Step 3). The digest also covers `units/bill-analysis/builder`, and `buildBillModel.ts` there was changed to add `clinicalTerms`. Q12's reasoning is that matching stays outside the digest, which is true only for `views/clinicalTerms.ts`. The conclusion (a new approved accuracy run is needed) is right, but the stated cause is incomplete. | `scripts/lib/logic-digest.mjs` lists `units/bill-analysis/builder` and `contracts/server/vocabulary/vocabulary.ts`. The git diff shows `units/bill-analysis/builder/buildBillModel.ts` modified. | Correct the summary and the sign-off text to name both digest inputs. Note that the builder change affects only the consented extract, not any finding. |
| R-05 | Minor | New | code-generation/source-manifest.json, `app/api/findings/`; units/feedback-insights/deletion/deletionJob.ts, `MAX_BATCHES_PER_RUN` | Two precision gaps. (a) The manifest claims the whole route folder `app/api/findings/`, but only `[findingId]/rating/route.ts` changed and `mark/route.ts` is untouched. (b) The deletion job stops after 200 batches (100,000 records) per run. That cap is not in the approved plan or design and is reported only as a deviation. Past-due gauges and alerts exist, so a backlog is visible, but "nothing past 90 days" then relies on the next run. | The manifest has the directory path, and git status shows one modified route file under it. The plan describes a loop until a short batch. The cap is in code and in code-summary.md "Deletion cap". | List `app/api/findings/[findingId]/rating/route.ts` instead of the folder. Record the 200-batch cap as an approved design change, and confirm the 5-minute and 1-hour past-due alerts cover a backlog. |

### Strengths

- **SQL functions:** the functions are well hardened. They use typed parameters only, no temporary table, an explicit `search_path` ending in `pg_temp`, and default privileges revoked from `PUBLIC`. The owner cannot sign in, and the migrator reaches it only through `SET ROLE`. The store's own clock is bounded to ±40,000,000 seconds.
- **Privacy at the database:** the fold into "Other", the hidden total and the rule that no returned row describes fewer than 5 records are done in SQL, then re-checked in memory.
- **Record write:** the `store_record` insert-if-absent, the check that each (procedure, check ID) has exactly one `record_first` row, and the partial unique index keep a record's group rows consistent.
- **Consented write path:** one attempt has a 10 s limit. The attempt leaves the guard only once its store calls settle, and a refused attempt after deletion started logs nothing (S20).
- **Boundaries:** lint stops this unit importing the app, other units or `KeyedStore`. Each role client is limited to its own caller, and `pg` is limited to `store/pg`, `store/migrate.ts` and `scripts/feedback-insights`.
- **Tests:** the DB tests cover the role matrix, role attributes, time limits, connection destruction on client timeout, clock bounds and migrations. The unit tests cover the 1 KB limit, rate-limit ordering with invalid bodies counting, the log scan and the guarded store.
- **Traceability:** 109 items map to files that exist, and the 6 N/A items are named release gates, not code.

### Verdict

**Verdict:** READY
