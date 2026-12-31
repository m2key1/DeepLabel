import io
import json
import math

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import eval_material, line_shapes, linecrop, noodles, ocr_phase, recognize, store, text_job, train_snapshot
from app.deps import get_db
from app.main import app
from app.remote_models import RemoteLines

SECRET = 'test-secret'
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}
WIDTH, HEIGHT = 1000, 400
BOX = [[0.1, 0.8], [0.9, 0.8], [0.9, 0.9], [0.1, 0.9]]


def bent(top: float = 0.3, start: int = 100, end: int = 900) -> list:
    """A 40 pixel high line that rises and falls by its own height."""
    def middle(x):
        return top * HEIGHT + 40 * math.sin(2 * math.pi * x / 800)
    xs = range(start, end + 1, 40)
    return ([[x / WIDTH, (middle(x) - 20) / HEIGHT] for x in xs]
            + [[x / WIDTH, (middle(x) + 20) / HEIGHT] for x in reversed(xs)])


def in_pixels(polygon: list) -> list:
    return [[x * WIDTH, y * HEIGHT] for x, y in polygon]


STRAIGHTENED = linecrop.crop_size(in_pixels(bent()), noodle=True)
FROM_THE_RECTANGLE = linecrop.crop_size(in_pixels(bent()))


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    scan = tmp_path / 'p.png'
    Image.new('RGB', (WIDTH, HEIGHT), 'white').save(scan)
    connection = store.connect(tmp_path / 'app.db')
    connection.executescript(f"""
        INSERT INTO jobs (id, name, owner, status) VALUES ('j', 'Volume', 'alice', 'done');
        INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height)
            VALUES (1, 'j', 0, 'p.png', '{scan}', 'done', {WIDTH}, {HEIGHT});
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind)
            VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, checked) VALUES
            (1, 1, 0, '{json.dumps(bent())}', 'bent', 1), (2, 1, 1, '{json.dumps(BOX)}', 'straight', 1);
    """)
    connection.commit()
    yield connection
    connection.close()


@pytest.fixture
def client(conn):
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app)
    app.dependency_overrides.clear()


def as_noodles(conn) -> None:
    conn.execute("UPDATE jobs SET line_shape = 'noodle' WHERE id = 'j'")
    conn.commit()


class TestTheSetting:
    def test_a_dataset_from_before_keeps_boxes_and_a_new_one_starts_on_noodles(self, conn, client, monkeypatch):
        monkeypatch.setattr('app.routes.jobs._queue_unless_held', lambda *_: None)
        page = io.BytesIO()
        Image.new('RGB', (40, 40), 'white').save(page, 'PNG')
        made = client.post('/api/jobs', data={'name': 'New'}, headers=ALICE,
                           files={'files': ('a.png', page.getvalue(), 'image/png')})

        assert made.status_code == 200, made.text
        assert client.get('/api/jobs/j', headers=ALICE).json()['line_shape'] == 'box'
        assert client.get(f"/api/jobs/{made.json()['job_id']}", headers=ALICE).json()['line_shape'] == 'noodle'

    def test_it_can_be_changed_but_not_while_the_dataset_runs(self, conn, client):
        assert client.patch('/api/jobs/j', json={'line_shape': 'noodle'}, headers=ALICE).json()['line_shape'] == 'noodle'
        assert client.patch('/api/jobs/j', json={'line_shape': 'wavy'}, headers=ALICE).status_code == 400
        conn.execute("UPDATE jobs SET status = 'running' WHERE id = 'j'")
        assert client.patch('/api/jobs/j', json={'line_shape': 'box'}, headers=ALICE).status_code == 409
        assert client.get('/api/jobs/j', headers=ALICE).json()['line_shape'] == 'noodle'


class TestEveryCutFollowsTheDataset:
    @pytest.mark.parametrize('noodle, size', [(False, FROM_THE_RECTANGLE), (True, STRAIGHTENED)])
    def test_reading_evaluation_training_and_the_loupe_cut_alike(self, conn, client, tmp_path, noodle, size):
        if noodle:
            as_noodles(conn)
        shown = client.get('/api/lines/1/crop', headers=ALICE)
        assert Image.open(io.BytesIO(shown.content)).size == size

        [batch] = eval_material.job_batches(conn, ['j'])
        assert {c.line_id: c.image.size for c in batch}[1] == size

        dirs = {'train': tmp_path / 'train'}
        dirs['train'].mkdir()
        work, _ = train_snapshot._ocr_work(conn, ['j'], dirs, lambda *_: 'train')
        train_snapshot._cut_page(work[0])
        assert Image.open(dirs['train'] / 'line_1.png').size == size

        conn.execute("UPDATE lines SET needs_ocr = 1")
        conn.execute("UPDATE pages SET status = 'lines_done'")
        read = {}

        def reader(images, contexts):
            read.update({c['line_index']: i.size for i, c in zip(images, contexts)})
            return [''] * len(images), [1.0] * len(images), [None] * len(images)
        ocr_phase.run(conn, 'j', reader, 'model:ocr@stub', None, 100)
        assert read[0] == size

    def test_the_page_says_where_a_straightened_line_is_cut(self, conn, client):
        def lines():
            page = client.get('/api/jobs/j/pages/1', headers=ALICE).json()
            return page['elements'][0]['lines']
        assert [line['cut'] for line in lines()] == [None, None]
        before = lines()[0]['crop_recipe']

        as_noodles(conn)
        bent_line, straight = lines()
        assert bent_line['cut']['size'] == list(STRAIGHTENED)
        assert bent_line['cut']['centre'][0] == pytest.approx([0.1, (120 + 40 * math.sin(math.pi / 4)) / HEIGHT], abs=0.02)
        assert straight['cut'] is None
        # The browser keeps a crop for a year under its recipe.
        assert bent_line['crop_recipe'] != before

    def test_joining_two_pieces_by_hand_keeps_the_bend(self, conn, client):
        as_noodles(conn)
        for line_id, piece in ((1, bent(end=460)), (2, bent(start=540))):
            conn.execute('UPDATE lines SET polygon = ? WHERE id = ?', (json.dumps(piece), line_id))
        conn.commit()

        merged = client.post('/api/lines/merge', json={'ids': [1, 2]}, headers=ALICE).json()

        assert merged['cut']['size'][1] == pytest.approx(STRAIGHTENED[1], abs=3)
        assert merged['cut']['size'][0] == pytest.approx(STRAIGHTENED[0], rel=0.03)


class Finder:
    author = 'model:lines@stub'

    def __init__(self, found):
        self.found, self.asked = found, []

    def detect(self, images, scope, shape):
        self.asked.append((scope, shape))
        return [self.found for _ in images]


class TestDetection:
    @pytest.mark.parametrize('mode, scope', [('per_crop', 'crop'), ('per_page', 'page')])
    def test_neighbouring_bent_lines_are_asked_for_and_kept_as_noodles(self, conn, mode, scope):
        elements = conn.execute('SELECT * FROM elements').fetchall()
        image = Image.new('RGB', (WIDTH, HEIGHT), 'white')
        found = [bent(0.3), bent(0.42)]
        as_noodles(conn)
        finder = Finder(found)

        _, [lines], _ = text_job.detect_lines(conn, 'j', finder, mode, image, elements)

        assert finder.asked == [(scope, 'noodle')]
        assert [len(line) for line in lines] == [len(found[0])] * 2

    def test_a_dataset_on_boxes_asks_for_boxes(self, conn):
        finder = Finder([BOX])
        text_job.detect_lines(conn, 'j', finder, 'per_page', Image.new('RGB', (WIDTH, HEIGHT)),
                              conn.execute('SELECT * FROM elements').fetchall())
        assert finder.asked == [('page', 'box')]

    @pytest.mark.parametrize('declared, sent', [
        ({'shape': {'type': 'string', 'enum': ['box', 'noodle']}}, {'scope': 'page', 'shape': 'noodle'}),
        ({}, {'scope': 'page'})])
    def test_only_a_server_that_can_draw_noodles_is_asked_for_them(self, declared, sent):
        class Client:
            sent = []

            def info(self):
                return {'tasks_detail': {'lines': {'params': {'scope': {'type': 'string'}, **declared}}}}

            def predict_all(self, task, weights, params, items):
                self.sent.append(params)
                return {'results': [{'lines': []}]}
        lines = RemoteLines.__new__(RemoteLines)
        lines.client, lines.weights = Client(), None

        lines.detect(['x'], 'page')
        lines.detect(['x'], 'page', noodles.NOODLE)

        assert Client.sent == [{'scope': 'page'}, sent]


def test_a_request_for_an_unknown_line_shape_is_refused(conn):
    with pytest.raises(recognize.Refused) as refused:
        recognize.plan_pages(conn, 'alice', ['a.png'], {'line_shape': 'wavy'})
    assert (refused.value.status, refused.value.message) == (400, 'line_shape must be one of box, noodle')


def test_a_run_trained_on_noodles_sees_an_uneven_outline_at_one_height(conn):
    ring = in_pixels(bent())
    ring[5][1] -= 12
    shaped = line_shapes.shaped(ring, 'noodle')
    heights = [math.dist(a, b) for a, b in zip(shaped, shaped[::-1])][:len(shaped) // 2]

    assert max(heights) - min(heights) < 0.01
    assert line_shapes.shaped(in_pixels(BOX), 'noodle') == line_shapes.shaped(in_pixels(BOX), 'rotated')
