# Recorded GitHub API answers (synthetic)

SYNTHETIC - NOT REAL DATA. Made-up answers of the GitHub REST API for the wording approval
script's tests (`tests/unit/findings-report/approval/checkWordingApproval.test.ts`). Every account
ID, login, commit SHA and pull request number is invented.

- `commit-pulls.json`: `GET /repos/{repo}/commits/{sha}/pulls` for the protected commit
  `c0ffee…0002`: pull request 41, merged into `main` with that merge commit.
- `pull-reviews.json`: `GET /repos/{repo}/pulls/41/reviews`: the founder (4242001) requested
  changes on an earlier head, the builder commented, then the founder approved the final head and
  later left a comment (a comment does not change the approval).
- `pull-files.json`: `GET /repos/{repo}/pulls/{n}/files` with a wording change, a rename out of the
  wording folder and an unprotected change.

The tests derive each failure case from these by changing one field.
