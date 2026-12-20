-- A deliberately failing test migration (test-set-quality code-generation Step 8; numbered 0005 since Step 44 added 0004): the first
-- statement succeeds, the second refers to a table that does not exist. The runner must roll the
-- whole file back, leave the schema exactly as before and throw.
CREATE TABLE test_set.ts_should_not_exist (id integer PRIMARY KEY);
ALTER TABLE test_set.ts_no_such_table ADD COLUMN x integer;
