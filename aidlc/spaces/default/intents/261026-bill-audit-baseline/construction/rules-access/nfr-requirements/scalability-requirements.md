# Scalability Requirements — rules-access (U9)

rules-access is a small, quiet unit: a library that two to five people change a few times a week, read by every run. The scaling question is how many runs read it, and how large the library can grow, not how many staff use it.

## Sources

- Inception requirements NFR14 (10 times pilot volume, about 10,000 audits a month) and NFR1, NFR2: `inception/requirements-analysis/requirements.md`.
- Library limits in the design: `construction/rules-access/functional-design/rules.md` (BR1.8, BR5.11, BR6.5) and bill-analysis's own limit of 100,000 catalogue entries (`units/bill-analysis/model/snapshotContent.ts`).
- Answers Q4, Q5 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Capacity planning

| Dimension | Pilot | 10 times pilot (NFR14) | Hard limit | Scaling mechanism |
|---|---|---|---|---|
| Audits a month | about 10,000 | about 100,000 (about 3,300 a day; up to about 7,000 pins a day if every audit is re-run once) | none set by this unit | Cached snapshots by label; one build per label per process |
| Catalogue entries | up to 20,000 | up to 20,000 | 100,000 | Store indexes by key; snapshot cache by size |
| Reference items | up to 5,000 | up to 5,000 | bounded by list limits (BR1.8) | As above |
| Library versions | tens | hundreds | no limit; never deleted | Revisions are small and keyed by item and version |
| Staff users | up to 5 | up to 5 | up to 5 sized | One store, no sharding |
| Access-log entries | 2,000 a day by staff, plus at most 100 refused sign-ins a day per client address | the same | 180 days kept, about 360,000 rows from staff plus a bounded number from refused sign-ins | Daily retention job under its own store role (security NFR7.8) |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR14.1 | At 10 times pilot volume the unit still meets NFR1.1 and NFR2.1: pins are served from the worker's cache except the first of each new label, so the store sees one build per label per worker process, not one per audit. | Load test at 7,000 pins a day equivalent with a label change every hour; store read count is proportional to labels, not pins. | NFR14; Q4 A |
| NFR14.2 | Cached snapshots are bounded by size as well as count: at most 8 labels and 256 MB per process, oldest dropped first. At the 100,000-entry limit (about 100 MB each) the cache therefore holds 2 labels; a run never fails because the cache is full, it builds again. | Test that fills the cache past its size bound and still pins correctly; memory measurement at the limit. | NFR14; NFR1.1 |
| NFR14.3 | The library has a stated growth path: up to the limits above with no change of design. Beyond them (more than 100,000 entries or more than 5 staff) is a new decision, not an overload. A change set or import over 50,000 items is refused with a clear reason, not slowed. | Limit tests at the boundary values for each limit. | NFR14; BR6.5 |
| NFR14.4 | The internal tools hold for 5 staff sessions at 120 requests a minute each with no other scaling step; a sixth caller or a flood is limited, not queued without bound (HTTP 429). | Rate-limit test with 6 sessions. | NFR14; security NFR7.11 |

## Assumptions & Open Questions

- The questions file's 'Applied directly' line says the 10-times case is 200,000 audits a month; the inception figure (NFR14) is 10 times about 10,000, which is 100,000 a month. The 7,000 pins a day above counts one re-run per audit as a safe upper bound. This note corrects that line without reopening the confirmed answers. [assumption]
- The unit scales by running more worker processes, each with its own cache; there is no shared cache service. If hosting makes that costly, NFR Design reconsiders a shared cache. [assumption]
- At the hard limit a snapshot is large enough that building one is a visible cost (10 s, NFR1.1); the launch library is expected to be a fifth of that.
