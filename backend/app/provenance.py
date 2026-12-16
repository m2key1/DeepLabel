from app import store

LIVE_LINES = ('FROM lines l JOIN elements e ON l.element_id = e.id '
              'WHERE e.page_id = ? AND l.deleted = 0 AND e.deleted = 0')


def _model(conn, model_id: int | None) -> dict | None:
    if model_id is None:
        return None
    row = conn.execute('SELECT id, name FROM models WHERE id = ?', (model_id,)).fetchone()
    if row is None:
        return {'id': model_id, 'name': None, 'hash': None}
    weights = conn.execute("SELECT sha256 FROM model_files WHERE model_id = ? AND role = 'weights'",
                           (model_id,)).fetchone()
    return {'id': row['id'], 'name': row['name'], 'hash': weights['sha256'][:7] if weights else None}


def page_provenance(conn, page) -> dict:
    """Which models produced what is on a page, and how much of it people have since done
    by hand: the layout and lines model per page, the OCR model per line."""
    rows = conn.execute(
        'SELECT l.ocr_model_id, COUNT(*) total, COALESCE(SUM(l.by_hand), 0) by_hand, '
        'SUM(CASE WHEN l.text IS NOT NULL THEN 1 ELSE 0 END) read_n, '
        'MAX(CASE WHEN l.text IS NOT NULL THEN l.ocr_run_at END) at, '
        'SUM(CASE WHEN l.corrected_text IS NOT NULL '
        f'AND (l.corrected_by IS NULL OR ({store.person_author_sql("l.corrected_by")})) '
        f'THEN 1 ELSE 0 END) corrected {LIVE_LINES} GROUP BY l.ocr_model_id',
        (page['id'],)).fetchall()
    readers = sorted((r for r in rows if r['read_n']),
                     key=lambda r: (-r['read_n'], r['ocr_model_id'] is not None, r['ocr_model_id'] or 0))

    def stage(name: str) -> dict | None:
        model = _model(conn, page[f'{name}_model_id'])
        return model and {**model, 'at': page[f'{name}_run_at']}

    return {
        'layout': stage('layout'),
        'lines': stage('lines'),
        'lines_total': sum(r['total'] for r in rows),
        'lines_by_hand': sum(r['by_hand'] for r in rows),
        'ocr': [{'model': _model(conn, r['ocr_model_id']), 'lines': r['read_n'], 'at': r['at']} for r in readers],
        'ocr_corrected': sum(r['corrected'] for r in rows),
    }
