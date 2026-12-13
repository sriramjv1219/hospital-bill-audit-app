# Test-set file-area policies (test-set-quality)

The per-credential policies and lifecycle rules of the two test-set buckets (security-design section 1;
infrastructure-specification "Bucket settings"; code-generation Step 13). The throwaway S3-compatible
server of the automatic checks is set up from these files by `scripts/test-set-quality/test-s3.mjs`,
and the infrastructure code of the hosting stage reuses them. `${PAGES_BUCKET}` and
`${WORKING_BUCKET}` are filled in with the bucket names of each environment.

| File                     | Credential                                | Rights                                                                                                                                          |
| ------------------------ | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `web.json`               | web app                                   | `bills/`, `quarantine/`, `uploads/`: read, write, delete. `exports/`: read and delete. `health/probe`: read. No list, no old version            |
| `job.json`               | worker, jobs                              | List and delete under `bills/`, `quarantine/`, `uploads/`, `exports/`. No read, no write, no old version                                        |
| `export.json`            | worker, export builder                    | `bills/`: read. `exports/`: write and delete                                                                                                    |
| `render.json`            | worker, render job                        | `bills/`, `quarantine/`: read. `bills/*/render/`, `quarantine/*/render/`: write and delete. No list                                             |
| `restore.json`           | restore-only (builder's password manager) | Pages bucket: list old versions, read them and restore them by writing a copy. Nothing in the working bucket                                    |
| `lifecycle-pages.json`   | pages bucket                              | Old versions under `bills/` deleted after 30 days; incomplete multipart uploads aborted after 1 day                                             |
| `lifecycle-working.json` | working bucket                            | Backstops: `exports/` 1 day, `uploads/` 2 days, `quarantine/tmp/` 1 day, `quarantine/` 8 days; incomplete multipart uploads aborted after 1 day |

No runtime credential holds `s3:GetObjectVersion`, `s3:ListBucketVersions` or `s3:DeleteObjectVersion`,
so none can list, read or delete an old version in the pages bucket.

## The S3-compatible server of the automatic checks (Q2 A)

| Item     | Value                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------- |
| Server   | RustFS 1.0.7                                                                                                         |
| Image    | `rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c` (looked up 2026-12-13) |
| Licence  | Apache-2.0 (image label `license`); free to use in CI; no paid tier needed                                           |
| Fallback | Q2 B, Ceph RGW, only if the self-check below fails. It passed on 2026-12-13, so it is not used                       |

The five selection criteria of cicd-pipeline section 2, with the result of the Step 13 self-check run
on 2026-12-13 (`npm run test:s3:up`):

| Criterion                                                                                  | Result                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-bucket versioning, with one bucket left unversioned                                    | Passed: the pages bucket reads back `Enabled`; the working bucket has no versioning status                                                                                                                  |
| Policies per credential scoped by key pattern                                              | Passed: the render credential's write to `bills/<id>/page-01.png` is refused and its write to `bills/<id>/render/page-01.png` succeeds; the web credential's write under `exports/` is refused              |
| Separate policy actions for old versions                                                   | Passed: the web credential reads the current version but its read of the old version is refused; the job credential's listing of old versions is refused; the restore-only credential reads the old version |
| Lifecycle rules for old versions, prefixes and incomplete multipart uploads, readable back | Passed: both lifecycle configurations read back rule for rule                                                                                                                                               |
| Ranged reads and streamed writes                                                           | Covered by `tests/db/test-set-quality/s3Harness.ts` users (`s3Policies.test.ts`, `recoveryPoint.test.ts`) and the S3 object store's ranged get and streamed put                                             |

The self-check runs on every `test:s3:up`, so a later image or server change that stops enforcing any
of these fails the database job at once.
