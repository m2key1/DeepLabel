import json

import pytest
from fastapi.testclient import TestClient

from app import config, entities, keying, main, store
from app.deps import get_db


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'FRONTEND_SECRET', 'test-secret')
    monkeypatch.setattr(config, 'ENABLE_LLM_OCR', True)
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
        yield TestClient(main.app), db
    finally:
        main.app.dependency_overrides.clear()


def _hdr(user: str, role: str = 'annotator', **extra):
    return {'X-Frontend-Secret': 'test-secret', 'X-Auth-User': user, 'X-Auth-Role': role, **extra}


def _seed_double_keyed(db):
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, owner, status, double_keying) VALUES ('j1', 'Book', 'anna', 'done', 1)")
    conn.execute("INSERT INTO job_assignees (job_id, username) VALUES ('j1', 'lena'), ('j1', 'ben')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height, reference_text) "
        "VALUES (11, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100, 'secret reference text')")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (101, 11, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute(
        "INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, corrected_by, "
        "confidence, checked, check_source, needs_ocr) "
        "VALUES (1001, 101, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'ocr', 'other text', 'ben', 0.5, 1, 'keyed', 1)")
    conn.execute("INSERT INTO page_assignees (page_id, username) VALUES (11, 'lena'), (11, 'ben')")
    conn.commit()
    conn.close()


def test_keying_lens_masks_checked_source_author_and_needs_ocr(client):
    api, db = client
    _seed_double_keyed(db)

    resp = api.get('/api/jobs/j1/pages/11', headers=_hdr('lena'))
    assert resp.status_code == 200
    line = resp.json()['elements'][0]['lines'][0]
    assert line['checked'] is False
    assert line['check_source'] is None
    assert line['corrected_by'] is None
    assert line['needs_ocr'] is False


def test_blind_keyer_hidden_from_review_queue_and_reference(client):
    api, db = client
    _seed_double_keyed(db)

    rq = api.get('/api/jobs/j1/review?include_checked=true', headers=_hdr('lena'))
    assert rq.status_code == 200
    assert rq.json()['lines'] == []

    ref = api.get('/api/jobs/j1/reference', headers=_hdr('lena'))
    assert ref.status_code == 200
    assert ref.json()['pages'] == []


def _seed_entity(db) -> int:
    conn = store.connect(db)
    classes = {c['name']: c['id'] for c in entities.ensure_job_classes(conn, 'j1')}
    entity_id = conn.execute(
        'INSERT INTO entities (job_id, page_id, class_id, start_line_id, start_offset, end_line_id, end_offset, '
        "text_snapshot, source, author) VALUES ('j1', 11, ?, 1001, 0, 1001, 5, 'other', 'human', 'anna')",
        (classes['persName'],)).lastrowid
    conn.commit()
    conn.close()
    return entity_id


@pytest.mark.parametrize('query', ['', '?page_id=11'])
def test_blind_keyer_reads_no_text_through_the_entities(client, query):
    api, db = client
    _seed_double_keyed(db)
    _seed_entity(db)

    assert [e['text'] for e in api.get(f'/api/jobs/j1/entities{query}', headers=_hdr('anna')).json()['entities']] == [
        'other']
    assert api.get(f'/api/jobs/j1/entities{query}', headers=_hdr('lena')).json()['entities'] == []


def test_blind_keyer_tags_nothing_on_the_page(client):
    api, db = client
    _seed_double_keyed(db)
    entity_id = _seed_entity(db)
    class_id = api.get('/api/jobs/j1/entities/classes', headers=_hdr('anna')).json()['classes'][1]['id']
    span = {'class_id': class_id, 'start_line_id': 1001, 'start_offset': 0, 'end_line_id': 1001, 'end_offset': 5}

    assert api.post('/api/pages/11/entities', headers=_hdr('lena'), json=span).status_code == 403
    assert api.patch(f'/api/entities/{entity_id}', headers=_hdr('lena'), json={'checked': True}).status_code == 403
    assert api.delete(f'/api/entities/{entity_id}', headers=_hdr('lena')).status_code == 403
    assert api.post(f'/api/entities/{entity_id}/matches', headers=_hdr('lena')).status_code == 403
    assert api.post('/api/pages/11/entities', headers=_hdr('anna'), json=span).status_code == 201


def test_blind_keyer_cannot_trigger_pages_run(client):
    api, db = client
    _seed_double_keyed(db)

    resp = api.post('/api/jobs/j1/pages/run', headers=_hdr('lena', 'manager'),
                    json={'phase': 'ocr', 'page_ids': [11]})
    assert resp.status_code == 403


def test_disabling_double_keying_trims_second_assignee(client):
    api, db = client
    _seed_double_keyed(db)

    resp = api.put('/api/jobs/j1/keying', headers=_hdr('anna', 'manager'),
                   json={'double_keying': False, 'from_empty': False})
    assert resp.status_code == 200
    conn = store.connect(db)
    count = conn.execute('SELECT COUNT(*) FROM page_assignees WHERE page_id = 11').fetchone()[0]
    conn.close()
    assert count <= 1


def test_search_with_unreachable_group_id_does_not_leak_shared_dataset(client):
    api, db = client
    conn = store.connect(db)
    gid = conn.execute("INSERT INTO groups (name, owner) VALUES ('SecretWS', 'boss')").lastrowid
    conn.execute("INSERT INTO jobs (id, name, owner, group_id) VALUES ('j1', 'Shared', 'boss', ?)", (gid,))
    # Eva has direct dataset access to j1, but is NOT a member of SecretWS.
    conn.execute("INSERT INTO job_assignees (job_id, username) VALUES ('j1', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) "
                 "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'Salzburg 1880')")
    conn.commit()
    conn.close()

    resp = api.get(f'/api/search?q=Salzburg&mode=exact&group_id={gid}', headers=_hdr('eva'))
    assert resp.status_code == 403


def test_patch_connection_resets_self_hosted_when_non_admin_changes_base_url(client):
    api, db = client
    conn = store.connect(db)
    cid = conn.execute(
        "INSERT INTO llm_connections (owner, name, base_url, self_hosted, shared) "
        "VALUES ('eva', 'Local', 'https://internal.example.org/v1', 1, 0)").lastrowid
    conn.commit()
    conn.close()

    resp = api.patch(f'/api/llm/connections/{cid}', headers=_hdr('eva', 'manager'),
                     json={'base_url': 'https://external.example.com/v1'})
    assert resp.status_code == 200
    conn = store.connect(db)
    self_hosted = conn.execute('SELECT self_hosted FROM llm_connections WHERE id = ?', (cid,)).fetchone()[0]
    conn.close()
    assert self_hosted == 0


def test_retry_reads_enforces_data_use_external_llm(client):
    api, db = client
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, owner, use_external_llm) VALUES ('j1', 'Private', 'eva', 0)")
    cid = conn.execute(
        "INSERT INTO llm_connections (owner, name, base_url, self_hosted, shared) "
        "VALUES ('eva', 'Ext', 'https://api.example.com/v1', 0, 0)").lastrowid
    mid = conn.execute(
        "INSERT INTO llm_models (connection_id, model, label) VALUES (?, 'gpt', 'GPT')", (cid,)).lastrowid
    conn.execute('UPDATE jobs SET llm_model_ids = ? WHERE id = ?', (json.dumps([mid]), 'j1'))
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height, content_hash) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100, 'h1')")
    rid = conn.execute(
        "INSERT INTO llm_reads (content_hash, llm_model_id, status, error) VALUES ('h1', ?, 'error', 'boom')",
        (mid,)).lastrowid
    conn.execute("INSERT INTO llm_read_jobs (read_id, job_id) VALUES (?, 'j1')", (rid,))
    conn.commit()
    conn.close()

    resp = api.post('/api/jobs/j1/llm/retry', headers=_hdr('eva', 'manager'))
    assert resp.status_code == 403


def test_retry_training_enforces_test_data_use(client):
    api, db = client
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, owner, use_training, use_test) VALUES ('t1', 'Train', 'eva', 1, 1)")
    conn.execute("INSERT INTO jobs (id, name, owner, use_training, use_test) VALUES ('s1', 'NoTest', 'eva', 1, 0)")
    tid = conn.execute(
        "INSERT INTO trainings (task, name, dataset_job_ids, test_job_ids, status, owner, target) "
        "VALUES ('ocr', 'Run1', '[\"t1\"]', '[\"s1\"]', 'error', 'eva', 'local')").lastrowid
    conn.commit()
    conn.close()

    resp = api.post(f'/api/trainings/{tid}/retry', headers=_hdr('eva', 'admin'))
    assert resp.status_code == 403


def test_readonly_token_cannot_delete_async_recognition(client):
    api, db = client
    conn = store.connect(db)
    conn.execute(
        "INSERT INTO recognition_requests (id, account, route, fields, names, files, status) "
        "VALUES ('req123', 'eva', 'pages', '{}', '[]', 1, 'queued')")
    conn.commit()
    conn.close()

    resp = api.delete('/api/recognize/req123', headers=_hdr('eva', 'admin', **{'X-Auth-Readonly': '1'}))
    assert resp.status_code == 403


def test_bulk_preview_enforces_rerun_manager_for_reocr_and_redetect(client):
    api, db = client
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'anna')")
    conn.execute("INSERT INTO job_assignees (job_id, username) VALUES ('j1', 'eva')")
    conn.commit()
    conn.close()

    r1 = api.post('/api/bulk/preview', headers=_hdr('eva', 'annotator'),
                  json={'action': 'reocr', 'job_ids': ['j1']})
    assert r1.status_code == 200
    assert r1.json()['blocked'] and r1.json()['datasets'] == 0

    r2 = api.post('/api/bulk/preview', headers=_hdr('eva', 'annotator'),
                  json={'action': 'redetect', 'job_ids': ['j1']})
    assert r2.status_code == 200
    assert r2.json()['blocked'] and r2.json()['datasets'] == 0


def test_poll_page_changes_suppresses_line_events_for_blind_keyer(client, monkeypatch):
    _api, db = client
    from app.routes import pages as page_routes
    _seed_double_keyed(db)
    conn = store.connect(db)
    store.log_line(conn, 1001, 'ben', 'update')
    store.log_element(conn, 101, 'anna', 'update')
    conn.commit()
    conn.close()

    monkeypatch.setattr(config, 'DB_PATH', db)
    _newest, blind_changes, _review = page_routes._poll_page_changes(11, 'j1', 0, 'lena')
    _newest2, reviewer_changes, _review2 = page_routes._poll_page_changes(11, 'j1', 0, 'anna')
    assert [c['kind'] for c in blind_changes] == ['element']
    assert sorted(c['kind'] for c in reviewer_changes) == ['element', 'line']
