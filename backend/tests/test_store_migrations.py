"""store.connect() creates the schema AND runs the idempotent ALTER TABLE migrations,
so these guard the columns line tracing depends on: regions.kind and jobs.line_width.
"""
import json
import sqlite3

import pytest

from app import store


def cols(conn, table: str) -> set:
    return {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}


def strip_column(db_path, table: str, keep: list[str]):
    """Rebuild `table` with only `keep`, simulating a database from before a migration."""
    raw = sqlite3.connect(db_path)
    # A database from before has none of the triggers a fresh one has; leave them unread while
    # the table they name is briefly gone.
    raw.execute('PRAGMA legacy_alter_table = ON')
    raw.execute(f"CREATE TABLE _old AS SELECT {', '.join(keep)} FROM {table}")
    raw.execute(f'DROP TABLE {table}')
    raw.execute(f'ALTER TABLE _old RENAME TO {table}')
    # CREATE TABLE AS drops the key a real older table still has, which foreign keys need.
    if 'id' in keep:
        raw.execute(f'CREATE UNIQUE INDEX _old_{table}_id ON {table}(id)')
    raw.commit()
    raw.close()


class TestMigrations:
    def test_fresh_database_has_the_new_columns(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'kind' in cols(conn, 'regions')
        assert 'line_width' in cols(conn, 'jobs')
        assert cols(conn, 'augmentation_pipelines') >= {'id', 'task', 'name', 'owner', 'spec', 'is_default',
                                                        'created_at', 'updated_at'}
        conn.close()

    def test_the_reference_image_table_is_there_with_its_scopes(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'llm_references') >= {'id', 'owner', 'job_id', 'order_idx',
                                                'filename', 'mime', 'bytes', 'digest'}
        conn.close()

    def test_the_corpus_tables_are_there(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'job_documents') >= {'id', 'job_id', 'idx', 'name', 'text',
                                               'created_at'}
        assert cols(conn, 'gt_reads') >= {'id', 'page_id', 'job_id', 'llm_model_id', 'model',
                                          'label', 'status', 'raw_text', 'error',
                                          'prompt_hash', 'requested_by'}
        conn.close()

    def test_a_database_from_before_page_assignments_gains_their_table(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE page_assignees')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        assert cols(conn, 'page_assignees') == {'page_id', 'username', 'handed_in_at'}
        conn.close()

    def test_a_database_from_before_sign_off_gains_its_table_and_hand_ins(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE page_reviews')
        raw.commit()
        raw.close()
        strip_column(db, 'page_assignees', ['page_id', 'username'])

        conn = store.connect(db)
        assert cols(conn, 'page_reviews') == {'page_id', 'state', 'by_user', 'at', 'note'}
        assert 'handed_in_at' in cols(conn, 'page_assignees')
        assert {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger' "
                                               "AND name LIKE 'sign_off_lapses_%'")} == {
            'sign_off_lapses_on_a_new_line', 'sign_off_lapses_on_a_line', 'sign_off_lapses_on_a_box'}
        conn.close()

    def test_a_database_from_before_double_keying_gains_its_switches_and_table(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE IF EXISTS keyings')
        raw.execute('DROP TABLE IF EXISTS keying_ticks')
        raw.commit()
        raw.close()
        strip_column(db, 'jobs', self.ORIGINAL_COLUMNS['jobs'])

        conn = store.connect(db)
        assert cols(conn, 'keyings') == {'line_id', 'username', 'text', 'at'}
        assert cols(conn, 'keying_ticks') == {'line_id', 'username'}
        assert cols(conn, 'jobs') >= {'double_keying', 'keying_from_empty'}
        conn.close()

    def test_pages_carry_the_reference_columns(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'pages') >= {'reference_text', 'reference_document',
                                       'reference_anchors', 'reference_score'}
        assert cols(conn, 'jobs') >= {'gt_prompt', 'reference_overlap'}
        conn.close()

    def test_a_database_from_before_the_corpus_gains_its_columns(self, tmp_path):
        """The reference columns are added by ALTER, so an instance that has been running
        since before them has to pick them up on the next open rather than on a rebuild."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'old set', 'alice')")
        conn.execute("INSERT INTO pages (job_id, idx, filename, source_file, gt_text) "
                     "VALUES ('j1', 0, 'a.png', '/a.png', 'written by hand')")
        conn.commit()
        conn.close()
        strip_column(db, 'pages', ['id', 'job_id', 'idx', 'filename', 'source_file',
                                   'status', 'deleted', 'gt_text'])
        strip_column(db, 'jobs', ['id', 'name', 'owner', 'status'])

        conn = store.connect(db)
        assert cols(conn, 'pages') >= {'reference_text', 'reference_document',
                                       'reference_anchors', 'reference_score'}
        assert cols(conn, 'jobs') >= {'gt_prompt', 'reference_overlap'}
        page = conn.execute('SELECT gt_text, gt_source, reference_anchors FROM pages').fetchone()
        assert page['gt_text'] == 'written by hand'
        assert page['gt_source'] == 'sidecar'   # backfilled: there was no other source then
        assert page['reference_anchors'] == 0
        assert conn.execute(
            'SELECT reference_overlap FROM jobs').fetchone()['reference_overlap'] == 2
        conn.close()

    def test_reading_order_is_carried_by_the_dataset_and_may_be_overridden_per_page(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')

        assert 'reading_order' in cols(conn, 'jobs')
        assert 'reading_order' in cols(conn, 'pages')
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        assert conn.execute("SELECT reading_order FROM jobs WHERE id = 'j1'").fetchone()[0] == 'auto'

    def test_a_dataset_from_before_it_gains_the_column(self, tmp_path):
        """The CREATE TABLE has it, so a fresh database does too - but every existing
        one reaches it through the ALTER, and without that every page of them 500s."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.commit()
        conn.close()
        strip_column(db, 'jobs', ['id', 'name', 'owner', 'status', 'created_at'])

        conn = store.connect(db)

        assert 'reading_order' in cols(conn, 'jobs')
        assert conn.execute("SELECT reading_order FROM jobs WHERE id = 'j1'").fetchone()[0] == 'auto'

    def test_a_database_from_before_it_gains_the_columns(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) "
                     "VALUES (1, 'j1', 0, 'p.png', '/p.png')")
        conn.commit()
        conn.close()
        strip_column(db, 'pages', ['id', 'job_id', 'idx', 'filename', 'source_file', 'status'])

        conn = store.connect(db)

        assert 'reading_order' in cols(conn, 'pages')
        assert conn.execute('SELECT reading_order FROM pages WHERE id = 1').fetchone()[0] is None

    def test_a_database_from_before_corrections_named_their_author_gains_the_column(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) "
                     "VALUES (1, 'j1', 0, 'p.png', '/p.png')")
        conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) "
                     "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
        conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text) "
                     "VALUES (1, 1, 0, '[]', 'Frst line', 'First line')")
        conn.commit()
        conn.close()
        strip_column(db, 'lines', ['id', 'element_id', 'order_idx', 'polygon', 'text', 'corrected_text'])

        conn = store.connect(db)

        assert 'corrected_by' in cols(conn, 'lines')
        # Nobody is on record for a correction from before, and nobody is read as a person.
        assert conn.execute('SELECT corrected_by FROM lines WHERE id = 1').fetchone()[0] is None

    def test_text_a_model_read_decomposed_is_stored_composed_once(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) "
                     "VALUES (1, 'j1', 0, 'p.png', '/p.png')")
        conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) "
                     "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
        conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text) "
                     "VALUES (1, 1, 0, '[]', 'Ma\u0308rz', 'Ju\u0308li'), (2, 1, 1, '[]', 'April', NULL)")
        conn.execute(f'PRAGMA user_version = {store.TEXT_COMPOSED - 1}')
        conn.commit()
        conn.close()

        conn = store.connect(db)

        assert [tuple(r) for r in conn.execute('SELECT text, corrected_text FROM lines ORDER BY id')] == [
            ('M\u00e4rz', 'J\u00fcli'), ('April', None)]
        assert conn.execute('PRAGMA user_version').fetchone()[0] >= store.TEXT_COMPOSED

    # What each table held in the commit that created it, read out of this repo's own
    # history. Every deployment has at least these columns; anything the schema has
    # gained since has to reach an existing database through a guarded ALTER, and a
    # column that never got one is invisible until a live database answers 500 on it.
    ORIGINAL_COLUMNS = {
        'augmentation_pipelines': ['created_at', 'id', 'is_default', 'name', 'owner', 'spec', 'task', 'updated_at'],
        'convention_flags': ['added_from', 'created_at', 'description', 'label', 'name'],
        'candidates': ['author', 'checked', 'created_at', 'dismissed', 'id', 'line_id', 'llm_model_id', 'order_idx', 'page_id', 'polygon', 'similarity', 'source', 'text'],
        'declined_models': ['job_id', 'model_id', 'task'],
        'rights_log': ['author', 'created_at', 'field', 'id', 'job_id', 'new_value', 'old_value'],
        'elements': ['bbox', 'checked', 'class_name', 'conf', 'deleted', 'id', 'kind', 'lines_bbox', 'order_idx', 'page_id', 'raw_class_name'],
        'eval_lines': ['confidence', 'cer', 'decode', 'distance', 'evaluation_id', 'ground_truth', 'job_id', 'length', 'line_id', 'ops', 'page_id', 'prediction'],
        'evaluations': ['cer', 'created_at', 'decode', 'error', 'id', 'line_count', 'model_id', 'owner', 'pid', 'source', 'status', 'training_id', 'wer'],
        'folders': ['created_at', 'group_id', 'id', 'name', 'parent_id'],
        'group_assignees': ['group_id', 'username'],
        'groups': ['created_at', 'id', 'name', 'owner'],
        'gt_reads': ['completion_tokens', 'created_at', 'error', 'finished_at', 'id', 'job_id', 'label', 'llm_model_id', 'model', 'page_id', 'prompt_hash', 'prompt_tokens', 'raw_text', 'requested_by', 'status'],
        'job_assignees': ['job_id', 'username'],
        'job_roles': ['job_id', 'username', 'role'],
        'keyings': ['at', 'line_id', 'text', 'username'],
        'keying_ticks': ['line_id', 'username'],
        'page_assignees': ['page_id', 'username'],
        'page_reviews': ['at', 'by_user', 'note', 'page_id', 'state'],
        'page_errors': ['page_id', 'lines', 'char_errors', 'chars', 'word_errors', 'words'],
        'recognition_caps': ['account', 'monthly_lines'],
        'recognition_requests': ['account', 'batches_done', 'created_at', 'error', 'fields', 'files', 'files_done',
                                 'finished_at', 'id', 'names', 'queued_at', 'route', 'started_at', 'status'],
        'recognition_usage': ['account', 'day', 'lines', 'pages', 'requests', 'seconds'],
        'job_classes': ['class_id', 'color', 'job_id', 'name', 'priority_rank'],
        'job_documents': ['created_at', 'id', 'idx', 'job_id', 'name', 'text'],
        'job_log': ['action', 'created_at', 'detail', 'id', 'job_id', 'username'],
        'job_layout_classes': ['class_id', 'color', 'job_id', 'name', 'position', 'reads', 'role'],
        'job_maps': ['content_hash', 'deleted', 'filename', 'height', 'id', 'idx', 'job_id', 'n_tiles', 'source_file', 'status', 'width'],
        'jobs': ['checked', 'counters', 'created_at', 'error', 'id', 'line_mode', 'name', 'owner', 'phase', 'pid', 'source_path', 'status'],
        # Rebuilt after jobs, whose rebuild drops the trigger that writes into it.
        'job_page_types': ['job_id', 'name', 'run_layout', 'run_lines', 'run_ocr', 'type_id'],
        'layout_label_maps': ['class_id', 'job_id', 'label', 'model_id'],
        'layout_template_classes': ['class_id', 'color', 'name', 'position', 'reads', 'role', 'template_id'],
        'layout_templates': ['created_at', 'id', 'is_default', 'name', 'owner', 'rules'],
        'lines': ['checked', 'conf_profile', 'confidence', 'corrected_text', 'deleted', 'element_id', 'id', 'order_idx', 'polygon', 'text'],
        'llm_connections': ['api_key', 'api_key_hint', 'base_url', 'created_at', 'id', 'name', 'owner', 'shared'],
        'llm_models': ['connection_id', 'created_at', 'enabled', 'id', 'label', 'max_image_edge', 'model', 'prompt', 'temperature'],
        'llm_prompts': ['owner', 'prompt', 'updated_at'],
        'llm_read_jobs': ['job_id', 'read_id'],
        'llm_reads': ['completion_tokens', 'content_hash', 'created_at', 'error', 'finished_at', 'id', 'label', 'llm_model_id', 'model', 'prompt_tokens', 'raw_text', 'requested_by', 'status'],
        'llm_references': ['bytes', 'created_at', 'digest', 'filename', 'id', 'job_id', 'mime', 'order_idx', 'owner'],
        'llm_usage': ['connection_id', 'month', 'pages', 'username'],
        'model_files': ['filename', 'model_id', 'role', 'sha256', 'size'],
        'model_datasets': ['job_id', 'model_id', 'role'],
        'models': ['archived', 'checkpoint', 'created_at', 'id', 'is_default', 'metrics', 'name', 'notes', 'source', 'task', 'trained_from'],
        'pages': ['content_hash', 'deleted', 'filename', 'height', 'id', 'idx', 'job_id', 'layout_checked', 'lines_checked', 'source_file', 'source_page', 'source_pdf', 'status', 'width'],
        'regions': ['checked', 'class_id', 'deleted', 'holes', 'id', 'order_idx', 'page_id', 'points'],
        'review_flags': ['created_at', 'evaluation_id', 'flagged_by', 'line_id'],
        'runs': ['finished_at', 'id', 'job_id', 'phases', 'queued_at', 'reason', 'reverted_at', 'reverted_by', 'started_at', 'started_by', 'status'],
        'revisions': ['action', 'author', 'created_at', 'id', 'job_id', 'snapshot', 'target_id', 'target_type'],
        'slurm_users': ['cluster_user', 'created_at', 'public_key', 'updated_at', 'username'],
        'entities': ['author', 'checked', 'class_id', 'created_at', 'deleted', 'end_line_id', 'end_offset', 'id', 'job_id', 'needs_review', 'page_id', 'source', 'start_line_id', 'start_offset', 'text_snapshot', 'updated_at'],
        'entity_template_classes': ['bio_label', 'color', 'id', 'name', 'order_idx', 'shortcut', 'tei_tag', 'template_id'],
        'entity_templates': ['builtin', 'created_at', 'id', 'name'],
        'job_entity_classes': ['bio_label', 'color', 'id', 'job_id', 'name', 'order_idx', 'shortcut', 'tei_tag'],
        'training_preflights': ['created_at', 'error', 'id', 'owner', 'request', 'result', 'status', 'task'],
        'trainings': ['base_model_id', 'created_at', 'dataset_job_ids', 'epochs', 'error', 'id', 'metrics', 'model_id', 'name', 'owner', 'phase', 'pid', 'slurm_job_id', 'snapshot_counts', 'status', 'target', 'task', 'val_fraction'],
    }

    def test_every_column_added_since_has_a_guarded_alter(self, tmp_path):
        """The CREATE TABLE is what a fresh database gets and the ALTERs are what every
        existing one gets, and only the first is exercised by building a database in a
        test. So this builds one the old way - down to the columns the table was created
        with - and asks the migrations to bring it up to the shape a new one has."""
        fresh = store.connect(tmp_path / 'fresh.db')
        shapes = {table: cols(fresh, table) for table in self.ORIGINAL_COLUMNS}
        fresh.close()

        old = tmp_path / 'old.db'
        store.connect(old).close()
        for table, original in self.ORIGINAL_COLUMNS.items():
            strip_column(old, table, original)

        conn = store.connect(old)

        missing = {table: sorted(shapes[table] - cols(conn, table))
                   for table in self.ORIGINAL_COLUMNS
                   if shapes[table] - cols(conn, table)}
        assert not missing, f'no guarded ALTER for: {missing}'

    def test_a_table_this_build_has_gained_is_named_here(self, tmp_path):
        """A table missing from ORIGINAL_COLUMNS is a table the check above skips, so
        adding one is a decision rather than an omission."""
        conn = store.connect(tmp_path / 'app.db')

        fresh_tables = {row[0] for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")}
        # A virtual table is whatever its CREATE says, and its shadow tables are SQLite's
        # own: neither gains a column by ALTER, so the check above has nothing to do there.
        virtual = {row[0] for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")}
        fresh_tables = {t for t in fresh_tables if not any(t == v or t.startswith(f'{v}_') for v in virtual)}

        unnamed = fresh_tables - set(self.ORIGINAL_COLUMNS)
        assert not unnamed, (
            f'{sorted(unnamed)} is not in ORIGINAL_COLUMNS, so nothing checks that a column '
            'added to it later can reach an existing database. Add it with the columns it '
            'is created with.')
        assert not set(self.ORIGINAL_COLUMNS) - fresh_tables, 'a named table is gone from the schema'

    def test_a_database_with_rights_but_no_transcription_licence_gains_the_column(self, tmp_path):
        """An interrupted migration can have brought the rights column without the licence
        one that shared its guard, so the licence needs a guard of its own."""
        fresh = store.connect(tmp_path / 'fresh.db')
        fresh_columns = cols(fresh, 'jobs')
        fresh.close()

        db = tmp_path / 'app.db'
        store.connect(db).close()
        strip_column(db, 'jobs', sorted(fresh_columns - {'transcription_licence'}))

        conn = store.connect(db)
        assert {'rights', 'transcription_licence'} <= cols(conn, 'jobs')
        conn.close()

    def test_reopening_is_idempotent(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        conn = store.connect(db)  # would raise "duplicate column" if not guarded
        assert 'kind' in cols(conn, 'regions')
        conn.close()

    def test_backfills_kind_onto_a_pre_migration_regions_table(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        strip_column(db, 'regions',
                     ['id', 'page_id', 'order_idx', 'class_id', 'points', 'holes', 'checked', 'deleted'])
        conn = store.connect(db)
        assert 'kind' in cols(conn, 'regions')
        conn.close()

    def test_existing_regions_default_to_polygon(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        strip_column(db, 'regions',
                     ['id', 'page_id', 'order_idx', 'class_id', 'points', 'holes', 'checked', 'deleted'])
        raw = sqlite3.connect(db)
        raw.execute('INSERT INTO regions (page_id, order_idx, class_id, points, holes, checked, deleted) '
                    "VALUES (1, 0, 1, '[[0,0],[1,0],[1,1]]', '[]', 1, 0)")
        raw.commit()
        raw.close()
        conn = store.connect(db)
        # Pre-existing rows predate line tracing, so they must read back as polygons.
        assert conn.execute('SELECT kind FROM regions').fetchone()['kind'] == 'polygon'
        conn.close()

    def test_job_line_width_defaults_to_three(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        job = store.get_job(conn, 'j1')
        assert job['line_width'] == 3
        conn.close()

    def test_gt_source_backfills_existing_transcriptions_as_sidecar(self, tmp_path):
        """Pages transcribed before provenance existed predate the PDF text layer as a
        source, so they must read back as sidecar rather than as an unknown origin the
        alignment phase would then refuse to auto-check."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.execute("INSERT INTO pages (job_id, idx, filename, source_file, gt_text) "
                     "VALUES ('j1', 0, 'p.png', '/p.png', 'Pfarre Wien')")
        conn.execute("INSERT INTO pages (job_id, idx, filename, source_file) "
                     "VALUES ('j1', 1, 'q.png', '/q.png')")
        conn.commit()
        conn.close()
        strip_column(db, 'pages', ['id', 'job_id', 'idx', 'filename', 'source_file', 'gt_text'])

        conn = store.connect(db)
        assert 'gt_source' in cols(conn, 'pages')
        sources = dict(conn.execute('SELECT filename, gt_source FROM pages'))
        assert sources == {'p.png': 'sidecar', 'q.png': None}
        conn.close()

    def test_the_ocr_vote_is_added_and_defaults_to_off(self, tmp_path):
        """A dataset that settled its lines before the choice existed did so with the
        local model excluded, and must keep counting agreement the same way."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.commit()
        conn.close()
        strip_column(db, 'jobs', ['id', 'name'])

        conn = store.connect(db)
        assert 'llm_consensus_with_ocr' in cols(conn, 'jobs')
        assert store.get_job(conn, 'j1')['llm_consensus_with_ocr'] is False
        conn.close()

    def test_gt_from_pdf_is_added_and_defaults_to_off(self, tmp_path):
        """Datasets created before PDF text layers were a ground-truth source must
        not start harvesting them on the next append."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.commit()
        conn.close()
        strip_column(db, 'jobs', ['id', 'name', 'gt_autocheck'])

        conn = store.connect(db)
        assert 'gt_from_pdf' in cols(conn, 'jobs')
        assert conn.execute("SELECT gt_from_pdf FROM jobs WHERE id = 'j1'").fetchone()[0] == 0
        conn.close()


    def test_the_diplomatic_pick_is_added_and_starts_empty(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.commit()
        conn.close()
        strip_column(db, 'jobs', ['id', 'name'])

        conn = store.connect(db)
        assert 'gt_model_ids' in cols(conn, 'jobs')
        assert store.get_job(conn, 'j1')['gt_model_ids'] == []
        conn.close()


class TestSnapshotProgress:
    def test_snapshot_progress_is_added_and_starts_empty(self, tmp_path):
        """An existing training predates the column and must open without one, rather
        than the schema refusing to migrate around a row that is already there."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, owner, dataset_job_ids) "
                     "VALUES (1, 'ocr', 'old run', 'root', '[]')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'dataset_job_ids'])

        conn = store.connect(db)
        assert 'snapshot_progress' in cols(conn, 'trainings')
        assert conn.execute('SELECT snapshot_progress FROM trainings WHERE id = 1').fetchone()[0] is None
        conn.close()


class TestTestJobIds:
    def test_test_job_ids_is_added_and_starts_empty(self, tmp_path):
        """A training from before test datasets existed must read back as having none."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, owner, dataset_job_ids) "
                     "VALUES (1, 'ocr', 'old run', 'root', '[]')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'dataset_job_ids'])

        conn = store.connect(db)
        assert 'test_job_ids' in cols(conn, 'trainings')
        assert conn.execute('SELECT test_job_ids FROM trainings WHERE id = 1').fetchone()[0] == '[]'
        conn.close()


class TestAttempt:
    def test_an_older_training_starts_at_its_first_attempt(self, tmp_path):
        """The column decides who may report on a run, so a row from before it must not
        read back as NULL - every write would then belong to nobody."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, owner, dataset_job_ids) "
                     "VALUES (1, 'ocr', 'old run', 'root', '[]')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'dataset_job_ids'])

        conn = store.connect(db)
        assert 'attempt' in cols(conn, 'trainings')
        assert conn.execute('SELECT attempt FROM trainings WHERE id = 1').fetchone()[0] == 1
        conn.close()


class TestLanguageModelOutcome:
    def test_an_older_training_gains_the_column_and_has_no_outcome_kept(self, tmp_path):
        """NULL, so the run page falls back to reading the outcome off the run's folder."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, owner, dataset_job_ids) "
                     "VALUES (1, 'ocr', 'old run', 'root', '[]')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'dataset_job_ids'])

        conn = store.connect(db)
        assert 'lm_build' in cols(conn, 'trainings')
        assert conn.execute('SELECT lm_build FROM trainings WHERE id = 1').fetchone()[0] is None
        conn.close()


class TestDefaultEpochs:
    def test_an_older_training_gains_the_column_and_records_no_count(self, tmp_path):
        """NULL, so a run started before it keeps saying "default" without a total."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, owner, dataset_job_ids) "
                     "VALUES (1, 'ocr', 'old run', 'root', '[]')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'dataset_job_ids'])

        conn = store.connect(db)
        assert conn.execute('SELECT default_epochs FROM trainings WHERE id = 1').fetchone()[0] is None
        conn.close()


class TestSnapshotRegion:
    def test_snapshot_carries_kind(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO jobs (id, name, task) VALUES ('j1', 'x', 'map_lines')")
        conn.execute("INSERT INTO pages (job_id, idx, filename, source_file) VALUES ('j1', 0, 't.png', '/t.png')")
        page_id = conn.execute('SELECT id FROM pages').fetchone()['id']
        conn.execute('INSERT INTO regions (page_id, order_idx, class_id, points, holes, kind, checked) '
                     "VALUES (?, 0, 1, '[[0,0],[1,1]]', '[]', 'polyline', 1)", (page_id,))
        rid = conn.execute('SELECT id FROM regions').fetchone()['id']
        store.log_region(conn, rid, 'someone', 'create')
        conn.commit()
        snapshot = json.loads(conn.execute(
            "SELECT snapshot FROM revisions WHERE target_type = 'region'").fetchone()['snapshot'])
        assert snapshot['kind'] == 'polyline'
        assert snapshot['points'] == [[0, 0], [1, 1]]
        conn.close()


class TestSnapshotLine:
    def test_snapshot_carries_who_corrected_it(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) VALUES (1, 'j1', 0, 'p.png', '/p.png')")
        conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
        conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, corrected_by) "
                     "VALUES (1, 1, 0, '[]', 'Frst line', 'First line', 'llm:consensus@2')")
        store.log_line(conn, 1, 'llm:consensus@2', 'update')
        conn.commit()
        snapshot = json.loads(conn.execute(
            "SELECT snapshot FROM revisions WHERE target_type = 'line'").fetchone()['snapshot'])
        assert (snapshot['corrected_text'], snapshot['corrected_by']) == ('First line', 'llm:consensus@2')
        conn.close()


class TestCorrectedByBackfill:
    """A correction from before corrected_by was kept names nobody, and nobody reads as a
    person's - so the eraser spared every consensus and alignment fill-in from back then.
    The revision log knows better: each writer logged the row right after writing it, so
    the newest revision carrying the row's text was logged by whoever wrote that text.
    """

    LEGACY_LINE_COLUMNS = ['id', 'element_id', 'order_idx', 'polygon', 'text', 'corrected_text']

    @staticmethod
    def open_with_a_page(db):
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) "
                     "VALUES (1, 'j1', 0, 'p.png', '/p.png')")
        conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) "
                     "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
        return conn

    @staticmethod
    def add_line(conn, line_id: int, corrected_text: str, corrected_by: str | None = None):
        conn.execute('INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, corrected_by) '
                     "VALUES (?, 1, ?, '[]', 'Frst line', ?, ?)",
                     (line_id, line_id, corrected_text, corrected_by))

    @staticmethod
    def log(conn, line_id: int, author: str, corrected_text: str):
        # Shaped like a line snapshot from before the author was kept: no corrected_by in it.
        store.log_revision(conn, 'line', line_id, 'j1', author, 'update',
                           {'id': line_id, 'text': 'Frst line', 'corrected_text': corrected_text})

    def reopen_from_before_the_backfill(self, conn, db, with_the_column: bool = False):
        """Prod has carried the column since it was added, with NULL on every older row; an
        instance that has not run since then is missing the column too."""
        conn.execute(f'PRAGMA user_version = {store.DECODE_RELABEL}')
        conn.commit()
        conn.close()
        if not with_the_column:
            strip_column(db, 'lines', self.LEGACY_LINE_COLUMNS)
        return store.connect(db)

    @staticmethod
    def author_of(conn, line_id: int):
        return conn.execute('SELECT corrected_by FROM lines WHERE id = ?', (line_id,)).fetchone()[0]

    def test_a_consensus_fill_in_is_signed_by_the_consensus_that_wrote_it(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'llm:consensus@2', 'First line')

        conn = self.reopen_from_before_the_backfill(conn, db)

        assert self.author_of(conn, 1) == 'llm:consensus@2'
        conn.close()

    def test_the_newest_revision_carrying_the_text_names_the_writer(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'llm:consensus@2', 'Fist line')
        self.log(conn, 1, 'alice', 'First line')

        conn = self.reopen_from_before_the_backfill(conn, db)

        assert self.author_of(conn, 1) == 'alice'
        conn.close()

    def test_a_later_revision_with_other_text_does_not_speak_for_the_row(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'llm:consensus@2', 'First line')
        self.log(conn, 1, 'alice', 'Fist line')

        conn = self.reopen_from_before_the_backfill(conn, db)

        assert self.author_of(conn, 1) == 'llm:consensus@2'
        conn.close()

    def test_a_correction_realign_carried_onto_a_redetected_line_stays_nobodys(self, tmp_path):
        """The carrier logged the row under its own name, not the writer's, so its
        revision cannot say whose text that is - and nobody's reads as a person's."""
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'realign:gt@0.95', 'First line')

        conn = self.reopen_from_before_the_backfill(conn, db)

        assert self.author_of(conn, 1) is None
        conn.close()

    def test_a_correction_no_revision_carries_stays_nobodys(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'llm:consensus@2', 'Fist line')
        self.add_line(conn, 2, 'Second line')

        conn = self.reopen_from_before_the_backfill(conn, db)

        assert self.author_of(conn, 1) is None
        assert self.author_of(conn, 2) is None
        conn.close()

    def test_an_author_the_writer_signed_is_kept_while_the_unsigned_row_beside_it_is_filled(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line', corrected_by='bob')
        self.log(conn, 1, 'llm:consensus@2', 'First line')
        self.add_line(conn, 2, 'Second line')
        self.log(conn, 2, 'llm:consensus@2', 'Second line')

        conn = self.reopen_from_before_the_backfill(conn, db, with_the_column=True)

        assert self.author_of(conn, 1) == 'bob'
        assert self.author_of(conn, 2) == 'llm:consensus@2'
        conn.close()

    def test_opening_again_changes_nothing(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'llm:consensus@2', 'First line')
        self.add_line(conn, 2, 'Second line')
        conn = self.reopen_from_before_the_backfill(conn, db)
        first = [self.author_of(conn, 1), self.author_of(conn, 2)]
        conn.close()

        conn = store.connect(db)

        assert [self.author_of(conn, 1), self.author_of(conn, 2)] == first == ['llm:consensus@2', None]
        conn.close()

    def test_it_runs_once_rather_than_scanning_the_lines_on_every_open(self, tmp_path):
        """connect() runs per request, so the backfill is a one-time step: a row left
        unsigned by a later writer names nobody, which reads as a person's."""
        db = tmp_path / 'app.db'
        conn = self.open_with_a_page(db)
        self.add_line(conn, 1, 'First line')
        self.log(conn, 1, 'llm:consensus@2', 'First line')
        conn.commit()
        conn.close()

        conn = store.connect(db)

        assert self.author_of(conn, 1) is None
        conn.close()


class TestEvaluationBreakdown:
    def test_breakdown_is_added_and_starts_empty(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO models (id, task, name, checkpoint) VALUES (1, 'ocr', 'M', '/c')")
        conn.execute("INSERT INTO evaluations (id, model_id, owner) VALUES (1, 1, 'root')")
        conn.commit()
        conn.close()
        strip_column(db, 'evaluations', ['id', 'model_id', 'owner'])

        conn = store.connect(db)
        assert 'breakdown' in cols(conn, 'evaluations')
        assert conn.execute('SELECT breakdown FROM evaluations WHERE id = 1').fetchone()[0] is None
        conn.close()


class TestEvaluationMetrics:
    def test_metrics_are_added_and_start_empty(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO models (id, task, name, checkpoint) VALUES (1, 'lines', 'M', '/c')")
        conn.execute("INSERT INTO evaluations (id, model_id, owner) VALUES (1, 1, 'root')")
        conn.commit()
        conn.close()
        strip_column(db, 'evaluations', ['id', 'model_id', 'owner'])

        conn = store.connect(db)
        assert 'metrics' in cols(conn, 'evaluations')
        assert conn.execute('SELECT metrics FROM evaluations WHERE id = 1').fetchone()[0] is None
        conn.close()
        # Connecting again finds the column there and leaves it.
        store.connect(db).close()


class TestDecodeRelabel:
    """'rescored' used to mean whatever the engine felt like: with an LM configured it
    ran beam search, and every job and evaluation recorded the wrong name for what it
    did. The rows are relabelled to what actually ran, once, so past scores stay
    comparable and a later deliberate 'rescored' is not flipped back on the next boot.
    """

    def test_existing_rows_are_relabelled_to_what_they_actually_ran(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner, status, ocr_decode) "
                     "VALUES ('j1', 'd', 'root', 'done', 'rescored')")
        conn.execute("INSERT INTO models (id, task, name, source, checkpoint) "
                     "VALUES (1, 'ocr', 'm', 'builtin', '/m.pt')")
        conn.execute("INSERT INTO evaluations (model_id, source, decode, status) "
                     "VALUES (1, '{}', 'rescored', 'done')")
        conn.execute('PRAGMA user_version = 0')
        conn.commit()
        conn.close()

        conn = store.connect(db)
        assert conn.execute("SELECT ocr_decode FROM jobs WHERE id = 'j1'").fetchone()[0] == 'beam'
        assert conn.execute('SELECT decode FROM evaluations').fetchone()[0] == 'beam'
        conn.close()

    def test_a_deliberate_rescored_choice_survives_a_restart(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner, status, ocr_decode) "
                     "VALUES ('j2', 'd', 'root', 'done', 'rescored')")
        conn.commit()
        conn.close()

        conn = store.connect(db)
        assert conn.execute("SELECT ocr_decode FROM jobs WHERE id = 'j2'").fetchone()[0] == 'rescored'
        conn.close()

    def test_a_fresh_database_defaults_to_beam(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO jobs (id, name, owner, status) VALUES ('j3', 'd', 'root', 'done')")
        conn.commit()
        assert conn.execute("SELECT ocr_decode FROM jobs WHERE id = 'j3'").fetchone()[0] == 'beam'
        conn.close()


class TestBuildLmColumn:
    def test_fresh_database_has_the_flag(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'build_lm' in cols(conn, 'trainings')
        conn.close()

    def test_an_older_database_gains_it_defaulting_off(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, target) VALUES (5, 'ocr', 't', 'slurm')")
        conn.commit()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'target'])
        conn.close()

        conn = store.connect(db)
        assert 'build_lm' in cols(conn, 'trainings')
        assert conn.execute('SELECT build_lm FROM trainings WHERE id = 5').fetchone()[0] == 0
        conn.close()


class TestSlurmAccountColumn:
    def test_fresh_database_has_the_column(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'slurm_account' in cols(conn, 'trainings')
        conn.close()

    def test_an_older_database_gains_it_empty(self, tmp_path):
        """Empty means the cluster-wide account, which is what those runs already used."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, target) VALUES (5, 'ocr', 't', 'slurm')")
        conn.commit()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'target'])
        conn.close()

        conn = store.connect(db)
        assert 'slurm_account' in cols(conn, 'trainings')
        assert conn.execute('SELECT slurm_account FROM trainings WHERE id = 5').fetchone()[0] == ''
        conn.close()


class TestStorageProjectColumn:
    def test_an_older_database_gains_it_empty(self, tmp_path):
        """Empty means the home folder, where those runs already are."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name, target) VALUES (5, 'ocr', 't', 'slurm')")
        conn.commit()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'target'])
        conn.close()

        conn = store.connect(db)
        assert conn.execute('SELECT storage_project FROM trainings WHERE id = 5').fetchone()[0] == ''
        conn.close()


class TestLlmTables:
    def test_fresh_database_has_the_connection_and_model_tables(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'llm_connections') == {'id', 'owner', 'name', 'base_url', 'api_key',
                                                 'api_key_hint', 'shared', 'created_at', 'self_hosted',
                                                 'monthly_page_limit'}
        assert cols(conn, 'llm_usage') == {'connection_id', 'username', 'month', 'pages'}
        assert cols(conn, 'llm_models') == {'id', 'connection_id', 'model', 'label', 'prompt',
                                            'temperature', 'max_image_edge', 'max_tokens',
                                            'extra_body', 'max_concurrency', 'enabled',
                                            'created_at'}
        conn.close()

    def test_a_connection_from_before_the_page_limit_has_none(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO llm_connections (id, owner, name, base_url, shared) "
                     "VALUES (1, 'alice', 'Local', 'http://vllm:8000/v1', 1)")
        conn.commit()
        conn.close()
        strip_column(db, 'llm_connections', ['id', 'owner', 'name', 'base_url', 'api_key', 'api_key_hint',
                                             'shared', 'created_at', 'self_hosted'])

        conn = store.connect(db)
        row = conn.execute('SELECT name, shared, monthly_page_limit FROM llm_connections').fetchone()
        assert tuple(row) == ('Local', 1, None)
        conn.close()

    def test_a_model_table_from_before_gains_its_own_concurrency(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        strip_column(db, 'llm_models',
                     ['id', 'connection_id', 'model', 'label', 'prompt', 'temperature'])

        conn = store.connect(db)
        assert 'max_concurrency' in cols(conn, 'llm_models')
        conn.execute("INSERT INTO llm_connections (id, owner, name, base_url) "
                     "VALUES (1, 'alice', 'Local', 'http://vllm:8000/v1')")
        conn.execute("INSERT INTO llm_models (connection_id, model, label) VALUES (1, 'q', 'Q')")
        conn.commit()
        # Unset, so a model nobody has limited still runs under the global ceiling alone.
        assert conn.execute('SELECT max_concurrency FROM llm_models').fetchone()[0] is None
        conn.close()

    def test_who_asked_for_a_reading_is_recorded_beside_it(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        assert cols(conn, 'llm_read_jobs') == {'read_id', 'job_id'}
        conn.close()

        # A database from before it gains the table rather than failing to open.
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE llm_read_jobs')
        raw.commit()
        raw.close()
        conn = store.connect(db)
        assert conn.execute('SELECT COUNT(*) FROM llm_read_jobs').fetchone()[0] == 0
        conn.close()

    def test_a_database_from_before_the_feature_gains_them(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE llm_models')
        raw.execute('DROP TABLE llm_connections')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        assert conn.execute('SELECT COUNT(*) FROM llm_connections').fetchone()[0] == 0
        conn.close()

    def test_deleting_a_connection_takes_its_models_with_it(self, tmp_path):
        """The models are meaningless without the endpoint that serves them, and a stale
        model id must never resolve to somebody else's connection."""
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO llm_connections (id, owner, name, base_url) "
                     "VALUES (1, 'alice', 'Local', 'http://vllm:8000/v1')")
        conn.execute("INSERT INTO llm_models (connection_id, model, label) VALUES (1, 'qwen-vl', 'Qwen')")
        conn.commit()

        conn.execute('DELETE FROM llm_connections WHERE id = 1')
        conn.commit()

        assert conn.execute('SELECT COUNT(*) FROM llm_models').fetchone()[0] == 0
        conn.close()

    def test_a_model_defaults_to_enabled_at_the_cached_rendition_size(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO llm_connections (id, owner, name, base_url) "
                     "VALUES (1, 'alice', 'Local', 'http://vllm:8000/v1')")
        conn.execute("INSERT INTO llm_models (connection_id, model, label) VALUES (1, 'qwen-vl', 'Qwen')")
        conn.commit()
        row = conn.execute('SELECT enabled, max_image_edge, temperature, prompt FROM llm_models').fetchone()
        assert (row['enabled'], row['max_image_edge'], row['temperature'], row['prompt']) == (1, 1600, 0.0, '')
        conn.close()


class TestCandidatePool:
    def test_fresh_database_has_the_pool_and_the_reads_behind_it(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'candidates') == {'id', 'page_id', 'line_id', 'source', 'author',
                                            'llm_model_id', 'text', 'order_idx', 'polygon',
                                            'similarity', 'checked', 'dismissed', 'set_aside_at',
                                            'created_at'}
        assert cols(conn, 'llm_reads') >= {'id', 'content_hash', 'llm_model_id', 'model', 'label',
                                           'status', 'raw_text', 'error', 'requested_by'}
        conn.close()

    def test_a_pool_from_before_language_models_gains_the_column(self, tmp_path):
        """The pool shipped a release before the readings did, so a database can hold
        candidates with no model column at all."""
        db = tmp_path / 'app.db'
        store.connect(db).close()
        strip_column(db, 'candidates',
                     ['id', 'page_id', 'line_id', 'source', 'author', 'text', 'order_idx',
                      'polygon', 'similarity', 'checked', 'dismissed', 'created_at'])
        raw = sqlite3.connect(db)
        raw.execute("INSERT INTO candidates (id, page_id, line_id, source, author, text, order_idx, "
                    "polygon, similarity, checked, dismissed, created_at) "
                    "VALUES (5, 1, NULL, 'human', 'alice', 'Kept text', 0, NULL, NULL, 1, 0, '')")
        raw.commit()
        raw.close()

        conn = store.connect(db)
        assert 'llm_model_id' in cols(conn, 'candidates')
        row = conn.execute('SELECT text, llm_model_id FROM candidates WHERE id = 5').fetchone()
        assert (row['text'], row['llm_model_id']) == ('Kept text', None)
        conn.close()

    def test_a_pool_from_before_merges_set_readings_aside_gains_the_revision_column(self, tmp_path):
        """Readings set aside before the column existed were set aside by a re-read, which
        no edit takes back - so NULL is exactly right for them."""
        db = tmp_path / 'app.db'
        store.connect(db).close()
        strip_column(db, 'candidates',
                     ['id', 'page_id', 'line_id', 'source', 'author', 'llm_model_id', 'text',
                      'order_idx', 'polygon', 'similarity', 'checked', 'dismissed', 'created_at'])
        raw = sqlite3.connect(db)
        raw.execute("INSERT INTO candidates (id, page_id, line_id, source, author, llm_model_id, text, "
                    "order_idx, polygon, similarity, checked, dismissed, created_at) "
                    "VALUES (5, 1, NULL, 'llm', 'llm:reader', 1, 'Old word', 0, NULL, NULL, 0, 1, '')")
        raw.commit()
        raw.close()

        conn = store.connect(db)
        row = conn.execute('SELECT dismissed, set_aside_at FROM candidates WHERE id = 5').fetchone()
        assert (row['dismissed'], row['set_aside_at']) == (1, None)
        conn.close()

    def test_a_dataset_from_before_the_feature_reads_with_nothing_and_checks_nothing(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner, status) VALUES ('j5', 'Old', 'alice', 'done')")
        conn.commit()
        strip_column(db, 'jobs', ['id', 'name', 'owner', 'status'])
        conn.close()

        conn = store.connect(db)
        job = conn.execute('SELECT * FROM jobs WHERE id = ?', ('j5',)).fetchone()
        assert (job['llm_model_ids'], job['llm_consensus_min'], job['llm_autocheck']) == ('[]', 2, 0)
        conn.close()


class TestPromptColumns:
    def test_fresh_database_carries_the_personal_and_dataset_prompts(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'llm_prompts') == {'owner', 'prompt', 'version', 'updated_at'}
        assert 'llm_prompt' in cols(conn, 'jobs')
        assert {'prompt_hash', 'job_id'} <= cols(conn, 'llm_reads')
        conn.close()

    def test_a_dataset_from_before_prompts_reads_with_the_models_wording(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner, status) VALUES ('j9', 'Old', 'alice', 'done')")
        conn.commit()
        strip_column(db, 'jobs', ['id', 'name', 'owner', 'status'])
        conn.close()

        conn = store.connect(db)
        assert conn.execute("SELECT llm_prompt FROM jobs WHERE id = 'j9'").fetchone()[0] == ''
        conn.close()

    def test_a_reading_from_before_prompts_reads_as_taken_under_unknown_wording(self, tmp_path):
        """NULL is what makes it show up as read under a different prompt, which is true:
        nobody recorded which one."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO llm_reads (id, content_hash, llm_model_id, status, raw_text) "
                     "VALUES (3, 'hash', 1, 'done', '[]')")
        conn.commit()
        strip_column(db, 'llm_reads',
                     ['id', 'content_hash', 'llm_model_id', 'model', 'label', 'status',
                      'raw_text', 'error', 'prompt_tokens', 'completion_tokens',
                      'requested_by', 'created_at', 'finished_at'])
        conn.close()

        conn = store.connect(db)
        row = conn.execute('SELECT prompt_hash, job_id FROM llm_reads WHERE id = 3').fetchone()
        assert (row['prompt_hash'], row['job_id']) == (None, None)
        conn.close()

    def test_a_reading_from_before_previous_text_gains_it_empty(self, tmp_path):
        """What a re-read replaces is kept aside while its call is out. A reading from
        before the column has never been sent since, so there is nothing to keep."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO llm_reads (id, content_hash, llm_model_id, status, raw_text) "
                     "VALUES (3, 'hash', 1, 'done', '[\"kept\"]')")
        conn.execute("INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'Old', 'alice', 'done')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file, status) "
                     "VALUES (1, 'j1', 0, 'p.png', '/p.png', 'done')")
        conn.execute("INSERT INTO gt_reads (id, page_id, job_id, llm_model_id, status, raw_text) "
                     "VALUES (4, 1, 'j1', 1, 'done', '[\"kept\"]')")
        conn.commit()
        conn.close()
        for table in ('llm_reads', 'gt_reads'):
            strip_column(db, table, TestMigrations.ORIGINAL_COLUMNS[table])

        conn = store.connect(db)
        assert tuple(conn.execute(
            'SELECT raw_text, previous_text FROM llm_reads WHERE id = 3').fetchone()) == ('["kept"]', None)
        assert tuple(conn.execute(
            'SELECT raw_text, previous_text FROM gt_reads WHERE id = 4').fetchone()) == ('["kept"]', None)
        conn.close()


class TestGtOrdered:
    def test_gt_ordered_is_added_and_defaults_to_off(self, tmp_path):
        """Datasets aligned before reading order counted as evidence keep the strict
        rule: nothing gets checked off on an order the transcription never promised."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.commit()
        conn.close()
        strip_column(db, 'jobs', ['id', 'name', 'gt_autocheck'])

        conn = store.connect(db)
        assert 'gt_ordered' in cols(conn, 'jobs')
        assert conn.execute("SELECT gt_ordered FROM jobs WHERE id = 'j1'").fetchone()[0] == 0
        conn.close()


class TestModelRequestOptions:
    def test_fresh_database_has_them(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert {'max_tokens', 'extra_body'} <= cols(conn, 'llm_models')
        conn.close()

    def test_a_model_from_before_them_sends_nothing_extra(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO llm_connections (id, owner, name, base_url) "
                     "VALUES (1, 'alice', 'Local', 'http://vllm:8000/v1')")
        conn.execute("INSERT INTO llm_models (id, connection_id, model, label) "
                     "VALUES (7, 1, 'qwen', 'Qwen')")
        conn.commit()
        strip_column(db, 'llm_models',
                     ['id', 'connection_id', 'model', 'label', 'prompt', 'temperature',
                      'max_image_edge', 'enabled', 'created_at'])
        conn.close()

        conn = store.connect(db)
        row = conn.execute('SELECT max_tokens, extra_body FROM llm_models WHERE id = 7').fetchone()
        assert (row['max_tokens'], row['extra_body']) == (None, '{}')
        conn.close()


class TestATurnedScan:
    def test_fresh_database_records_the_turn_and_where_the_original_is(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert {'rotation', 'origin_file'} <= cols(conn, 'pages')
        conn.close()

    def test_a_page_from_before_turning_reads_as_never_turned(self, tmp_path):
        """Its scan is the one that arrived, which is exactly what rotation 0 means."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'x')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) "
                     "VALUES (1, 'j1', 0, 'p.png', '/data/p.png')")
        conn.commit()
        conn.close()
        strip_column(db, 'pages', ['id', 'job_id', 'idx', 'filename', 'source_file'])

        conn = store.connect(db)
        row = conn.execute('SELECT rotation, origin_file, source_file FROM pages WHERE id = 1').fetchone()
        assert (row['rotation'], row['origin_file'], row['source_file']) == (0, None, '/data/p.png')
        conn.close()


class TestModelInputSize:
    """What a model resizes a line to, so the viewer can say a line is being upscaled eight
    times before it is read. Null until something has loaded the checkpoint: the app venv is
    torch-free and cannot open one to ask."""

    def test_fresh_database_has_the_columns(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert {'target_height', 'max_width'} <= cols(conn, 'models')
        conn.close()

    def test_an_older_database_gains_them_empty(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO models (id, task, name, checkpoint) VALUES (9, 'ocr', 'm', '/c.pt')")
        conn.commit()
        strip_column(db, 'models', ['id', 'task', 'name', 'source', 'checkpoint'])
        conn.close()

        conn = store.connect(db)
        assert {'target_height', 'max_width'} <= cols(conn, 'models')
        assert tuple(conn.execute(
            'SELECT target_height, max_width FROM models WHERE id = 9').fetchone()) == (None, None)
        conn.close()

    def test_the_backend_fills_them_in_once_and_does_not_fight_a_later_edit(self, tmp_path):
        from app import registry
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO models (id, task, name, checkpoint) VALUES (9, 'ocr', 'm', '/c.pt')")
        conn.commit()

        registry.note_model_facts(conn, 9, {'target_height': 256, 'max_width': 6144}, [])
        assert tuple(conn.execute(
            'SELECT target_height, max_width FROM models WHERE id = 9').fetchone()) == (256, 6144)

        # A model already described is left alone, so a hand-set value survives every run.
        registry.note_model_facts(conn, 9, {'target_height': 128, 'max_width': 3072}, [])
        assert tuple(conn.execute(
            'SELECT target_height, max_width FROM models WHERE id = 9').fetchone()) == (256, 6144)
        conn.close()


class TestRetiredClassIdColumn:
    def test_fresh_database_has_the_column(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'max_retired_class_id' in cols(conn, 'jobs')
        conn.close()

    def test_an_older_database_gains_it_at_zero(self, tmp_path):
        """Zero retires nothing: ids that ever tagged a region are still found in the
        regions and their revisions, so only empty classes deleted before it are lost."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'm', 'root', 'done')")
        conn.commit()
        strip_column(db, 'jobs', TestMigrations.ORIGINAL_COLUMNS['jobs'])
        conn.close()

        conn = store.connect(db)
        assert conn.execute("SELECT max_retired_class_id FROM jobs WHERE id = 'j1'").fetchone()[0] == 0
        conn.close()


class TestTrainingPreflights:
    def test_fresh_database_has_the_table_and_the_link(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'training_preflights') >= {'id', 'owner', 'task', 'request', 'status',
                                                      'result', 'error', 'created_at'}
        assert 'preflight_id' in cols(conn, 'trainings')
        conn.close()

    def test_an_older_database_gains_the_link_unset(self, tmp_path):
        """Runs from before the pre-flight have none on record, and their pages say so."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name) VALUES (1, 'ocr', 'old run')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'status', 'dataset_job_ids',
                                       'created_at'])
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE training_preflights')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        assert conn.execute('SELECT preflight_id FROM trainings WHERE id = 1').fetchone()[0] is None
        assert 'request' in cols(conn, 'training_preflights')
        store.connect(db).close()
        conn.close()


class TestTrainingScaling:
    COLUMNS = {'grad_accum_steps', 'lr_scale', 'batch_fallback', 'resumes', 'metric_info'}

    def test_fresh_database_records_how_a_run_was_scaled(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert self.COLUMNS <= cols(conn, 'trainings')
        conn.close()

    def test_an_older_run_gains_them_as_trained_unscaled_and_never_resumed(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name) VALUES (1, 'ocr', 'old run')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'status', 'dataset_job_ids',
                                       'created_at'])

        conn = store.connect(db)
        assert tuple(conn.execute('SELECT grad_accum_steps, lr_scale, batch_fallback, resumes, metric_info '
                                  'FROM trainings WHERE id = 1').fetchone()) == (None, None, None, 0, None)
        store.connect(db).close()
        conn.close()


class TestTheLineShapeARunTrainedOn:
    def test_fresh_database_records_it(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'line_shape' in cols(conn, 'trainings')
        conn.close()

    def test_an_older_lines_run_trained_on_its_polygons_and_other_tasks_have_none(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO trainings (id, task, name) VALUES (1, 'lines', 'old lines'), (2, 'ocr', 'old ocr')")
        conn.commit()
        conn.close()
        strip_column(db, 'trainings', ['id', 'task', 'name', 'owner', 'status', 'dataset_job_ids',
                                       'created_at'])

        conn = store.connect(db)
        assert dict(conn.execute('SELECT id, line_shape FROM trainings').fetchall()) == {1: 'polygon', 2: None}
        conn.execute("UPDATE trainings SET line_shape = 'box' WHERE id = 1")
        conn.commit()
        conn.close()
        conn = store.connect(db)
        assert conn.execute('SELECT line_shape FROM trainings WHERE id = 1').fetchone()[0] == 'box'
        conn.close()


class TestEvaluationLines:
    def test_fresh_database_has_the_line_records_and_review_flags(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert cols(conn, 'eval_lines') >= {'evaluation_id', 'line_id', 'job_id', 'page_id',
                                            'decode', 'ground_truth', 'prediction', 'cer',
                                            'distance', 'length', 'confidence', 'ops'}
        assert cols(conn, 'review_flags') >= {'line_id', 'evaluation_id', 'flagged_by',
                                              'created_at'}
        indexes = {row[1] for row in conn.execute("PRAGMA index_list('eval_lines')")}
        assert {'eval_lines_by_cer', 'eval_lines_by_confidence', 'eval_lines_by_length'} <= indexes
        conn.close()

    def test_an_older_database_gains_them_and_keeps_its_evaluations(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO models (id, task, name, checkpoint) VALUES (1, 'ocr', 'm', '/c')")
        conn.execute("INSERT INTO evaluations (id, model_id, status, cer) VALUES (5, 1, 'done', 0.1)")
        conn.commit()
        conn.close()
        raw = sqlite3.connect(db)
        raw.execute('DROP TABLE eval_lines')
        raw.execute('DROP TABLE review_flags')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        assert 'ops' in cols(conn, 'eval_lines')
        assert 'line_id' in cols(conn, 'review_flags')
        assert conn.execute('SELECT cer FROM evaluations WHERE id = 5').fetchone()[0] == 0.1
        assert conn.execute('SELECT COUNT(*) FROM eval_lines').fetchone()[0] == 0
        store.connect(db).close()
        conn.close()

    def test_deleting_an_evaluation_takes_its_line_records(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO models (id, task, name, checkpoint) VALUES (1, 'ocr', 'm', '/c')")
        conn.execute("INSERT INTO evaluations (id, model_id) VALUES (5, 1)")
        conn.execute("INSERT INTO eval_lines (evaluation_id, line_id, ground_truth, prediction, "
                     "cer, distance, length, ops) VALUES (5, 1, 'a', 'a', 0, 0, 1, '[]')")
        conn.execute('DELETE FROM evaluations WHERE id = 5')
        assert conn.execute('SELECT COUNT(*) FROM eval_lines').fetchone()[0] == 0
        conn.close()


class TestEvaluationAndPreflightIndexes:
    LOOKUPS = {
        'review_flags_by_evaluation': 'SELECT line_id FROM review_flags WHERE evaluation_id = 1',
        'training_preflights_by_owner':
            "SELECT id FROM training_preflights WHERE owner = 'alice' AND id > 1",
    }

    def plan(self, conn, sql):
        return ' '.join(row[3] for row in conn.execute(f'EXPLAIN QUERY PLAN {sql}'))

    def test_each_lookup_uses_its_index(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        for index, sql in self.LOOKUPS.items():
            assert index in self.plan(conn, sql)
        assert 'USING' in self.plan(conn, 'SELECT line_id FROM eval_lines WHERE evaluation_id = 1')
        conn.close()

    def test_a_database_from_before_the_indexes_gains_them(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        for index in self.LOOKUPS:
            raw.execute(f'DROP INDEX IF EXISTS {index}')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
        assert set(self.LOOKUPS) <= indexes
        conn.close()


class TestQueueAndAccessIndexes:
    """The queue page asks for the lines waiting on a re-read every few seconds per open
    tab, and every non-admin list asks which datasets are shared with the caller. Both are
    a scan of the whole table without these."""
    LOOKUPS = {
        'idx_lines_needs_ocr':
            'SELECT j.id, COUNT(*) FROM lines l JOIN elements e ON l.element_id = e.id '
            'JOIN pages p ON e.page_id = p.id JOIN jobs j ON j.id = p.job_id '
            'WHERE l.needs_ocr = 1 AND l.deleted = 0 AND j.run_ocr = 1 GROUP BY j.id',
        'idx_job_assignees_user': "SELECT job_id FROM job_assignees WHERE username = 'alice'",
        'idx_group_assignees_user': "SELECT group_id FROM group_assignees WHERE username = 'alice'",
    }

    def plan(self, conn, sql):
        return ' '.join(row[3] for row in conn.execute(f'EXPLAIN QUERY PLAN {sql}'))

    def test_each_lookup_uses_its_index(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        for index, sql in self.LOOKUPS.items():
            assert index in self.plan(conn, sql), index
        conn.close()

    def test_a_database_from_before_the_indexes_gains_them(self, tmp_path):
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        for index in self.LOOKUPS:
            raw.execute(f'DROP INDEX IF EXISTS {index}')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
        assert set(self.LOOKUPS) <= indexes
        conn.close()
        store.connect(db).close()

    def test_a_database_from_before_the_re_read_flag_still_opens(self, tmp_path):
        """The re-read index names a column an old database gains on open, so it has to be
        built after that column is added rather than with the schema."""
        db = tmp_path / 'app.db'
        store.connect(db).close()
        raw = sqlite3.connect(db)
        raw.execute('DROP INDEX IF EXISTS idx_lines_needs_ocr')
        raw.commit()
        raw.close()
        # corrected_text came with the table, so no database ever lacked it.
        strip_column(db, 'lines', ['id', 'element_id', 'order_idx', 'polygon', 'text', 'corrected_text'])

        conn = store.connect(db)
        assert 'needs_ocr' in cols(conn, 'lines')
        assert 'idx_lines_needs_ocr' in self.plan(conn, self.LOOKUPS['idx_lines_needs_ocr'])
        conn.close()


class TestPageErrorColumn:
    def test_fresh_database_has_the_column(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'error' in cols(conn, 'pages')
        conn.close()

    def test_an_older_database_gains_it_empty(self, tmp_path):
        """No page ingested before it was recorded failed: a failure stopped the dataset."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'd')")
        conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file, status) "
                     "VALUES (7, 'j1', 0, 'a.png', '/a.png', 'done')")
        conn.commit()
        strip_column(db, 'pages', ['id', 'job_id', 'idx', 'filename', 'source_file', 'status'])
        conn.close()

        conn = store.connect(db)
        assert 'error' in cols(conn, 'pages')
        assert conn.execute('SELECT error FROM pages WHERE id = 7').fetchone()[0] is None
        conn.close()


def test_a_database_from_before_the_weight_store_gains_it(tmp_path):
    db = tmp_path / 'app.db'
    store.connect(db).close()
    strip_column(db, 'models', ['id', 'task', 'name', 'source', 'checkpoint', 'trained_from', 'metrics', 'notes',
                                'is_default', 'archived', 'lm_path', 'lm_dict_path', 'target_height',
                                'max_width', 'created_at'])
    raw = sqlite3.connect(db)
    raw.execute('DROP TABLE model_files')
    raw.commit()
    raw.close()

    conn = store.connect(db)
    store.connect(db).close()
    assert cols(conn, 'models') >= {'backend', 'model_type', 'classes', 'input_size', 'ref'}
    assert cols(conn, 'model_files') == {'model_id', 'role', 'filename', 'sha256', 'size'}
    conn.close()


def test_a_database_from_before_conventions_reads_normalized(tmp_path):
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
    conn.commit()
    strip_column(db, 'jobs', ['id', 'name', 'owner', 'status'])
    conn.close()

    conn = store.connect(db)
    store.connect(db).close()
    assert cols(conn, 'jobs') >= {'ocr_convention', 'ocr_convention_read'}
    assert {'conventions', 'family_name'} <= cols(conn, 'models')
    row = conn.execute("SELECT ocr_convention, ocr_convention_read FROM jobs WHERE id = 'j1'").fetchone()
    assert tuple(row) == ('{}', None)
    conn.close()


class TestProvenanceBackfill:
    """Pages read before provenance was kept are credited to their dataset's
    model as it stands - its own pick, else the task default - and a line a person
    created is known from its first revision."""

    def test_existing_pages_and_lines_are_credited_once(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.executescript("""
            INSERT INTO models (id, task, name, checkpoint, is_default) VALUES
                (1, 'layout', 'L', '/l', 1), (2, 'lines', 'D', '/d', 1),
                (3, 'ocr', 'O', '/o', 1), (4, 'ocr', 'Picked', '/p', 0);
            INSERT INTO jobs (id, name, task, model_ocr_id) VALUES ('j1', 'Volume', 'text', 4);
            INSERT INTO jobs (id, name, task) VALUES ('m1', 'Map', 'map_segmentation');
            INSERT INTO pages (id, job_id, idx, filename, source_file) VALUES
                (1, 'j1', 0, 'a.png', '/a'), (2, 'j1', 1, 'b.png', '/b'), (3, 'm1', 0, 't.png', '/t');
            INSERT INTO elements (id, page_id, order_idx, class_name, bbox) VALUES (1, 1, 0, 'P', '[0,0,1,1]');
            INSERT INTO lines (id, element_id, order_idx, polygon, text) VALUES
                (1, 1, 0, '[]', 'Anno'), (2, 1, 1, '[]', NULL);
        """)
        store.log_revision(conn, 'line', 2, 'j1', 'alice', 'create', {'id': 2})
        store.log_revision(conn, 'line', 1, 'j1', 'model:lines@db.pt', 'create', {'id': 1})
        conn.execute('PRAGMA user_version = 2')
        conn.commit()
        conn.close()

        conn = store.connect(db)
        pages = {r['id']: tuple(r) for r in conn.execute(
            'SELECT id, layout_model_id, lines_model_id FROM pages')}
        assert pages == {1: (1, 1, 2), 2: (2, None, None), 3: (3, None, None)}
        lines = {r['id']: tuple(r) for r in conn.execute('SELECT id, ocr_model_id, by_hand FROM lines')}
        assert lines == {1: (1, 4, 0), 2: (2, None, 1)}

        conn.execute('UPDATE pages SET layout_model_id = NULL WHERE id = 1')
        conn.commit()
        conn.close()
        conn = store.connect(db)
        assert conn.execute('SELECT layout_model_id FROM pages WHERE id = 1').fetchone()[0] is None
        conn.close()


def test_a_database_from_before_polygon_elements_keeps_its_boxes(tmp_path):
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) VALUES (1, 'j1', 0, 'p.png', '/p.png')")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
    conn.commit()
    conn.close()
    strip_column(db, 'elements', ['id', 'page_id', 'order_idx', 'class_name', 'bbox'])
    strip_column(db, 'jobs', ['id', 'name'])

    conn = store.connect(db)

    assert conn.execute("SELECT layout_shape FROM jobs WHERE id = 'j1'").fetchone()[0] == 'box'
    assert conn.execute('SELECT polygon FROM elements WHERE id = 1').fetchone()[0] is None


class TestStartedAt:
    """When work left the queue, so the queue can say how long it has been running."""

    @pytest.mark.parametrize('table', ['jobs', 'trainings', 'evaluations'])
    def test_an_older_database_gains_it_empty(self, tmp_path, table):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        keep = sorted(cols(conn, table) - {'started_at'})
        conn.close()
        strip_column(db, table, keep)

        conn = store.connect(db)
        assert 'started_at' in cols(conn, table)
        conn.close()

    def test_it_is_stamped_once_as_work_starts_and_again_after_a_requeue(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'd')")
        conn.commit()
        started = lambda: conn.execute("SELECT started_at FROM jobs WHERE id = 'j1'").fetchone()[0]

        assert started() is None
        store.set_job_state(conn, 'j1', status='running', phase='ingest')
        first = started()
        conn.execute("UPDATE jobs SET started_at = '2026-01-01 00:00:00' WHERE id = 'j1'")
        store.set_job_state(conn, 'j1', status='running', phase='ocr')
        assert first is not None and started() == '2026-01-01 00:00:00'
        store.set_job_state(conn, 'j1', status='queued')
        store.set_job_state(conn, 'j1', status='running')
        assert started() != '2026-01-01 00:00:00'
        conn.close()


def test_a_database_from_before_queued_at_stamps_work_queued_again(tmp_path):
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, status, created_at) VALUES ('j1', 'Volume', 'done', '2025-11-01')")
    conn.commit()
    conn.close()
    raw = sqlite3.connect(db)
    raw.execute('DROP TRIGGER jobs_queued_at')
    raw.execute('ALTER TABLE jobs DROP COLUMN queued_at')
    raw.commit()
    raw.close()

    conn = store.connect(db)
    store.connect(db).close()
    conn.execute("UPDATE jobs SET status = 'queued' WHERE id = 'j1'")
    queued_at, now = conn.execute("SELECT queued_at, datetime('now') FROM jobs WHERE id = 'j1'").fetchone()
    assert queued_at == now
    conn.close()


class TestTestPages:
    def test_a_fresh_database_has_the_flags_off(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.execute("INSERT INTO pages (job_id, idx, filename, source_file) VALUES ('j1', 0, 'a.png', '/a.png')")
        assert conn.execute('SELECT is_test FROM pages').fetchone()[0] == 0
        assert conn.execute('SELECT new_pages_test FROM jobs').fetchone()[0] == 0
        conn.close()

    def test_an_older_database_marks_the_datasets_runs_were_tested_on(self, tmp_path):
        """Before pages were marked, a run named whole datasets as its test set. Their pages
        become test pages, so no later run trains on what an earlier one was scored on."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.executescript("""
            INSERT INTO jobs (id, name) VALUES ('test', 'Held out'), ('train', 'Trained on');
            INSERT INTO pages (job_id, idx, filename, source_file) VALUES
                ('test', 0, 'a.png', '/a.png'), ('test', 1, 'b.png', '/b.png'),
                ('train', 0, 'c.png', '/c.png');
            INSERT INTO trainings (task, name, test_job_ids) VALUES ('ocr', 'run', '["test"]');
        """)
        conn.commit()
        conn.close()
        raw = sqlite3.connect(db)
        raw.execute('DROP INDEX IF EXISTS idx_pages_test_hash')
        raw.execute('ALTER TABLE pages DROP COLUMN is_test')
        raw.execute('ALTER TABLE jobs DROP COLUMN new_pages_test')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        store.connect(db).close()
        marked = conn.execute('SELECT job_id, SUM(is_test), COUNT(*) FROM pages GROUP BY job_id ORDER BY job_id').fetchall()
        assert [tuple(r) for r in marked] == [('test', 2, 2), ('train', 0, 1)]
        switches = conn.execute('SELECT id, new_pages_test FROM jobs ORDER BY id').fetchall()
        assert [tuple(r) for r in switches] == [('test', 1), ('train', 0)]
        conn.close()


class TestNotes:
    def test_an_older_database_gains_empty_notes(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
        conn.execute("INSERT INTO pages (job_id, idx, filename, source_file) VALUES ('j1', 0, 'a.png', '/a.png')")
        conn.commit()
        conn.close()
        raw = sqlite3.connect(db)
        for table in ('jobs', 'pages'):
            for column in ('note', 'note_by', 'note_at'):
                raw.execute(f'ALTER TABLE {table} DROP COLUMN {column}')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        store.connect(db).close()

        assert tuple(conn.execute('SELECT note, note_by, note_at FROM jobs').fetchone()) == (None, None, None)
        assert tuple(conn.execute('SELECT note, note_by, note_at FROM pages').fetchone()) == (None, None, None)
        conn.close()


class TestModelVersions:
    def test_an_older_database_gains_version_links_and_declined_offers(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO models (task, name, checkpoint) VALUES ('ocr', 'v1', 'v1')")
        conn.commit()
        conn.close()
        raw = sqlite3.connect(db)
        raw.execute('ALTER TABLE models DROP COLUMN supersedes')
        raw.execute('DROP TABLE declined_models')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        store.connect(db).close()

        assert conn.execute('SELECT supersedes FROM models').fetchone()[0] is None
        assert conn.execute('SELECT COUNT(*) FROM declined_models').fetchone()[0] == 0
        conn.close()


class TestChecksLine:
    """Whether a line revision checked the line, which a profile counts. The history is
    marked once by the migration and every later revision as it is written; both must
    say what reading each revision's predecessor says."""

    # (line, author, action, checked): a recheck, an uncheck and a check again, a line
    # whose first revision is a check, an origin that is checked, and a region.
    HISTORY = [
        ('line', 1, 'system', 'origin', False),
        ('line', 1, 'bob', 'update', True),
        ('line', 1, 'bob', 'update', True),
        ('line', 1, 'alice', 'update', False),
        ('line', 1, 'bob', 'update', True),
        ('line', 2, 'alice', 'update', True),
        ('line', 2, 'bob', 'update', True),
        ('line', 3, 'system', 'origin', True),
        ('line', 3, 'bob', 'update', True),
        ('region', 1, 'bob', 'update', True),
    ]
    EXPECTED = [0, 1, 0, 0, 1, 1, 0, 0, 0, 0]

    @staticmethod
    def by_predecessor(conn) -> list[int]:
        return [row[0] for row in conn.execute("""
            SELECT r.target_type = 'line' AND r.action != 'origin' AND json_extract(r.snapshot, '$.checked') = 1
                   AND COALESCE((SELECT json_extract(prior.snapshot, '$.checked') FROM revisions prior
                                 WHERE prior.target_type = 'line' AND prior.target_id = r.target_id
                                   AND prior.id < r.id ORDER BY prior.id DESC LIMIT 1), 0) = 0
            FROM revisions r ORDER BY r.id""")]

    def test_a_revision_is_marked_as_it_is_written(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        for target_type, target_id, author, action, checked in self.HISTORY:
            store.log_revision(conn, target_type, target_id, 'j1', author, action, {'checked': checked})

        marked = [row[0] for row in conn.execute('SELECT checks_line FROM revisions ORDER BY id')]
        assert marked == self.EXPECTED
        assert self.by_predecessor(conn) == self.EXPECTED
        conn.close()

    def test_an_older_database_has_its_history_marked(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.executemany(
            "INSERT INTO revisions (target_type, target_id, job_id, author, action, snapshot) VALUES (?, ?, 'j1', ?, ?, ?)",
            [(t, i, a, act, json.dumps({'checked': c})) for t, i, a, act, c in self.HISTORY])
        conn.commit()
        conn.close()
        raw = sqlite3.connect(db)
        raw.execute('DROP INDEX idx_revisions_person')
        raw.execute('ALTER TABLE revisions DROP COLUMN checks_line')
        raw.commit()
        raw.close()

        conn = store.connect(db)
        store.connect(db).close()

        assert [row[0] for row in conn.execute('SELECT checks_line FROM revisions ORDER BY id')] == self.EXPECTED
        assert self.by_predecessor(conn) == self.EXPECTED
        conn.close()


class TestWorkspaces:
    """Groups become workspaces (#131): their owner belongs to them, and every dataset in no
    group finds a home without anyone gaining or losing a dataset (decision 326)."""

    def test_a_fresh_database_has_the_columns(self, tmp_path):
        conn = store.connect(tmp_path / 'app.db')
        assert 'sandbox_of' in cols(conn, 'groups')
        assert cols(conn, 'job_roles') == {'job_id', 'username', 'role'}
        conn.close()

    def test_an_older_database_moves_into_workspaces(self, tmp_path):
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.executescript("""
            INSERT INTO groups (id, name, owner) VALUES (1, 'Schematismus', 'alice');
            INSERT INTO group_assignees (group_id, username) VALUES (1, 'bob');
            INSERT INTO jobs (id, name, owner, group_id) VALUES
                ('grouped', 'Band 1878', 'alice', 1),
                ('loose', 'Trying', 'carol', NULL),
                ('given-1', 'Letters I', 'dave', NULL),
                ('given-2', 'Letters II', 'dave', NULL);
            INSERT INTO job_assignees (job_id, username) VALUES ('given-1', 'erin'), ('given-2', 'erin');
            INSERT INTO job_log (job_id, username, action) VALUES ('grouped', 'root', 'admin_visit'),
                                                                  ('grouped', 'alice', 'data_use');
        """)
        conn.execute('PRAGMA user_version = 8')
        conn.commit()
        conn.close()

        conn = store.connect(db)
        members = lambda group_id: [r[0] for r in conn.execute(
            'SELECT username FROM group_assignees WHERE group_id = ? ORDER BY username', (group_id,))]
        home = lambda job_id: conn.execute(
            'SELECT g.name, g.sandbox_of FROM jobs j JOIN groups g ON g.id = j.group_id WHERE j.id = ?',
            (job_id,)).fetchone()
        assert members(1) == ['alice', 'bob']
        assert tuple(home('grouped')) == ('Schematismus', None)
        assert tuple(home('loose')) == ('', 'carol')
        assert tuple(home('given-1')) == tuple(home('given-2')) == ('dave', None)
        dave = conn.execute("SELECT group_id FROM jobs WHERE id = 'given-1'").fetchone()[0]
        assert members(dave) == ['dave']
        assert [tuple(r) for r in conn.execute('SELECT job_id, username FROM job_assignees ORDER BY job_id')] == [
            ('given-1', 'erin'), ('given-2', 'erin')]
        assert [r[0] for r in conn.execute('SELECT action FROM job_log')] == ['data_use']
        assert conn.execute('PRAGMA user_version').fetchone()[0] == store.RESOURCE_ROLES
        conn.close()

    def test_a_role_set_on_one_dataset_moves_to_a_table_of_its_own(self, tmp_path):
        """A role on one dataset was kept with the people given it alone; legacy annotator/reviewer
        values normalize to editor while direct roles stay on job_assignees."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.executescript("""
            INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Band 1878', 'alice');
            INSERT INTO job_assignees (job_id, username, role) VALUES ('j1', 'bob', 'reviewer'), ('j1', 'erin', 'editor');
        """)
        conn.execute('PRAGMA user_version = 9')
        conn.commit()
        conn.close()

        conn = store.connect(db)
        assert [tuple(r) for r in conn.execute('SELECT job_id, username, role FROM job_roles ORDER BY username')] == [
            ('j1', 'bob', 'editor'), ('j1', 'erin', 'editor')]
        assert [tuple(r) for r in conn.execute('SELECT job_id, username, role FROM job_assignees ORDER BY username')] == [
            ('j1', 'bob', 'editor'), ('j1', 'erin', 'editor')]
        assert conn.execute('PRAGMA user_version').fetchone()[0] == store.RESOURCE_ROLES
        conn.close()

    def test_it_runs_once(self, tmp_path):
        """A dataset an admin later takes out of every workspace by hand is not moved again."""
        db = tmp_path / 'app.db'
        conn = store.connect(db)
        conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('later', 'x', 'carol')")
        conn.commit()
        conn.close()

        conn = store.connect(db)
        assert conn.execute("SELECT group_id FROM jobs WHERE id = 'later'").fetchone()[0] is None
        conn.close()


def test_a_database_from_before_skipped_layout_marks_the_pages_layout_passed_by(tmp_path):
    """A text dataset with layout off moved its pages past layout untouched (#138); only those
    that got that far are marked, and nothing of a dataset that runs layout or of a map."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, task, run_layout) VALUES ('off', 'No layout', 'text', 0), "
                 "('on', 'Layout', 'text', 1), ('map', 'Map', 'map_segmentation', 0)")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file, status) VALUES "
                 "(1, 'off', 0, 'a.png', '/a.png', 'done'), (2, 'off', 1, 'b.png', '/b.png', 'pending'), "
                 "(3, 'on', 0, 'c.png', '/c.png', 'done'), (4, 'map', 0, 'd.png', '/d.png', 'done')")
    conn.commit()
    keep = sorted(cols(conn, 'pages') - {'layout_skipped'})
    conn.close()
    strip_column(db, 'pages', keep)

    conn = store.connect(db)
    assert dict(conn.execute('SELECT id, layout_skipped FROM pages ORDER BY id').fetchall()) == {1: 1, 2: 0, 3: 0, 4: 0}
    store.connect(db).close()
    assert dict(conn.execute('SELECT id, layout_skipped FROM pages ORDER BY id').fetchall()) == {1: 1, 2: 0, 3: 0, 4: 0}
    conn.close()


def test_a_page_layout_ran_on_before_it_was_switched_off_is_not_marked(tmp_path):
    """Switched off later, layout still left its boxes (#163): only a page holding nothing but the
    lines it was given without boxes counts as passed by, or running layout on it would take
    those boxes."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, task, run_layout) VALUES ('off', 'Layout off later', 'text', 0)")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file, status, layout_run_at) VALUES "
                 "(1, 'off', 0, 'a.png', '/a.png', 'done', '2026-11-01 10:00:00'), "
                 "(2, 'off', 1, 'b.png', '/b.png', 'done', NULL), (3, 'off', 2, 'c.png', '/c.png', 'done', NULL)")
    conn.execute("INSERT INTO elements (page_id, order_idx, class_name, bbox, kind) VALUES "
                 "(1, 0, 'Paragraph', '[0, 0, 1, 1]', 'content'), (2, 0, 'Paragraph', '[0, 0, 1, 1]', 'content'), "
                 "(3, 0, 'Unassigned', '[0, 0, 1, 1]', 'orphan')")
    conn.commit()
    keep = sorted(cols(conn, 'pages') - {'layout_skipped'})
    conn.close()
    strip_column(db, 'pages', keep)

    conn = store.connect(db)
    assert dict(conn.execute('SELECT id, layout_skipped FROM pages ORDER BY id').fetchall()) == {1: 0, 2: 0, 3: 1}
    conn.close()


def test_a_database_from_before_the_search_index_indexes_its_lines(tmp_path):
    """The lines a database already holds are indexed once, on the first open that has the
    index (#41), under their corrected text where there is one."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) VALUES (1, 'j1', 0, 'p.png', '/p.png')")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text) VALUES "
                 "(1, 1, 0, '[]', 'Müller', NULL), (2, 1, 1, '[]', 'Huber', 'Hueber')")
    conn.commit()
    conn.close()
    raw = sqlite3.connect(db)
    for name in ('line_search_added', 'line_search_changed', 'line_search_removed'):
        raw.execute(f'DROP TRIGGER {name}')
    raw.execute('DROP TABLE line_search')
    raw.commit()
    raw.close()

    conn = store.connect(db)
    assert [tuple(r) for r in conn.execute('SELECT rowid, folded FROM line_search ORDER BY rowid')] == [
        (1, 'mueller'), (2, 'hueber')]
    store.connect(db).close()
    assert conn.execute('SELECT COUNT(*) FROM line_search').fetchone()[0] == 2
    conn.close()


def test_an_index_that_kept_space_runs_is_folded_again(tmp_path):
    """#169: the index once kept a carriage return and a long run of spaces in what it folded.
    The first open past that version refolds every line in one pass, and the next open leaves
    the index standing."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) VALUES (1, 'j1', 0, 'p.png', '/p.png')")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox) VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) VALUES "
                 "(1, 1, 0, '[]', 'Johann     Müller'), (2, 1, 1, '[]', 'Johann\r\nMüller'), "
                 "(3, 1, 2, '[]', 'Johann Müller')")
    folded = "SELECT rowid, folded FROM line_search ORDER BY rowid"
    mueller = 'johann mueller'
    # What the old fold left in the index is put back, to be refolded.
    assert [tuple(r) for r in conn.execute(folded)] == [(1, mueller), (2, mueller), (3, mueller)]
    conn.execute('UPDATE line_search SET folded = ? WHERE rowid = ?', ('johann  müller', 1))
    conn.execute('UPDATE line_search SET folded = ? WHERE rowid = ?', ('johann \r müller', 2))
    conn.execute('UPDATE line_search SET folded = ? WHERE rowid = ?', ('johann müller', 3))
    conn.execute(f'PRAGMA user_version = {store.SEARCH_INDEX_REFOLDED - 1}')
    conn.commit()
    conn.close()

    conn = store.connect(db)
    assert [tuple(r) for r in conn.execute(folded)] == [(1, mueller), (2, mueller), (3, mueller)]
    conn.close()
    conn = store.connect(db)
    assert [tuple(r) for r in conn.execute(folded)] == [(1, mueller), (2, mueller), (3, mueller)]
    conn.close()


def as_old_sqlite(monkeypatch):
    """SQLite before 3.46 parses about 30 nested calls. Every SQLite refuses an expression nested
    deeper than its depth limit, so with that set to 30 any SQLite stands in for an old one."""
    connect = sqlite3.connect

    def shallow(*args, **kwargs):
        conn = connect(*args, **kwargs)
        conn.setlimit(sqlite3.SQLITE_LIMIT_EXPR_DEPTH, 30)
        return conn
    monkeypatch.setattr(sqlite3, 'connect', shallow)


def add_lines(conn, lines):
    conn.execute("INSERT OR IGNORE INTO jobs (id, name) VALUES ('j1', 'Volume')")
    conn.execute("INSERT OR IGNORE INTO pages (id, job_id, idx, filename, source_file) VALUES (1, 'j1', 0, 'p.png', '/p.png')")
    conn.execute("INSERT OR IGNORE INTO elements (id, page_id, order_idx, class_name, bbox) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]')")
    conn.executemany("INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text) "
                     "VALUES (?, 1, ?, '[]', ?, ?)", [(i, i, text, corrected) for i, text, corrected in lines])
    conn.commit()


def test_the_search_index_is_built_and_kept_on_sqlite_older_than_3_46(tmp_path, monkeypatch):
    """The search fold once nested 177 calls, so on an SQLite before 3.46 the backend did not
    start (#173). The triggers and the fill fold every step of it there: spaces, an accent
    stored apart from its letter, and the quotes, dashes and capital umlauts done last."""
    as_old_sqlite(monkeypatch)
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    add_lines(conn, [(1, 'Johann     Müller', None), (2, 'Grunwald', 'Josef Grünwald'),
                     (3, 'Ärzte „Huber“ – Wirt', None)])
    folded = 'SELECT rowid, folded FROM line_search ORDER BY rowid'
    expected = [(1, 'johann mueller'), (2, 'josef gruenwald'), (3, 'aerzte "huber" - wirt')]
    assert [tuple(r) for r in conn.execute(folded)] == expected
    for name in ('line_search_added', 'line_search_changed', 'line_search_removed'):
        conn.execute(f'DROP TRIGGER {name}')
    conn.execute('DROP TABLE line_search')
    conn.commit()
    conn.close()

    conn = store.connect(db)
    assert [tuple(r) for r in conn.execute(folded)] == expected
    conn.close()


@pytest.mark.skipif(sqlite3.sqlite_version_info < (3, 46), reason='only a newer SQLite makes or opens such a database')
def test_search_triggers_too_deep_for_sqlite_older_than_3_46_are_made_again(tmp_path, monkeypatch):
    """SQLite before 3.46 could not even open a database whose search triggers held the 177-deep
    fold (#173). The next open makes them again, and the database then opens there."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    add_lines(conn, [(1, 'Johann Müller', None)])
    deep = "lower(new.text)"
    for _ in range(40):
        deep = f"replace({deep}, 'x', 'x')"
    conn.execute('DROP TRIGGER line_search_added')
    conn.execute('CREATE TRIGGER line_search_added AFTER INSERT ON lines BEGIN '
                 f'INSERT INTO line_search (rowid, folded) VALUES (new.id, {deep}); END')
    conn.execute(f'PRAGMA user_version = {store.SEARCH_INDEX_REFOLDED}')
    conn.commit()
    conn.close()
    store.connect(db).close()

    as_old_sqlite(monkeypatch)
    conn = store.connect(db)
    add_lines(conn, [(2, 'Ärzte Huber', None)])
    assert [tuple(r) for r in conn.execute('SELECT rowid, folded FROM line_search ORDER BY rowid')] == [
        (1, 'johann mueller'), (2, 'aerzte huber')]
    conn.close()


def test_a_database_from_before_runs_records_them_from_the_next_queue(tmp_path):
    """Runs start with the build that has them (#39): an older dataset has none to list, and
    its next queued start opens its first."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, status) VALUES ('j1', 'Volume', 'done')")
    conn.commit()
    keep_jobs = sorted(cols(conn, 'jobs') - {'run_id'})
    keep_revisions = sorted(cols(conn, 'revisions') - {'run_id'})
    conn.close()
    strip_column(db, 'jobs', keep_jobs)
    strip_column(db, 'revisions', keep_revisions)

    conn = store.connect(db)
    assert conn.execute('SELECT COUNT(*) FROM runs').fetchone()[0] == 0
    conn.execute("UPDATE jobs SET status = 'queued' WHERE id = 'j1'")
    assert [tuple(r) for r in conn.execute("SELECT j.run_id, r.job_id FROM jobs j JOIN runs r ON r.id = j.run_id")] == [
        (1, 'j1')]
    conn.close()


def test_a_database_from_before_page_types_gives_each_text_dataset_its_copy(tmp_path):
    """Every text dataset gets the five defaults once (#40); a map gets none, and a type a
    dataset renamed since is kept when the database is opened again."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, task) VALUES ('t', 'Text', 'text'), ('map', 'Map', 'map_segmentation')")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file) VALUES (1, 't', 0, 'a.png', '/a.png')")
    conn.execute('DELETE FROM job_page_types')
    conn.commit()
    keep = sorted(cols(conn, 'pages') - {'page_type'})
    conn.close()
    strip_column(db, 'pages', keep)

    conn = store.connect(db)
    assert [tuple(r) for r in conn.execute("SELECT job_id, COUNT(*), SUM(run_ocr) FROM job_page_types GROUP BY job_id")] == \
        [('t', 5, 3)]
    assert conn.execute('SELECT page_type FROM pages WHERE id = 1').fetchone()[0] is None
    conn.execute("UPDATE job_page_types SET name = 'Einband' WHERE job_id = 't' AND type_id = 2")
    conn.commit()
    store.connect(db).close()
    assert conn.execute("SELECT name FROM job_page_types WHERE job_id = 't' AND type_id = 2").fetchone()[0] == 'Einband'
    conn.close()


def test_a_database_from_before_rights_moves_a_iiif_datasets_rights_into_the_fields(tmp_path):
    """What its manifest said becomes its rights, marked imported and logged (#42); a dataset
    from an upload starts with none."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    source = {'manifest': 'https://archive.example/m', 'label': 'Minutes', 'attribution': 'Town archive',
              'rights': 'https://creativecommons.org/licenses/by/4.0/'}
    conn.execute("INSERT INTO jobs (id, name, task, iiif_source) VALUES ('i', 'IIIF', 'text', ?), "
                 "('u', 'Upload', 'text', NULL)", (json.dumps(source),))
    conn.execute('DELETE FROM rights_log')
    conn.commit()
    keep = sorted(cols(conn, 'jobs') - {'rights', 'transcription_licence'})
    conn.close()
    strip_column(db, 'jobs', keep)

    conn = store.connect(db)
    held = {r['id']: json.loads(r['rights']) for r in conn.execute('SELECT id, rights FROM jobs')}
    assert held == {'i': {'status': 'http://creativecommons.org/licenses/by/4.0/', 'credit': 'Town archive',
                          'holder': '', 'source': 'Minutes - https://archive.example/m', 'note': '',
                          'imported': ['credit', 'source', 'status']}, 'u': {}}
    assert conn.execute("SELECT COUNT(*) FROM rights_log WHERE job_id = 'i' AND author = 'import'").fetchone()[0] == 3
    conn.close()


def test_a_iiif_source_that_is_not_json_does_not_stop_the_database_opening(tmp_path):
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, task, iiif_source) VALUES ('i', 'IIIF', 'text', 'not json')")
    conn.commit()
    keep = sorted(cols(conn, 'jobs') - {'rights', 'transcription_licence'})
    conn.close()
    strip_column(db, 'jobs', keep)

    conn = store.connect(db)
    assert conn.execute("SELECT rights FROM jobs WHERE id = 'i'").fetchone()[0] == '{}'
    conn.close()


def test_a_database_from_before_page_rights_gains_them(tmp_path):
    """A page's own rights, and the log of their changes beside the dataset's (#42)."""
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    keep_pages = sorted(cols(conn, 'pages') - {'rights'})
    keep_log = sorted(cols(conn, 'rights_log') - {'page_id'})
    conn.close()
    strip_column(db, 'pages', keep_pages)
    strip_column(db, 'rights_log', keep_log)

    conn = store.connect(db)
    assert ('rights' in cols(conn, 'pages'), 'page_id' in cols(conn, 'rights_log')) == (True, True)
    conn.close()


def test_reopening_an_unchanged_database_skips_schema_ddl(tmp_path, monkeypatch):
    db = tmp_path / 'app.db'
    store.connect(db).close()

    traced = []
    real_connect = sqlite3.connect

    def tracing_connect(*args, **kwargs):
        conn = real_connect(*args, **kwargs)
        conn.set_trace_callback(traced.append)
        return conn

    monkeypatch.setattr(store.sqlite3, 'connect', tracing_connect)
    conn = store.connect(db)
    conn.close()

    assert not any('CREATE TABLE' in sql.upper() for sql in traced), traced
    assert not any('PRAGMA TABLE_INFO' in sql.upper() for sql in traced), traced

    monkeypatch.undo()
    raw = sqlite3.connect(db)
    raw.execute('DROP TABLE page_assignees')
    raw.commit()
    raw.close()

    reopened = store.connect(db)
    assert 'page_assignees' in {r[0] for r in reopened.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    reopened.close()


def test_pages_content_hash_indexes_exist_and_page_filter_uses_them(tmp_path):
    """LLM reads and training previews must not full-scan pages by content_hash (#179)."""
    from app import train_snapshot

    conn = store.connect(tmp_path / 'app.db')
    indexes = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
    assert 'idx_pages_content_hash' in indexes
    assert 'idx_pages_test_hash' in indexes
    plan = ' '.join(
        str(r[3]) for r in conn.execute(
            f"EXPLAIN QUERY PLAN SELECT p.id FROM pages p WHERE p.job_id = 'j1' AND {train_snapshot.page_filter('p')}"))
    assert 'idx_pages_test_hash' in plan, plan
    assert 'NOT EXISTS' in train_snapshot.page_filter('p').upper()
    conn.close()


def test_a_database_from_before_page_errors_gains_the_table_and_its_triggers(tmp_path):
    db = tmp_path / 'app.db'
    store.connect(db).close()
    raw = sqlite3.connect(db)
    for (name,) in raw.execute("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'page_errors_%'").fetchall():
        raw.execute(f'DROP TRIGGER {name}')
    raw.execute('DROP TABLE IF EXISTS page_errors')
    raw.commit()
    raw.close()

    conn = store.connect(db)
    assert cols(conn, 'page_errors') == {'page_id', 'lines', 'char_errors', 'chars', 'word_errors', 'words'}
    assert {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger' "
                                           "AND name LIKE 'page_errors_%'")} == {
        'page_errors_new_line', 'page_errors_changed_line', 'page_errors_removed_line',
        'page_errors_changed_box', 'page_errors_removed_box'}
    conn.close()


def test_a_dataset_from_before_line_shapes_stays_on_boxes_and_a_chosen_shape_survives(tmp_path):
    db = tmp_path / 'app.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name) VALUES ('j1', 'Volume')")
    conn.commit()
    conn.close()
    strip_column(db, 'jobs', ['id', 'name'])

    conn = store.connect(db)
    assert conn.execute("SELECT line_shape FROM jobs WHERE id = 'j1'").fetchone()[0] == 'box'
    conn.execute("UPDATE jobs SET line_shape = 'noodle' WHERE id = 'j1'")
    conn.commit()
    conn.close()

    conn = store.connect(db)
    assert conn.execute("SELECT line_shape FROM jobs WHERE id = 'j1'").fetchone()[0] == 'noodle'
