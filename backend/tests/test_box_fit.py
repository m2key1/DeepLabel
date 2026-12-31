import json

import pytest

from app import geometry, layout_shapes, store
from tests.test_revert import ALICE, BOB, redo, stack, undo  # noqa: F401 - stack is the fixture


def quad(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


# Two loose paragraphs, a header cutting into its line, a footnote without lines, and a column
# around the paragraphs. Line 5 lies in no box. The boxes are numbered as the page is read.
BOXES = {1: ('Paragraph', 'content', [0.05, 0.10, 0.60, 0.40]), 2: ('Paragraph', 'content', [0.05, 0.45, 0.60, 0.80]),
         3: ('Header', 'content', [0.12, 0.03, 0.30, 0.07]), 4: ('Footnote', 'content', [0.70, 0.10, 0.95, 0.40]),
         5: ('Column', 'container', [0.02, 0.09, 0.65, 0.85])}
LINES = {1: (1, [0.10, 0.12, 0.50, 0.20]), 2: (1, [0.12, 0.22, 0.55, 0.30]), 3: (2, [0.10, 0.50, 0.52, 0.60]),
         4: (3, [0.10, 0.02, 0.40, 0.08]), 5: (6, [0.70, 0.90, 0.90, 0.95])}
READ = {3: 0, 1: 1, 2: 2, 4: 3, 5: 0}
FITTED = {1: [0.10, 0.12, 0.55, 0.30], 2: [0.10, 0.50, 0.52, 0.60], 3: [0.10, 0.02, 0.40, 0.08],
          4: BOXES[4][2], 5: [0.10, 0.12, 0.55, 0.60]}


@pytest.fixture
def page(stack):  # noqa: F811
    client, conn = stack
    conn.executescript("DELETE FROM lines; DELETE FROM elements; DELETE FROM regions; UPDATE jobs SET task = 'text';"
                       "UPDATE pages SET width = 1000, height = 1000;")
    for box_id, (name, kind, bbox) in BOXES.items():
        conn.execute('INSERT INTO elements (id, page_id, order_idx, class_name, raw_class_name, bbox, lines_bbox, kind) '
                     'VALUES (?, 1, ?, ?, ?, ?, ?, ?)', (box_id, READ[box_id], name, name, json.dumps(bbox), json.dumps(bbox), kind))
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (6, 1, 4, 'Unassigned', '[0.7,0.9,0.9,0.95]', 'orphan')")
    for line_id, (box_id, bounds) in LINES.items():
        conn.execute('INSERT INTO lines (id, element_id, order_idx, polygon, text) VALUES (?, ?, ?, ?, ?)',
                     (line_id, box_id, line_id, json.dumps(quad(*bounds)), f'line {line_id}'))
    conn.commit()
    return client, conn


def switch(client, on=True, headers=ALICE):
    response = client.patch('/api/pages/1', json={'fit_boxes': on}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()['fit_boxes'] is on
    return response.json()


def bounds(conn):
    return {r['id']: pytest.approx(json.loads(r['bbox'])) for r in conn.execute(
        "SELECT id, bbox FROM elements WHERE page_id = 1 AND deleted = 0 AND kind != 'orphan'")}


def as_drawn():
    return {box_id: bbox for box_id, (_, _, bbox) in BOXES.items()}


def saved(response):
    assert response.status_code == 200, response.text
    return response.json()


def test_nothing_is_fitted_until_the_switch_is_turned_on(page):
    client, conn = page
    saved(client.patch('/api/elements/2', json={'bbox': [0.05, 0.45, 0.60, 0.79]}, headers=ALICE))

    assert bounds(conn) == as_drawn() | {2: [0.05, 0.45, 0.60, 0.79]}
    assert client.get('/api/jobs/j/pages/1', headers=ALICE).json()['fit_boxes'] is False


def test_turning_it_on_fits_boxes_to_lines_then_containers_to_boxes(page):
    client, conn = page
    switch(client)

    assert bounds(conn) == FITTED
    assert client.get('/api/jobs/j/pages/1', headers=ALICE).json()['fit_boxes'] is True
    assert client.get('/api/jobs/j/pages/2', headers=ALICE).json()['fit_boxes'] is False


def test_a_second_pass_finds_nothing_to_change(page):
    client, conn = page
    switch(client)
    mark = store.revision_mark(conn)
    switch(client)

    assert [r['target_type'] for r in conn.execute('SELECT target_type FROM revisions WHERE id > ?', (mark,))] == ['page']


def test_undo_takes_the_switch_and_every_box_back_and_redo_returns_both(page):
    client, conn = page
    span = switch(client)['span']

    back = saved(undo(client, 1, span))
    assert (bounds(conn), back['fit_boxes']) == (as_drawn(), False)

    again = saved(redo(client, 1, span))
    assert (bounds(conn), again['fit_boxes']) == (FITTED, True)


def test_turning_it_off_leaves_the_boxes_and_later_edits_alone(page):
    client, conn = page
    switch(client)
    switch(client, False)
    assert bounds(conn) == FITTED

    saved(client.patch('/api/elements/1', json={'bbox': [0.05, 0.10, 0.60, 0.40]}, headers=ALICE))
    assert bounds(conn) == FITTED | {1: [0.05, 0.10, 0.60, 0.40]}


def test_a_new_box_is_fitted_as_it_is_drawn(page):
    client, conn = page
    switch(client)
    drawn = saved(client.post('/api/pages/1/elements', json={'class_name': 'Paragraph', 'bbox': [0.65, 0.85, 0.97, 0.99]},
                              headers=ALICE))

    assert drawn['bbox'] == pytest.approx([0.70, 0.90, 0.90, 0.95])
    assert [line['id'] for line in drawn['lines']] == [5]
    saved(undo(client, 1, drawn['span']))
    assert bounds(conn) == FITTED


def test_a_new_box_around_nothing_stays_as_drawn(page):
    client, conn = page
    switch(client)
    drawn = saved(client.post('/api/pages/1/elements', json={'class_name': 'Footnote', 'bbox': [0.70, 0.45, 0.95, 0.80]},
                              headers=ALICE))
    assert drawn['bbox'] == [0.70, 0.45, 0.95, 0.80]


@pytest.mark.parametrize('request_, expected', [
    (('patch', '/api/lines/2', {'polygon': quad(0.12, 0.22, 0.58, 0.35)}), {1: [0.10, 0.12, 0.58, 0.35], 5: [0.10, 0.12, 0.58, 0.60]}),
    (('delete', '/api/lines/2', None), {1: [0.10, 0.12, 0.50, 0.20], 5: [0.10, 0.12, 0.52, 0.60]}),
    (('post', '/api/pages/1/lines', {'polygon': quad(0.08, 0.14, 0.30, 0.18)}), {1: [0.08, 0.12, 0.55, 0.30], 5: [0.08, 0.12, 0.55, 0.60]}),
    (('post', '/api/lines/merge', {'ids': [1, 2]}), {}),
    (('patch', '/api/elements/1', {'bbox': [0.0, 0.0, 0.6, 0.4]}), {}),
    (('delete', '/api/elements/2', None), {5: [0.10, 0.12, 0.55, 0.30]}),
    (('post', '/api/pages/1/delete', {'lines': [{'id': 1}]}), {1: [0.12, 0.22, 0.55, 0.30], 5: [0.10, 0.22, 0.55, 0.60]}),
    (('post', '/api/pages/1/reshape', {'lines': [{'id': 3, 'polygon': quad(0.10, 0.52, 0.52, 0.66)}]}),
     {2: [0.10, 0.52, 0.52, 0.66], 5: [0.10, 0.12, 0.55, 0.66]}),
    (('post', '/api/elements/merge', {'ids': [1, 2]}), {1: [0.10, 0.12, 0.55, 0.60]}),
])
def test_every_edit_that_moves_a_line_or_a_box_fits_again_and_undoes_as_one(page, request_, expected):
    client, conn = page
    switch(client)
    method, url, body = request_
    done = saved(client.request(method, url, json=body, headers=ALICE))

    after = bounds(conn)
    assert after == {k: v for k, v in (FITTED | expected).items() if k in after}
    assert after.keys() >= expected.keys()
    saved(undo(client, 1, done['span']))
    assert bounds(conn) == FITTED


def test_a_line_moved_out_of_its_box_leaves_it_and_the_box_stays(page):
    client, conn = page
    switch(client)
    saved(client.patch('/api/lines/3', json={'polygon': quad(0.10, 0.70, 0.52, 0.80)}, headers=ALICE))

    assert bounds(conn) == FITTED
    assert conn.execute('SELECT element_id FROM lines WHERE id = 3').fetchone()[0] == 6


def test_an_editor_can_undo_their_own_edit_with_what_followed_from_it(page):
    client, conn = page
    conn.execute("UPDATE job_assignees SET role = 'editor' WHERE username = 'bob'")
    conn.commit()
    span = switch(client, headers=BOB)['span']
    assert bounds(conn) == FITTED

    saved(undo(client, 1, span, BOB))
    assert bounds(conn) == as_drawn()


def test_a_colleague_editing_beside_the_fit_is_not_refused(page):
    client, conn = page
    before = client.get('/api/jobs/j/pages/1', headers=ALICE).json()
    revision = next(e['revision'] for e in before['elements'] if e['id'] == 1)
    switch(client, headers=BOB)

    saved(client.patch('/api/elements/1', json={'class_name': 'Header', 'revision': revision}, headers=ALICE))


def test_fitting_does_not_ask_for_the_lines_to_be_found_again(page):
    client, conn = page
    conn.execute('UPDATE elements SET lines_bbox = NULL WHERE id = 2')
    conn.commit()
    switch(client)

    kept = {r['id']: r['lines_bbox'] for r in conn.execute('SELECT id, lines_bbox FROM elements WHERE id IN (1, 2)')}
    assert json.loads(kept[1]) == pytest.approx(FITTED[1])
    assert kept[2] is None


@pytest.mark.parametrize('drawn, expected', [
    # A tilted box around two tilted lines, and a five-cornered outline: each keeps its kind.
    ([[0.10, 0.10], [0.50, 0.14], [0.48, 0.34], [0.08, 0.30]], 'rotated'),
    ([[0.05, 0.05], [0.60, 0.05], [0.60, 0.40], [0.30, 0.42], [0.05, 0.40]], 'polygon'),
])
def test_a_turned_box_and_an_outline_keep_their_shape(page, drawn, expected):
    client, conn = page
    tilted = [[[0.12, 0.12], [0.42, 0.15], [0.415, 0.20], [0.115, 0.17]], [[0.12, 0.22], [0.40, 0.248], [0.395, 0.298], [0.115, 0.27]]]
    conn.execute("UPDATE jobs SET layout_shape = 'polygon'")
    conn.execute('UPDATE elements SET polygon = ?, bbox = ? WHERE id = 1',
                 (json.dumps(drawn), json.dumps(geometry.ring_bounds(drawn))))
    for line_id, ring in enumerate(tilted, 1):
        conn.execute('UPDATE lines SET polygon = ? WHERE id = ?', (json.dumps(ring), line_id))
    conn.commit()
    switch(client)

    box = conn.execute('SELECT bbox, polygon FROM elements WHERE id = 1').fetchone()
    ring = json.loads(box['polygon'])
    assert layout_shapes.shape_of(ring, (1000, 1000)) == expected
    points = [p for line in tilted for p in line]
    assert json.loads(box['bbox']) == pytest.approx(geometry.ring_bounds(ring))
    assert all(layout_shapes.covers(ring, p, (1000, 1000)) for p in points)
    if expected == 'polygon':
        assert ring == geometry.hull(points)
    else:
        assert geometry.polygon_area(ring) < geometry.polygon_area(drawn)
