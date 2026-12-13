-- 0002_tables.sql: the record store's tables and indexes (feedback-insights security-design
-- section 2; entities.md StoredCaseRecord, InsuranceInterestTotal, DeletionRun; NFR Design R-01,
-- R-03, R-04, R-13, R-14). No table has a created-at or updated-at column and none has a trigger
-- (NFR7.3): nothing records when a record was written. Structure only: no record is seeded.

SET LOCAL ROLE hbc_rec_owner;

-- No function this owner creates may be executed by PUBLIC (each is granted in 0004_grants.sql).
ALTER DEFAULT PRIVILEGES FOR ROLE hbc_rec_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE hbc_rec_owner IN SCHEMA record_store REVOKE ALL ON TABLES FROM PUBLIC;

-- One row per stored record. The JSON body is the record of truth (Q2 A).
CREATE TABLE record_store.records (
  record_id      text        NOT NULL CHECK (record_id ~ '^[A-Za-z0-9_-]{22}$'),
  delete_by      timestamptz NOT NULL,
  schema_version smallint    NOT NULL CHECK (schema_version = 1),
  body           jsonb       NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  CONSTRAINT records_pkey PRIMARY KEY (record_id)
);
CREATE INDEX records_delete_by ON record_store.records (delete_by);

-- One row per finding, per procedure of its record and per check ID of the finding (R-03, R-04).
-- The primary key leads with record_id, so the cascade finds a record's rows as one range (R-01).
CREATE TABLE record_store.record_groups (
  record_id    text        NOT NULL
    REFERENCES record_store.records (record_id) ON DELETE CASCADE,
  finding_ref  text        NOT NULL CHECK (finding_ref ~ '^F[1-9][0-9]?$'),
  procedure    text        NOT NULL CHECK (char_length(procedure) BETWEEN 1 AND 200),
  check_id     text        NOT NULL
    CHECK (check_id ~ '^chk_[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(check_id) <= 64),
  hospital_key text        NOT NULL CHECK (char_length(hospital_key) BETWEEN 1 AND 200),
  city_key     text        NOT NULL CHECK (char_length(city_key) BETWEEN 1 AND 200),
  delete_by    timestamptz NOT NULL,
  rating       text        CHECK (rating IN ('helpful', 'not-helpful', 'wrong')),
  reason       text        CHECK (reason IN (
    'amount-wrong', 'not-on-my-bill', 'read-wrongly', 'hospital-explained', 'wrong-other',
    'hard-to-understand', 'already-knew', 'too-small', 'not-helpful-other'
  )),
  record_first boolean     NOT NULL,
  CHECK (reason IS NULL OR rating IS NOT NULL),
  CONSTRAINT record_groups_pkey PRIMARY KEY (record_id, finding_ref, procedure, check_id)
);
CREATE INDEX record_groups_view
  ON record_store.record_groups (hospital_key, city_key, procedure, check_id)
  INCLUDE (delete_by, record_first, rating, reason, record_id);
-- Exactly one row per record, procedure and check ID carries record_first, so a group's record
-- count is a plain count (R-14).
CREATE UNIQUE INDEX record_groups_first
  ON record_store.record_groups (record_id, procedure, check_id)
  WHERE record_first;

-- The Insurance Check total: one row, one field (NFR8.5; BR3.4). The expression index keeps it to
-- one row without a second column.
CREATE TABLE record_store.insurance_total (
  count bigint NOT NULL CHECK (count >= 0)
);
CREATE UNIQUE INDEX insurance_total_one_row ON record_store.insurance_total ((true));
INSERT INTO record_store.insurance_total (count) VALUES (0);

-- The deletion job's run history: counts only, kept 30 days (BR6.6). ran_at is a run time, never a
-- record time.
CREATE TABLE record_store.deletion_runs (
  run_id          bigint      GENERATED ALWAYS AS IDENTITY,
  ran_at          timestamptz NOT NULL,
  records_deleted integer     NOT NULL CHECK (records_deleted >= 0),
  status          text        NOT NULL CHECK (status IN ('succeeded', 'failed')),
  CONSTRAINT deletion_runs_pkey PRIMARY KEY (run_id)
);

-- The store's clock offset, in seconds (R-06, R-13): one row, written only by the owner (through
-- the migration owner's login), read only by the functions. It is 0 in every hosted environment;
-- only the automatic tests move it.
CREATE TABLE record_store.record_clock (
  offset_seconds integer NOT NULL DEFAULT 0
    CHECK (offset_seconds BETWEEN -40000000 AND 40000000)
);
CREATE UNIQUE INDEX record_clock_one_row ON record_store.record_clock ((true));
INSERT INTO record_store.record_clock (offset_seconds) VALUES (0);
