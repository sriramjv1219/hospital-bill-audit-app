**Reviewer:** aidlc-architecture-reviewer-agent

**Verdict:** NOT-READY
**Date:** 2026-12-10T14:47:16Z
**Iteration:** 1
**Unit:** rules-access (U9), stage nfr-requirements, mode adversarial

The requirement set is detailed, measurable and mostly consistent with the current contract-summary.md (CN-13 to CN-16 already carry step-up, `RATE_LIMITED`, `/health`, anonymise, `usedFallback`, the access-log relay and retention jobs). It is not ready for four reasons: the version-gap and chain-hash requirements conflict with a functional-design rule and exist in neither the functional design nor the contract; the functional design never absorbed the operations these NFRs depend on; the client-address rule contradicts the current contract; and the availability target cannot be held together with the recovery target. Four Major findings exceed the limit of two.

### Findings

**R-01 (Major)**
- Location: reliability-requirements.md, NFR3.3 and NFR3.4; its assumptions list.
- Defect: NFR3.3 requires a chain hash on every library version, on runs and on consented records, and requires the restore procedure to move the next version number forward by 1,000. NFR3.4 in the same file requires "no gaps and no repeats". Functional design rule BR5.1 says versions are numbered "with no gaps". Neither the functional design nor contract-summary.md (CN-13 to CN-16) contains a chain hash, a run or consented-record hash field, or a version jump. The file records it as an assumption for the approver, but it is a direct contradiction of an approved rule, and the unit is already built without it.
- Suggested fix: Either amend BR5.1 and the contract (add the hash fields, state the gap exception, and reword NFR3.4 to "no repeats, gaps only after a restore"), or replace NFR3.3's mechanism with one that needs no contract change (for example, a restore-point marker kept outside the version sequence). Record the decision and the as-built status.

**R-02 (Major)**
- Location: security-requirements.md assumptions (NFR7.5, NFR7.8, NFR8.3); reliability-requirements.md (NFR3.1); the kept functional-design/functional-spec.md and rules.md.
- Defect: The NFR files state that the Functional Design "must list" the step-up route and `lastSecondFactorAt`, the anonymise operation, the daily retention job and second log copy, and the `rulesFallback` field. The kept functional design has zero mentions of step-up, anonymise, fallback or chain. rules.md mentions the second factor only in the sign-in definition. The contract has the first four of these (CN-13 to CN-16), so the functional design is now behind both the NFRs and the contract. A developer reading the functional design alone would not build NFR7.5 (the four step-up actions), NFR8.3 or NFR3.1's fallback. There is also no BR for the 100-a-day cap on refused sign-in entries (NFR7.8).
- Suggested fix: Add the missing workflows and business rules to the functional design, or write a short reconciliation note that points each of these NFRs at the contract CN entry that now owns it, and states what is as-built.

**R-03 (Major)**
- Location: security-requirements.md, NFR7.11 (client address) against contract-summary.md CN-16.
- Defect: NFR7.11 says that when the host's forwarding header is missing, "the connection address is used". CN-16 says the opposite: the launch profile refuses to start without `STAFF_CLIENT_ADDRESS_HEADER`, and the internal boundary answers `429 RATE_LIMITED` to a sign-in-limited request whose header is missing or longer than 64 characters, rather than counting it. Behind a proxy the connection address is the proxy's, so the NFR's fallback puts every caller in one shared bucket. That is the denial-of-service and lock-out case CN-16 closed. It also weakens the per-address cap of NFR7.8 and the alert in NFR18.2(e).
- Suggested fix: Rewrite NFR7.11 to match CN-16: launch profile refuses to start without the header; a missing or over-long header gets `RATE_LIMITED` (HTTP 429); only non-launch profiles use the shared bucket. Add a test for each.

**R-04 (Major)**
- Location: reliability-requirements.md, NFR3.1 against NFR3.3.
- Defect: NFR3.1 sets 99.5% a month for the processing path. That allows about 3.6 hours of downtime in a 30-day month. NFR3.3 sets a restore time of 4 hours (RTO), and fallback covers only the first hour. After a store loss, up to 3 hours or more of failed pins eat 83% or more of the monthly budget, and one incident in a month can break the target. The file says only that this unit's share is "the pin and rebuild only", with no budget. As written the two targets cannot both be promised.
- Suggested fix: Either tighten the RTO (or state the restore design that meets it), widen or extend the fallback for restore events, or state explicitly that a declared restore event is excluded from the 99.5% and give the budget for this unit. Add the arithmetic.

**R-05 (Minor)**
- Location: reliability-requirements.md NFR3.2; observability-requirements.md NFR18.1.
- Defect: The health probe is "the sign-in start route and one read route". Every read route needs a staff session, which needs a second factor and expires after 30 minutes idle or 8 hours, so an external probe cannot call it. The contract already has `GET /health` with no session (CN-14, CN-15), which neither file uses.
- Suggested fix: Make `/health` the probe, plus the sign-in start route; reword the 99% measurement accordingly.

**R-06 (Minor)**
- Location: security-requirements.md NFR7.5 (exemptions) against contract-summary.md CN-16 and CN-18.
- Defect: NFR7.5 exempts the "deployment-step sync" as a builder-run command. CN-16 also gives `syncDeclarations` as a C13 operation and a web route (`/rules/declaration-sync`) that needs step-up. The snapshot-export command of CN-18 (no session, ops account named by ID, logged first) is not in NFR7.5's exemption list or in NFR7.12's travel rule, although NFR7.5 requires a step-up for `exportSnapshotFile`.
- Suggested fix: List the exemptions by channel: web routes always need step-up, builder commands never do. Name `runSnapshotExport` and the sync command, and say each writes a log entry with channel `command`.

**R-07 (Minor)**
- Location: security-requirements.md NFR7.7; performance-requirements.md NFR1.2 and resource limits.
- Defect: NFR7.7 says a change set may hold 1 to 50,000 edits through the screen. CN-16 limits the route to 2,000 edits (`MAX_ROUTE_EDITS`) and reads bodies up to 4 MiB. The 4,000,000-byte figure and the 4 MiB (4,194,304) limit differ. NFR1.3's 2-second write target has no case for a 2,000-edit approval; NFR1.2 jumps from 100 to 50,000.
- Suggested fix: Split the limits by channel (route 2,000 edits and one byte limit; command 50,000 edits), use one byte figure, and add a timing target for 2,000 edits.

**R-08 (Minor)**
- Location: security-requirements.md NFR7.11 with tech-stack-decisions.md TS-6; reliability-requirements.md NFR3.5.
- Defect: Rate limits are counted in the store (TS-6), but no behaviour is stated when the store is down: fail closed (refuse) or open. The failure table in NFR3.5 has no row for it. Also, the per-address counts hold client addresses, which are personal data under the DPDP rules, yet the data classification table does not list them and gives no retention.
- Suggested fix: State fail-closed for sign-in routes and a stated behaviour for the API; add the address counter to the data classification with a short expiry.

**R-09 (Minor)**
- Location: observability-requirements.md, retention table (access log) against security-requirements.md NFR7.8.
- Defect: The table says the access log is "expired by the store". NFR7.8 says a scheduled job under a separate delete-only role removes entries (the store does no expiry). The scalability capacity table's "2,000 a day by staff" has no stated basis (what is logged, how many staff, how often).
- Suggested fix: Reword the table row to the job; state the basis of the 2,000 figure or mark it an assumption.

**R-10 (Minor)**
- Location: security-requirements.md NFR7.8 and tech-stack-decisions.md TS-1.
- Defect: The retention job runs in case-processing's worker, which also handles family bills (CN-15). That worker then holds a credential with a delete right on the access log. The role is narrow (rows older than 180 days only), but the blast radius and who holds the credential are not recorded, and NFR7.10 does not name this second credential.
- Suggested fix: Name the retention-role credential in NFR7.10 and record that the worker holds it, with the narrow grant as the control.

**R-11 (Minor)**
- Location: security-requirements.md NFR7.2 and tech-stack-decisions.md TS-2 and its assumptions.
- Defect: The tech-stack decision is correct to refuse to name a provider, but the whole of NFR7.2 (a mandatory second factor, `amr`, `auth_time`, `prompt=login`, `max_age=0`) and NFR19.1 depends on a free plan that meets them, and none of the three candidates is shown to. Only an assumption covers it. There is no fallback requirement if all fail, and no mention that a paid plan is the only other route (the free-tools-only rule needs it said).
- Suggested fix: Add a decision deadline (before Infrastructure Design is approved), a fall-back statement that the only other options are a paid plan or a self-hosted provider, and a note that the founder decides.

### Check results

| Check | Result | Note |
|---|---|---|
| required-sections | Pass with notes | Every file has a Sources list and, where needed, Assumptions & Open Questions; targets name metric, load and verification. No templates armed. |
| upstream-coverage | Pass | traceability.json lists NFR1 to NFR21 with targets present in the files; NFR11, NFR12 and NFR17 are N/A with reasons. Exception: items in R-01 and R-02 sit outside the traceability map (FR14, FR15.2 are cited only in prose). |
| linter | Not applicable | Markdown and JSON only; traceability.json parses as valid JSON. |
| type-check | Not applicable | No code in this stage. |
| traceability | Pass with notes | Every requirement ID cites an inception NFR; the questions file's "200,000 audits a month" figure is corrected inside scalability-requirements.md rather than at the source. |
| contract drift | Findings | R-01 (no chain hash in contract), R-03 (client address rule), R-06 and R-07 (exemptions and limits). The remaining step-up, `RATE_LIMITED`, `/health`, anonymise, relay and retention items agree with CN-13 to CN-16. |
| Team constraints | Pass | Free options preferred and the paid-only case noted in part (see R-11); hosting not assumed (Vercel only a working assumption); no real bills in tests; synthetic data only; the 90-day expiry for accepted security findings is not restated in this unit's NFRs and is covered by the team rule. |

### Summary

The targets are mostly measurable and the contract has absorbed most of the NFR additions, but the version-gap and chain-hash requirement contradicts BR5.1 and exists nowhere in the design or contract, the functional design was never updated for the operations the NFRs rely on, NFR7.11 disagrees with the current contract on the client address, and 99.5% availability cannot coexist with a 4-hour restore time. Four Major findings exceed the limit, so the verdict is NOT-READY. No design file was edited.

NOT-READY
