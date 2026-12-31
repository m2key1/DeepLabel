import json
import unicodedata
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, field_validator

from app import (box_fit, caches, candidates, config, dataset_sync, entities, geometry, keying, linecrop, noodles, serializers,
                 store, training)
from app.deps import (IMMUTABLE_CACHE, current_user, get_db, get_user, job_of, require_job_role,
                      require_line_access, require_page_access, require_role_on, require_unchanged, role_on_job,
                      role_reaches)

router = APIRouter(tags=['lines'])


def decomposed(text: str | None) -> str | None:
    """Stored the way the model reads and writes it, whatever keyboard typed it."""
    return None if text is None else unicodedata.normalize('NFD', text)


class LinePatch(BaseModel):
    corrected_text: str | None = None
    checked: bool | None = None
    # A keyer's own tick that they are done with the line (#232); no check.
    keyer_done: bool | None = None
    polygon: list[list[float]] | None = None
    orientation: int | None = None
    # The revision the client loaded; refused with 409 if someone saved since.
    revision: int | None = None
    # The text was taken from a reading on offer, so a typed correction it displaces is
    # offered back under the person's name rather than lost.
    from_reading: bool = False

    _decomposed = field_validator('corrected_text')(decomposed)


@router.patch('/api/lines/{line_id}')
def patch_line(line_id: int, body: LinePatch, conn=Depends(get_db), user: str = Depends(get_user),
               auth: dict = Depends(current_user)):
    """Correct a line's text, geometry, orientation or reviewed flag."""
    require_role_on(conn, 'line', line_id, auth, 'editor')
    page_id = keying.page_of(conn, 'line', line_id)
    if keying.role(conn, page_id, auth['username']):
        return _key(conn, page_id, line_id, body, auth)
    if body.keyer_done is not None:
        raise HTTPException(400, 'Only a keyer of the page ticks its lines as done')
    row = line_row(conn, line_id)
    if row is None:
        raise HTTPException(404)
    store.write_lock(conn)
    require_unchanged(conn, 'line', line_id, body.revision, lambda: serializers.get_line(conn, line_id))
    store.ensure_origin(conn, 'line', line_id, user)
    mark = store.begin_span(conn)
    fields = body.model_fields_set
    if 'corrected_text' in fields:
        _write_text(conn, row, line_id, body.corrected_text, bool(body.checked), user, body.from_reading)
    elif body.checked is not None:
        store.check_line_as_person(conn, line_id, body.checked)
    reshaped = 'polygon' in fields and body.polygon is not None
    if reshaped:
        reshape_line(conn, line_id, row, body.polygon)
    if body.orientation is not None:
        conn.execute('UPDATE lines SET orientation = ? WHERE id = ?',
                     (int(body.orientation) % 360, line_id))
    if body.checked is True:
        conn.execute('UPDATE lines SET needs_ocr = 0 WHERE id = ?', (line_id,))  # review cancels re-OCR
    store.log_line(conn, line_id, user, 'update')
    if reshaped:
        geometry.resequence_lines(conn, row['element_id'])
        if geometry.refile_lines(conn, row['page_id'], only={line_id}):
            geometry.resequence_page(conn, row['page_id'])
        box_fit.settle(conn, row['page_id'])
    span = store.end_span(conn, mark)
    conn.commit()
    if reshaped:
        _settle_pool(conn, row['element_id'])
    # Checking, editing or reshaping all change the training pair (or whether there is one).
    training.enqueue(line_id)
    return {**serializers.get_line(conn, line_id), 'span': span}


def reshape_line(conn, line_id: int, row, polygon: list) -> None:
    """A line given a new outline by hand. A reshape is usually a box tweak over the same
    characters, so its read and correction are kept; the user re-OCRs explicitly if it now
    covers different text. An untouched line of a job that OCRs is read again by the batch
    worker - only on a reshape: a rotate is a display override, not new content. Refiling
    and reordering are the caller's, which may be moving several lines at once."""
    conn.execute('UPDATE lines SET polygon = ? WHERE id = ?',
                 (json.dumps(geometry.valid_polygon(polygon)), line_id))
    caches.drop_line_crop(conn, line_id)
    if row['run_ocr'] and not row['checked'] and row['corrected_text'] is None:
        conn.execute('UPDATE lines SET needs_ocr = 1 WHERE id = ?', (line_id,))


def _key(conn, page_id: int, line_id: int, body: LinePatch, auth: dict) -> dict:
    """A keyer's save (#37): their text and their tick alone, kept apart from the line and shown to them. Locked
    before it looks, so it cannot land after the other keyer's hand-in has compared the page."""
    store.write_lock(conn)
    if body.polygon is not None or body.orientation is not None or body.checked:
        keying.refuse(conn, 'page', page_id, auth)
    if keying.role(conn, page_id, auth['username']) == 'keyed':
        raise HTTPException(403, keying.KEYED)
    if 'corrected_text' in body.model_fields_set:
        keying.type_text(conn, line_id, auth['username'], body.corrected_text)
    # As with a check, new text is not done with unless the save says so.
    if body.keyer_done is not None or 'corrected_text' in body.model_fields_set:
        keying.tick(conn, line_id, auth['username'], bool(body.keyer_done))
    conn.commit()
    return keying.lens(conn, page_id, auth['username'])(serializers.get_line(conn, line_id))


def _write_text(conn, row, line_id: int, text: str | None, checked: bool, user: str,
                from_reading: bool = False) -> None:
    """A check is given to one text, so new text - typed, taken from a reading, or the
    OCR text a revert restores - is unchecked unless the call checks it as well."""
    old_display = entities.display_text(row['corrected_text'], row['text'])
    new_display = entities.display_text(text, row['text'])
    if from_reading or text is None:
        _offer_displaced_correction(conn, row, line_id, text)
    conn.execute('UPDATE lines SET corrected_text = ?, corrected_by = ?, needs_ocr = 0 WHERE id = ?',
                 (text, user if text is not None else None, line_id))
    store.check_line_as_person(conn, line_id, checked)
    entities.realign_line_entities(conn, line_id, old_display, new_display)


MAX_TEXTS_PER_REQUEST = 5000
TEXT_WRITE_CHUNK = 200


class LineText(BaseModel):
    id: int
    text: str
    checked: bool = False
    revision: int | None = None

    _decomposed = field_validator('text')(decomposed)


@router.post('/api/lines/texts')
def set_texts(body: list[LineText], conn=Depends(get_db), user: str = Depends(get_user),
              auth: dict = Depends(current_user)):
    """Correct many lines in one request, each as a single edit would. A line that cannot
    be written is listed with the reason, and the rest are written."""
    if len(body) > MAX_TEXTS_PER_REQUEST:
        raise HTTPException(413, f'at most {MAX_TEXTS_PER_REQUEST} lines per request')
    written, failed = [], []
    for start in range(0, len(body), TEXT_WRITE_CHUNK):
        chunk = body[start:start + TEXT_WRITE_CHUNK]
        store.write_lock(conn)
        for item in chunk:
            row = line_row(conn, item.id)
            reason = _unwritable(conn, item, row, auth)
            if reason:
                failed.append({'id': item.id, 'reason': reason})
                continue
            if keying.role(conn, row['page_id'], auth['username']):
                keying.type_text(conn, item.id, auth['username'], item.text)
                written.append(item.id)
                continue
            store.ensure_origin(conn, 'line', item.id, user)
            _write_text(conn, row, item.id, item.text, item.checked, user)
            store.log_line(conn, item.id, user, 'update')
            written.append(item.id)
        conn.commit()
    for line_id in written:
        training.enqueue(line_id)
    return {'written': written, 'failed': failed}


def line_row(conn, line_id: int):
    return conn.execute(
        'SELECT l.element_id, l.order_idx, l.polygon, l.text, l.checked, l.corrected_text, '
        'l.corrected_by, l.deleted, e.page_id, j.run_ocr '
        'FROM lines l JOIN elements e ON l.element_id = e.id JOIN pages p ON e.page_id = p.id '
        'JOIN jobs j ON j.id = p.job_id WHERE l.id = ?', (line_id,)).fetchone()


def _checks(checked: bool | None, with_text: bool) -> bool:
    """Whether a save marks the line checked or unchecked as such. A corrected text left
    unchecked is an edit without a check, which takes any check off with it."""
    return bool(checked) or (checked is False and not with_text)


def _unwritable(conn, item: LineText, row, auth: dict) -> str | None:
    if row is None:
        return 'not found'
    try:
        require_line_access(conn, item.id, auth)
    except HTTPException:
        return 'not found'
    if not role_reaches(role_on_job(conn, job_of(conn, 'line', item.id), auth), 'editor'):
        return 'not permitted: this takes an Editor'
    keyer = keying.role(conn, row['page_id'], auth['username'])
    if keyer == 'keyed':
        return keying.KEYED
    if keyer and item.checked:
        return keying.KEYING_ONLY
    if row['deleted']:
        return 'deleted'
    if item.revision is not None and store.latest_revision(conn, 'line', item.id) != item.revision:
        return f'edited since revision {item.revision}'
    return None


def _offer_displaced_correction(conn, row, line_id: int, taken: str | None) -> None:
    """Taking a reading or reverting to the OCR text must be reversible without retyping, so
    a person's correction either displaces joins the pool under their name. Not a reading
    the line was wearing - that is already on offer under its reader's name - and not the
    models' words, which are nobody's to offer."""
    displaced, author = row['corrected_text'], row['corrected_by']
    if displaced is None or _composed(displaced) in {_composed(taken), _composed(row['text'])}:
        return
    if author is not None and not store.is_person(author):
        return
    on_offer = conn.execute('SELECT 1 FROM candidates WHERE line_id = ? AND text = ? AND dismissed = 0',
                            (line_id, displaced)).fetchone()
    if on_offer is None:
        candidates.add(conn, row['page_id'], author or 'human', displaced, line_id=line_id,
                       polygon=row['polygon'], order_idx=row['order_idx'], checked=bool(row['checked']))


def _composed(text: str | None) -> str | None:
    return None if text is None else unicodedata.normalize('NFC', text)


@router.delete('/api/lines/{line_id}')
def delete_line(line_id: int, revision: int | None = None, conn=Depends(get_db),
                user: str = Depends(get_user), auth: dict = Depends(current_user)):
    """Soft-delete one line. `revision` is the one the client loaded, refused with 409 if
    someone saved since - the same guard as a patch, on the query string since a DELETE
    carries no body."""
    require_role_on(conn, 'line', line_id, auth, 'editor')
    keying.refuse(conn, 'line', line_id, auth)
    row = conn.execute('SELECT element_id FROM lines WHERE id = ?', (line_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    store.write_lock(conn)
    require_unchanged(conn, 'line', line_id, revision, lambda: serializers.get_line(conn, line_id))
    store.ensure_origin(conn, 'line', line_id, user)
    mark = store.begin_span(conn)
    conn.execute('UPDATE lines SET deleted = 1 WHERE id = ?', (line_id,))
    store.log_line(conn, line_id, user, 'delete')
    geometry.resequence_lines(conn, row['element_id'])
    box_fit.settle(conn, page_of(conn, row['element_id']))
    span = store.end_span(conn, mark)
    conn.commit()
    _settle_pool(conn, row['element_id'])
    training.enqueue(line_id)  # drop its training pair
    return {'id': line_id, 'deleted': True, 'span': span,
            'revision': store.latest_revision(conn, 'line', line_id)}


@router.post('/api/lines/{line_id}/reocr')
def reocr_line(line_id: int, conn=Depends(get_db), _user: str = Depends(get_user),
               auth: dict = Depends(current_user)):
    """Manually flag one line for re-OCR; the batch worker re-queues its job on the usual
    cadence and the OCR phase re-reads it (old text stays until the fresh read lands). A
    checked line that reads as its recognition is checked no longer: the new reading takes
    its place, and a sign-off of its page goes with the check (#156)."""
    require_line_access(conn, line_id, auth)
    keying.refuse(conn, 'line', line_id, auth)
    row = conn.execute(
        'SELECT l.id, l.checked, l.corrected_text, p.job_id FROM lines l JOIN elements e ON l.element_id = e.id '
        'JOIN pages p ON e.page_id = p.id WHERE l.id = ? AND l.deleted = 0', (line_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    # Single-line re-OCR is Editor and up (an unchecked line or a single checked line
    # follows the same rule as editing it: an uncorrected checked line loses its check).
    require_job_role(conn, row['job_id'], auth, 'editor')
    if row['checked'] and row['corrected_text'] is None:
        conn.execute('UPDATE lines SET needs_ocr = 1, checked = 0, check_source = NULL WHERE id = ?', (line_id,))
        store.log_line(conn, line_id, _user, 'update')
    else:
        conn.execute('UPDATE lines SET needs_ocr = 1 WHERE id = ?', (line_id,))
    store.enable_ocr_phase(conn, row['job_id'])
    conn.commit()
    return serializers.get_line(conn, line_id)


class LineSplit(BaseModel):
    cut_x: float | None = None
    cut_y: float | None = None
    cut_line: list[list[float]] | None = None  # two points; the line through them is the cut
    revision: int | None = None


@router.post('/api/lines/{line_id}/split')
def split_line(line_id: int, body: LineSplit, conn=Depends(get_db), user: str = Depends(get_user),
               auth: dict = Depends(current_user)):
    """Split a line in two: along a drawn cut line, or at an axis-aligned position. A quad
    stays two quads; a polygon line is cut wherever the cut crosses it."""
    require_role_on(conn, 'line', line_id, auth, 'editor')
    keying.refuse(conn, 'line', line_id, auth)
    row = conn.execute('SELECT * FROM lines WHERE id = ? AND deleted = 0', (line_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    cuts = [c for c in (body.cut_x, body.cut_y, body.cut_line) if c is not None]
    if len(cuts) != 1:
        raise HTTPException(400, 'pass exactly one of cut_x, cut_y, cut_line')
    if body.cut_line is not None and (len(body.cut_line) != 2 or any(len(p) != 2 for p in body.cut_line)):
        raise HTTPException(400, 'cut_line must be two [x, y] points')
    store.write_lock(conn)
    require_unchanged(conn, 'line', line_id, body.revision, lambda: serializers.get_line(conn, line_id))
    poly = json.loads(row['polygon'])
    thin = False
    if len(poly) != 4:
        first, second = geometry.split_polygon(poly, *_cut_through(body))
    elif body.cut_line is not None:
        first, second = geometry.split_quad(poly, body.cut_line[0], body.cut_line[1])
    elif body.cut_x is not None:
        tl, tr, br, bl = poly
        # vertical cut: intersect top (tl-tr) and bottom (bl-br) edges
        p1, p2 = geometry.edge_at(tl, tr, 0, body.cut_x), geometry.edge_at(bl, br, 0, body.cut_x)
        if p1 is None or p2 is None:
            raise HTTPException(400, 'cut must fall inside the line')
        first, second = [tl, p1, p2, bl], [p1, tr, br, p2]
        thin = min(p1[0] - tl[0], tr[0] - p1[0]) < 0.003
    else:
        tl, tr, br, bl = poly
        # horizontal cut: intersect left (tl-bl) and right (tr-br) edges
        p1, p2 = geometry.edge_at(tl, bl, 1, body.cut_y), geometry.edge_at(tr, br, 1, body.cut_y)
        if p1 is None or p2 is None:
            raise HTTPException(400, 'cut must fall inside the line')
        first, second = [tl, tr, p2, p1], [p1, p2, br, bl]
        thin = min(p1[1] - tl[1], bl[1] - p1[1]) < 0.003
    if thin:
        raise HTTPException(400, 'split would make a sliver')
    store.ensure_origin(conn, 'line', line_id, user)
    mark = store.begin_span(conn)
    # The correction described the un-split line, so it no longer applies to either half -
    # it goes to the page's pool, where it stays offered on whichever half it overlaps.
    candidates.capture_line(conn, line_id)
    conn.execute('UPDATE lines SET polygon = ?, text = NULL, corrected_text = NULL, corrected_by = NULL, '
                 'confidence = NULL, conf_profile = NULL, checked = 0, check_source = NULL, '
                 'ocr_model_id = NULL, ocr_run_at = NULL, by_hand = 1 WHERE id = ?',
                 (json.dumps(first), line_id))
    caches.drop_line_crop(conn, line_id)  # the loupe would otherwise keep showing the whole line
    cur = conn.execute('INSERT INTO lines (element_id, order_idx, polygon, by_hand) VALUES (?,?,?,1)',
                       (row['element_id'], row['order_idx'], json.dumps(second)))
    geometry.resequence_lines(conn, row['element_id'])
    store.log_line(conn, line_id, user, 'update')
    store.log_line(conn, cur.lastrowid, user, 'create')
    box_fit.settle(conn, page_of(conn, row['element_id']))
    span = store.end_span(conn, mark)
    conn.commit()
    _settle_pool(conn, row['element_id'])
    return {'lines': [serializers.get_line(conn, line_id), serializers.get_line(conn, cur.lastrowid)],
            'span': span}


def _cut_through(body: LineSplit) -> list:
    """Two points on the cut, whichever way it was given."""
    if body.cut_line is not None:
        return body.cut_line
    if body.cut_x is not None:
        return [[body.cut_x, 0], [body.cut_x, 1]]
    return [[0, body.cut_y], [1, body.cut_y]]


class LineMerge(BaseModel):
    ids: list[int]
    # The revision each was loaded at; one a person changed since refuses the merge.
    revisions: dict[int, int] | None = None


@router.post('/api/lines/merge')
def merge_lines(body: LineMerge, conn=Depends(get_db), user: str = Depends(get_user),
                auth: dict = Depends(current_user)):
    """Merge adjacent lines into one."""
    ids = list(dict.fromkeys(body.ids))
    for lid in ids:
        require_role_on(conn, 'line', lid, auth, 'editor')
        keying.refuse(conn, 'line', lid, auth)
    if len(ids) < 2:
        raise HTTPException(400, 'merge needs at least two lines')
    rows = [conn.execute('SELECT * FROM lines WHERE id = ? AND deleted = 0', (i,)).fetchone()
            for i in ids]
    if any(r is None for r in rows):
        raise HTTPException(404)
    if len({r['element_id'] for r in rows}) != 1:
        raise HTTPException(400, 'lines must share an element')
    store.write_lock(conn)
    for lid in ids:
        require_unchanged(conn, 'line', lid, (body.revisions or {}).get(lid),
                          lambda lid=lid: serializers.get_line(conn, lid))
    for row in rows:
        store.ensure_origin(conn, 'line', row['id'], user)
    mark = store.begin_span(conn)
    for row in rows:
        candidates.capture_line(conn, row['id'])
    polys = [json.loads(r['polygon']) for r in rows]
    # Keep the topmost line's id, and read the direction the text runs off it so the
    # merged outline starts at its top left. The outline is the hull of every corner, or in
    # a dataset on Noodles the pieces of one row joined along their bend.
    order = sorted(range(len(rows)), key=lambda i: geometry.poly_key(polys[i]))
    keep = rows[order[0]]
    lead = polys[order[0]]
    merged = geometry.line_hull([p for poly in polys for p in poly],
                                reading=(lead[1][0] - lead[0][0], lead[1][1] - lead[0][1]))
    page = conn.execute('SELECT p.job_id, p.width, p.height FROM pages p JOIN elements e ON e.page_id = p.id '
                        'WHERE e.id = ?', (keep['element_id'],)).fetchone()
    if noodles.of_job(conn, page['job_id']) and page['width'] and page['height']:
        size = page['width'], page['height']
        row = noodles.joined([[[x * size[0], y * size[1]] for x, y in poly] for poly in polys])
        if len(row) == 1:
            merged = [[x / size[0], y / size[1]] for x, y in row[0]]
    conn.execute('UPDATE lines SET polygon = ?, text = NULL, corrected_text = NULL, corrected_by = NULL, '
                 'confidence = NULL, conf_profile = NULL, checked = 0, check_source = NULL, '
                 'ocr_model_id = NULL, ocr_run_at = NULL, by_hand = 1 WHERE id = ?',
                 (json.dumps(merged), keep['id']))
    caches.drop_line_crop(conn, keep['id'])
    for r in rows:
        if r['id'] != keep['id']:
            conn.execute('UPDATE lines SET deleted = 1 WHERE id = ?', (r['id'],))
            store.log_line(conn, r['id'], user, 'delete')
    geometry.resequence_lines(conn, keep['element_id'])
    store.log_line(conn, keep['id'], user, 'update')
    box_fit.settle(conn, page_of(conn, keep['element_id']))
    span = store.end_span(conn, mark)
    # The merged line starts with no readings of its own - half-readings joined would be
    # guesswork - so the halves' are set aside under this edit. No model is asked again:
    # it reads the page image, which a merge does not change.
    candidates.set_aside_readings(conn, [r['id'] for r in rows], span['to'])
    conn.commit()
    _settle_pool(conn, keep['element_id'])
    return {**serializers.get_line(conn, keep['id']), 'span': span}


def _element_at(conn, page_id: int, cx: float, cy: float) -> int | None:
    """Id of the smallest content element containing the point, over live rows."""
    boxes = conn.execute(
        "SELECT id, bbox FROM elements WHERE page_id = ? AND kind = 'content' AND deleted = 0",
        (page_id,)).fetchall()
    i = geometry.smallest_box_at([json.loads(b['bbox']) for b in boxes], cx, cy)
    return None if i is None else boxes[i]['id']


def page_of(conn, element_id: int) -> int:
    return conn.execute('SELECT page_id FROM elements WHERE id = ?', (element_id,)).fetchone()['page_id']


def _settle_pool(conn, element_id: int) -> int:
    """Which readings have a home changes the moment a line is drawn, reshaped or thrown
    away, so the pool is put right as part of the edit rather than on the next run. It is
    cheap where there is nothing to do: two releases and a look for anything homeless.
    Returns the page it settled."""
    page_id = page_of(conn, element_id)
    candidates.rematch_page(conn, page_id)
    page = conn.execute('SELECT job_id, fit_boxes FROM pages WHERE id = ?', (page_id,)).fetchone()
    if page['fit_boxes']:
        dataset_sync.enqueue(page['job_id'])
    return page_id


def _orphan_element(conn, page_id: int, poly: list, user: str) -> int:
    """A kind='orphan' bucket for a line outside every content element - any the page
    has, else a new one spanning the polygon. Which bucket it is read from is settled
    afterwards, by resequence_page."""
    row = conn.execute(
        "SELECT id FROM elements WHERE page_id = ? AND kind = 'orphan' AND deleted = 0", (page_id,)).fetchone()
    if row is not None:
        return row['id']
    xs = [p[0] for p in poly]
    ys = [p[1] for p in poly]
    order_idx = conn.execute(
        'SELECT COALESCE(MAX(order_idx), -1) + 1 n FROM elements WHERE page_id = ?', (page_id,)).fetchone()['n']
    cur = conn.execute(
        'INSERT INTO elements (page_id, order_idx, class_name, bbox, conf, kind, lines_bbox) '
        'VALUES (?,?,?,?,?,?,?)',
        (page_id, order_idx, 'Unassigned', json.dumps([min(xs), min(ys), max(xs), max(ys)]),
         None, 'orphan', json.dumps([min(xs), min(ys), max(xs), max(ys)])))
    store.log_element(conn, cur.lastrowid, user, 'create')
    return cur.lastrowid


class LineCreate(BaseModel):
    polygon: list[list[float]]


@router.post('/api/pages/{page_id}/lines')
def create_line(page_id: int, body: LineCreate, conn=Depends(get_db), user: str = Depends(get_user),
                auth: dict = Depends(current_user)):
    """Add a hand-drawn line to a page."""
    require_role_on(conn, 'page', page_id, auth, 'editor')
    keying.refuse(conn, 'page', page_id, auth)
    page = conn.execute('SELECT deleted FROM pages WHERE id = ?', (page_id,)).fetchone()
    if page is None:
        raise HTTPException(404)
    if page['deleted']:
        raise HTTPException(409, 'page is deleted')
    poly = geometry.valid_polygon(body.polygon)
    cx = sum(p[0] for p in poly) / len(poly)
    cy = sum(p[1] for p in poly) / len(poly)
    mark = store.begin_span(conn)
    element_id = _element_at(conn, page_id, cx, cy) or _orphan_element(conn, page_id, poly, user)
    order_idx = conn.execute(
        'SELECT COALESCE(MAX(order_idx), -1) + 1 n FROM lines WHERE element_id = ?', (element_id,)).fetchone()['n']
    cur = conn.execute('INSERT INTO lines (element_id, order_idx, polygon, by_hand) VALUES (?,?,?,1)',
                       (element_id, order_idx, json.dumps(poly)))
    store.log_line(conn, cur.lastrowid, user, 'create')
    geometry.resequence_lines(conn, element_id)
    box_fit.settle(conn, page_id)
    span = store.end_span(conn, mark)
    conn.commit()
    _settle_pool(conn, element_id)
    return {**serializers.get_line(conn, cur.lastrowid), 'span': span}


@router.get('/api/lines/{line_id}/crop')
def line_crop(line_id: int, conn=Depends(get_db), auth: dict = Depends(current_user)):
    """The deskewed line crop the OCR model reads."""
    require_line_access(conn, line_id, auth)
    # The exact image OCR reads. Callers append ?b=<recipe>_<revision> to bust the browser's
    # copy; on disk it is kept under the recipe and the shape it was cut from.
    row = conn.execute(
        'SELECT l.polygon, l.orientation, p.source_file, p.job_id '
        'FROM lines l JOIN elements e ON l.element_id = e.id JOIN pages p ON e.page_id = p.id '
        'WHERE l.id = ?', (line_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    noodle = noodles.of_job(conn, row['job_id'])
    cache = caches.line_crop_path(row['job_id'], line_id, row['polygon'], noodle)
    if not cache.exists():
        if not Path(row['source_file']).exists():
            raise HTTPException(404, 'source image missing')
        cache.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(row['source_file']) as img:
            img = img.convert('RGB')
            poly = [[x * img.width, y * img.height] for x, y in json.loads(row['polygon'])]
            # The deskewed base at orientation 0; the loupe spins the manual orientation
            # on top with CSS, so a rotate needs no refetch. OCR/training bake orientation in.
            out = linecrop.crop_line(img, poly, noodle=noodle)
        if out is None:
            raise HTTPException(422, 'degenerate line polygon')
        out.save(cache, quality=90)
        for stale in caches.line_crop_files(row['job_id'], line_id):
            if stale != cache:
                stale.unlink(missing_ok=True)
    return FileResponse(cache, media_type='image/jpeg', headers=IMMUTABLE_CACHE)
