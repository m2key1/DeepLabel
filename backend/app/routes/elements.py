import json
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel

from app import (box_fit, caches, candidates, config, dataset_sync, geometry, keying, layout_shapes, layout_templates,
                 serializers, store, training)
from app.deps import (IMMUTABLE_CACHE, current_user, get_db, get_user, draws_checked, require_element_access,
                      require_page_access, require_role_on, require_unchanged)
from app.routes.lines import line_row, page_of, reshape_line

router = APIRouter(tags=['elements'])


def _resolve_class(conn, page_id: int, name: str) -> tuple[str, str, str]:
    """(class_name, raw_class_name, kind) of one of the page's dataset classes."""
    job_id = conn.execute('SELECT job_id FROM pages WHERE id = ?', (page_id,)).fetchone()['job_id']
    vocabulary = layout_templates.vocabulary(conn, job_id)
    if name not in vocabulary.by_name:
        raise HTTPException(400, f'unknown class: {name}')
    return vocabulary.resolve(name)


def _sync_element_job(conn, element_id: int):
    row = conn.execute(
        'SELECT p.job_id j FROM elements e JOIN pages p ON e.page_id = p.id WHERE e.id = ?',
        (element_id,)).fetchone()
    if row is not None:
        dataset_sync.enqueue(row['j'])


def _polygon_mode(conn, page_id: int) -> bool:
    row = conn.execute('SELECT j.layout_shape FROM pages p JOIN jobs j ON j.id = p.job_id WHERE p.id = ?',
                       (page_id,)).fetchone()
    return row is not None and layout_shapes.outlines(row['layout_shape'])


def _set_shape(conn, element_id: int, bbox: list, polygon: list | None) -> None:
    conn.execute('UPDATE elements SET bbox = ?, polygon = ? WHERE id = ?',
                 (json.dumps(bbox), json.dumps(polygon) if polygon else None, element_id))


class ElementPatch(BaseModel):
    checked: bool | None = None
    class_name: str | None = None
    bbox: list[float] | None = None
    # An outline, for a polygon-mode dataset; the box becomes its bounds.
    polygon: list[list[float]] | None = None
    deleted: bool | None = None
    # The revision the client loaded; refused with 409 if someone saved since.
    revision: int | None = None


@router.patch('/api/elements/{element_id}')
def patch_element(element_id: int, body: ElementPatch, conn=Depends(get_db),
                  auth: dict = Depends(current_user),
                  user: str = Depends(get_user)):
    """Update one element's class, geometry, reading order or reviewed flag."""
    require_role_on(conn, 'element', element_id, auth, 'editor')
    keying.refuse(conn, 'element', element_id, auth)
    if conn.execute('SELECT id FROM elements WHERE id = ?', (element_id,)).fetchone() is None:
        raise HTTPException(404)
    store.write_lock(conn)
    require_unchanged(conn, 'element', element_id, body.revision,
                      lambda: serializers.element_with_lines(conn, element_id))
    fields = body.model_fields_set
    rechecked = [] if body.checked is None else [r['id'] for r in conn.execute(
        'SELECT id FROM lines WHERE element_id = ? AND deleted = 0 '
        'AND (checked != ? OR check_source IS NOT NULL)',
        (element_id, int(body.checked)))]
    store.ensure_origin(conn, 'element', element_id, user)
    for line_id in rechecked:
        store.ensure_origin(conn, 'line', line_id, user)
    mark = store.begin_span(conn)
    if body.checked is not None:
        conn.execute('UPDATE elements SET checked = ? WHERE id = ?', (int(body.checked), element_id))
        for line_id in rechecked:
            store.check_line_as_person(conn, line_id, body.checked)
            store.log_line(conn, line_id, user, 'update')
    if 'class_name' in fields and body.class_name is not None:
        page_id = conn.execute('SELECT page_id FROM elements WHERE id = ?', (element_id,)).fetchone()['page_id']
        class_name, raw, kind = _resolve_class(conn, page_id, body.class_name)
        conn.execute('UPDATE elements SET class_name = ?, raw_class_name = ?, kind = ? WHERE id = ?',
                     (class_name, raw, kind, element_id))
    if 'polygon' in fields and body.polygon is not None:
        reshape_element(conn, element_id, polygon=body.polygon)
    elif 'bbox' in fields and body.bbox is not None:
        reshape_element(conn, element_id, bbox=body.bbox)
    if 'deleted' in fields and body.deleted is not None:
        conn.execute('UPDATE elements SET deleted = ? WHERE id = ?', (int(body.deleted), element_id))
    store.log_element(conn, element_id, user, 'update')
    if fields & {'class_name', 'bbox', 'polygon', 'deleted'}:
        page_id = page_of(conn, element_id)
        geometry.refile_lines(conn, page_id)
        geometry.resequence_page(conn, page_id)
        box_fit.settle(conn, page_id)
    span = store.end_span(conn, mark)
    conn.commit()
    for line_id in rechecked:
        training.enqueue(line_id)
    _sync_element_job(conn, element_id)
    return {**serializers.element_with_lines(conn, element_id), 'span': span}


class ElementCreate(BaseModel):
    class_name: str
    bbox: list[float] | None = None
    # Drawn as an outline with the polygon pen; the box is then its bounds.
    polygon: list[list[float]] | None = None


def reshape_element(conn, element_id: int, bbox: list | None = None, polygon: list | None = None) -> None:
    """A box given a new outline, or a new box. A box edited in box mode carries a kept
    outline with it, so it still fits. Refiling lines is the caller's, which may be moving
    several boxes at once."""
    if polygon is not None:
        ring = _valid_ring(polygon)
        _set_shape(conn, element_id, geometry.valid_bbox(geometry.ring_bounds(ring)), ring)
    else:
        box = geometry.valid_bbox(bbox)
        current = conn.execute('SELECT bbox, polygon FROM elements WHERE id = ?', (element_id,)).fetchone()
        ring = json.loads(current['polygon']) if current['polygon'] else None
        _set_shape(conn, element_id, box, ring and geometry.fit_ring(ring, json.loads(current['bbox']), box))
    caches.drop_element_crop(conn, element_id)


def _valid_ring(points: list) -> list:
    try:
        return geometry.valid_polygon(points)
    except geometry.InvalidGeometry as error:
        raise HTTPException(400, str(error)) from None


@router.post('/api/pages/{page_id}/elements')
def create_element(page_id: int, body: ElementCreate, conn=Depends(get_db),
                   auth: dict = Depends(current_user),
                   user: str = Depends(get_user)):
    """Add a hand-drawn element to a page."""
    require_role_on(conn, 'page', page_id, auth, 'editor')
    keying.refuse(conn, 'page', page_id, auth)
    page = conn.execute('SELECT deleted FROM pages WHERE id = ?', (page_id,)).fetchone()
    if page is None:
        raise HTTPException(404)
    if page['deleted']:
        raise HTTPException(409, 'page is deleted')
    class_name, raw, kind = _resolve_class(conn, page_id, body.class_name)
    if (body.bbox is None) == (body.polygon is None):
        raise HTTPException(400, 'pass exactly one of bbox, polygon')
    ring = _valid_ring(body.polygon) if body.polygon is not None else None
    bbox = geometry.valid_bbox(geometry.ring_bounds(ring) if ring else body.bbox)
    if ring is None and _polygon_mode(conn, page_id):
        ring = geometry.bbox_ring(bbox)
    order_idx = conn.execute(
        'SELECT COALESCE(MAX(order_idx), -1) + 1 n FROM elements WHERE page_id = ?', (page_id,)).fetchone()['n']
    mark = store.begin_span(conn)
    # An Editor who drew it has looked at it by construction.
    cur = conn.execute(
        'INSERT INTO elements (page_id, order_idx, class_name, raw_class_name, bbox, conf, kind, checked, polygon) '
        'VALUES (?,?,?,?,?,?,?,?,?)',
        (page_id, order_idx, class_name, raw, json.dumps(bbox), None, kind, int(draws_checked(conn, page_id, auth)),
         json.dumps(ring) if ring else None))
    store.log_element(conn, cur.lastrowid, user, 'create')
    geometry.refile_lines(conn, page_id)
    geometry.resequence_page(conn, page_id)
    box_fit.settle(conn, page_id)
    span = store.end_span(conn, mark)
    conn.commit()
    dataset_sync.enqueue(conn.execute('SELECT job_id FROM pages WHERE id = ?', (page_id,)).fetchone()['job_id'])
    return {**serializers.element_with_lines(conn, cur.lastrowid), 'span': span}


@router.delete('/api/elements/{element_id}')
def delete_element(element_id: int, revision: int | None = None, conn=Depends(get_db),
                   user: str = Depends(get_user), auth: dict = Depends(current_user)):
    """Soft-delete an element. Its lines stay, falling to the box around them or to
    Unassigned; only deleting a line throws its transcription away."""
    require_role_on(conn, 'element', element_id, auth, 'editor')
    keying.refuse(conn, 'element', element_id, auth)
    row = conn.execute('SELECT page_id FROM elements WHERE id = ?', (element_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    store.write_lock(conn)
    require_unchanged(conn, 'element', element_id, revision,
                      lambda: serializers.element_with_lines(conn, element_id))
    # Soft only. The crop stays cached because the delete may be undone.
    store.ensure_origin(conn, 'element', element_id, user)
    mark = store.begin_span(conn)
    conn.execute('UPDATE elements SET deleted = 1 WHERE id = ?', (element_id,))
    store.log_element(conn, element_id, user, 'delete')
    geometry.refile_lines(conn, row['page_id'])
    geometry.resequence_page(conn, row['page_id'])
    box_fit.settle(conn, row['page_id'])
    span = store.end_span(conn, mark)
    conn.commit()
    _sync_element_job(conn, element_id)
    return {'id': element_id, 'deleted': True, 'span': span}


class RowAt(BaseModel):
    id: int
    revision: int | None = None


class SetDelete(BaseModel):
    elements: list[RowAt] = []
    lines: list[RowAt] = []


def _take_rows(conn, page_id: int, user: str, elements: list[RowAt], lines: list[RowAt]) -> dict[int, int]:
    """Lock the rows one edit of a gathered set changes: each must be a live one of this page
    that no person changed since it was loaded, or the whole set is refused. Returns the
    box each line of the page sits in."""
    store.write_lock(conn)
    on_page = {r['id'] for r in conn.execute(
        'SELECT id FROM elements WHERE page_id = ? AND deleted = 0', (page_id,))}
    homes = {r['id']: r['element_id'] for r in conn.execute(
        'SELECT l.id, l.element_id FROM lines l JOIN elements e ON e.id = l.element_id '
        'WHERE e.page_id = ? AND l.deleted = 0', (page_id,))}
    if not {r.id for r in elements} <= on_page or not {r.id for r in lines} <= set(homes):
        raise HTTPException(400, 'every row must be a live one of this page')
    for r in elements:
        require_unchanged(conn, 'element', r.id, r.revision, lambda i=r.id: serializers.element_with_lines(conn, i))
    for r in lines:
        require_unchanged(conn, 'line', r.id, r.revision, lambda i=r.id: serializers.get_line(conn, i))
    for r in elements:
        store.ensure_origin(conn, 'element', r.id, user)
    for r in lines:
        store.ensure_origin(conn, 'line', r.id, user)
    return homes


class ShapeAt(RowAt):
    bbox: list[float] | None = None
    polygon: list[list[float]] | None = None


class SetReshape(BaseModel):
    elements: list[ShapeAt] = []
    lines: list[ShapeAt] = []


@router.post('/api/pages/{page_id}/reshape')
def reshape_set(page_id: int, body: SetReshape, conn=Depends(get_db), user: str = Depends(get_user),
                auth: dict = Depends(current_user)):
    """Move, scale or turn a gathered set of boxes and lines in one go: one request, one span,
    so one undo puts every one back. Each takes its new shape as its own save would give it -
    a box its box or outline, a line its outline - and the lines are filed again after."""
    require_role_on(conn, 'page', page_id, auth, 'editor')
    keying.refuse(conn, 'page', page_id, auth)
    if any((s.bbox is None) == (s.polygon is None) for s in body.elements) \
            or any(s.polygon is None for s in body.lines):
        raise HTTPException(400, 'every box needs a bbox or a polygon, every line a polygon')
    homes = _take_rows(conn, page_id, user, body.elements, body.lines)
    mark = store.begin_span(conn)
    for s in body.elements:
        reshape_element(conn, s.id, bbox=s.bbox, polygon=s.polygon)
        store.log_element(conn, s.id, user, 'update')
    for s in body.lines:
        reshape_line(conn, s.id, line_row(conn, s.id), s.polygon)
        store.log_line(conn, s.id, user, 'update')
    for element_id in {homes[s.id] for s in body.lines}:
        geometry.resequence_lines(conn, element_id)
    geometry.refile_lines(conn, page_id, only=None if body.elements else {s.id for s in body.lines})
    geometry.resequence_page(conn, page_id)
    box_fit.settle(conn, page_id)
    span = store.end_span(conn, mark)
    conn.commit()
    if body.lines:
        candidates.rematch_page(conn, page_id)
        for s in body.lines:
            training.enqueue(s.id)
    dataset_sync.enqueue(conn.execute('SELECT job_id FROM pages WHERE id = ?', (page_id,)).fetchone()['job_id'])
    return {'elements': [serializers.element_with_lines(conn, s.id) for s in body.elements],
            'lines': [serializers.get_line(conn, s.id) for s in body.lines], 'span': span}


@router.post('/api/pages/{page_id}/delete')
def delete_set(page_id: int, body: SetDelete, conn=Depends(get_db), user: str = Depends(get_user),
               auth: dict = Depends(current_user)):
    """Soft-delete a gathered set of boxes and lines in one go: one request, one span, so
    one undo brings the whole set back. A row a person changed since it was loaded
    refuses the whole set. Boxes keep their lines, as a single delete does."""
    require_role_on(conn, 'page', page_id, auth, 'editor')
    keying.refuse(conn, 'page', page_id, auth)
    element_ids = [r.id for r in body.elements]
    line_ids = [r.id for r in body.lines]
    homes = _take_rows(conn, page_id, user, body.elements, body.lines)
    mark = store.begin_span(conn)
    for i in line_ids:
        conn.execute('UPDATE lines SET deleted = 1 WHERE id = ?', (i,))
        store.log_line(conn, i, user, 'delete')
    for i in element_ids:
        conn.execute('UPDATE elements SET deleted = 1 WHERE id = ?', (i,))
        store.log_element(conn, i, user, 'delete')
    for element_id in {homes[i] for i in line_ids} - set(element_ids):
        geometry.resequence_lines(conn, element_id)
    geometry.refile_lines(conn, page_id)
    geometry.resequence_page(conn, page_id)
    box_fit.settle(conn, page_id)
    span = store.end_span(conn, mark)
    conn.commit()
    if line_ids:
        candidates.rematch_page(conn, page_id)
        for i in line_ids:
            training.enqueue(i)
    dataset_sync.enqueue(conn.execute('SELECT job_id FROM pages WHERE id = ?', (page_id,)).fetchone()['job_id'])
    return {'removed_elements': element_ids, 'removed_lines': line_ids, 'span': span}


class ElementSplit(BaseModel):
    cut_x: float | None = None
    cut_y: float | None = None
    revision: int | None = None


@router.post('/api/elements/{element_id}/split')
def split_element(element_id: int, body: ElementSplit, conn=Depends(get_db),
                  auth: dict = Depends(current_user),
                  user: str = Depends(get_user)):
    """Split an element in two along a horizontal or vertical cut."""
    require_role_on(conn, 'element', element_id, auth, 'editor')
    keying.refuse(conn, 'element', element_id, auth)
    row = conn.execute('SELECT * FROM elements WHERE id = ? AND deleted = 0', (element_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    if (body.cut_x is None) == (body.cut_y is None):
        raise HTTPException(400, 'pass exactly one of cut_x, cut_y')
    store.write_lock(conn)
    require_unchanged(conn, 'element', element_id, body.revision,
                      lambda: serializers.element_with_lines(conn, element_id))
    x0, y0, x1, y1 = json.loads(row['bbox'])
    if body.cut_x is not None:
        if not (x0 < body.cut_x < x1):
            raise HTTPException(400, 'cut must fall inside the box')
        a_bbox, b_bbox = [x0, y0, body.cut_x, y1], [body.cut_x, y0, x1, y1]
        axis, at = 0, body.cut_x
        in_b = lambda poly: geometry.line_center(poly)[0] >= body.cut_x
    else:
        if not (y0 < body.cut_y < y1):
            raise HTTPException(400, 'cut must fall inside the box')
        a_bbox, b_bbox = [x0, y0, x1, body.cut_y], [x0, body.cut_y, x1, y1]
        axis, at = 1, body.cut_y
        in_b = lambda poly: geometry.line_center(poly)[1] >= body.cut_y
    # An outline is cut along the same line, and each half's box is what is left of it.
    ring = json.loads(row['polygon']) if row['polygon'] else None
    a_ring = b_ring = None
    if ring:
        a_ring, b_ring = geometry.clip_ring(ring, axis, at, False), geometry.clip_ring(ring, axis, at, True)
        if len(a_ring) < 3 or len(b_ring) < 3:
            raise HTTPException(400, 'cut must fall inside the outline')
        a_bbox, b_bbox = geometry.ring_bounds(a_ring), geometry.ring_bounds(b_ring)
    store.ensure_origin(conn, 'element', element_id, user)
    lines = conn.execute('SELECT id, polygon FROM lines WHERE element_id = ? AND deleted = 0',
                         (element_id,)).fetchall()
    for ln in lines:
        if in_b(json.loads(ln['polygon'])):
            store.ensure_origin(conn, 'line', ln['id'], user)
    mark = store.begin_span(conn)
    # Half B inherits A's already-resolved class and review; keep A as the original id so
    # its crop cache and history stay attached. lines_bbox is set to the new geometry on
    # both so phase_relines does not treat them stale and wipe the reassigned lines.
    cur = conn.execute(
        'INSERT INTO elements (page_id, order_idx, class_name, raw_class_name, bbox, conf, kind, checked, lines_bbox, '
        'polygon) VALUES (?,?,?,?,?,?,?,?,?,?)',
        (row['page_id'], row['order_idx'] + 1, row['class_name'], row['raw_class_name'], json.dumps(b_bbox),
         row['conf'], row['kind'], row['checked'], json.dumps(b_bbox), json.dumps(b_ring) if b_ring else None))
    b_id = cur.lastrowid
    conn.execute('UPDATE elements SET bbox = ?, lines_bbox = ?, polygon = ? WHERE id = ?',
                 (json.dumps(a_bbox), json.dumps(a_bbox), json.dumps(a_ring) if a_ring else None, element_id))
    caches.drop_element_crop(conn, element_id)
    moved = []
    for ln in lines:
        if in_b(json.loads(ln['polygon'])):
            conn.execute('UPDATE lines SET element_id = ? WHERE id = ?', (b_id, ln['id']))
            moved.append(ln['id'])
    geometry.resequence_lines(conn, element_id)
    geometry.resequence_lines(conn, b_id)
    store.log_element(conn, element_id, user, 'update')
    store.log_element(conn, b_id, user, 'create')
    for lid in moved:
        store.log_line(conn, lid, user, 'update')
    geometry.resequence_page(conn, row['page_id'])
    box_fit.settle(conn, row['page_id'])
    span = store.end_span(conn, mark)
    conn.commit()
    _sync_element_job(conn, element_id)
    return {'elements': [serializers.element_with_lines(conn, element_id),
                         serializers.element_with_lines(conn, b_id)],
            'span': span}


class ElementMerge(BaseModel):
    ids: list[int]
    # The revision each was loaded at; one a person changed since refuses the merge.
    revisions: dict[int, int] | None = None


@router.post('/api/elements/merge')
def merge_elements(body: ElementMerge, conn=Depends(get_db), user: str = Depends(get_user),
                   auth: dict = Depends(current_user)):
    """Merge several elements into one, keeping their lines in reading order."""
    ids = list(dict.fromkeys(body.ids))
    for eid in ids:
        require_role_on(conn, 'element', eid, auth, 'editor')
        keying.refuse(conn, 'element', eid, auth)
    if len(ids) < 2:
        raise HTTPException(400, 'merge needs at least two elements')
    rows = [conn.execute('SELECT * FROM elements WHERE id = ? AND deleted = 0', (i,)).fetchone()
            for i in ids]
    if any(r is None for r in rows):
        raise HTTPException(404)
    if len({r['page_id'] for r in rows}) != 1:
        raise HTTPException(400, 'elements must share a page')
    store.write_lock(conn)
    for eid in ids:
        require_unchanged(conn, 'element', eid, (body.revisions or {}).get(eid),
                          lambda eid=eid: serializers.element_with_lines(conn, eid))
    # Keep the first in reading order; union every box into it and reparent all lines.
    keep = min(rows, key=lambda r: r['order_idx'])
    for r in rows:
        store.ensure_origin(conn, 'element', r['id'], user)
        if r['id'] != keep['id']:
            for ln in conn.execute('SELECT id FROM lines WHERE element_id = ? AND deleted = 0', (r['id'],)):
                store.ensure_origin(conn, 'line', ln['id'], user)
    mark = store.begin_span(conn)
    boxes = [json.loads(r['bbox']) for r in rows]
    union = [min(b[0] for b in boxes), min(b[1] for b in boxes),
             max(b[2] for b in boxes), max(b[3] for b in boxes)]
    rings = [json.loads(r['polygon']) if r['polygon'] else geometry.bbox_ring(json.loads(r['bbox'])) for r in rows]
    # Outlines merge into the convex outline around them all, which never cuts one off.
    merged = geometry.hull([p for ring in rings for p in ring]) if any(r['polygon'] for r in rows) else None
    conn.execute('UPDATE elements SET bbox = ?, lines_bbox = ?, polygon = ? WHERE id = ?',
                 (json.dumps(union), json.dumps(union), json.dumps(merged) if merged else None, keep['id']))
    caches.drop_element_crop(conn, keep['id'])
    moved = []
    for r in rows:
        if r['id'] == keep['id']:
            continue
        moved += [ln['id'] for ln in conn.execute(
            'SELECT id FROM lines WHERE element_id = ? AND deleted = 0', (r['id'],))]
        conn.execute('UPDATE lines SET element_id = ? WHERE element_id = ? AND deleted = 0',
                     (keep['id'], r['id']))
        conn.execute('UPDATE elements SET deleted = 1 WHERE id = ?', (r['id'],))
        store.log_element(conn, r['id'], user, 'delete')
    geometry.resequence_lines(conn, keep['id'])
    store.log_element(conn, keep['id'], user, 'update')
    for lid in moved:
        store.log_line(conn, lid, user, 'update')
    geometry.resequence_page(conn, keep['page_id'])
    box_fit.settle(conn, keep['page_id'])
    span = store.end_span(conn, mark)
    conn.commit()
    _sync_element_job(conn, keep['id'])
    return {**serializers.element_with_lines(conn, keep['id']), 'span': span}


@router.get('/api/elements/{element_id}/revisions')
def element_revisions(element_id: int, conn=Depends(get_db), auth: dict = Depends(current_user)):
    """One element's change history, newest first."""
    require_element_access(conn, element_id, auth)
    rows = conn.execute(
        'SELECT id, author, action, snapshot, created_at FROM revisions '
        "WHERE target_type = 'element' AND target_id = ? ORDER BY id DESC", (element_id,)).fetchall()
    return [{'id': r['id'], 'author': r['author'], 'action': r['action'],
             'created_at': r['created_at'], 'snapshot': json.loads(r['snapshot'])} for r in rows]


@router.get('/api/elements/{element_id}/crop')
def element_crop(element_id: int, conn=Depends(get_db), auth: dict = Depends(current_user)):
    """The cropped element image the viewer shows."""
    require_element_access(conn, element_id, auth)
    # Callers append ?b=<bbox> to bust the immutable cache after a geometry edit;
    # it is part of the URL identity only, so nothing here reads it.
    row = conn.execute(
        'SELECT e.bbox, p.source_file, p.job_id FROM elements e JOIN pages p ON e.page_id = p.id WHERE e.id = ?',
        (element_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    cache = caches.element_crop_path(row['job_id'], element_id, row['bbox'])
    if not cache.exists():
        if not Path(row['source_file']).exists():
            raise HTTPException(404, 'source image missing')
        cache.parent.mkdir(parents=True, exist_ok=True)
        bbox = json.loads(row['bbox'])
        with Image.open(row['source_file']) as img:
            img = img.convert('RGB')
            crop = img.crop((round(bbox[0] * img.width), round(bbox[1] * img.height),
                             round(bbox[2] * img.width), round(bbox[3] * img.height)))
            crop.save(cache, quality=90)
        for stale in caches.element_crop_files(row['job_id'], element_id):
            if stale != cache:
                stale.unlink(missing_ok=True)
    return FileResponse(cache, media_type='image/jpeg', headers=IMMUTABLE_CACHE)
