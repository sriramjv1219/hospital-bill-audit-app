# Code Generation Questions — internal-ui (U11)

The build plan is in `code-generation-plan.md`: 54 steps in four groups.
- Group 1, foundations, is Steps 1 to 19.
- Group 2, rule library and promotion (Bolt 40), is Steps 20 to 30.
- Group 3, test set, is Steps 31 to 40.
- Group 4, quality, admin, support and the checks (Bolt 41), is Steps 41 to 54.

The test commands are in `unit-test-instructions.md`. Both files are in this folder.

The plan applies the three carried decisions the founder made on 2026-12-23 (D1 header-check release gate, 22-minute warning and real cost; D2 npm audit fix first, accepted-finding records only if no fixed version exists; D3 one plan, built in four groups, each ending in a founder review, commit and pull request). It also applies the corrections R-12 to R-16 settled in Infrastructure Design. It lists open choices as Q1 to Q6 under its Assumptions & Open Questions and is built on the recommended option of each. Approving the plan approves that handling and those options:
- Q1: check whether the Radix dialog adds a `<style>` element; if so pass the nonce through `get-nonce`; if that cannot work, use the native `<dialog>` and stop for the founder;
- Q2: label drafts get both an in-memory and a PostgreSQL adapter, with a forward migration tested in the database job;
- Q3: copy only nine shadcn parts and use native select, radio and checkbox elements;
- Q4: the label form is written by hand from a field list exported next to the contracts schema, with a test that the two match;
- Q5: the support material lives in `text/support-material.md`, checked by the wording test;
- Q6: the fail-closed page answers 200, as Infrastructure Design settled.

Update after the Group 1 build (2026-12-23): the founder chose "Apply all recommended" for the four Group 1 findings, recorded as D4 in the plan. A failed sign-in callback now redirects to the sign-in page with a reason code (CN-IU11, built in Group 1, Step 14). Group 2 runs the declaration sync through the fake provider's step-up before the check pages and adds a catch-all internal Not found page (Step 20). Group 3's test-bill pages accept a bill with no pages and say why uploads are closed (Steps 33 to 35). Approving again approves these changes.

## Plan Approval

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:f9f1128f5dc5d413b441123580b1c537b45151f18a12bf398f7e4456c83f0688
[Planned Source]: fc82731e6bef5e09a32304d844adbe4cb2c1b54b7b44528e34e2b2c9ecf57c0c

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan
