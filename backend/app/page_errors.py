import sqlite3

from app import caches, store
from app.scoring import summed_errors

# How far the OCR fell from what people settled on, page by page: the lines a person or a
# matched transcription checked, that a model read. An imported text was never read, and would
# count as read without an error; a reading always has a confidence, or found nothing.
_SCORED = ("l.checked = 1 AND l.deleted = 0 AND e.deleted = 0 AND e.kind != 'container' "
           "AND COALESCE(l.check_source, '') != 'llm' AND (l.confidence IS NOT NULL OR l.text = '')")

# Few enough that other writers are not kept waiting while a dataset is counted for the first time.
_BATCH = 50
BUSY_MS = 500


def bring_up_to_date(conn: sqlite3.Connection, job_id: str) -> bool:
    """Counts the pages whose stored figures a change threw away (store.PAGE_ERRORS_LAPSE), and
    says whether every page has one. Counted under the write lock, so that no edit lands between
    reading a page and storing its figures; a database too busy to give it is left for later."""
    missing = [r['id'] for r in conn.execute(
        'SELECT p.id FROM pages p LEFT JOIN page_errors pe ON pe.page_id = p.id '
        'WHERE p.job_id = ? AND pe.page_id IS NULL', (job_id,))]
    if not missing:
        return True
    patience = conn.execute('PRAGMA busy_timeout').fetchone()[0]
    conn.execute(f'PRAGMA busy_timeout = {BUSY_MS}')
    try:
        for start in range(0, len(missing), _BATCH):
            store.write_lock(conn)
            _count(conn, missing[start:start + _BATCH])
            conn.commit()
    except sqlite3.OperationalError as e:
        conn.rollback()
        if 'locked' not in str(e):
            raise
        return False
    finally:
        conn.execute(f'PRAGMA busy_timeout = {patience}')
    return True


def _count(conn: sqlite3.Connection, page_ids: list[int]) -> None:
    marks = ','.join('?' * len(page_ids))
    read: dict[int, tuple[list[str], list[str]]] = {page_id: ([], []) for page_id in page_ids}
    for row in conn.execute(
            'SELECT e.page_id, COALESCE(l.corrected_text, l.text) settled, l.text '
            f'FROM lines l JOIN elements e ON e.id = l.element_id WHERE e.page_id IN ({marks}) AND {_SCORED}',
            page_ids):
        references, hypotheses = read[row['page_id']]
        references.append(row['settled'])
        hypotheses.append(row['text'])
    conn.executemany(
        'INSERT OR REPLACE INTO page_errors (page_id, lines, char_errors, chars, word_errors, words) '
        'SELECT id, ?, ?, ?, ?, ? FROM pages WHERE id = ?',
        [(len(refs), *(summed_errors(refs, hyps) if refs else (0, 0, 0, 0)), page_id)
         for page_id, (refs, hyps) in read.items()])


def of_dataset(conn: sqlite3.Connection, job_id: str) -> dict | None:
    """The dataset's CER and WER over every scored line, or None before there is one."""
    if not bring_up_to_date(conn, job_id):
        return None
    row = conn.execute(
        'SELECT SUM(pe.lines) lines, SUM(pe.char_errors) char_errors, SUM(pe.chars) chars, '
        'SUM(pe.word_errors) word_errors, SUM(pe.words) words '
        f'FROM pages p JOIN page_errors pe ON pe.page_id = p.id WHERE p.job_id = ? AND {caches.counted_page("p")}',
        (job_id,)).fetchone()
    if not row['chars']:
        return None
    return {'cer': row['char_errors'] / row['chars'],
            'wer': row['word_errors'] / row['words'] if row['words'] else 0.0, 'lines': row['lines']}
