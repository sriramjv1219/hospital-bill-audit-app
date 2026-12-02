# Observability Requirements — rules-access (U9)

This sets what rules-access reports about itself, what raises an alert before a target is missed, and how it helps an incident be understood. Logs and metrics carry only allow-listed fields: event names, error codes, durations, counts, check IDs, library labels and staff IDs. Never a token, an identity subject, a display name, an item value or free text.

## Sources

- Inception requirements NFR10, NFR18: `inception/requirements-analysis/requirements.md`; `aidlc/spaces/default/memory/phases/operation.md` (one health metric and one error-rate metric per component; alerts set below the SLO).
- The unit's rules: `construction/rules-access/functional-design/rules.md` (BR7, BR11, BR12).
- Targets these alerts protect: `performance-requirements.md` (NFR1.1, NFR1.2) and `reliability-requirements.md` (NFR3.1, NFR3.2, NFR3.3) in this folder.
- Answers Q3, Q4 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR18.1 | The unit reports one health metric and these error and work metrics. Health: a probe of one read route and the sign-in start route, every minute. Work and errors: pin and snapshot-build time with the cache hit ratio, fallback pins used, approvals, stale changes and refused changes by code, imports and their sizes, sign-ins and refusals, role denials, access-log writes and failures, retention-job runs, store call time and errors, and the number of overdue items. All are counts and timings only. Access-log entries are also sent as allow-listed log events to the logging service (security NFR7.8). | Metrics present in the test environment; log-scan test that finds no token, subject, name or item value. | NFR18; `phases/operation.md` |
| NFR18.2 | Alerts fire before targets are missed (the alerting service is chosen with hosting, OQ2): (a) page: an access-log write fails; (b) page: the library store is unreachable for 2 minutes; (c) page: a pin fails twice in a row, or fallback snapshots have been used for 30 minutes (before the 1-hour limit of NFR3.1); (d) page: pin build time at the 95th percentile passes 80% of NFR1.1 (2.4 s) over 15 minutes; (e) ticket: more than 3 refused sign-ins from one address in 10 minutes, or any sign-in refused for a missing second factor; (f) ticket, weekly: overdue review items or items owned by a deactivated account exist; (g) ticket: a declared check has no stored row for more than a day, or a retired check is still in new snapshots. Every page-level alert reaches a person within 5 minutes of the condition (the notification latency NFR10.1 relies on). | One test per alert that fires on a forced condition and stays quiet in normal use. | NFR18; NFR3.1; BR7.1; BR4.2 |
| NFR18.3 | One dashboard owned by the builder shows: pin latency and cache hit ratio, fallback use, store errors and call time, access-log write failures, sign-ins and refusals, pending and stale changes, and the overdue count. | Dashboard exists in the test environment and shows each of these. | NFR18 |
| NFR18.4 | Every log line and metric label of this unit is on the allow-list the contracts logger enforces; the unit adds the labels `libraryVersion` (the label), `changeKind` (a fixed list) and `staffId` to the fixed set, each kept only after the unit's value check accepts it, as bill-analysis does for its own labels. | Allow-list test; log-scan test over every route. | NFR18; contracts NFR8; BR12.3 |

## Log and metric retention (by kind)

| Kind | Retention | Notes |
|---|---|---|
| Application logs (error and warning) | 30 days | Allow-listed fields only |
| Metrics | 1-minute detail for 7 days, 5-minute detail for 30 days | Health and error-rate metrics kept at full detail |
| Access log (a stored record, not an application log) | 180 days, expired by the store | Append-only (security NFR7.8) |
| Change log (stored records) | Kept with the library for its life | Needed to rebuild old labels (BR5.1) |

## Assumptions & Open Questions

- The alerting service, the dashboard tool and the log store are chosen with hosting (OQ2). Their free plans must keep 30 days of logs and allow the alerts above. [assumption]
- The alert thresholds are starting values to be tuned against real traffic in the first month after launch.
