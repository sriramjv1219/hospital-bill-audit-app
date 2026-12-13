# Scalability Requirements — feedback-insights (U7)

These are the load and growth figures feedback-insights must handle, from the pilot to the 10-times case of NFR14. They size the store, the deletion job and the quality view.

## Sources

- Inception requirement NFR14 (10 times pilot volume, the pilot planned at about 10,000 audits a month): `inception/requirements-analysis/requirements.md`.
- The record's fields, the 90-day retention and the deletion job: `construction/feedback-insights/functional-design/entities.md`, `rules.md` (BR5, BR6) and `functional-spec.md` (W5, W6).
- The sizing and the decisions applied directly, and answers Q2 and Q4: `nfr-requirements-questions.md` in this folder.

## Load model

| Dimension | Pilot | 10-times case (NFR14) | Basis |
|---|---|---|---|
| Audits a month | 10,000 | 100,000 | NFR14 |
| Records stored a month (at most half consent) | 5,000 | 50,000 | [assumption] consent rate |
| Records held at once (90 days) | about 15,000 | about 150,000 | 3 months of records |
| Records falling due a day | about 170 | about 1,700 | records a month / 30 |
| Feedback calls at the busiest hour, on average | about 22 a minute | about 220 a minute | [assumption] each audit makes up to 20 calls, with a fifth of a day's audits in the busiest hour (100,000 / 30 days / 5 × 20 / 60 minutes) |
| Feedback calls in a burst (load-test target) | 3,000 a minute | 3,000 a minute | 50 sessions at once, each at the 60-a-minute rate limit (NFR7.5); the same 50 as NFR14.4. About 13 times the 10-times average, because a family rates many findings within a minute or two |
| Insurance Check increments a month | up to 10,000 | up to 100,000 | at most one per audit (BR3.2) |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR14.1 | The four family feedback routes meet NFR1.1 at the burst target of 3,000 calls a minute across all sessions: 50 sessions at once, each at its 60-a-minute limit. This is about 13 times the busiest-hour average at the 10-times case (about 220 a minute), a margin kept on purpose because calls come in bursts. | Load test at that rate with 50 synthetic sessions against the test environment. | NFR14; decision applied directly |
| NFR14.2 | The record store holds 150,000 unexpired records within the NFR1.2 target. One record is at most 64 KB as stored, and the record schema refuses a larger one, so the store needs at most about 10 GB at the 10-times case and about 1 GB at the pilot (at typical sizes about 1.5 GB and 150 MB). At the 10-times case this is more than most free plans hold, so a paid plan may be needed then. That is stated when the store product is chosen. | Store-size metric (NFR18.1) watched in the pilot; a schema test refuses a record over 64 KB. | NFR14; Q2 A |
| NFR14.3 | The deletion job keeps up with the 10-times case: 1,700 records due a day, about 70 an hour, removed by the next run after each falls due. After a 24-hour outage of the worker, the first run removes the whole backlog (up to 2,000 records) within NFR2.1's 10 s. | Catch-up timing test with 2,000 due synthetic records. | NFR14; BR6.4 |
| NFR14.4 | The Insurance Check total is one row increased with an atomic increment, which takes up to 100,000 increments a month and 50 at the same moment without a lost count. | Concurrency test: 50 eligible sessions click at once and the total rises by exactly 50. | NFR14; BR3.3 |
| NFR14.5 | The session-keyed entities (ratings, plan answer, flag, write token, feedback rate count) live in the session store with the session's other data, keyed by session. They grow with live sessions only and are deleted with each session, so they add no long-term growth. | Registry test (BR4.3); deletion test finds no row left after a session ends. | NFR14; BR4.2 |

## Scaling approach

- **Family calls:** the app process is stateless apart from the per-process late-write guard (functional-spec, Assumptions), so it scales out with the rest of the family service. The token write already checks the "deletion has started" marker inside the session store (contracts BR5.9; reliability NFR3.3), so splitting family routes and `endSession` across processes cannot let a token land after deletion.
- **Store:** one PostgreSQL-compatible database (Q2 A), with an index on the delete-by time and the record ID as the key. No sharding is needed at 150,000 rows.
- **Quality view:** counted in the store (Q4 A). If NFR1.2 is missed as data grows, the first step is an index or a stored per-finding column, not a summary table. A summary table would be a new design decision.
- **What degrades first:** the quality view. It slows before any family call does, because family calls touch one session's rows only.

## Assumptions & Open Questions

- The consent rate (at most half) and the calls per audit (up to 20) are assumptions. The pilot measures both, and the targets use the upper estimates. [assumption]
- Whether the chosen store's free plan holds the pilot's data is checked in Infrastructure Design.
