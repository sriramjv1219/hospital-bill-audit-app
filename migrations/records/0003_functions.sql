-- 0003_functions.sql: the record store's functions (feedback-insights security-design section 2;
-- performance-design sections 3 and 4; NFR Design R-02, R-06, R-09, R-11, R-12, R-14, R-15;
-- Infra R-01). The roles reach the tables only through these functions.
--
-- Every function is SECURITY DEFINER, sets search_path to the record schema with pg_temp last, and
-- takes typed parameters only: none builds SQL from text (R-09). EXECUTE is granted per role in
-- 0004_grants.sql.
--
-- Time values are bounded by the store's own clock, now() plus record_clock.offset_seconds (R-06):
-- a `now` more than 5 minutes from it, or a delete-by outside +89 days to +90 days and 1 hour,
-- raises `clock-out-of-bounds` (SQLSTATE HBR01) and changes nothing. A refused argument raises
-- `invalid-argument` (SQLSTATE 22023).

SET LOCAL ROLE hbc_rec_owner;

-- ---------- helpers (owner only; never granted) ----------

CREATE FUNCTION record_store.store_clock() RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
  SELECT now() + make_interval(secs => (SELECT offset_seconds FROM record_clock))
$$;

CREATE FUNCTION record_store.check_now(p_now timestamptz) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
BEGIN
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - store_clock()))) > 300 THEN
    RAISE EXCEPTION 'clock-out-of-bounds' USING ERRCODE = 'HBR01';
  END IF;
END
$$;

-- ---------- writer ----------

-- Inserts the record and its group rows only if the record ID is absent, in one statement's
-- transaction, and answers whether it inserted (BR5.9, BR5.10). The groups are checked first: every
-- row carries the record's ID and delete-by time, and each (procedure, check ID) has exactly one
-- record_first row (R-14).
CREATE FUNCTION record_store.store_record(
  p_record_id text,
  p_delete_by timestamptz,
  p_body jsonb,
  p_groups jsonb
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
DECLARE
  clock timestamptz := store_clock();
  bad bigint;
  inserted integer;
BEGIN
  IF p_delete_by IS NULL
     OR p_delete_by < clock + interval '89 days'
     OR p_delete_by > clock + interval '90 days 1 hour' THEN
    RAISE EXCEPTION 'clock-out-of-bounds' USING ERRCODE = 'HBR01';
  END IF;
  IF p_record_id IS NULL OR p_body IS NULL OR jsonb_typeof(p_body) <> 'object'
     OR p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array'
     OR jsonb_array_length(p_groups) > 10000
     OR p_body ->> 'recordId' IS DISTINCT FROM p_record_id
     OR p_body ->> 'schemaVersion' IS DISTINCT FROM '1'
     OR (p_body ->> 'deleteBy')::timestamptz IS DISTINCT FROM p_delete_by THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;

  -- No temporary table is used: a caller could create one of the same name first, and pg_temp is
  -- still searched for tables. The group rows are read from the parameter each time.
  SELECT count(*) INTO bad
  FROM jsonb_to_recordset(p_groups) AS g(
    record_id text, delete_by timestamptz, record_first boolean
  )
  WHERE g.record_id IS DISTINCT FROM p_record_id
     OR g.delete_by IS DISTINCT FROM p_delete_by
     OR g.record_first IS NULL;
  IF bad > 0 THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO bad FROM (
    SELECT 1
    FROM jsonb_to_recordset(p_groups) AS g(procedure text, check_id text, record_first boolean)
    GROUP BY g.procedure, g.check_id
    HAVING count(*) FILTER (WHERE g.record_first) <> 1
  ) AS uneven;
  IF bad > 0 THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;

  INSERT INTO records (record_id, delete_by, schema_version, body)
  VALUES (p_record_id, p_delete_by, 1, p_body)
  ON CONFLICT (record_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN
    RETURN false;
  END IF;
  INSERT INTO record_groups (
    record_id, finding_ref, procedure, check_id, hospital_key, city_key, delete_by, rating,
    reason, record_first
  )
  SELECT g.record_id, g.finding_ref, g.procedure, g.check_id, g.hospital_key, g.city_key,
         g.delete_by, g.rating, g.reason, g.record_first
  FROM jsonb_to_recordset(p_groups) AS g(
    record_id text, finding_ref text, procedure text, check_id text, hospital_key text,
    city_key text, delete_by timestamptz, rating text, reason text, record_first boolean
  );
  RETURN true;
END
$$;

-- Adds one to the Insurance Check total in one atomic step and answers the new total (BR3.3).
CREATE FUNCTION record_store.increment_insurance_total() RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
  UPDATE insurance_total SET count = count + 1 RETURNING count
$$;

-- ---------- total reader ----------

CREATE FUNCTION record_store.insurance_total() RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
  SELECT count FROM insurance_total
$$;

-- ---------- owner only ----------

-- Seeds the total after a store loss (reliability design section 6); run by hand as the owner.
CREATE FUNCTION record_store.set_insurance_total(p_count bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
BEGIN
  IF p_count IS NULL OR p_count < 0 THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;
  UPDATE insurance_total SET count = p_count;
END
$$;

-- ---------- reader ----------

-- The quality view as shown (R-02; BR7.1 to BR7.4): only unexpired rows (BR6.3), grouped by
-- hospital key, city key, procedure and check ID. A group of at least 5 records is a `group` row.
-- The smaller groups fold into one `other` row, whose counts are given only when they hold at least
-- 5 distinct records: with 1 to 4 its counts are NULL ("fewer than 5"), with none its records are 0.
-- The `total` row gives the unexpired record count, or NULL ("hidden") while `other` holds 1 to 4
-- records. No returned row describes fewer than 5 records. The only distinct count is the one over
-- the small groups' rows (R-15). One query, no temporary table.
CREATE FUNCTION record_store.grouped_counts(p_now timestamptz)
RETURNS TABLE (
  row_kind     text,
  hospital_key text,
  city_key     text,
  procedure    text,
  check_id     text,
  records      bigint,
  findings     bigint,
  helpful      bigint,
  not_helpful  bigint,
  wrong        bigint,
  unrated      bigint,
  reasons      jsonb
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM check_now(p_now);
  RETURN QUERY
  WITH live AS (
    SELECT g.record_id, g.hospital_key, g.city_key, g.procedure, g.check_id, g.rating, g.reason,
           g.record_first,
           count(*) FILTER (WHERE g.record_first)
             OVER (PARTITION BY g.hospital_key, g.city_key, g.procedure, g.check_id)
             AS group_records
    FROM record_groups g
    WHERE g.delete_by > p_now
  ),
  shown AS (
    SELECT l.hospital_key, l.city_key, l.procedure, l.check_id,
           count(*) FILTER (WHERE l.record_first) AS records,
           count(*) AS findings,
           count(*) FILTER (WHERE l.rating = 'helpful') AS helpful,
           count(*) FILTER (WHERE l.rating = 'not-helpful') AS not_helpful,
           count(*) FILTER (WHERE l.rating = 'wrong') AS wrong,
           count(*) FILTER (WHERE l.rating IS NULL) AS unrated
    FROM live l
    WHERE l.group_records >= 5
    GROUP BY l.hospital_key, l.city_key, l.procedure, l.check_id
  ),
  shown_reasons AS (
    SELECT r.hospital_key, r.city_key, r.procedure, r.check_id,
           jsonb_object_agg(r.reason, r.n) AS reasons
    FROM (
      SELECT l.hospital_key, l.city_key, l.procedure, l.check_id, l.reason, count(*) AS n
      FROM live l
      WHERE l.group_records >= 5 AND l.reason IS NOT NULL
      GROUP BY l.hospital_key, l.city_key, l.procedure, l.check_id, l.reason
    ) AS r
    GROUP BY r.hospital_key, r.city_key, r.procedure, r.check_id
  ),
  small AS (
    SELECT l.record_id, l.rating, l.reason FROM live l WHERE l.group_records < 5
  ),
  other AS (
    SELECT count(DISTINCT s.record_id) AS records,
           count(*) AS findings,
           count(*) FILTER (WHERE s.rating = 'helpful') AS helpful,
           count(*) FILTER (WHERE s.rating = 'not-helpful') AS not_helpful,
           count(*) FILTER (WHERE s.rating = 'wrong') AS wrong,
           count(*) FILTER (WHERE s.rating IS NULL) AS unrated,
           coalesce((
             SELECT jsonb_object_agg(r.reason, r.n)
             FROM (
               SELECT s2.reason, count(*) AS n FROM small s2
               WHERE s2.reason IS NOT NULL GROUP BY s2.reason
             ) AS r
           ), '{}'::jsonb) AS reasons
    FROM small s
  ),
  total AS (
    SELECT count(*) AS records FROM records rr WHERE rr.delete_by > p_now
  )
  SELECT q.row_kind, q.hospital_key, q.city_key, q.procedure, q.check_id, q.records,
         q.findings, q.helpful, q.not_helpful, q.wrong, q.unrated, q.reasons
  FROM (
    SELECT 1 AS part, 'group'::text AS row_kind, c.hospital_key, c.city_key, c.procedure,
           c.check_id, c.records, c.findings, c.helpful, c.not_helpful, c.wrong, c.unrated,
           coalesce(sr.reasons, '{}'::jsonb) AS reasons
    FROM shown c
    LEFT JOIN shown_reasons sr USING (hospital_key, city_key, procedure, check_id)
    UNION ALL
    -- 0 records: records 0; 1 to 4: every count NULL ("fewer than 5"); 5 or more: the counts.
    SELECT 2, 'other', NULL, NULL, NULL, NULL,
           CASE WHEN o.records = 0 THEN 0 WHEN o.records >= 5 THEN o.records END,
           CASE WHEN o.records >= 5 THEN o.findings END,
           CASE WHEN o.records >= 5 THEN o.helpful END,
           CASE WHEN o.records >= 5 THEN o.not_helpful END,
           CASE WHEN o.records >= 5 THEN o.wrong END,
           CASE WHEN o.records >= 5 THEN o.unrated END,
           CASE WHEN o.records >= 5 THEN o.reasons END
    FROM other o
    UNION ALL
    -- Hidden while "Other" holds 1 to 4 records, so no subtraction reveals a small count.
    SELECT 3, 'total', NULL, NULL, NULL, NULL,
           CASE WHEN o.records BETWEEN 1 AND 4 THEN NULL ELSE t.records END,
           NULL, NULL, NULL, NULL, NULL, NULL
    FROM other o CROSS JOIN total t
  ) AS q
  ORDER BY q.part, q.hospital_key, q.city_key, q.procedure, q.check_id;
END
$$;

-- ---------- deletion ----------

-- Deletes up to p_batch due records (delete_by <= p_now); their group rows go with them through the
-- cascade (R-01). Answers how many records were deleted (BR6.4).
CREATE FUNCTION record_store.delete_due_records(p_now timestamptz, p_batch integer)
RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  PERFORM check_now(p_now);
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 500 THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;
  DELETE FROM records r
  WHERE r.record_id IN (
    SELECT d.record_id FROM records d
    WHERE d.delete_by <= p_now
    ORDER BY d.delete_by
    LIMIT p_batch
    FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END
$$;

-- How many records are past their delete-by time by more than p_grace (R-11, R-12).
CREATE FUNCTION record_store.count_due_records(p_now timestamptz, p_grace interval)
RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
BEGIN
  PERFORM check_now(p_now);
  IF p_grace IS NULL OR p_grace < interval '0' OR p_grace > interval '1 day' THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;
  RETURN (SELECT count(*) FROM records WHERE delete_by < p_now - p_grace);
END
$$;

-- The store's size for the gauges (R-12): bytes on disk of the record tables and their indexes,
-- the record count, and the group row count as the planner's estimate (an exact count of millions
-- of rows every minute would cost more than the gauge is worth).
CREATE FUNCTION record_store.record_store_size()
RETURNS TABLE (store_bytes bigint, record_count bigint, group_row_count bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
  SELECT
    (pg_total_relation_size('record_store.records')
       + pg_total_relation_size('record_store.record_groups')
       + pg_total_relation_size('record_store.deletion_runs')
       + pg_total_relation_size('record_store.insurance_total'))::bigint,
    (SELECT count(*) FROM records),
    (SELECT greatest(c.reltuples, 0)::bigint FROM pg_class c
       WHERE c.oid = 'record_store.record_groups'::regclass)
$$;

-- When the routine cleanup (autovacuum) last ran on each record table, and whether it is on
-- (NFR8.2, R-08). cleanup_age_hours is NULL for a table that was never cleaned.
CREATE FUNCTION record_store.record_store_upkeep()
RETURNS TABLE (table_name text, cleanup_age_hours integer, cleanup_on boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
  SELECT s.relname::text,
         floor(extract(epoch FROM (now() - greatest(s.last_autovacuum, s.last_vacuum))) / 3600)::integer,
         current_setting('autovacuum') = 'on'
           AND NOT coalesce(c.reloptions @> ARRAY['autovacuum_enabled=false'], false)
  FROM pg_stat_all_tables s
  JOIN pg_class c ON c.oid = s.relid
  WHERE s.schemaname = 'record_store'
    AND s.relname IN ('records', 'record_groups', 'deletion_runs')
  ORDER BY s.relname
$$;

-- The store's clock offset in seconds, for the gauges and the post-deploy check (Infra R-01).
CREATE FUNCTION record_store.record_clock_offset() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
  SELECT offset_seconds FROM record_clock
$$;

-- Records one deletion run: counts only (BR6.6).
CREATE FUNCTION record_store.record_deletion_run(
  p_ran_at timestamptz,
  p_records_deleted integer,
  p_status text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
BEGIN
  PERFORM check_now(p_ran_at);
  IF p_records_deleted IS NULL OR p_records_deleted < 0
     OR p_status IS NULL OR p_status NOT IN ('succeeded', 'failed') THEN
    RAISE EXCEPTION 'invalid-argument' USING ERRCODE = '22023';
  END IF;
  INSERT INTO deletion_runs (ran_at, records_deleted, status)
  VALUES (p_ran_at, p_records_deleted, p_status);
END
$$;

-- Removes run rows older than 30 days (BR6.6) and answers how many.
CREATE FUNCTION record_store.delete_old_runs(p_now timestamptz) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = record_store, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  PERFORM check_now(p_now);
  DELETE FROM deletion_runs WHERE ran_at < p_now - interval '30 days';
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END
$$;
