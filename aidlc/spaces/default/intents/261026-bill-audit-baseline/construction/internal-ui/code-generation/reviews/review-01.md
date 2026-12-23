## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-23T14:19:30Z
**Iteration:** 1

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | units/internal-ui/labelling/useLabelDraft.ts > the `pagehide`/`beforeunload` effect (lines 47 to 64) | The label page guards only full document unloads. The area navigation and the header title link are `next/link` moves (`shell/InternalLink.tsx`), and browser Back inside the app is also a client-side move. None of them fires `beforeunload` or `pagehide`. The component unmounts, the effect cleanup clears the minute timer, no leaving save is sent and nothing is asked. functional-spec W9 step 9 requires "Leave without saving your latest changes?" and step 5 requires a final save on leaving; plan Step 35 names a "leave guard". No `onNavigate`, `popstate` or unmount save exists in `units/internal-ui`, and `draftSaver.test.ts` tests only the two window events. The usual loss is up to one minute of typing. When the status is "Draft not saved" or "Too big to save", everything since the last good save is lost silently. Sign out has a related gap: `SignOutButton` ends the session before it navigates, so the prompt and the leaving save come too late to save anything. | Guard client-side moves as well (the Next.js `Link` `onNavigate` blocking pattern in `node_modules/next/dist/docs/01-app/03-api-reference/02-components/link.md`, plus Back/`popstate`). Send the leaving save on unmount when the body is under 60 KiB. Flush or ask before the sign-out call. Add Jest and Playwright cases for a navigation-link move with unsaved changes. | New |
| R-02 | Minor | units/internal-ui/labelling/LabelPage.tsx > `send`; units/internal-ui/labelling/draftSaver.ts > `save`, `submitted`, `refused` | Submit does not wait for a draft save in flight. A minute save that lands after `POST labels` either answers `DRAFT_STALE` (saver stopped, Submit disabled, "changed in another tab") or, at revision 0, re-creates a draft after submission, which the next visit loads in place of the submitted label. A save whose response arrives after `submitted()` restores the old revision, so the next save is stale. Separately, a save the server committed but whose response was lost (30 s timeout, network) makes every retry `DRAFT_STALE` with no second tab, and Reload drops what was typed since. | Await or serialise the in-flight save before submit and ignore its late answer. On `DRAFT_STALE` after a failed or timed-out save, read the draft again and adopt its revision when it matches what was sent. Add tests for both orders. | New |
| R-03 | Minor | units/internal-ui/api/ApiClient.ts > `send`, timeout selection (`TIMEOUTS_MS.read`) | Export parts are 4 MiB (`EXPORT_PART_BYTES`) and are read with `binary` through a GET, so the 15 s read timeout covers the whole body. Below about 2.2 Mbit/s every part fails, and a `TIMEOUT` is not retried. Upload chunks of the same size get 60 s for this reason (security-design section 4). The founder accepted bytes over plain links (G4-3), which did not cover the time limit. | Give `binary` reads the 60 s chunk limit and test it on the fake timer. | New |
| R-04 | Minor | units/internal-ui/csv/readCsv.ts > `readCsv` (G4-17) | Judged on evidence: performance-design section 2 says the reader keeps state between slices and can stop inside a row. The built reader parses the whole file in one task, and `checkRows` can yield only between rows. The measured longest task (126 to 163 ms locally, target 200 ms) leaves little margin for a slower staff machine, and the speed job marks a miss without failing. The design text and the code now disagree. The blast radius is small (a short freeze for one staff member), so leaving it is defensible. | Either slice the reader, or record the accepted deviation as a change to performance-design section 2 with the trigger for slicing (a nightly `csv-longest-task` miss). | New |
| R-05 | Minor | scripts/internal-ui/release-gate-header.ts > `gateOf` | cicd-pipeline section 3 passes the gate only on a run made after the released commit was deployed to staging. `gateOf` reads only `result` and ignores `checkedAt`, so a `passed` artifact up to 30 days old, from before the deployment, passes. `releaseGateHeader.test.ts` has no stale-result case. The release workflow does not exist yet, so nothing is exposed today. | Take the staging deployment time (or commit) as an argument and fail when `checkedAt` is earlier or missing. Add the test. | New |
| R-06 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/code-generation/traceability.json > `NFR1.5`, `NFR1.7` (G4-10) | Both are `OK` with an implementation file as target, while their own notes say "Not measured". Their verification (request timing for a 2 MiB draft save and a 25 MB upload) has not been done anywhere. The speed job does write `not-measured`, so the gap is visible there but not in the traceability counts (83 OK). | Mark both `Deferred`, naming the staging measurement and the release-gate rule of cicd-pipeline section 3 as the owner. | New |
| R-07 | Minor | tests/e2e/internal-ui/helpers/pages.ts > `CLASSIFIER_EXEMPT` (quarantine detail) | The exempt page is loaded by the per-page specs but renders only "redact-missing". The redaction form (page pictures, uploader, coverage fields, confirm dialog) therefore gets no browser accessibility, 320 px layout or policy-violation check. The exemption is avoidable: `testset.spec.ts` already answers bill reads with `page.route`. | Answer `GET /quarantine` with one synthetic row through `page.route` in the a11y and layout specs, and remove the exemption for those checks. | New |
| R-08 | Minor | units/internal-ui/support/MarkdownView.tsx > `RAW_HTML` | The CodeQL fix is sound for its purpose: removal runs to a fixed point, each changing pass shortens the text, and output is React text only. The last alternative `<\/?[A-Za-z][^>]*>?` has an optional `>` and `[^>]*` crosses lines, so a `<` followed by a letter with no later `>` (for example "<Rs") deletes the rest of the support material without any error. An autolink `<https://…>` is also removed. | Do not let an unclosed tag cross a line break (for example `[^>\n]*>?`), keeping the fixed-point loop, and add a test that text after a stray `<x` line survives. | New |
| R-09 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/code-generation/code-generation-plan.md > Steps 1 to 54 | All 54 step checkboxes are unticked, although the stage has the builder tick each completed step (ticks are excluded from the approval fingerprint). The plan cannot show which steps, or which conditional branches inside them, were done. | Tick the completed steps. | New |

### Validation Tool Results

The stage declares no validation tools. These read-only checks were run with Node from `.nvmrc`.

| Tool | Result | Interpretation |
|---|---|---|
| `npm run -s typecheck` | PASS | No type errors |
| `npm run -s lint` | PASS (includes the no-`use cache` check) | Boundaries and the cache rule hold |
| `npx prettier --check .` | PASS | Formatting clean |
| `npm run -s openapi:check` | PASS | Documents match the schemas |
| `npm run -s check:client-import` | PASS | Server contracts cannot reach client code |
| `npm run -s check:logic-digest` | `1b976e2e…b476ca` | Matches the code summary |
| `jest tests/unit/internal-ui tests/unit/contracts/shared` with coverage | 54 suites, 952 tests pass; 99.21% lines | Above the 80% floor. `check-no-use-cache.mjs` at 0% is a command wrapper that the lint step runs, so it is not raised as a finding |

End-to-end, build, docker and database commands were not run.

### Summary

No Critical finding and one Major one, so the unit is READY. The page guards, role table, per-request nonce policy and step-up storage held up under inspection. The Major gap is R-01: moving away from the label page inside the app loses unsaved draft work without asking, which the functional spec forbids.

On the items the founder asked to have looked at:
- G4-17 is R-04.
- G4-13: the shared shell change raises no finding from reading the code; the layout specs were not run.
- G4-6: no finding. The residency page's request body matches the OpenAPI schema.
- G4-10 is R-06.
- The quarantine exemption is R-07.
- The CodeQL fix is covered in R-08.

Project rules checked on the new draft and support routes (REST handlers, Origin check on draft writes, no Server Actions), and the header-check workflow's SHA pins, raised nothing.
