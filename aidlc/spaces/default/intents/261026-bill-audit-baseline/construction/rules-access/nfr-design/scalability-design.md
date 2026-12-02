# Scalability Design — rules-access (U9)

rules-access is read by every run and changed by a few people. Its scaling design is therefore about keeping reads cheap and bounded, not about spreading writes.

## Sources

- Requirements: `construction/rules-access/nfr-requirements/scalability-requirements.md` (NFR14.1 to NFR14.4) and `performance-requirements.md`.
- Unit design: `construction/rules-access/functional-design/functional-spec.md` and `rules.md` (BR5, BR6.5).
- Answers Q1, Q2 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Scaling approach

| Part | Approach | Why |
|---|---|---|
| Runs reading rules (worker) | Add worker processes; each has its own cache by label | Snapshots are immutable by label, so caches never disagree; the store sees one build per label per worker (NFR14.1) |
| Library writes | One library-wide lock (30-second wait, then `LIBRARY_BUSY`), one writer at a time; approvals over 2,000 edits run by the builder's command | A few approvals a day; the lock gives gap-free version numbers (NFR3.4) at no cost |
| Internal tools | One app deployment, rate-limited per session | 5 users; no scaling step needed (NFR14.4) |
| Store | One relational store; read-heavy tables indexed by item and start day | Sized well inside one store (NFR14.3) |
| Access log | Insert-only, indexed by time; daily retention delete | About 360,000 rows plus a bounded refused-sign-in stream |

## 2. Caches and limits

- The worker cache is bounded to 8 labels and 256 MB, oldest dropped first; at the 100,000-entry limit it holds two labels, and an overfull cache means a rebuild, never a failure (NFR14.2).
- Rate limits are counted in the store with a single-row update per window, with the host's own limiting in front when offered (Q1 A); limits are 10 a minute on sign-in per address and 120 a minute per session on the internal API (NFR14.4).
- A change set or import over 50,000 items is refused with a clear reason, not slowed (NFR14.3).

## 3. Capacity thresholds

| Signal | Threshold | Action |
|---|---|---|
| Builds per hour per worker | More than 6 | A label is changing too often; check for an import loop |
| Pin build time at the 95th percentile | Over 2.4 s (80% of the target) | Page (observability design); consider a richer index or a precomputed copy |
| Catalogue entries | Over 80,000 | Ticket; plan the next step before the 100,000 limit |
| Cache bytes in use | Over 200 MB at the 95th percentile | Ticket; the cache bound is nearly the limit |
| Access-log rows | Over 1,000,000 | Ticket; check refused-sign-in volume |

## 4. Beyond the stated limits (a documented next step)

More than 100,000 entries or more than 5 staff is a new decision (NFR14.3). The first step would be a precomputed snapshot per label stored beside the library (written once by the first builder, read by any worker), which also removes the build cost from cold workers; it is not built now.

## Assumptions & Open Questions

- Several worker processes may run; if hosting runs one, the design is unchanged and the cache simply matters less. [assumption]
- The precomputed-snapshot step in section 4 is a documented option, not a commitment.
