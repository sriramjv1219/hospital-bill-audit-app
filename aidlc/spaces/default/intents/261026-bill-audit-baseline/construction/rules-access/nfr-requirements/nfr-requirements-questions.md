# NFR Requirements Questions — rules-access (U9)

rules-access holds the rule library and the internal sign-in, roles and access log. Its design is in `construction/rules-access/functional-design/` (rules BR1 to BR13). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. rules-access is tagged a service unit, so all five requirement areas apply, but most of what it needs is already settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- Every store is encrypted at rest and every connection uses TLS (NFR7). Staff sign in with strong authentication; the standard is set below and the rule that a password alone never passes is fixed (AC10.2.4, BR9.1).
- Every access to test-set data is logged before data is returned, and a log that cannot be written refuses the access (BR11.1, BR11.2). The log is append-only (BR11.4).
- Personal and health data are stored and processed where the founder decides; no real bill reaches any environment until then (NFR9). This unit holds no bill content and no family data. Its personal data is the display names and identity subjects of two staff members (entities.md StaffAccount).
- Code coverage is at least 80% with Jest and Playwright on synthetic data only (NFR20); Next.js usage reporting is off (NFR21).
- Every service has at least one health metric and one error-rate metric (NFR18, `phases/operation.md`).
- A rule change is approved before it takes effect, and the change log holds who, what, why and source (NFR15, BR2, BR3).
- The same label always rebuilds the same snapshot (NFR6, BR5.3).
- Third-party processors need a data-processing agreement with a no-training term (NFR19); the identity provider gets no family data (C4).
- Hosting is not decided. Vercel is a working assumption only, so no requirement here depends on one host (CR-T10).
- Free tools are preferred in every choice (a standing preference), and where only a paid option exists it is said so.

Applied directly as requirements (one sensible resolution each, listed in the artifacts):
- The internal tools target 99% availability each calendar month. Only two people use them, and a short outage delays staff work but does not stop a family's check. The processing path, which reads a pinned snapshot, is held to NFR3's 99.5% through Q4 below.
- The expected library size at launch is up to 20,000 catalogue entries and 5,000 reference items; the hard limit is bill-analysis's own limit of 100,000 catalogue entries and 50,000 edits in one change (BR6.5). The 10-times growth case (NFR14) is 200,000 audits a month, which is about 7,000 pins a day.
- Sign-in routes are limited to 10 requests a minute per client address; the internal API to 120 requests a minute per staff session. Excess requests get HTTP 429. The identity provider's own lockout covers repeated failed sign-ins.
- There is no emergency bypass of the identity provider. If it is down, staff cannot use the internal tools until it returns; a bypass would weaken the one control that protects redacted bills. Family checks are not affected.
- Alerts, sent to the alerting service chosen with hosting (OQ2): the access log cannot be written (page); the library store is unreachable for 2 minutes (page); a snapshot pin fails twice in a row (page); more than 3 refused sign-ins from one address in 10 minutes (ticket); overdue review items exist (ticket, weekly); declared checks without a stored row (ticket).
- Metrics: pin and snapshot-build time, cache hit ratio, approvals and stale changes, imports and their sizes, sign-ins and refusals, access-log writes and failures, store call time and errors. Logs follow the contracts unit's allow-list logger: IDs, counts, timings and fixed words only (BR12.3).

## Q1. Which strong sign-in standard staff use

Staff sign in through an outside identity provider (C4) and rules-access refuses anything weaker than the "strong sign-in definition", which this stage must now set (D-US4, AC10.2.4). The choice decides what the provider must enforce and what rules-access checks on the returned identity. Only two people sign in. This needs to work for free, and the provider's final name can wait for hosting (OQ2).

A. (Recommended) OpenID Connect with the authorization-code flow and PKCE. The provider must require a second factor (an authenticator-app code or a passkey), and rules-access accepts the identity only if the provider's response says that a second factor was used (the standard `amr` claim) and the sign-in is recent. The provider is any one that offers this free for a few users; the choice is made in Infrastructure Design. Reason: it is an open standard, the second factor is enforced by a specialist, rules-access never stores a password, and nothing locks us to one vendor.
B. A social sign-in (for example a personal Google or GitHub account) with that account's own two-step verification switched on. Reason: free and quick, but rules-access cannot tell whether a second factor was used, so a person could turn it off and still sign in.
C. Passwords and one-time codes stored and checked by rules-access itself. Reason: no outside provider, but we would keep staff credentials ourselves, which is the part most worth avoiding for a solo builder.
X. Other (please specify)

[Answer]: A

## Q2. How long a staff session lasts, and which actions ask again

A staff session opens redacted real bills and can approve rule changes, promote a check to live and manage accounts. A longer session is easier to use; a shorter one limits what a stolen laptop or cookie can do. These numbers are set here (BR9.2 leaves them to NFR Requirements).

A. (Recommended) A session ends after 30 minutes without activity or 8 hours in total. Four actions ask for a fresh second factor first, if the last one was more than 10 minutes ago: account management, promotion to live, approving a change, and exporting the snapshot file. Reason: ordinary reading and editing stays smooth, while the few actions that change who can get in or what families see need a recent proof that it is really the staff member.
B. The same session limits, with no extra prompts. Reason: simplest, but a stolen session could approve changes and promote checks.
C. A session ends after 15 minutes idle or 2 hours in total, with no extra prompts. Reason: safe, but it interrupts long labelling or import sessions.
X. Other (please specify)

[Answer]: A

## Q3. How long access-log entries are kept

The access log holds staff IDs, times, actions and test bill IDs, never content. CERT-In directions expect security logs to be kept for at least 180 days. The log is append-only in the app (BR11.4), so removing old entries can only be done by the store's own expiry rule, not by any app operation.

A. (Recommended) Keep entries for 1 year, then let the store expire them. Reason: it is well over the 180-day minimum, long enough to look back through a full year of access and audits, and it stops the log growing for ever.
B. Keep entries for the life of the product. Reason: nothing is ever lost, but staff IDs and test bill IDs would be kept longer than any purpose needs.
C. Keep entries for 180 days. Reason: it meets the minimum, but leaves no margin and no full year to look back over.
X. Other (please specify)

[Answer]: C

## Q4. How runs get their rules quickly, and what happens if the library store is down

Every run pins a snapshot at its start (R-01), and every pin builds the snapshot from the stored rows. A catalogue of 20,000 entries makes that build take noticeable time, and a store outage would stop every new run. A snapshot for one label never changes, so it can be kept safely.

A. (Recommended) Keep built snapshots in memory in each process, by label, up to 8 labels. If the store cannot be reached when a run pins, use the last snapshot that process built, if it is under 1 hour old, and record that on the run; after 1 hour, fail the pin and let the job retry. Targets: a pin at the 95th percentile within 50 ms when cached, 3 seconds when it has to be built at the launch size, and 10 seconds at the 100,000-entry limit. Reason: the label fixes the content, so a cache can never show a wrong value; the fallback keeps families' checks going during a short store outage, and the rules used are at most an hour old and always recorded.
B. The same cache with no fallback: a store outage fails every new run. Reason: the freshest rules every time, but a short outage stops all families, which puts NFR3's 99.5% at risk.
C. No cache: build on every pin. Reason: simplest, but 20,000 entries are rebuilt for every audit, and 10 times growth means about 7,000 builds a day.
X. Other (please specify)

[Answer]: A

## Q5. How much library data we can afford to lose, and how fast it must come back

The rule library is the one store whose loss would stop every report from running correctly. It can be rebuilt from the launch data files and the change log, but only if the files and a copy of the log still exist. Backups cost something and hosting is not decided, so this fixes the target now and the mechanism later.

A. (Recommended) A restore point at most 24 hours old (RPO 24 hours) and service back within 4 hours (RTO 4 hours), with a daily backup kept for 30 days, a restore test before launch and again each quarter, and the launch import files and an exported snapshot kept in the founder's own storage as well. Reason: the data changes only when one of two people approves a change, so a day of loss is a day of re-entered changes at worst, and one person can carry out a 4-hour restore.
B. A restore point at most 1 hour old (RPO 1 hour) and RTO 1 hour. Reason: very little loss, but it needs continuous backup, which usually costs money and extra set-up for a store this quiet.
C. No backup beyond the store's own default. Reason: nothing to set up, but a bad change or a lost store could leave nothing to restore from.
X. Other (please specify)

[Answer]: A

## Q6. Which kind of store holds the library, the accounts and the log

The library needs a new version to be published together with all its new revisions or not at all (BR2.5, BR3.5), unique keys (one account per identity, one version number each), and history that is never rewritten. The hosting choice is not made, so this names the kind of store only; the product comes with Infrastructure Design. Free tiers are preferred.

A. (Recommended) A relational store, PostgreSQL-compatible, with real transactions and unique constraints. Several hosts offer a free tier. Reason: publishing a version, the one-ops-account rule and the append-only log are all easy to guarantee with transactions and permissions, and the PostgreSQL family is available at no cost on most hosts.
B. A document store with transactions. Reason: flexible shapes, but the one-version-per-change and unique-key rules are harder to keep exact, and the free offers are more limited.
C. Plain files in the repository for the library, and a small database only for accounts and the log. Reason: easy to review in git, but approvals, versions and snapshot building would need our own locking, and the library would be edited outside the approval flow.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The identity provider's name, the store product, the backup tool and the alerting service are chosen with hosting (OQ2) in Infrastructure Design.
- The exact library sizes at launch are estimates until the launch data files are built; the targets in Q4 use the upper estimate.
- The CERT-In 180-day minimum is taken from requirements NFR10 and the constraint register and is marked to be validated there (CR-R3).
- You said at most 5 staff will use the internal tools. The functional design assumed two (the builder and the founder); the account model has no fixed limit, so nothing changes, and the sizing here uses 5.

## Summary of answers

Answers used for the rules-access NFR requirements:

- Q1, sign-in standard: OpenID Connect (code flow with PKCE) through an outside identity provider that must require a second factor; rules-access accepts an identity only when the response says a second factor was used and the sign-in is recent. The provider is any one with a free plan for up to 5 staff, chosen with hosting. You first leaned towards our own sign-in; after the trade-offs were explained you chose the outside provider (A).
- Q2, sessions: 30 minutes idle or 8 hours in total; a fresh second factor (if the last was over 10 minutes ago) before account management, promotion to live, approving a change and exporting the snapshot file (A).
- Q3, access-log retention: 180 days, then the store expires entries (C).
- Q4, snapshot cache: built snapshots are kept in memory by label (up to 8 per process); if the store is unreachable at pin time the last snapshot built under 1 hour ago is used and recorded on the run; pin targets are 50 ms cached, 3 s built at launch size, 10 s at the 100,000-entry limit (A).
- Q5, backup: RPO 24 hours, RTO 4 hours; daily backup kept 30 days; restore test before launch and quarterly; launch import files and an exported snapshot kept in the founder's own storage as well (A).
- Q6, store kind: a relational, PostgreSQL-compatible store with transactions and unique constraints; the product is chosen with hosting (A).
- Applied directly: the points listed under "Applied directly as requirements" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
