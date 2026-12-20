import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import config, store, text_job
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ADMIN = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'root', 'X-Auth-Role': 'admin'}
STAGE = SimpleNamespace(author='model:lines@stub')


def row(top: float) -> list:
    return [[0.05, top], [0.95, top], [0.95, top + 0.1], [0.05, top + 0.1]]


MODEL_ROW, DRAWN_ROW, CHECKED_ROW = row(0.05), row(0.25), row(0.45)
# What detection finds this time: the same three rows a little lower, and one more.
DETECTED = [row(0.06), row(0.26), row(0.46), row(0.65)]


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    scan = tmp_path / 'p1.png'
    scan.write_bytes(b'stands in for the scan')
    connection = store.connect(tmp_path / 'app.db')
    connection.executescript(f"""
        INSERT INTO jobs (id, name, owner, status, run_layout, run_lines, run_ocr, auto_redetect)
            VALUES ('j1', 'Letters', 'root', 'done', 1, 1, 1, 1);
        INSERT INTO pages (id, job_id, idx, filename, source_file, status)
            VALUES (1, 'j1', 0, 'p1.png', '{scan}', 'done');
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind, lines_bbox)
            VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content', '[0,0,1,1]');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, checked, by_hand) VALUES
            (1, 1, 0, '{json.dumps(MODEL_ROW)}', 'read by the model', 0, 0),
            (2, 1, 1, '{json.dumps(DRAWN_ROW)}', 'drawn by hand', 0, 1),
            (3, 1, 2, '{json.dumps(CHECKED_ROW)}', 'checked by a person', 1, 0);
        UPDATE lines SET corrected_text = 'corrected by a person' WHERE id IN (1, 3);
    """)
    connection.commit()
    yield connection
    connection.close()


@pytest.fixture
def client(conn, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app)
    app.dependency_overrides.clear()


def live_lines(conn) -> list:
    """Each live line in reading order, by id where it is one of the three seeded, else 'new'."""
    return [(r['id'] if r['id'] <= 3 else 'new', json.loads(r['polygon'])) for r in conn.execute(
        'SELECT id, polygon FROM lines WHERE deleted = 0 ORDER BY order_idx, id')]


def live_ids(conn) -> list[int]:
    return [r['id'] for r in conn.execute('SELECT id FROM lines WHERE deleted = 0 ORDER BY id')]


class TestDetectionKeepsSettledLines:
    """Line detection never replaces a line a person drew, reshaped or checked (#186):
    automatic re-detection after a box edit once replaced hand-drawn lines."""

    def test_re_detecting_a_box_keeps_its_drawn_and_checked_lines(self, conn, monkeypatch):
        """The box was edited, so its lines are detected again: the model's line is replaced,
        the drawn and the checked one stay, and the detections on top of them are dropped."""
        conn.execute('UPDATE elements SET lines_bbox = NULL')
        monkeypatch.setattr(text_job, 'open_rgb', lambda path: None)
        monkeypatch.setattr(text_job, 'lines_in_elements', lambda *a, **k: ([DETECTED], []))

        text_job.phase_relines(conn, 'j1', STAGE, text_job.stale_elements(conn, 'j1'))

        assert live_lines(conn) == [('new', DETECTED[0]), (2, DRAWN_ROW), (3, CHECKED_ROW), ('new', DETECTED[3])]
        assert conn.execute('SELECT deleted FROM lines WHERE id = 1').fetchone()[0] == 1

    def test_detecting_a_reset_page_adds_nothing_on_top_of_kept_lines(self, conn, monkeypatch):
        """What a line re-run leaves for the runner: the model's line gone, the settled two kept."""
        conn.execute('UPDATE lines SET deleted = 1 WHERE id = 1')
        conn.execute("UPDATE pages SET status = 'layout_done'")
        monkeypatch.setattr(text_job, 'open_rgb', lambda path: None)
        monkeypatch.setattr(text_job, 'detect_lines', lambda conn, job_id, stage, mode, img, elements: (
            [json.loads(e['bbox']) for e in elements], [DETECTED], []))

        text_job.phase_lines(conn, 'j1', STAGE, 'per_crop')

        assert live_lines(conn) == [('new', DETECTED[0]), (2, DRAWN_ROW), (3, CHECKED_ROW), ('new', DETECTED[3])]


class TestReRunFromLineDetection:
    def test_the_preview_counts_what_it_replaces_and_how_many_lines_it_keeps(self, client):
        assert client.get('/api/jobs/j1/rerun?from_phase=lines', headers=ADMIN).json() == {
            'lines': 1, 'corrected': 1, 'checked': 0, 'settled': 2, 'layout_checked': 0, 'elements_edited': 0}
        assert client.get('/api/jobs/j1/rerun?from_phase=lines&keep_checked=false', headers=ADMIN).json() == {
            'lines': 3, 'corrected': 2, 'checked': 1, 'settled': 2, 'layout_checked': 0, 'elements_edited': 0}

    def test_it_keeps_drawn_and_checked_lines(self, client, conn):
        preview = client.get('/api/jobs/j1/rerun?from_phase=lines', headers=ADMIN).json()

        response = client.post('/api/jobs/j1/rerun', json={'from_phase': 'lines'}, headers=ADMIN)

        assert response.status_code == 200, response.text
        assert response.json()['discarded'] == preview
        assert live_ids(conn) == [2, 3]
        assert conn.execute('SELECT status FROM pages WHERE id = 1').fetchone()[0] == 'layout_done'

    def test_told_to_replace_them_too_it_takes_every_line(self, client, conn):
        response = client.post('/api/jobs/j1/rerun', json={'from_phase': 'lines', 'keep_checked': False},
                               headers=ADMIN)

        assert response.status_code == 200, response.text
        assert live_ids(conn) == []


class TestRunningLinesOnOnePage:
    def test_the_cost_says_how_many_lines_are_kept(self, client):
        assert client.get('/api/pages/1/run', headers=ADMIN).json()['lines'] == {
            'lines': 3, 'corrections': 2, 'checked': 1, 'settled': 2}

    def test_it_leaves_drawn_and_checked_lines_for_detection_to_keep(self, client, conn):
        response = client.post('/api/pages/1/run', json={'phase': 'lines'}, headers=ADMIN)

        assert response.status_code == 200, response.text
        assert live_ids(conn) == [1, 2, 3]
        assert conn.execute('SELECT lines_bbox FROM elements WHERE id = 1').fetchone()[0] is None

    def test_told_to_replace_them_too_it_sets_them_aside_at_once(self, client, conn):
        response = client.post('/api/pages/1/run', json={'phase': 'lines', 'keep_checked': False}, headers=ADMIN)

        assert response.status_code == 200, response.text
        assert live_ids(conn) == [1]
        assert [r['author'] for r in conn.execute(
            "SELECT author FROM revisions WHERE target_type = 'line' AND action = 'delete' ORDER BY target_id")] == [
            'system:run@root', 'system:run@root']


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def use_lines_backend(conn, monkeypatch, url: str) -> None:
    monkeypatch.setattr(config, 'MODEL_BACKENDS', {'lines': config.ModelBackend('lines', url, 's', 'g')})
    conn.execute("INSERT INTO models (id, task, name, checkpoint, is_default, backend) "
                 "VALUES (10, 'lines', 'DeepSegment', '/lines.ckpt', 1, 'lines')")
    conn.commit()


def state(conn) -> dict:
    return {
        'lines': [tuple(r) for r in conn.execute('SELECT id, deleted, checked FROM lines ORDER BY id')],
        'elements': [tuple(r) for r in conn.execute('SELECT id, deleted, lines_bbox FROM elements ORDER BY id')],
        'pages': [tuple(r) for r in conn.execute('SELECT id, status FROM pages ORDER BY id')],
        'job': conn.execute("SELECT status FROM jobs WHERE id = 'j1'").fetchone()[0],
        'revisions': conn.execute('SELECT COUNT(*) FROM revisions').fetchone()[0],
        'candidates': conn.execute('SELECT COUNT(*) FROM candidates').fetchone()[0],
    }


RUNS = {
    'dataset re-run': ('/api/jobs/j1/rerun', {'from_phase': 'lines'}),
    'page run': ('/api/pages/1/run', {'phase': 'lines'}),
    'line re-detection': ('/api/jobs/j1/redetect', {}),
}


class TestAModelBackendThatDoesNotAnswer:
    """A line re-run asked for while the lines backend was down once emptied a dataset and
    then failed in the runner (#187)."""

    @pytest.mark.parametrize('run', RUNS)
    def test_the_run_is_refused_and_nothing_changes(self, client, conn, monkeypatch, run):
        conn.execute('UPDATE elements SET lines_bbox = NULL')
        conn.commit()
        down = f'http://127.0.0.1:{free_port()}'
        use_lines_backend(conn, monkeypatch, down)
        before = state(conn)
        path, body = RUNS[run]

        response = client.post(path, json=body, headers=ADMIN)

        assert response.status_code == 503, response.text
        assert response.json()['detail'].startswith(f'the lines model is not answering: model backend "lines" at {down}')
        assert state(conn) == before

    def test_a_backend_that_answers_lets_the_run_go_ahead(self, client, conn, monkeypatch):
        asked = []

        class Info(BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.path)
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(b'{"task": "lines"}')

            def log_message(self, *args):
                pass

        server = HTTPServer(('127.0.0.1', 0), Info)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            use_lines_backend(conn, monkeypatch, f'http://127.0.0.1:{server.server_port}')
            response = client.post('/api/jobs/j1/rerun', json={'from_phase': 'lines'}, headers=ADMIN)
        finally:
            server.shutdown()

        assert response.status_code == 200, response.text
        assert asked == ['/v1/info']
        assert conn.execute("SELECT status FROM jobs WHERE id = 'j1'").fetchone()[0] == 'queued'
