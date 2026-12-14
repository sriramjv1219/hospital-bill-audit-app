-- 0004_runs_promotions_exports.sql: imported accuracy runs, promotion records and accuracy exports,
-- with the helpers of the export build and download (test-set-quality entities.md Part 3 and
-- AccuracyExport; security-design sections 1, 6 and 8; infrastructure R-12 to R-14;
-- code-generation Step 44). Runs as hbc_ts_owner. Structure only: no row is seeded.
--
-- Grants follow the Bolt 26 rows of the security-design role matrix; every right not granted is
-- refused. A promotion record is insert-only apart from its one move from `pending` (a column grant
-- and a trigger); an accuracy export is insert-only for every role, the owner included.

-- ---------- Imported accuracy runs (entities.md AccuracyRun; BR7.5) ----------

CREATE TABLE test_set.ts_accuracy_run (
  accuracy_run_id text PRIMARY KEY CHECK (accuracy_run_id ~ '^arn_[A-Za-z0-9_-]{22}$'),
  -- A run is imported once (BR7.3).
  run_id text NOT NULL UNIQUE CHECK (char_length(run_id) BETWEEN 1 AND 64),
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  ran_at timestamptz NOT NULL,
  reader_name text NOT NULL CHECK (char_length(reader_name) BETWEEN 1 AND 64),
  reader_version text NOT NULL CHECK (char_length(reader_version) BETWEEN 1 AND 64),
  prompt_or_model_version text NOT NULL CHECK (char_length(prompt_or_model_version) BETWEEN 1 AND 64),
  rule_library_version text NOT NULL CHECK (char_length(rule_library_version) BETWEEN 1 AND 64),
  reference_data_versions jsonb NOT NULL CHECK (jsonb_typeof(reference_data_versions) = 'object'),
  service_approved boolean NOT NULL,
  -- IDs and scores only, never bill content (BR7.5); read back through the strict record shape.
  per_bill jsonb NOT NULL CHECK (jsonb_typeof(per_bill) = 'array'),
  line_accuracy_pdf double precision NOT NULL CHECK (line_accuracy_pdf BETWEEN 0 AND 1),
  line_accuracy_photo double precision NOT NULL CHECK (line_accuracy_photo BETWEEN 0 AND 1),
  per_check jsonb NOT NULL CHECK (jsonb_typeof(per_check) = 'array'),
  coverage jsonb NOT NULL CHECK (jsonb_typeof(coverage) = 'object'),
  imported_by text NOT NULL CHECK (imported_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  imported_at timestamptz NOT NULL
);
CREATE INDEX ts_accuracy_run_newest ON test_set.ts_accuracy_run (ran_at DESC, run_id DESC);

-- ---------- Promotion records (entities.md PromotionRecord; security-design section 8) ----------

CREATE TABLE test_set.ts_promotion_record (
  promotion_id text PRIMARY KEY CHECK (promotion_id ~ '^prm_[A-Za-z0-9_-]{22}$'),
  check_id text NOT NULL
    CHECK (check_id ~ '^chk_[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(check_id) <= 64),
  accuracy_run_id text NOT NULL REFERENCES test_set.ts_accuracy_run (accuracy_run_id),
  rule_library_version text NOT NULL CHECK (char_length(rule_library_version) BETWEEN 1 AND 64),
  real_bills_in_run integer NOT NULL CHECK (real_bills_in_run BETWEEN 1 AND 100000),
  check_class text NOT NULL CHECK (check_class IN ('likely-error', 'worth-asking', 'no-class')),
  target double precision NOT NULL CHECK (target IN (0.9, 0.75)),
  -- Written only when the gate passed (BR8.3, BR8.6).
  bills_with_error integer NOT NULL CHECK (bills_with_error BETWEEN 10 AND 1000000),
  bills_without integer NOT NULL CHECK (bills_without BETWEEN 30 AND 1000000),
  measured_precision double precision NOT NULL CHECK (measured_precision BETWEEN 0 AND 1),
  status text NOT NULL CHECK (status IN ('pending', 'applied', 'failed')),
  failed_reason text CHECK (failed_reason ~ '^(basis-changed|not-applied|[A-Z][A-Z_]{1,39})$'),
  promoted_by text NOT NULL CHECK (promoted_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  requested_at timestamptz NOT NULL,
  settled_at timestamptz,
  CHECK ((status = 'pending') = (settled_at IS NULL)),
  CHECK ((status = 'failed') = (failed_reason IS NOT NULL))
);
-- One pending record per check (security-design section 8): a second is answered LIBRARY_BUSY.
CREATE UNIQUE INDEX ts_promotion_one_pending ON test_set.ts_promotion_record (check_id)
  WHERE status = 'pending';
CREATE INDEX ts_promotion_by_check ON test_set.ts_promotion_record (check_id, requested_at);
CREATE INDEX ts_promotion_by_run ON test_set.ts_promotion_record (accuracy_run_id);

-- Insert-only apart from its one move from pending (BR8.7), for every role and the owner: only
-- the status, the reason and the settled time may change, and only from pending.
CREATE FUNCTION test_set.ts_promotion_record_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'promotion records are never deleted' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'a settled promotion record never changes' USING ERRCODE = '23514';
  END IF;
  IF (NEW.promotion_id, NEW.check_id, NEW.accuracy_run_id, NEW.rule_library_version,
      NEW.real_bills_in_run, NEW.check_class, NEW.target, NEW.bills_with_error, NEW.bills_without,
      NEW.measured_precision, NEW.promoted_by, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.promotion_id, OLD.check_id, OLD.accuracy_run_id, OLD.rule_library_version,
      OLD.real_bills_in_run, OLD.check_class, OLD.target, OLD.bills_with_error, OLD.bills_without,
      OLD.measured_precision, OLD.promoted_by, OLD.requested_at) THEN
    RAISE EXCEPTION 'only the status of a promotion record changes' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ts_promotion_record_guard
  BEFORE UPDATE OR DELETE ON test_set.ts_promotion_record
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_promotion_record_guard();

-- ---------- Accuracy exports (entities.md AccuracyExport): IDs and the fingerprint only ----------

CREATE TABLE test_set.ts_accuracy_export (
  -- No foreign key: the archive row is deleted 30 days after it closes; this record stays.
  export_id text PRIMARY KEY CHECK (export_id ~ '^exp_[A-Za-z0-9_-]{22}$'),
  test_bill_ids jsonb NOT NULL CHECK (jsonb_typeof(test_bill_ids) = 'array'
                                      AND jsonb_array_length(test_bill_ids) BETWEEN 1 AND 500),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  exported_by text NOT NULL CHECK (exported_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  exported_at timestamptz NOT NULL
);

CREATE FUNCTION test_set.ts_accuracy_export_insert_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  RAISE EXCEPTION 'accuracy exports are never changed or deleted' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER ts_accuracy_export_insert_only
  BEFORE UPDATE OR DELETE ON test_set.ts_accuracy_export
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_accuracy_export_insert_only();

-- ---------- Helpers of the export build and download (security-design section 6) ----------

-- The served-parts bit set (lowercase hex; bit 0 of byte 0 is part 1) with one part added, and
-- whether every part from 1 to `part_count` is in it. The part record is one UPDATE using both, so
-- two parts recorded at once both end in the set and `downloaded` is reached once (R-14).
CREATE FUNCTION test_set.ts_hex_with_part(hex text, part integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
DECLARE
  b bytea := decode(hex, 'hex');
  i integer := (part - 1) / 8;
BEGIN
  IF part < 1 OR part > 512 THEN
    RAISE EXCEPTION 'part out of range' USING ERRCODE = '22003';
  END IF;
  WHILE length(b) <= i LOOP
    b := b || '\x00'::bytea;
  END LOOP;
  RETURN encode(set_byte(b, i, get_byte(b, i) | (1 << ((part - 1) % 8))), 'hex');
END
$$;

CREATE FUNCTION test_set.ts_hex_all_parts(hex text, part_count integer) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
DECLARE
  b bytea := decode(hex, 'hex');
  n integer;
BEGIN
  FOR n IN 1..part_count LOOP
    IF length(b) <= (n - 1) / 8 OR (get_byte(b, (n - 1) / 8) & (1 << ((n - 1) % 8))) = 0 THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$$;

-- The build's final check reads its bills `FOR SHARE` after locking the archive, so a withdrawal
-- that changed a bill and has not committed is waited for (R-03). Row locks need an update right,
-- which the export role must not hold on bills, so the owner takes them for it here.
CREATE FUNCTION test_set.ts_export_lock_bills(p_export_id text)
  RETURNS TABLE (test_bill_id text, source text, state text)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, test_set AS $$
  SELECT b.test_bill_id, b.source, b.state
    FROM test_set.ts_test_bill b
    JOIN test_set.ts_export_archive_bill a ON a.test_bill_id = b.test_bill_id
   WHERE a.export_id = p_export_id
   ORDER BY b.test_bill_id
     FOR SHARE OF b
$$;

REVOKE ALL ON FUNCTION test_set.ts_promotion_record_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_accuracy_export_insert_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_hex_with_part(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_hex_all_parts(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_export_lock_bills(text) FROM PUBLIC;

-- ---------- Grants: the Bolt 26 rows of the role matrix (security-design section 1) ----------

REVOKE ALL ON test_set.ts_accuracy_run, test_set.ts_promotion_record, test_set.ts_accuracy_export
  FROM PUBLIC;

-- The app role (web app): imports runs; writes promotion records and settles them (status, reason
-- and settled time only); reads exports; records served parts.
GRANT SELECT, INSERT ON test_set.ts_accuracy_run TO hbc_ts_app;
GRANT SELECT, INSERT ON test_set.ts_promotion_record TO hbc_ts_app;
GRANT UPDATE (status, failed_reason, settled_at) ON test_set.ts_promotion_record TO hbc_ts_app;
GRANT SELECT ON test_set.ts_accuracy_export TO hbc_ts_app;
GRANT EXECUTE ON FUNCTION test_set.ts_hex_with_part(text, integer) TO hbc_ts_app;
GRANT EXECUTE ON FUNCTION test_set.ts_hex_all_parts(text, integer) TO hbc_ts_app;

-- The job role (worker): settles pending promotion records (the hourly settle job).
GRANT SELECT ON test_set.ts_promotion_record TO hbc_ts_job;
GRANT UPDATE (status, failed_reason, settled_at) ON test_set.ts_promotion_record TO hbc_ts_job;

-- The export role (worker): the final transaction's bill check and its AccuracyExport insert. Its
-- claim and build updates of the archive were granted in 0003 (building to ready, failed or
-- withdrawn, by the state guard).
GRANT INSERT ON test_set.ts_accuracy_export TO hbc_ts_export;
GRANT EXECUTE ON FUNCTION test_set.ts_export_lock_bills(text) TO hbc_ts_export;
