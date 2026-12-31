"""Edits to lines the pipeline detected can be taken back, before any OCR has read them."""
import json

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import store, text_job
from app.main import app

SECRET = 'test-secret'
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}


def quad(y):
    return [[0.1, y], [0.9, y], [0.9, y + 0.05], [0.1, y + 0.05]]


class FakeLines:
    author = 'model:lines@fake'

    def detect(self, images, _mode, _shape):
        return [[quad(0.1), quad(0.3), quad(0.5)] for _ in images]


@pytest.fixture(params=['detected', 'redetected'])
def stack(request, tmp_path, monkeypatch):
    """One page whose lines came out of phase_lines, or out of phase_relines after it.
    Requests open their own connection, so a failed one rolls back as it does in production."""
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.DB_PATH', tmp_path / 'app.db')
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    monkeypatch.setattr('app.config.SAVE_OCR_DATA', False)
    scan = tmp_path / 'p.png'
    Image.new('RGB', (400, 400), 'white').save(scan)
    conn = store.connect(tmp_path / 'app.db')
    conn.execute("INSERT INTO jobs (id, name, owner, status, task) VALUES ('j', 'J', 'alice', 'done', 'text')")
    conn.execute("INSERT INTO pages (id, job_id, idx, filename, source_file, status) "
                 "VALUES (1, 'j', 0, 'p.png', ?, 'layout_done')", (str(scan),))
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.commit()
    text_job.phase_lines(conn, 'j', FakeLines(), 'per_page')
    if request.param == 'redetected':
        first = live_lines(conn)
        text_job.phase_relines(conn, 'j', FakeLines(), conn.execute('SELECT * FROM elements').fetchall())
        assert not set(first) & set(live_lines(conn))
    assert len(live_lines(conn)) == 3
    yield TestClient(app), conn
    conn.close()


def live_lines(conn):
    return [r['id'] for r in conn.execute('SELECT id FROM lines WHERE deleted = 0 ORDER BY id')]


def snapshot(conn, line_id):
    return store.snapshot_line(conn.execute('SELECT * FROM lines WHERE id = ?', (line_id,)).fetchone())


def revert(client, span, direction):
    return client.post('/api/pages/1/revert', headers=ALICE, json={
        'from_revision': span['from'], 'to_revision': span['to'], 'direction': direction})


def test_the_create_revision_holds_the_whole_row(stack):
    _, conn = stack
    for line_id in live_lines(conn):
        logged = conn.execute("SELECT author, action, job_id, snapshot FROM revisions "
                              "WHERE target_type = 'line' AND target_id = ?", (line_id,)).fetchall()
        assert [(r['author'], r['action'], r['job_id']) for r in logged] == [('model:lines@fake', 'create', 'j')]
        assert json.loads(logged[0]['snapshot']) == snapshot(conn, line_id)


def test_deleted_lines_come_back_and_go_again(stack):
    client, conn = stack
    before = live_lines(conn)
    gone = before[:2]
    answer = client.post('/api/pages/1/delete', headers=ALICE, json={'lines': [{'id': i} for i in gone]})
    assert answer.status_code == 200
    for direction, expected in (('undo', before), ('redo', before[2:]), ('undo', before)):
        assert revert(client, answer.json()['span'], direction).status_code == 200
        assert live_lines(conn) == expected


@pytest.mark.parametrize('body', [{'corrected_text': 'x'}, {'checked': True}, {'polygon': quad(0.12)}])
def test_the_first_edit_of_a_line_is_taken_back(stack, body):
    client, conn = stack
    line_id = live_lines(conn)[0]
    before = snapshot(conn, line_id)
    answer = client.patch(f'/api/lines/{line_id}', headers=ALICE, json=body)
    assert answer.status_code == 200
    edited = snapshot(conn, line_id)
    assert edited != before
    for direction, expected in (('undo', before), ('redo', edited), ('undo', before)):
        assert revert(client, answer.json()['span'], direction).status_code == 200
        assert snapshot(conn, line_id) == expected
