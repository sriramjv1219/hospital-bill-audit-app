# NFR Design Questions — rules-access (U9)

NFR Design turns the unit's requirements (`construction/rules-access/nfr-requirements/`, NFR1.1 to NFR21.1) into patterns and logical components. Almost everything is settled by the requirements, the functional design and the tech-stack decisions (TS-1 to TS-11). Only the gaps below are asked.

## Already settled (not asked again)

- Pins are made only in the long-lived worker; the cache is in the worker, by label, at most 8 labels and 256 MB; the store-down fallback uses a snapshot built under 1 hour ago (NFR1.1, NFR3.1, NFR14.2, TS-5).
- A cached pin still reads the latest library version number from the store on every pin (at most 20 ms); a pin by an existing label needs no store read (NFR1.1).
- Sign-in is OpenID Connect with PKCE, an enforced second factor, `amr`, `auth_time` and the callback checks of NFR7.2 and NFR7.14; sessions are 30 minutes idle or 8 hours; four actions need a second factor within 10 minutes (NFR7.5).
- The access log is append-only with a daily retention job under its own store role, a second copy in the logging service, and a cap of 100 refused sign-ins a day per address (NFR7.8).
- The store is a relational, PostgreSQL-compatible store with transactions and unique constraints (TS-1); hosting and the product are chosen in Infrastructure Design.
- Free tools are preferred; where only a paid option exists it is said so. The AWS knowledge files in this stage's context are used only for their general pillars (security, reliability, cost), because hosting is not decided and no design here depends on AWS.

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- **Database roles.** Four roles, each with only what it needs: the app role (reads and writes the library and accounts, appends to the log), the worker role (reads the library, appends to the log, runs the daily retention call through a narrow function), the retention role (deletes only access-log rows older than 180 days) and the set-up role (used only by the builder's commands). No role can update or delete log rows except the retention role's single delete.
- **Approval concurrency.** All approvals, imports and declaration syncs take one library-wide lock inside their transaction, so version numbers are issued in order with no gaps (NFR3.4). They are rare, so waiting is not a cost.
- **Snapshot building.** A snapshot is computed from stored revisions at pin time using an index on item and start day; no separate precomputed copy is kept. The cache and Q2 below carry the speed targets.
- **Cache refresh.** A new approval needs no cache invalidation: it makes a new version number, so the next pin has a new label and builds fresh. Old labels stay valid.
- **Failure and retry.** Store calls follow the contract table (5 s, up to 3 retries at 100, 200 and 400 ms). The identity provider call has a 10-second time limit and no retry; a failed sign-in is simply started again.
- **Health check.** One health route answers only whether the process is up; the monitoring probe (NFR18.1) calls a read route and the sign-in start route.
- **Security headers.** Every internal response carries `Cache-Control: no-store`, a strict `Content-Security-Policy` for the internal tools, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security`, and no framing (`frame-ancestors 'none'`).
- **Time source.** The server clock decides every timestamp and the IST day of a label; the browser's clock is never used.

## Q1. Where sign-in request counting happens

NFR7.11 limits sign-in routes to 10 requests a minute per address and the internal API to 120 a minute per session, and TS-6 counts them in the store so the limit holds across processes. A flood of sign-in attempts from the internet would then write to the same database as the library. Most hosts offer their own request limiting in front of the app, free or cheap, but hosting is not decided.

A. (Recommended) Count in the store as designed, but also use the host's own request limiting as the first line when the chosen host offers it (named in Infrastructure Design), and make the store counter a cheap, indexed single-row update per window. Reason: the host stops most floods before they reach the database, the store counter still protects on any host, and a flood of sign-ins cannot reach the library data anyway because those tables are used by a different role.
B. Count in memory in each process only. Reason: nothing written to the database, but with several app processes the real limit is a multiple of the stated one, and a restart resets it.
C. Count in the store only, with no reliance on the host. Reason: the same on every host, but a flood writes to the database before it is refused.
X. Other (please specify)

[Answer]: A

## Q2. Whether a restarted worker keeps its last good snapshot

During a store outage the worker serves runs from its cached snapshot for up to 1 hour (NFR3.1). A worker that restarts in the middle of an outage has an empty cache, so its pins fail until the store returns. The rule data is public reference data, not secret.

A. (Recommended) Build the latest snapshot as soon as the worker starts (warm-up), and keep nothing on disk. A restart during an outage fails pins until the store is back. Reason: simplest, no file to manage on a host whose disks may be wiped on each deploy, and a restart during an outage is rare; the 99.5% target (NFR3) still has room.
B. Warm up at start and also write each built snapshot to the worker's local disk, so a restart during an outage can load the last one (still only if under 1 hour old). Reason: closes the restart gap, but adds a file to protect and expire, and the host's disk may not survive a deploy anyway.
C. No warm-up: the first pin of each label builds on demand. Reason: nothing extra at start-up, but the first run after every deploy waits up to 3 seconds.
X. Other (please specify)

[Answer]: A

## Q3. Whether staff can pause a bad check when the identity provider is down

NFR7.11 says there is no bypass of the identity provider. That protects the internal tools, but the most urgent thing a person may need to do is switch a misbehaving check off (families would otherwise keep seeing wrong findings), and that is also the safest direction, since it only removes findings. The builder already holds the store credentials on their own machine, and the first-account command and the deployment sync already run from there.

A. (Recommended) Add one more command for the builder's machine: pause a check (set it to shadow or off, never live). It runs as a named ops account, goes through the normal change and approval path as a self-approval with a typed reason, and writes a log entry. It does not go through the web and cannot make anything live. Reason: it keeps the rule of no web bypass, gives a way to stop wrong findings during a provider outage, and uses access the builder has anyway.
B. No such command: wait for the provider. Reason: nothing extra to build, but wrong findings could stay on families' reports for the length of a provider outage.
C. A web "emergency pause" that skips the second factor. Reason: quick, but it is exactly the bypass of NFR7.11 and an open door for anyone who steals a session.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The host's request limiting, the logging service and the exact store roles are named in Infrastructure Design (OQ2).
- A pause command (Q3 A) is a new item for the Functional Design and for C13, to be listed at the approval step; it adds no new rule beyond BR3.3 and BR4.5.

## Summary of answers

Answers used for the rules-access NFR design:

- Q1, request counting: counted in the store as designed, with the host's own request limiting used as a first line when the chosen host offers it; the store counter is a single indexed row per window (A).
- Q2, worker restart: the latest snapshot is built as soon as the worker starts; nothing is kept on disk, so a restart during a store outage fails pins until the store returns (A).
- Q3, emergency pause: one more command on the builder's machine pauses a check (shadow or off only), as a named ops account, through the normal change path as a self-approval with a typed reason, logged, never through the web and never making anything live (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
