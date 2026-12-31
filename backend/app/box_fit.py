import json
import sqlite3

from app import caches, geometry, layout_shapes, store

AUTHOR = store.AUTO_FIT_AUTHOR

# A box that grows can take in a line that was outside it, and is fitted again with it. Two
# boxes over the same lines could hand one back and forth, so the rounds are bounded.
_ROUNDS = 5


def settle(conn: sqlite3.Connection, page_id: int) -> bool:
    """Fits the boxes of a page whose Auto-fit boxes is on, after an edit and within its span:
    first each content box to its lines, then each container to the content boxes it holds.
    Whether any changed."""
    page = conn.execute('SELECT p.width, p.height, p.fit_boxes, j.layout_shape FROM pages p '
                        'JOIN jobs j ON j.id = p.job_id WHERE p.id = ?', (page_id,)).fetchone()
    if not page['fit_boxes']:
        return False
    fitted = _until_settled(lambda: _fit_content(conn, page_id, page))
    fitted |= _until_settled(lambda: _fit_containers(conn, page_id, page))
    if fitted:
        geometry.resequence_page(conn, page_id)
    return fitted


def _until_settled(fit) -> bool:
    rounds = 0
    while rounds < _ROUNDS and fit():
        rounds += 1
    return rounds > 0


def _boxes(conn, page_id: int, kind: str) -> list[sqlite3.Row]:
    return conn.execute('SELECT id, bbox, polygon, lines_bbox FROM elements '
                        'WHERE page_id = ? AND kind = ? AND deleted = 0 ORDER BY id', (page_id, kind)).fetchall()


def _fit_content(conn, page_id: int, page) -> bool:
    geometry.refile_lines(conn, page_id)
    corners: dict[int, list] = {}
    for line in conn.execute('SELECT l.element_id, l.polygon FROM lines l JOIN elements e ON e.id = l.element_id '
                             "WHERE e.page_id = ? AND e.kind = 'content' AND e.deleted = 0 AND l.deleted = 0 "
                             'ORDER BY l.id', (page_id,)):
        corners.setdefault(line['element_id'], []).extend(json.loads(line['polygon']))
    # A list, not a generator: every box is fitted in the round, not only the first that needs it.
    return any([_fit(conn, box, corners[box['id']], page)
                for box in _boxes(conn, page_id, 'content') if box['id'] in corners])


def _fit_containers(conn, page_id: int, page) -> bool:
    held = [(json.loads(box['bbox']), json.loads(box['polygon']) if box['polygon'] else None)
            for box in _boxes(conn, page_id, 'content')]
    changed = False
    for box in _boxes(conn, page_id, 'container'):
        x0, y0, x1, y1 = json.loads(box['bbox'])
        corners = [point for bbox, ring in held
                   if x0 <= (bbox[0] + bbox[2]) / 2 <= x1 and y0 <= (bbox[1] + bbox[3]) / 2 <= y1
                   for point in ring or geometry.bbox_ring(bbox)]
        if corners:
            changed |= _fit(conn, box, corners, page)
    return changed


def _fit(conn, box, corners: list, page) -> bool:
    """One box made the smallest shape of its kind around these corners."""
    old = json.loads(box['bbox'])
    ring = json.loads(box['polygon']) if box['polygon'] else None
    outlines = layout_shapes.outlines(page['layout_shape'])
    size = (page['width'] or 1, page['height'] or 1)
    around = layout_shapes.around(corners, layout_shapes.shape_of(ring if outlines else None, size), size)
    new = geometry.ring_bounds(around)
    if new[0] >= new[2] or new[1] >= new[3]:
        return False
    # A dataset of plain boxes keeps an outline it once had, carried along with the box.
    kept = around if outlines else ring and geometry.fit_ring(ring, old, new)
    if _same(old, new) and (not outlines or _same_ring(ring, kept)):
        return False
    store.ensure_origin(conn, 'element', box['id'], AUTHOR)
    # Its lines were found in it and still lie in it: the next run has no reason to look again.
    conn.execute('UPDATE elements SET bbox = ?, polygon = ?, lines_bbox = CASE WHEN lines_bbox IS NULL THEN NULL '
                 'ELSE ? END WHERE id = ?',
                 (json.dumps(new), json.dumps(kept) if kept else None, json.dumps(new), box['id']))
    store.log_element(conn, box['id'], AUTHOR, 'update')
    caches.drop_element_crop(conn, box['id'])
    return True


def _same(a: list[float], b: list[float]) -> bool:
    return all(abs(x - y) < 1e-6 for x, y in zip(a, b))


def _same_ring(a: list | None, b: list) -> bool:
    """The same corners, whichever comes first."""
    if a is None or len(a) != len(b):
        return False
    return any(all(_same(p, q) for p, q in zip(a[k:] + a[:k], b)) for k in range(len(a)))
