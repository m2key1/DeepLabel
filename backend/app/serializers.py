import json

from app import caches, linecrop, noodles, registry, store


# Every editable row carries `revision`, the newest revision id logged for it (0 when
# none): the client hands it back with an edit so a concurrent save can be refused.


def _cutter(conn, page_id: int):
    """How the lines of a page are cut for OCR: a function giving a line row its crop
    recipe and, for one straightened along its centre, where the cut runs on the page."""
    page = conn.execute('SELECT job_id, width, height FROM pages WHERE id = ?', (page_id,)).fetchone()
    noodle = noodles.of_job(conn, page['job_id'])
    recipe = caches.line_crop_recipe(noodle)
    width, height = page['width'], page['height']

    def cut(row) -> dict:
        if not noodle or not width or not height:
            return {'crop_recipe': recipe, 'cut': None}
        found = linecrop.cut([[x * width, y * height] for x, y in json.loads(row['polygon'])], row['orientation'])
        if found is not None:
            for ring in ('outline', 'centre'):
                found[ring] = [[round(x / width, 5), round(y / height, 5)] for x, y in found[ring]]
        return {'crop_recipe': recipe, 'cut': found}
    return cut


def line_dict(row, revision: int, text_author: str, cut: dict) -> dict:
    return {'id': row['id'], 'element_id': row['element_id'], 'order_idx': row['order_idx'],
            'polygon': json.loads(row['polygon']),
            'text': row['text'], 'corrected_text': row['corrected_text'],
            # Who wrote the correction, so the client can tell a person's typing from a
            # machine's fill-in (store.MACHINE_AUTHORS) - the eraser spares only the former.
            'corrected_by': row['corrected_by'], 'confidence': row['confidence'],
            'conf_profile': json.loads(row['conf_profile']) if row['conf_profile'] else None,
            'orientation': row['orientation'], 'needs_ocr': bool(row['needs_ocr']),
            'checked': bool(row['checked']),
            # Who settled it, and how many language models agreed on the text - what the
            # viewer sorts and filters by, and what keeps a machine check distinguishable.
            'check_source': row['check_source'], 'llm_agree_count': row['llm_agree_count'],
            # How the crop is cut. The browser keeps a crop for a year, so its URL has to
            # carry this: a client cannot know when the server starts cutting them another way.
            # `cut` is where a straightened line's crop runs on the page.
            **cut,
            'text_author': text_author,
            'revision': revision}


def get_line(conn, line_id: int) -> dict:
    row = conn.execute('SELECT * FROM lines WHERE id = ?', (line_id,)).fetchone()
    page = conn.execute('SELECT page_id FROM elements WHERE id = ?', (row['element_id'],)).fetchone()
    return line_dict(row, store.latest_revision(conn, 'line', line_id),
                     registry.line_readers(conn, [line_id])[line_id], _cutter(conn, page['page_id'])(row))


def region_dict(row, names: dict, revision: int) -> dict:
    """`names` maps the job's class ids to names (store.job_class_names). A class removed
    from the job (soft-deleted regions still carry its id) falls back to the numeric id."""
    return {'id': row['id'], 'order_idx': row['order_idx'], 'class_id': row['class_id'],
            'class_name': names.get(row['class_id'], str(row['class_id'])),
            'points': json.loads(row['points']), 'holes': json.loads(row['holes']),
            'kind': row['kind'], 'checked': bool(row['checked']), 'revision': revision}


def get_region(conn, region_id: int) -> dict:
    row = conn.execute(
        'SELECT r.*, p.job_id FROM regions r JOIN pages p ON r.page_id = p.id WHERE r.id = ?',
        (region_id,)).fetchone()
    return region_dict(row, store.job_class_names(conn, row['job_id']),
                       store.latest_revision(conn, 'region', region_id))


def element_payload(row, lines: list, revision: int) -> dict:
    return {'id': row['id'], 'order_idx': row['order_idx'], 'class_name': row['class_name'],
            'raw_class_name': row['raw_class_name'], 'bbox': json.loads(row['bbox']),
            'conf': row['conf'], 'kind': row['kind'], 'checked': bool(row['checked']),
            'polygon': json.loads(row['polygon']) if row['polygon'] else None,
            'lines': lines, 'revision': revision}


def lines_by_element(conn, page_id: int, seen=None) -> dict[int, list[dict]]:
    """Every live line on a page, grouped by element_id in one batched pass."""
    rows = conn.execute(
        'SELECT l.* FROM lines l JOIN elements e ON l.element_id = e.id '
        'WHERE e.page_id = ? AND e.deleted = 0 AND l.deleted = 0 '
        'ORDER BY l.element_id, l.order_idx', (page_id,)).fetchall()
    ids = [r['id'] for r in rows]
    revisions = store.latest_revisions(conn, 'line', ids)
    authors = registry.line_readers(conn, ids)
    cut = _cutter(conn, page_id)
    grouped: dict[int, list[dict]] = {}
    for row in rows:
        line = line_dict(row, revisions[row['id']], authors[row['id']], cut(row))
        grouped.setdefault(row['element_id'], []).append(seen(line) if seen else line)
    return grouped


def lines_of_element(conn, element_id: int, seen=None) -> list[dict]:
    """The element's live lines; `seen` is how the person asking sees them (keying.lens)."""
    rows = conn.execute('SELECT * FROM lines WHERE element_id = ? AND deleted = 0 ORDER BY order_idx',
                        (element_id,)).fetchall()
    ids = [r['id'] for r in rows]
    revisions = store.latest_revisions(conn, 'line', ids)
    authors = registry.line_readers(conn, ids)
    page = conn.execute('SELECT page_id FROM elements WHERE id = ?', (element_id,)).fetchone()
    cut = _cutter(conn, page['page_id']) if page else None
    lines = [line_dict(r, revisions[r['id']], authors[r['id']], cut(r)) for r in rows]
    return [seen(line) for line in lines] if seen else lines


def element_with_lines(conn, element_id: int) -> dict:
    row = conn.execute('SELECT * FROM elements WHERE id = ?', (element_id,)).fetchone()
    return element_payload(row, lines_of_element(conn, element_id),
                           store.latest_revision(conn, 'element', element_id))
