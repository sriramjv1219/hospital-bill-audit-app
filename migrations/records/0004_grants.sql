-- 0004_grants.sql: who may execute what (feedback-insights security-design section 2; NFR7.2;
-- NFR Design R-09, R-10). EXECUTE is revoked from PUBLIC on every function, each role is granted
-- only its own functions, and no role is granted any right on a table: the roles reach the data
-- only through the functions.

SET LOCAL ROLE hbc_rec_owner;

REVOKE ALL ON ALL TABLES IN SCHEMA record_store FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA record_store FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA record_store FROM PUBLIC;

GRANT USAGE ON SCHEMA record_store
  TO hbc_rec_writer, hbc_rec_reader, hbc_rec_total, hbc_rec_deletion;

GRANT EXECUTE ON FUNCTION record_store.store_record(text, timestamptz, jsonb, jsonb)
  TO hbc_rec_writer;
GRANT EXECUTE ON FUNCTION record_store.increment_insurance_total() TO hbc_rec_writer;

GRANT EXECUTE ON FUNCTION record_store.grouped_counts(timestamptz) TO hbc_rec_reader;

GRANT EXECUTE ON FUNCTION record_store.insurance_total() TO hbc_rec_total;

GRANT EXECUTE ON FUNCTION record_store.delete_due_records(timestamptz, integer) TO hbc_rec_deletion;
GRANT EXECUTE ON FUNCTION record_store.count_due_records(timestamptz, interval) TO hbc_rec_deletion;
GRANT EXECUTE ON FUNCTION record_store.record_store_size() TO hbc_rec_deletion;
GRANT EXECUTE ON FUNCTION record_store.record_store_upkeep() TO hbc_rec_deletion;
GRANT EXECUTE ON FUNCTION record_store.record_clock_offset() TO hbc_rec_deletion;
GRANT EXECUTE ON FUNCTION record_store.record_deletion_run(timestamptz, integer, text)
  TO hbc_rec_deletion;
GRANT EXECUTE ON FUNCTION record_store.delete_old_runs(timestamptz) TO hbc_rec_deletion;

-- store_clock, check_now and set_insurance_total stay with the owner only.
