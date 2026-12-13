**Reviewer:** aidlc-architecture-reviewer-agent

**Verdict:** READY
**Iteration:** 1
**Unit:** bill-analysis (U4), stage infrastructure-design, review mode adversarial

### Findings

**R-01 | Major | cicd-pipeline.md, sections 4 and 6 (key retirement, session-store row)**
Defect: Key retirement moved from the in-process reload (NFR design section 3) to a separate process that destroys a retired key once the key-usage index has no entry for it. Writers reload their key set only every 10 minutes, so a worker or app process can still seal a new page reading with a key the retirement process has just judged unused and destroyed. That reading would then be unrecoverable. The session-store row asks for a per-key index "queryable by key ID" but does not require that the query be strongly consistent with the conditional writes. A lagging index read has the same effect. Moving retirement out of the writing process widened the window that the old design closed by checking inside the same process.
Suggested fix: Require two-phase destruction. Retirement first marks a key "pending destroy". After at least two reload intervals, with writers refusing to seal under a pending key, it re-queries the index and only then deletes. State in the session-store row that the index query must be strongly consistent. Add a stage 2 test for a write racing a retirement.

**R-02 | Major | cicd-pipeline.md, section 1 stage 8 and section 1.1 (How the gate is enforced)**
Defect: Stage 8 says staging deploys on merge, but the same row and section 1.1 say deployment takes only a tag with a passed release record. Tags are created by the by-hand release workflow. These conflict with each other and with team.md ("Every merge into main deploys to staging automatically"). Either staging never gets merge builds (a team-practice violation), or the tag gate is not applied to staging (and then the release-record check is not what protects staging). A developer cannot tell which rule applies to which environment.
Suggested fix: State per environment. Staging deploys every `main` commit and needs no release record. Production deploys only a tag with a passed release record plus the founder's approval. Say that stage 6 results are compared in staging. This keeps the gate on production, where real bills could eventually flow.

**R-03 | Minor | cicd-pipeline.md, section 2 (publish and follow-up pull request)**
Defect: Pushes to `main` that change the image definition trigger build, sign and publish. The follow-up pull request that sets `publishedDigest` edits the lock file, which section 3 counts as a reader path and section 2 lists beside the image definition. Unless the publish trigger excludes a `publishedDigest`-only change, merging the follow-up republishes and opens another one. Separately, a pull request opened with the workflow's own token does not start the required checks on GitHub, so the required `reader-checks` would sit waiting. The assumption at the end of the file only covers permission to open the pull request.
Suggested fix: Say that a change touching only `publishedDigest` neither publishes nor counts as an image-definition change. Open that pull request with a token that does start the checks, or have the builder open it by hand. Record this as the default if the token route is unavailable.

**R-04 | Minor | cicd-pipeline.md, sections 4 and 7 (CN-IF1) against infrastructure-design-questions.md "Applied directly"**
Defect: The confirmed decision was that key retirement runs through the shared scheduled-job interface on case-processing's worker. The design replaces it with a separate process and identity. The reasoning is sound, because the process that reads bill content should not hold delete rights. But the change is only listed as a change note, and it says it will be raised "at the NFR design approval gate", which has already passed. The contract's `ScheduledJob` implementer list stays correct. Case-processing (U5) is the unit whose worker the earlier decision pointed at, and it carries no note that it no longer runs this job.
Suggested fix: Record the supersession in the stage record so the earlier answer is not read as current. Name the owner who adds the separate entry point and runtime identity, and tell U5 through the contract-change route.

**R-05 | Minor | cicd-pipeline.md, section 1.1 (Accuracy) against infrastructure-design-questions.md**
Defect: The questions file says a tag is refused unless the reader version, model checksums and check-logic digest match the last approved run. The design accepts a match with any entry. That is needed for rollback to an older reader (section 5), but it is an unstated change from what the founder confirmed. A matching older entry could also pass after a newer run failed.
Suggested fix: State that any entry matches, say why (rollback), and add an optional "revoked" marker so a failed later run can invalidate earlier entries.

**R-06 | Minor | cicd-pipeline.md, section 1 stage 5 and section 3 (nightly runs)**
Defect: Nightly stage 5 and full stage 6 runs on `main` have no stated failure owner or notification. A nightly isolation failure on `main` only shows in the Actions list, and the pipeline never says who sees it or what it blocks. Section 1.1 uses only the latest full stage 6 results, and an old pass can mask a newer failure.
Suggested fix: Say that a failed nightly run blocks the next release workflow until it passes again, and that failure notices go to the founder.

**R-07 | Minor | cicd-pipeline.md, section 1.1 (Check-logic digest)**
Defect: The text says the digest script and its path list are "set in Code Generation". `scripts/check-logic-digest.mjs` already exists in the repository, and the contract (CN-17) has since added the accuracy interface the offline runner uses. The text is stale, and the file list for the digest is not pinned to the interface that the runner and release workflow both depend on.
Suggested fix: Replace the sentence with the current location and list, and state that the accuracy interface file is included in the digest.

### Check results

- required-sections: pass. Sources and Assumptions & Open Questions are present, assumptions are tagged `[assumption]`, and the document explains why hosting is requirements only.
- upstream-coverage: pass. All 30 NFR IDs found in security-design.md and logical-components.md (NFR1.1 to NFR9.1, NFR13.1, NFR14.1, NFR16.1 to NFR20.1, including NFR4.2) appear in traceability.json. NFR4.2 is marked N/A with a reason that holds.
- traceability: pass with a note. Every mapped target resolves to a stage or section in the document. The key-retirement rows (NFR7.2) rely on a design that R-01 shows is incomplete.
- linter and type-check: not applicable to these two files. The traceability.json file is valid JSON. `checks.yml` already has `reader-checks`, Trivy, the nightly schedule and `NEXT_TELEMETRY_DISABLED` set, which agrees with the design.
- Contract consistency: no disagreement with the current contract-summary.md on `ScheduledJob`, D-CD11, the typed `Result` and time limits. The separate retirement process stays outside the `ScheduledJob` implementer list (R-04). CN-17 is not reflected in the digest text (R-07).
- Team constraints: free tools only (Trivy, Gitleaks, CodeQL, keyless signing, the code host's registry); no real bills in CI; no secrets in CI; nothing deployed before hosting is decided; `npm ci` and telemetry are covered by the existing workflow. These hold.

### Summary

The pipeline is sound and implementable, and the hosting needs follow from the NFR design without naming a host. The two Major issues to weigh are the key-retirement race across processes (R-01) and the contradictory staging versus tag-only deployment rule (R-02). Neither is Critical because nothing is deployed and no real bills flow yet, but both should be fixed before real bills are handled.

READY
