import json

import pytest
from PIL import Image

from app import store, text_job

LEFT, RIGHT = 0.05, 0.95


def row(top: float, left: float = LEFT, right: float = RIGHT) -> list:
    return [[left, top], [right, top], [right, top + 0.05], [left, top + 0.05]]


class LinesAt:
    """A line model that finds the given page rows in whatever part of the page it is shown.
    On a crop it is told where that crop lies, since a crop alone does not say."""
    author = 'model:lines@stub'

    def __init__(self, rows: list, boxes: list = ()):
        self.rows, self.boxes = rows, boxes

    def detect(self, images, mode, _shape):
        if mode == 'page':
            return [self.rows]
        return [[[[(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)] for x, y in line]
                 for line in self.rows if y0 <= line[0][1] and line[2][1] <= y1]
                for x0, y0, x1, y1 in self.boxes]


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    scan = tmp_path / 'p.png'
    Image.new('RGB', (1000, 1000), 'white').save(scan)
    connection = store.connect(tmp_path / 'app.db')
    connection.execute("INSERT INTO jobs (id, name, owner, status, task, auto_redetect) "
                       "VALUES ('j', 'J', 'alice', 'done', 'text', 1)")
    connection.execute("INSERT INTO pages (id, job_id, idx, filename, source_file, status) "
                       "VALUES (1, 'j', 0, 'p.png', ?, 'done')", (str(scan),))
    yield connection
    connection.close()


def add_box(conn, element_id: int, bbox: list, *, kind: str = 'content', detected: bool = False) -> None:
    conn.execute('INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind, lines_bbox) '
                 'VALUES (?, 1, ?, ?, ?, ?, ?)',
                 (element_id, element_id, 'Unassigned' if kind == 'orphan' else 'Paragraph', json.dumps(bbox), kind,
                  json.dumps(bbox) if detected else None))


def add_line(conn, line_id: int, element_id: int, polygon: list, text: str, *,
             corrected: str | None = None, checked: int = 0) -> None:
    conn.execute('INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, corrected_by, checked) '
                 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                 (line_id, element_id, line_id, json.dumps(polygon), text, corrected, corrected and 'alice', checked))


def live(conn) -> list:
    """(box, top of the line, correction) of every live line, top to bottom."""
    found = [(r['element_id'], round(json.loads(r['polygon'])[0][1], 3), r['corrected_text'])
             for r in conn.execute('SELECT * FROM lines WHERE deleted = 0')]
    return sorted(found, key=lambda line: line[1])


def redetect(conn, rows: list, box: list) -> None:
    text_job.phase_relines(conn, 'j', LinesAt(rows, [box]), text_job.stale_elements(conn, 'j'))


class TestDetectingABoxAgain:
    """#242: only the box's own lines were replaced, so a line filed anywhere else stayed
    under the one found again in its place."""

    def test_the_unassigned_lines_inside_it_are_replaced(self, conn):
        box = [0, 0, 1, 0.5]
        add_box(conn, 1, box)
        add_box(conn, 2, [0, 0, 1, 1], kind='orphan')
        add_line(conn, 1, 2, row(0.1), 'one')
        add_line(conn, 2, 2, row(0.2), 'tvvo', corrected='two')
        add_line(conn, 3, 2, row(0.7), 'below the box')

        redetect(conn, [row(0.1), row(0.2)], box)

        assert live(conn) == [(1, 0.1, None), (1, 0.2, 'two'), (2, 0.7, None)]
        assert [r['id'] for r in conn.execute('SELECT id FROM lines WHERE deleted = 1 ORDER BY id')] == [1, 2]

    def test_a_checked_unassigned_line_inside_it_stays(self, conn):
        box = [0, 0, 1, 0.5]
        add_box(conn, 1, box)
        add_box(conn, 2, [0, 0, 1, 0.5], kind='orphan')
        add_line(conn, 1, 2, row(0.1), 'one', corrected='One', checked=1)

        redetect(conn, [row(0.1), row(0.2)], box)

        assert live(conn) == [(1, 0.1, 'One'), (1, 0.2, None)]
        assert conn.execute('SELECT deleted, checked FROM lines WHERE id = 1').fetchone()[:] == (0, 1)

    def test_a_line_the_overlapping_box_holds_is_not_added_to_it(self, conn):
        box = [0, 0, 1, 0.5]
        add_box(conn, 1, box)
        add_box(conn, 2, [0, 0.4, 1, 0.6], detected=True)
        add_line(conn, 1, 2, row(0.42), 'the neighbour holds it')

        redetect(conn, [row(0.1), row(0.42)], box)

        assert live(conn) == [(1, 0.1, None), (2, 0.42, None)]
        assert conn.execute('SELECT deleted FROM lines WHERE id = 1').fetchone()['deleted'] == 0


class TestOneRun:
    @pytest.mark.parametrize('line_mode', ['per_crop', 'per_page'])
    def test_a_line_in_two_overlapping_boxes_goes_to_the_smaller(self, conn, line_mode):
        boxes = [[0, 0, 1, 0.5], [0, 0.4, 1, 0.6]]
        for n, box in enumerate(boxes, start=1):
            add_box(conn, n, box)
        conn.execute("UPDATE pages SET status = 'layout_done'")

        text_job.phase_lines(conn, 'j', LinesAt([row(0.1), row(0.42), row(0.52)], boxes), line_mode)

        assert live(conn) == [(1, 0.1, None), (2, 0.42, None), (2, 0.52, None)]

    @pytest.mark.parametrize('boxes, holder', [([[0, 0, 1, 1]], 1), ([], 1)], ids=['in a box', 'unassigned'])
    def test_a_line_the_model_returns_twice_is_kept_once(self, conn, boxes, holder):
        for n, box in enumerate(boxes, start=1):
            add_box(conn, n, box)
        conn.execute("UPDATE pages SET status = 'layout_done'")

        text_job.phase_lines(conn, 'j', LinesAt([row(0.1), row(0.105), row(0.2)]), 'per_page')

        assert live(conn) == [(holder, 0.1, None), (holder, 0.2, None)]

    def test_lines_that_overlap_only_partly_are_both_kept(self, conn):
        """Two close lines share up to about half their outline; they are two lines."""
        conn.execute("UPDATE pages SET status = 'layout_done'")

        text_job.phase_lines(conn, 'j', LinesAt([row(0.1), row(0.115)]), 'per_page')

        assert [top for _, top, _ in live(conn)] == [0.1, 0.115]
