# Scalability Design — test-set-quality (U10)

The test set grows by hand, not with the number of families. So this unit scales by storage size only: there is no per-family growth, no queue and no fan-out (NFR14.7). This document gives the scaling approach, the limits that keep load bounded, the re-done access-log estimate (open point R-13), and the thresholds at which the design is checked again.

## Sources

- Requirements: `construction/test-set-quality/nfr-requirements/scalability-requirements.md` (NFR14.1 to NFR14.7) and `performance-requirements.md`.
- Open point R-13: `construction/test-set-quality/nfr-requirements/reviews/review-03.md`.
- rules-access's access-log sizing (2,000 entries a day, about 360,000 rows over 180 days): `construction/rules-access/nfr-requirements/scalability-requirements.md`.
- Answers and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Scaling approach

- **Stateless web routes.** Every test-set route keeps no state between requests, apart from the 30-second health answer (security-design section 9). Any number of web processes can serve them. The ExportArchive and UploadSession rows hold all export and upload progress, so a part or chunk can land on any process.
- **One worker.** The worker runs the hourly jobs, the one-minute render job and the one-minute export-claim job. Only one export build and at most 2 renderer children run at a time. That bounds the worker's memory: a few chunk buffers for the build, plus up to 1 GiB for each renderer child, set by an operating-system limit (security-design section 5).
- **No sharding and no replicas.** At 2,000 bills the database stays under about 5 GB (NFR14.3). One primary database is enough.
- **File area, with the pictures.** NFR14.2 plans about 10 GB of pages at 2,000 bills. The rendered pictures add to it. A 150 dpi PNG of a printed bill page is planned at about 0.5 MB, and only PDF pages get one. If every page were a PDF, that adds about 5 GB, so about 15 GB of pages and pictures at 2,000 bills (about 3.75 GB at 500). On top of that, at most: 50 quarantined originals with their pictures (about 2.75 GB), one export of 2 GiB, and the 30-day version history of `bills/` used as the recovery point, which keeps deleted and replaced objects for 30 days (planned at 10% extra). The planning figure for the plan's quota is therefore **20 GB at 2,000 bills**, and about 6 GB at 500 bills.

## 2. Limits that keep load bounded

| Limit | Value | Where enforced |
|---|---|---|
| Page; pages per bill | 25,000,000 bytes; 60 | Upload completion and the sink (security-design section 4) |
| Upload chunk; export part | 4 MiB | Route body limit; ranged read |
| One export archive | 2 GiB, `EXPORT_TOO_LARGE` above | Build request (security-design section 6) |
| Exports in progress per account | 1 (`building`, or `ready` before `expiresAt`) | Build request |
| Builds at once | 1, in the worker | Export-claim job |
| Renderer children at once | 2 in the worker; 2 per web process, with a queue of at most 10 | Render job; web app renderer pool (security-design section 5) |
| Calls per staff session | 120 a minute; clients pace to 100 | rules-access boundary; internal-ui |
| Health route work | One query and one read per process per 30 s | Cached answer (security-design section 9) |
| Quarantined originals | Up to 50 at once (planning) | Sweep sized for 50 (performance-design section 8) |

## 3. Access-log volume, re-done with every read (NFR14.6, R-13)

BR11.1 writes an entry on every staff access. The requirements' estimate counted only page opens, export bills and downloads. Here it is redone with every read that writes an entry. Two kinds of call write none:

- export parts after the first, and export state polls, which use `checkAccess`;
- the health route.

| Kind of entry | Assumption at 500 bills | Entries a year |
|---|---|---|
| Page opens | 5 pages per bill. Views per page: upload 1, identifier check 1, two labellers 2 each, reconciliation 2, so 8 in all | 20,000 |
| Bill detail and labelling reads | 2 labellers × about 10 reads per bill (detail, labelling data, own label) | 10,000 |
| Labels and differences in reconciliation | About 5 reads per bill | 2,500 |
| Lists, dashboard and coverage report | About 20 a working day × 250 days | 5,000 |
| Quarantine views (beta) | 50 originals × 5 pages × 2 views | 500 |
| Export entries | One per bill per export, about 12 exports of up to 500 bills | 6,000 |
| Export downloads, writes and promotions | Downloads, registrations, labels, reconciliations, withdrawals, imports and promotions | About 4,000 |
| **Total at 500 bills** | | **About 48,000** |

- **At 500 bills**, the total stays under the requirements' figure of 50,000 a year, about 130 a day.
- **At 2,000 bills**, the fourfold sizing of NFR14.1, the bill-driven rows scale by 4. That gives about 180,000 a year, about 500 on an average day and a few thousand on a busy labelling day.
- **Against rules-access's sizing**, that is within its 2,000 a day. Over 180 days of retention it is about 90,000 rows, inside the 360,000 it is sized for.
- **The state polls are exempt.** Without that, a 15-minute build polled every 5 seconds would add 180 entries per export. That is the reason for `checkAccess` on the state route.

## 4. Capacity thresholds

| Measure | Watch at | Action |
|---|---|---|
| File-area use | 80% of the plan's quota (alert); the quota is sized from the 20 GB planning figure (section 1) | Move to a larger plan, or check the orphan sweep's counts for content it missed |
| In-set bills | 1,500 (release-checklist item) | Re-time the coverage report and dashboard queries before passing 2,000 (NFR14.7) |
| Access-log entries from this unit | Over 1,500 on any day, from the weekly summary | Review with rules-access's sizing |
| Export build time | Over 10 minutes for a 2 GiB archive | Check the store's throughput, or lower the cap |
| Quarantine at once | Over 40 originals | Check the sweep's run time against 10 minutes |

## Assumptions & Open Questions

- The views per page and reads per bill are planning figures. The access-log count test and the founder's weekly summary replace them with measured counts after the first real labelling month. [assumption]
- The 0.5 MB size of a rendered picture is a planning figure, replaced by the measured average after the first month of labelling. [assumption]
- Free plans of the chosen database and object store may not cover 20 GB of files. If a paid plan is needed, that is stated when the products are chosen in Infrastructure Design. [assumption]
