import socket

import pytest
from fastapi.testclient import TestClient

from app import config, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ADMIN = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'root', 'X-Auth-Role': 'admin'}
VERA = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'vera', 'X-Auth-Role': 'member', 'X-Auth-Caps': ''}
NOT_STOPPED = 'the dataset has neither failed nor been cancelled'


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    connection = store.connect(tmp_path / 'app.db')
    connection.executescript("""
        INSERT INTO jobs (id, name, owner, status, phase, error, run_layout, run_lines, run_ocr) VALUES
            ('j1', 'Letters',  'root', 'error',     'lines', 'ReadTimeout: the lines backend', 1, 1, 1),
            ('j2', 'Diaries',  'root', 'cancelled', 'ocr',   NULL, 1, 1, 1),
            ('j3', 'Ledgers',  'root', 'done',      NULL,    NULL, 1, 1, 1),
            ('j4', 'Accounts', 'root', 'running',   'ocr',   NULL, 1, 1, 1);
        INSERT INTO job_assignees (job_id, username, role) VALUES ('j1', 'vera', 'viewer');
        INSERT INTO pages (id, job_id, idx, filename, source_file, status) VALUES
            (1, 'j1', 0, 'a.png', 'a.png', 'done'),
            (2, 'j1', 1, 'b.png', 'b.png', 'layout_done'),
            (3, 'j2', 0, 'c.png', 'c.png', 'lines_done');
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, lines_bbox, kind) VALUES
            (1, 1, 0, 'Paragraph', '[0,0,1,1]', '[0,0,1,1]', 'content'),
            (2, 2, 0, 'Paragraph', '[0,0,1,1]', NULL, 'content'),
            (3, 3, 0, 'Paragraph', '[0,0,1,1]', '[0,0,1,1]', 'content');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, checked) VALUES
            (1, 1, 0, '[]', 'read', NULL, 0),
            (2, 1, 1, '[]', 'read', 'corrected', 1),
            (3, 3, 0, '[]', NULL, NULL, 0);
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


def work(conn) -> dict:
    """Everything a run could have discarded, so a requeue can be shown to have kept it."""
    return {
        'lines': [tuple(r) for r in conn.execute(
            'SELECT id, deleted, text, corrected_text, checked FROM lines ORDER BY id')],
        'elements': [tuple(r) for r in conn.execute('SELECT id, deleted FROM elements ORDER BY id')],
        'pages': [tuple(r) for r in conn.execute('SELECT id, status FROM pages ORDER BY id')],
        'revisions': conn.execute('SELECT COUNT(*) FROM revisions').fetchone()[0],
        'candidates': conn.execute('SELECT COUNT(*) FROM candidates').fetchone()[0],
    }


def job_state(conn, job_id: str) -> tuple:
    return tuple(conn.execute('SELECT status, phase, error FROM jobs WHERE id = ?', (job_id,)).fetchone())


def closed_backend(conn, monkeypatch, *tasks) -> str:
    """Point each task's default model at a backend nobody listens on."""
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        url = f'http://127.0.0.1:{probe.getsockname()[1]}'
    monkeypatch.setattr(config, 'MODEL_BACKENDS', {
        task: config.ModelBackend(task, url, 's', 'g') for task in tasks})
    for number, task in enumerate(tasks, start=10):
        conn.execute('INSERT INTO models (id, task, name, checkpoint, is_default, backend) '
                     'VALUES (?, ?, ?, ?, 1, ?)', (number, task, task, f'/{task}.ckpt', task))
    conn.commit()
    return url


class TestTryingAgain:
    """A dataset whose run failed or was cancelled is queued again as it stands, and the
    runner finishes what is still pending: nothing is discarded on the way (#188)."""

    def test_a_failed_dataset_is_queued_again_with_nothing_discarded(self, client, conn):
        before = work(conn)

        response = client.post('/api/jobs/j1/resume', headers=ADMIN)

        assert response.status_code == 200, response.text
        assert job_state(conn, 'j1') == ('queued', None, None)
        assert work(conn) == before

    def test_a_cancelled_dataset_continues(self, client, conn):
        response = client.post('/api/jobs/j2/resume', headers=ADMIN)

        assert response.status_code == 200, response.text
        assert job_state(conn, 'j2') == ('queued', None, None)

    @pytest.mark.parametrize('job_id', ['j3', 'j4'])
    def test_a_dataset_that_has_not_stopped_is_refused(self, client, conn, job_id):
        before = job_state(conn, job_id)

        response = client.post(f'/api/jobs/{job_id}/resume', headers=ADMIN)

        assert (response.status_code, response.json()['detail']) == (409, NOT_STOPPED)
        assert job_state(conn, job_id) == before

    def test_a_viewer_may_not_try_again(self, client, conn):
        response = client.post('/api/jobs/j1/resume', headers=VERA)

        assert (response.status_code, response.json()['detail']) == (
            403, 'only an Annotator or above may run models on Letters')
        assert job_state(conn, 'j1') == ('error', 'lines', 'ReadTimeout: the lines backend')


class TestTheBackendsOfTheWorkLeft:
    """Trying again asks the model backends of the steps that still have work whether they
    answer, as a re-run does (decision 395), and no others."""

    def test_a_step_with_pages_waiting_needs_its_backend(self, client, conn, monkeypatch):
        """Page 2 is still waiting for its lines, so the lines backend must answer."""
        down = closed_backend(conn, monkeypatch, 'lines')

        response = client.post('/api/jobs/j1/resume', headers=ADMIN)

        assert response.status_code == 503, response.text
        assert response.json()['detail'].startswith(
            f'the lines model is not answering: model backend "lines" at {down}')
        assert job_state(conn, 'j1') == ('error', 'lines', 'ReadTimeout: the lines backend')

    def test_a_step_with_nothing_left_is_not_asked(self, client, conn, monkeypatch):
        """Diaries only has a line left to read, so layout and line detection being down
        does not stand in its way."""
        closed_backend(conn, monkeypatch, 'layout', 'lines')

        response = client.post('/api/jobs/j2/resume', headers=ADMIN)

        assert response.status_code == 200, response.text
        assert job_state(conn, 'j2') == ('queued', None, None)


class TestTryingAGroupAgain:
    def test_the_preview_counts_the_stopped_datasets_and_names_the_rest(self, client):
        preview = client.post('/api/bulk/preview', json={
            'job_ids': ['j1', 'j2', 'j3', 'j4'], 'action': 'resume'}, headers=ADMIN)

        assert preview.status_code == 200, preview.text
        assert preview.json() == {
            'action': 'resume', 'datasets': 2, 'totals': {},
            'blocked': [{'id': 'j3', 'name': 'Ledgers', 'reason': NOT_STOPPED},
                        {'id': 'j4', 'name': 'Accounts', 'reason': NOT_STOPPED}]}

    def test_it_queues_the_stopped_datasets_and_leaves_the_rest(self, client, conn):
        before = work(conn)

        response = client.post('/api/bulk/resume', json={'job_ids': ['j1', 'j2', 'j3', 'j4']}, headers=ADMIN)

        assert response.status_code == 200, response.text
        assert response.json() == {
            'ok': True,
            'changed': [{'id': 'j1', 'name': 'Letters'}, {'id': 'j2', 'name': 'Diaries'}],
            'skipped': [{'id': 'j3', 'name': 'Ledgers', 'reason': NOT_STOPPED},
                        {'id': 'j4', 'name': 'Accounts', 'reason': NOT_STOPPED}]}
        assert [job_state(conn, job_id)[0] for job_id in ('j1', 'j2', 'j3', 'j4')] == \
            ['queued', 'queued', 'done', 'running']
        assert work(conn) == before
