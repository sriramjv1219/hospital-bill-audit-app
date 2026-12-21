# document-intake object-store policies

The intake bucket's per-credential policies and lifecycle rules (document-intake security-design
section 1; infrastructure-specification "Bucket settings"; code-generation Step 11). `${INTAKE_BUCKET}`
is filled in with the environment's bucket name when they are applied.

| File             | Credential  | Rights                                                                                |
| ---------------- | ----------- | ------------------------------------------------------------------------------------- |
| `web.json`       | web process | put, get and delete on `intake/*`; no listing (R-08)                                  |
| `worker.json`    | worker      | get and delete on `intake/*`, listing under `intake/` for the clean-up job; no put    |
| `lifecycle.json` | the bucket  | objects under `intake/` expire after 2 days; incomplete multipart uploads after 1 day |

The bucket is not versioned. `npm run test:s3:intake` applies these to the throwaway server and
checks them (`scripts/document-intake/test-s3.mjs`).
