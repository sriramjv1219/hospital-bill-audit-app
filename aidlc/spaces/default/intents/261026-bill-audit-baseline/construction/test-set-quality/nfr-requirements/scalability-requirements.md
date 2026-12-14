# Scalability Requirements — test-set-quality (U10)

The test set grows slowly: bills are added by hand, labelled by two people and topped up from time to time. It does not grow with the number of families. Only the closed beta brings bills from the family side, and the beta ends at launch (FR16.2). So this unit is sized by the size of the set and the number of staff, not by NFR14's 10-times family volume. The target set is 300 to 500 bills (FR16.1). This unit is sized for 4 times the upper target, so that topping up never needs a redesign.

## Sources

- Inception requirements NFR14 and FR16.1, FR16.2, FR16.11: `inception/requirements-analysis/requirements.md`.
- What the unit stores: `construction/test-set-quality/functional-design/entities.md`. The coverage report and dashboard: `functional-spec.md` W10, `rules.md` BR9.
- The C5 result file: `inception/contract-design/contract-summary.md`.
- Answers Q2 to Q4 and the sizing applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR14.1 | The unit meets the targets of `performance-requirements.md` with: up to 2,000 test bills; up to 10 staff, at most 5 at once; up to 50 accuracy runs a year, all kept for the life of the set; up to 2,000 bills named in one run file; and up to 100 promotion records a year. | The timing tests of performance NFR1.1 to NFR1.6 run against a synthetic store of this size. | NFR14; FR16.1; decision applied directly |
| NFR14.2 | **Files.** The planning figure is about 5 pages of about 1 MB per bill: about 2.5 GB at 500 bills and about 10 GB at 2,000 bills. The bound per bill is 60 pages of 25,000,000 bytes (Q3 A). The file area's use is a metric, with an alert at 80% of the chosen plan's quota (observability NFR18.2), so growth is seen before uploads fail. | Metric and alert test with a lowered quota in the test environment. | NFR14; Q2 A; Q3 A |
| NFR14.3 | **Records.** Labels and reconciliations stay in the database. One label of up to 4 MiB covers a 60-page bill of about 2,400 lines. At 2,000 real bills with two labels each, the database stays under about 5 GB [assumption]. Page bytes never go into the database (Q2 A). | Size test of a synthetic 60-page label; a database size estimate from the timing-test store. | NFR14; Q2 A |
| NFR14.4 | **Beta.** During the closed beta, up to 50 originals may sit in quarantine at once [assumption], each up to 60 pages of 25,000,000 bytes, because they come through the family limits (FR4.4). Each is gone within 7 days and 1 hour (security NFR8.2). | Timing test of the sweep at 50 originals (performance NFR2.2). | NFR14; BR2.2 |
| NFR14.5 | **Exports.** One archive holds at most 2 GiB (security NFR7.11). A run over the whole set of 2,000 bills (about 10 GB) is split into about 5 archives, and the runner's real-bill mode reads them as one run (CN-TQ4). At most one export per staff account is in progress (building or ready) at a time, tracked in ExportArchive. | Route test: a second export by the same account while one is in progress is refused. | NFR14; Q4 A |
| NFR14.6 | The access-log volume added to rules-access is about one entry per page opened, one per bill exported and one per export download. Parts after the first and the health probe write none (security NFR7.3, NFR7.14). At the planned use (two labellers, a few views per page, 500 bills, a few exports a month), that is under 50,000 entries a year, well inside rules-access's sizing. | Estimate reviewed in NFR Design against rules-access's NFR14 figures; the access-log count test of security NFR7.3. | NFR14; NFR7 |
| NFR14.7 | The design scales by storage size only. There is no per-family growth, no queue and no fan-out. Beyond 2,000 bills, the coverage report and dashboard queries are checked again before the set grows further. | A review item in the release checklist when the set passes 1,500 bills. | NFR14 |

## Assumptions & Open Questions

- The page count and page size per bill are planning assumptions and are measured as the set is built. [assumption]
- The 5 GB database estimate assumes about 1 MB per label of a typical bill. The size test of NFR14.3 replaces it with a measured figure. [assumption]
- The number of beta bills depends on how many beta families agree, which is not known until the beta starts. [assumption]
- Free plans of the database and object store may not cover 10 GB of files. If the chosen products need a paid plan at that size, that is stated when they are chosen with hosting (OQ2). [assumption]
