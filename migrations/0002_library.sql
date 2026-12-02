-- 0002_library.sql: the rule library (rules-access entities.md Part 1; BR1.4, BR1.5, BR2.7,
-- BR5.1). Revisions and versions are insert-only; a change is updated once, from `proposed` to
-- its closed status, and never afterwards. Structure only: nothing is seeded (NFR15.1).

SET LOCAL ROLE hbc_migration_owner;

CREATE TABLE rule_changes (
  change_id            text PRIMARY KEY CHECK (change_id ~ '^chg_[A-Za-z0-9_-]{22}$'),
  kind                 text NOT NULL
    CHECK (kind IN ('edit', 'state-switch', 'promotion', 'import', 'declaration-sync')),
  status               text NOT NULL CHECK (status IN ('proposed', 'approved', 'withdrawn', 'stale')),
  edits                jsonb NOT NULL CHECK (jsonb_typeof(edits) = 'array'),
  why                  text NOT NULL CHECK (char_length(why) BETWEEN 1 AND 1000),
  source               text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
  proposed_by          text NOT NULL CHECK (proposed_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  proposed_at          timestamptz NOT NULL,
  approved_by          text CHECK (approved_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  approved_at          timestamptz,
  self_approved        boolean NOT NULL DEFAULT false,
  self_approval_reason text CHECK (char_length(self_approval_reason) BETWEEN 1 AND 300),
  library_version      integer,
  closed_reason        text CHECK (closed_reason IN ('withdrawn', 'item-changed-since', 'invalid-since')),
  CHECK ((status = 'approved') =
         (approved_by IS NOT NULL AND approved_at IS NOT NULL AND library_version IS NOT NULL)),
  CHECK (NOT self_approved OR self_approval_reason IS NOT NULL),
  CHECK ((status IN ('withdrawn', 'stale')) = (closed_reason IS NOT NULL))
);

CREATE TABLE library_versions (
  number       integer PRIMARY KEY CHECK (number >= 1),
  published_at timestamptz NOT NULL,
  change_id    text NOT NULL UNIQUE REFERENCES rule_changes (change_id),
  chain_hash   text NOT NULL CHECK (chain_hash ~ '^[0-9a-f]{64}$')
);

-- A change names the version it published; the two rows are written in one transaction, so the
-- check waits until commit.
ALTER TABLE rule_changes
  ADD CONSTRAINT rule_changes_library_version_fk
  FOREIGN KEY (library_version) REFERENCES library_versions (number)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE library_revisions (
  item_type       text NOT NULL
    CHECK (item_type IN ('check', 'reference-item', 'catalogue-entry', 'labelling-settings')),
  item_key        text NOT NULL CHECK (char_length(item_key) BETWEEN 1 AND 200),
  revision        integer NOT NULL CHECK (revision >= 1),
  list_name       text NOT NULL CHECK (char_length(list_name) BETWEEN 1 AND 64),
  value           jsonb NOT NULL CHECK (jsonb_typeof(value) = 'object'),
  ended           boolean NOT NULL DEFAULT false,
  source          text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
  effective_from  date NOT NULL,
  owner           text NOT NULL CHECK (owner ~ '^stf_[A-Za-z0-9_-]{22}$'),
  review_date     date NOT NULL,
  library_version integer NOT NULL REFERENCES library_versions (number),
  PRIMARY KEY (item_type, item_key, revision),
  CHECK (review_date >= effective_from)
);

-- The in-force lookup (performance design 2): item, start day, revision.
CREATE INDEX library_revisions_in_force
  ON library_revisions (item_type, item_key, effective_from, revision);
-- "Which version last changed this list" for referenceDataVersions (BR5.4).
CREATE INDEX library_revisions_list_version ON library_revisions (list_name, library_version);
-- The overdue list reads by review date (performance design 4).
CREATE INDEX library_revisions_review ON library_revisions (item_type, review_date);

-- ---------------------------------------------------------------------------------------------
-- Closed records: no role, not even the owner, may change a revision or a version, or remove them.

CREATE FUNCTION library_insert_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is insert-only (BR1.4, BR5.1)', TG_TABLE_NAME USING ERRCODE = 'P0001';
END
$$;

CREATE TRIGGER library_revisions_insert_only
  BEFORE UPDATE OR DELETE ON library_revisions
  FOR EACH ROW EXECUTE FUNCTION library_insert_only();
CREATE TRIGGER library_revisions_no_truncate
  BEFORE TRUNCATE ON library_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();
CREATE TRIGGER library_versions_insert_only
  BEFORE UPDATE OR DELETE ON library_versions
  FOR EACH ROW EXECUTE FUNCTION library_insert_only();
CREATE TRIGGER library_versions_no_truncate
  BEFORE TRUNCATE ON library_versions
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- Revision numbers follow one another per item (BR1.4); version numbers follow one another (BR5.1).
CREATE FUNCTION library_revision_contiguous() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  top integer;
BEGIN
  SELECT coalesce(max(revision), 0) INTO top
    FROM library_revisions WHERE item_type = NEW.item_type AND item_key = NEW.item_key;
  IF NEW.revision <> top + 1 THEN
    RAISE EXCEPTION 'revision numbers follow one another (BR1.4)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER library_revisions_contiguous
  BEFORE INSERT ON library_revisions
  FOR EACH ROW EXECUTE FUNCTION library_revision_contiguous();

CREATE FUNCTION library_version_contiguous() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  top integer;
BEGIN
  SELECT coalesce(max(number), 0) INTO top FROM library_versions;
  IF NEW.number <> top + 1 THEN
    RAISE EXCEPTION 'library versions are numbered one after another (BR5.1)'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER library_versions_contiguous
  BEFORE INSERT ON library_versions
  FOR EACH ROW EXECUTE FUNCTION library_version_contiguous();

-- A change may be updated only from `proposed` to approved, withdrawn or stale, and its content
-- never (BR2.7); it is never deleted.
CREATE FUNCTION rule_changes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'rule_changes rows are never deleted (BR2.7)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'proposed' OR NEW.status NOT IN ('approved', 'withdrawn', 'stale') THEN
    RAISE EXCEPTION 'a closed change is never altered (BR2.7)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.change_id IS DISTINCT FROM OLD.change_id OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.edits IS DISTINCT FROM OLD.edits OR NEW.why IS DISTINCT FROM OLD.why
     OR NEW.source IS DISTINCT FROM OLD.source OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
     OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at THEN
    RAISE EXCEPTION 'the content of a change is never altered (BR2.7)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER rule_changes_guard_row
  BEFORE UPDATE OR DELETE ON rule_changes
  FOR EACH ROW EXECUTE FUNCTION rule_changes_guard();
CREATE TRIGGER rule_changes_no_truncate
  BEFORE TRUNCATE ON rule_changes
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- ---------------------------------------------------------------------------------------------
-- Rights. Nobody gets DELETE; library revisions and versions get no UPDATE.

GRANT SELECT, INSERT ON rule_changes, library_versions, library_revisions TO hbc_app, hbc_setup;
GRANT UPDATE ON rule_changes TO hbc_app, hbc_setup;
GRANT SELECT ON rule_changes, library_versions, library_revisions TO hbc_worker;
