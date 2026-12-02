# Performance Design — rules-access (U9)

This turns the unit's speed requirements (`construction/rules-access/nfr-requirements/performance-requirements.md`, NFR1.1 to NFR2.1) into patterns. Pseudocode only.

## Sources

- Requirements: `performance-requirements.md`, `scalability-requirements.md` and `tech-stack-decisions.md` in `construction/rules-access/nfr-requirements/`.
- Workflows W1 to W7 and rules BR1.6, BR5, BR6: `construction/rules-access/functional-design/`.
- Time limits: `inception/contract-design/contract-summary.md`.
- Answers Q2 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Pin path (NFR1.1, NFR2.1)

[SnapshotCache] sits in the worker and is the only thing a run touches.

```
pinSnapshot():
  n   = store.latestVersionNumber()          # one indexed read, at most 20 ms
  day = istDay(now)
  label = n + "." + day
  lastPinned = { label, readAt: now }                   # kept for the fallback (reliability design 1)
  if cache.has(label): return { snapshot: cache.get(label), usedFallback: false }   # 50 ms p95
  snap = snapshotBuilder.build(label)                   # 3 s at launch size
  cache.put(label, snap)                                # evict oldest beyond 8 labels or 256 MB
  return { snapshot: snap, usedFallback: false }
```

- The cache key is the label, so entries never go stale and need no invalidation (immutable content, BR5.3). A new approval makes a new number; the next pin has a new label and builds fresh.
- The cache is bounded by label count and bytes (NFR14.2). A put that would pass 256 MB drops the oldest labels first; an entry larger than the whole bound is served but not kept.
- `snapshotAt(label)` for an existing label reads nothing from the store on a hit; on a miss it builds, like a pin.
- **Warm-up (Q2 A).** When the worker starts it pins the latest label once before taking jobs, so the first run does not wait. If the store is down at start the worker still starts, and pins fail until the store returns; nothing is kept on disk.
- Concurrent pins for the same missing label share one build (a single in-flight promise per label), so a burst of runs after a new approval builds once.

## 2. Building a snapshot (NFR1.1)

[SnapshotBuilder] reads only stored rows.

1. One read for the version's publication time (to check the label's day, BR5.3).
2. Per item type, one set-based query: for each key, the revisions published in versions up to the label's number with `effectiveFrom` on or before the day, ordered by start day then revision number, taking the last per key; ended winners are dropped (BR1.6). An index on (item key, effective-from day, revision) serves this.
3. Group into the published shapes by the mapping in `entities.md`, serialise with sorted keys, hash for the file form when asked.

Streaming rows keeps memory near the snapshot's own size. At launch size (20,000 catalogue entries, 5,000 reference items) the build is at most 3 s; at 100,000 entries at most 10 s (NFR1.1), checked by the timing tests.

## 3. Approvals and imports (NFR1.2)

[ChangeService] applies a change set in one transaction under the library-wide lock. The wait for the lock is limited to 30 seconds; a caller that cannot get it gets the typed answer `LIBRARY_BUSY` (HTTP 409, try again) and nothing is applied. The transaction as a whole is limited to 90 seconds and its single statements to 5 seconds (batches of 1,000 rows); a failed statement rolls the whole transaction back and returns `STORE_UNAVAILABLE`, because a statement cannot be retried inside a failed transaction. The contract's retries apply to a whole approval started again by the person, not inside the transaction. An approval through the web is limited to 2,000 edits (about 6 seconds, well inside any host time limit); a larger approval, up to 50,000, is run by the builder's command with the same code, as a large import is. The steps are: re-check edits (BR3.2), run the snapshot check on a copy (BR5.11), write revisions in batches of 1,000 rows, write the version and mark the change approved. A change of up to 100 edits finishes in 3 s; one of 50,000 in 60 s (NFR1.2). [ImportReader] validates an import file in a streaming pass (no whole file in memory beyond one item), fails fast on the first 100 bad items, and produces the edits for one change set. Files over 4,000,000 bytes go through the builder's command with the same code.

## 4. Internal tools (NFR1.3)

List routes are paginated at 200 rows with keyset pages; the read queries use the same item indexes. Write routes return as soon as the transaction commits. The overdue list is computed by one query on the review-date index, not stored.

## 5. Performance budget (summary)

| Step | Budget | Where designed |
|---|---|---|
| Latest version read | 20 ms | section 1 |
| Cached pin (total) | 50 ms p95 | section 1 |
| Build at launch size | 3 s p95 | section 2 |
| Build at the 100,000-entry limit | 10 s p95 | section 2 |
| 100-edit approval | 3 s p95 | section 3 |
| 50,000-edit approval (by the builder's command) | 60 s p95 | section 3 |
| Internal read route | 500 ms p95 | section 4 |
| Pin share of a 15-minute job | 0.5% | section 1 |

## Assumptions & Open Questions

- The 20 ms read assumes the store is in the same region as the worker (as in the requirements); Infrastructure Design confirms it.
- The batch size of 1,000 rows is a starting value to tune in the 50,000-edit timing test.
