import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import candidates, config, corpus_search, main, page_rows, queue_eta, store
from app.deps import get_db
from app.routes import people


@pytest.fixture
def conn(tmp_path):
    c = store.connect(tmp_path / 'test.db')
    yield c
    c.close()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'FRONTEND_SECRET', 'test-secret')
    db = tmp_path / 'test.db'
    c = store.connect(db)
    c.close()

    def override():
        connection = store.connect(db)
        try:
            yield connection
        finally:
            connection.close()

    main.app.dependency_overrides[get_db] = override
    try:
        yield TestClient(main.app, headers={
            'X-Frontend-Secret': 'test-secret', 'X-Auth-User': 'eva', 'X-Auth-Role': 'admin',
        }), db
    finally:
        main.app.dependency_overrides.clear()


def test_schema_creates_production_indexes_and_drops_redundant_revisions_author(conn):
    indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
    expected = {
        'idx_lines_corrected_by',
        'idx_pages_rights',
        'idx_rights_log_page',
        'idx_rights_log_job',
        'idx_llm_references_job',
        'idx_llm_read_jobs_job',
        'idx_page_assignees_user',
    }
    assert expected <= indexes
    assert 'idx_revisions_author' not in indexes


def test_index_line_text_does_not_rebuild_fts_when_only_trigger_missing(conn):
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute(
        "INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
        "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute(
        "INSERT INTO lines (id, element_id, order_idx, polygon, text) "
        "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'hello world')")
    conn.commit()
    conn.execute('DROP TRIGGER line_search_added')
    conn.commit()

    seen = []
    conn.set_trace_callback(seen.append)
    try:
        store._index_line_text(conn)
    finally:
        conn.set_trace_callback(None)

    assert not any(sql.lstrip().startswith('DELETE FROM line_search') for sql in seen)
    triggers = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger'")}
    assert 'line_search_added' in triggers


def test_connect_closes_connection_on_migration_error(tmp_path, monkeypatch):
    db = tmp_path / 'broken.db'
    closed = []
    real_connect = sqlite3.connect

    class TrackingConnection(sqlite3.Connection):
        def close(self):
            closed.append(True)
            return super().close()

    monkeypatch.setattr(store.sqlite3, 'connect', lambda *a, **kw: real_connect(*a, factory=TrackingConnection, **kw))
    monkeypatch.setattr(store, '_index_line_text', lambda conn: (_ for _ in ()).throw(RuntimeError('boom')))
    with pytest.raises(RuntimeError, match='boom'):
        store.connect(db)
    assert closed == [True]


def test_person_profile_does_not_hold_profiles_lock_during_db_count(conn, monkeypatch):
    saw_unlocked = []

    def fake_count(c, username):
        got = people._profiles_lock.acquire(blocking=False)
        if got:
            people._profiles_lock.release()
        saw_unlocked.append(got)
        return {'stats': {'groups': []}, 'recent_datasets': [], 'activity': []}

    people._profiles.clear()
    monkeypatch.setattr(people, '_count_profile', fake_count)
    people.person_profile(conn, 'eva')
    assert saw_unlocked == [True]


def test_queue_eta_caches_dataset_history_and_skips_read_by_for_map_jobs(conn):
    conn.execute(
        "INSERT INTO jobs (id, name, owner, task, status, counters, started_at, finished_at) "
        "VALUES ('m1', 'Map', 'eva', 'map_segmentation', 'done', '{\"pages_total\": 4}', "
        "'2026-01-01 00:00:00', '2026-01-01 00:04:00')")
    conn.commit()

    first_sql = []
    conn.set_trace_callback(first_sql.append)
    try:
        h1 = queue_eta.dataset_history(conn)
    finally:
        conn.set_trace_callback(None)
    assert h1 == [(('tiles', 'map_segmentation'), 60.0)]
    assert not any('FROM lines' in sql or 'FROM pages' in sql for sql in first_sql)

    second_sql = []
    conn.set_trace_callback(second_sql.append)
    try:
        h2 = queue_eta.dataset_history(conn)
    finally:
        conn.set_trace_callback(None)
    assert h2 == h1
    assert [s for s in second_sql if s.lstrip().upper().startswith('SELECT')] == []


def test_page_revisions_uses_union_all_and_target_index(conn):
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) "
                 "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'hi')")
    store.log_element(conn, 1, 'eva', 'update')
    store.log_line(conn, 1, 'eva', 'update')
    conn.commit()

    traced = []
    conn.set_trace_callback(traced.append)
    try:
        revs = store.page_revisions(conn, 1, 'j1', after=0)
    finally:
        conn.set_trace_callback(None)

    assert len(revs) == 2
    assert any('UNION ALL' in sql for sql in traced)
    plan = ' '.join(row[3] for row in conn.execute(f'EXPLAIN QUERY PLAN {traced[0]}'))
    assert 'idx_revisions_target' in plan


def test_page_rows_uses_grouped_ctes_and_lock(conn):
    assert hasattr(page_rows, '_counts_lock')
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind, checked) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content', 0)")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text, confidence, checked) "
                 "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'a', 0.8, 1)")
    conn.commit()

    assert 'LEFT JOIN' in page_rows._ROWS
    res = page_rows.fetch(conn, 'j1', task='text', me='eva')
    row = res['rows'][0]
    assert (row['elements_total'], row['elements_checked'], row['lines_total'], row['lines_reviewed']) == (1, 1, 1, 1)
    assert row['min_confidence'] == pytest.approx(0.8)


def test_corpus_search_batches_latest_revisions(conn, monkeypatch):
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    for i in range(1, 7):
        conn.execute(
            "INSERT INTO lines (id, element_id, order_idx, polygon, text) "
            "VALUES (?, 1, ?, '[[0,0],[1,0],[1,1],[0,1]]', ?)",
            (i, i, f'Wien line {i}'))
    conn.commit()

    single_calls = []
    real_single = store.latest_revision

    def spy_single(*a, **kw):
        single_calls.append(a)
        return real_single(*a, **kw)

    monkeypatch.setattr(store, 'latest_revision', spy_single)
    result = corpus_search.search(conn, {'username': 'eva', 'role': 'admin'}, "'j1'", 'Wien', 'exact',
                                  False, None, None, 0, 50)
    assert result['total'] == 6
    assert single_calls == []


def test_recount_pages_uses_single_pass_aggregates(conn):
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100), "
        "(2, 'j1', 1, 'p2.png', '/p2.png', 'pending', NULL, NULL)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) "
                 "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'hello'), "
                 "(2, 1, 1, '[[0,0],[1,0],[1,1],[0,1]]', NULL)")
    conn.commit()

    selects = []
    conn.set_trace_callback(lambda sql: selects.append(sql) if sql.lstrip().upper().startswith('SELECT') else None)
    try:
        total = store.recount_pages(conn, 'j1')
    finally:
        conn.set_trace_callback(None)

    assert total == 2
    # 1 pages + 1 elements + 1 lines + 1 job counters/task = at most 5 SELECTs (was 9).
    count_selects = [s for s in selects if 'COUNT(' in s.upper()]
    assert len(count_selects) <= 3
    counters = json.loads(conn.execute("SELECT counters FROM jobs WHERE id = 'j1'").fetchone()['counters'])
    assert counters['pages_total'] == 2
    assert counters['pages_ingested'] == 1
    assert counters['pages_layout_done'] == 1
    assert counters['elements_total'] == 1
    assert counters['elements_lines_done'] == 1
    assert counters['lines_total'] == 2
    assert counters['lines_ocr_done'] == 1


def test_forget_unreached_removes_orphaned_keyings(conn):
    conn.execute("INSERT INTO jobs (id, name, owner, double_keying) VALUES ('j1', 'Book', 'eva', 1)")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) "
                 "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'raw')")
    conn.execute("INSERT INTO page_assignees (page_id, username) VALUES (1, 'anna')")
    conn.execute("INSERT INTO keyings (line_id, username, text, at) VALUES (1, 'anna', 'typed', '2026-01-01 00:00:00')")
    conn.commit()

    # anna is not owner/job_assignee/group_assignee -> unreached
    store.forget_unreached(conn)
    conn.commit()
    assert conn.execute("SELECT COUNT(*) FROM keyings WHERE username = 'anna'").fetchone()[0] == 0


def test_page_results_batches_lines_and_provenance(client):
    api, db = client
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    for i in range(1, 7):
        conn.execute(
            "INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
            "VALUES (?, 1, ?, 'Paragraph', '[0,0,1,1]', 'content')", (i, i))
        conn.execute(
            "INSERT INTO lines (element_id, order_idx, polygon, text) "
            "VALUES (?, 0, '[[0,0],[1,0],[1,1],[0,1]]', ?)", (i, f'line {i}'))
    conn.commit()
    conn.close()

    line_queries = []

    def override_traced():
        c = store.connect(db)
        c.set_trace_callback(lambda sql: line_queries.append(sql) if 'FROM lines' in sql else None)
        try:
            yield c
        finally:
            c.set_trace_callback(None)
            c.close()

    main.app.dependency_overrides[get_db] = override_traced
    resp = api.get('/api/jobs/j1/pages/1')
    assert resp.status_code == 200
    assert len(resp.json()['elements']) == 6
    # 1 batched line fetch + at most 2 provenance queries (total <= 3, was 6 + 3 = 9).
    assert len(line_queries) <= 3


def test_capture_page_batches_revisions_and_candidates(conn):
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    for i in range(1, 16):
        conn.execute(
            "INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, checked) "
            "VALUES (?, 1, ?, ?, ?, ?, 1)",
            (i, i, '[[0,0],[1,0],[1,1],[0,1]]', f'ocr {i}', f'corr {i}'))
        store.log_line(conn, i, 'model:ocr@m', 'create')
        store.log_line(conn, i, 'eva', 'update')
    conn.commit()

    rev_queries = []
    cand_selects = []

    def trace(sql):
        if 'FROM revisions' in sql:
            rev_queries.append(sql)
        if 'SELECT' in sql.upper() and 'FROM candidates' in sql:
            cand_selects.append(sql)

    conn.set_trace_callback(trace)
    try:
        kept = candidates.capture_page(conn, 1)
    finally:
        conn.set_trace_callback(None)

    assert kept == 30
    assert len(rev_queries) <= 1
    assert len(cand_selects) <= 1


def test_list_evaluations_batches_job_and_training_lookups(client):
    api, db = client
    conn = store.connect(db)
    conn.execute("INSERT INTO models (id, task, name, checkpoint, is_default) VALUES (1, 'ocr', 'M', '/m', 1)")
    for i in range(1, 5):
        conn.execute("INSERT INTO jobs (id, name, owner) VALUES (?, ?, 'eva')", (f'j{i}', f'Job {i}'))
    for i in range(1, 6):
        src = json.dumps({'jobs': ['j1', 'j2', 'j3', 'j4']})
        bd = json.dumps({f'j{k}': {'cer': 0.1, 'wer': 0.2, 'lines': 5} for k in range(1, 5)})
        conn.execute(
            "INSERT INTO evaluations (model_id, source, breakdown, status, owner) VALUES (1, ?, ?, 'done', 'eva')",
            (src, bd))
    conn.commit()
    conn.close()

    job_queries = []

    def override_traced():
        c = store.connect(db)
        c.set_trace_callback(lambda sql: job_queries.append(sql) if 'FROM jobs' in sql else None)
        try:
            yield c
        finally:
            c.set_trace_callback(None)
            c.close()

    main.app.dependency_overrides[get_db] = override_traced
    resp = api.get('/api/evaluations')
    assert resp.status_code == 200
    assert len(resp.json()['evaluations']) == 5
    # Was 5 * (4 + 4) = 40 per-row SELECTs on jobs; batched should be <= 2.
    assert len(job_queries) <= 2
