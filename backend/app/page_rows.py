import re
import sqlite3
import sys
import threading
import time
import unicodedata

from app import caches, ingest, page_errors, page_types, store

# One row per live page with everything the table shows, pre-aggregated by page_id in CTEs
# so each child table is scanned at most once per dataset instead of via correlated subqueries.
_ROWS = """
WITH el_lines AS (
    SELECT l.element_id,
           COUNT(*) AS total,
           SUM(CASE WHEN l.checked = 0 THEN 1 ELSE 0 END) AS unchecked
      FROM lines l
      JOIN elements e ON e.id = l.element_id
      JOIN pages p ON p.id = e.page_id
     WHERE p.job_id = :job_id AND e.deleted = 0 AND l.deleted = 0
     GROUP BY l.element_id
),
el_stats AS (
    SELECT e.page_id,
           COUNT(*) AS elements_total,
           SUM(CASE WHEN e.checked = 1 OR (COALESCE(el.total, 0) > 0 AND COALESCE(el.unchecked, 0) = 0)
                    THEN 1 ELSE 0 END) AS elements_checked
      FROM elements e
      JOIN pages p ON p.id = e.page_id
      LEFT JOIN el_lines el ON el.element_id = e.id
     WHERE p.job_id = :job_id AND e.deleted = 0 AND e.kind = 'content' AND e.class_name != 'Divider'
     GROUP BY e.page_id
),
line_stats AS (
    SELECT e.page_id,
           SUM(CASE WHEN e.kind != 'container' THEN 1 ELSE 0 END) AS lines_total,
           SUM(CASE WHEN e.kind != 'container' AND l.checked = 1 THEN 1 ELSE 0 END) AS lines_reviewed,
           MIN(l.confidence) AS min_confidence,
           AVG(l.confidence) AS avg_confidence
      FROM lines l
      JOIN elements e ON e.id = l.element_id
      JOIN pages p ON p.id = e.page_id
     WHERE p.job_id = :job_id AND e.deleted = 0 AND l.deleted = 0
     GROUP BY e.page_id
),
llm_stats AS (
    SELECT c.page_id, COUNT(DISTINCT c.llm_model_id) AS llm_models
      FROM candidates c
      JOIN pages p ON p.id = c.page_id
     WHERE p.job_id = :job_id AND c.source = 'llm' AND c.dismissed = 0 AND c.llm_model_id IS NOT NULL
     GROUP BY c.page_id
),
reg_stats AS (
    SELECT r.page_id,
           COUNT(*) AS regions_total,
           SUM(CASE WHEN r.checked = 1 THEN 1 ELSE 0 END) AS regions_checked
      FROM regions r
      JOIN pages p ON p.id = r.page_id
     WHERE p.job_id = :job_id AND r.deleted = 0
     GROUP BY r.page_id
),
assign_stats AS (
    SELECT a.page_id,
           MIN(a.username) AS assignee,
           CASE WHEN COUNT(*) > 1 THEN MAX(a.username) END AS second_assignee,
           MAX(CASE WHEN a.username = :me THEN 1 ELSE 0 END) AS assigned_to_me,
           COUNT(*) AS assignee_count,
           SUM(CASE WHEN a.handed_in_at IS NULL THEN 1 ELSE 0 END) AS open_assignees,
           SUM(CASE WHEN a.handed_in_at IS NOT NULL THEN 1 ELSE 0 END) AS handed_in_count
      FROM page_assignees a
      JOIN pages p ON p.id = a.page_id
     WHERE p.job_id = :job_id
     GROUP BY a.page_id
),
rev_stats AS (
    SELECT r.page_id,
           MAX(CASE WHEN r.state = 'signed_off' THEN 1 ELSE 0 END) AS signed_off,
           MAX(CASE WHEN r.state = 'sent_back' THEN 1 ELSE 0 END) AS sent_back,
           MAX(CASE WHEN r.state = 'sent_back' THEN r.note END) AS review_note
      FROM page_reviews r
      JOIN pages p ON p.id = r.page_id
     WHERE p.job_id = :job_id
     GROUP BY r.page_id
)
SELECT p.id, p.idx, p.filename, p.width, p.height, p.status,
       p.layout_checked, p.lines_checked, p.layout_skipped, p.deleted, p.rotation, p.is_test,
       p.note, p.note_by, p.note_at, p.page_type,
       (p.reference_document IS NOT NULL AND p.reference_anchors > 0) document_match,
       COALESCE(es.elements_total, 0) elements_total,
       COALESCE(es.elements_checked, 0) elements_checked,
       COALESCE(ls.lines_total, 0) lines_total,
       COALESCE(ls.lines_reviewed, 0) lines_reviewed,
       ls.min_confidence min_confidence,
       ls.avg_confidence avg_confidence,
       COALESCE(ll.llm_models, 0) llm_models,
       COALESCE(rs.regions_total, 0) regions_total,
       COALESCE(rs.regions_checked, 0) regions_checked,
       asn.assignee assignee,
       asn.second_assignee second_assignee,
       COALESCE(asn.assigned_to_me, 0) assigned_to_me,
       CASE
           WHEN COALESCE(rv.signed_off, 0) = 1 THEN 'signed_off'
           WHEN COALESCE(asn.open_assignees, 0) = 0
                AND COALESCE(asn.assignee_count, 0) >= CASE WHEN j.double_keying = 1 THEN 2 ELSE 1 END
                THEN 'handed_in'
           WHEN COALESCE(rv.sent_back, 0) = 1 THEN 'sent_back'
           WHEN COALESCE(asn.handed_in_count, 0) > 0 THEN 'partly_handed_in'
       END review,
       rv.review_note review_note,
       CAST(pe.char_errors AS REAL) / NULLIF(pe.chars, 0) cer,
       CAST(pe.word_errors AS REAL) / NULLIF(pe.words, 0) wer,
       COALESCE(pe.lines, 0) scored_lines
  FROM pages p
  JOIN jobs j ON j.id = p.job_id
  LEFT JOIN el_stats es ON es.page_id = p.id
  LEFT JOIN line_stats ls ON ls.page_id = p.id
  LEFT JOIN llm_stats ll ON ll.page_id = p.id
  LEFT JOIN reg_stats rs ON rs.page_id = p.id
  LEFT JOIN assign_stats asn ON asn.page_id = p.id
  LEFT JOIN rev_stats rv ON rv.page_id = p.id
  LEFT JOIN page_errors pe ON pe.page_id = p.id
 WHERE p.job_id = :job_id
"""

# What each chip on the table means, as a condition over the row above. 'all' lists every
# live page, a duplicate upload among them so it can be seen flagged; every other chip is
# about work, which a duplicate never is, and 'deleted' is the only one that looks at
# deleted pages. Written against the names the subquery projects, not against `p.` -
# outside it the alias is gone and only the column names survive.
_WORK = caches.counted_page()
# Line detection went over the page and found no line, and nobody has said what it is: offered
# as blank, never made one.
_FOUND_NOTHING = "page_type IS NULL AND status IN ('lines_done', 'done') AND lines_total = 0"
FILTERS = {
    'all': 'deleted = 0',
    'lines-reviewed': f'{_WORK} AND lines_total > 0 AND lines_reviewed = lines_total',
    'layout-reviewed': f'{_WORK} AND layout_checked = 1',
    'unreviewed-lines': f'{_WORK} AND lines_reviewed < lines_total',
    'layout-unchecked': f'{_WORK} AND layout_checked = 0',
    # The flag line detection trains on: the outlines, not the text, are done.
    'lines-complete': f'{_WORK} AND lines_checked = 1',
    'lines-unchecked': f'{_WORK} AND lines_checked = 0',
    'no-document-match': f'{_WORK} AND document_match = 0',
    'no-layout': f'{_WORK} AND elements_total = 0',
    'test-pages': f'{_WORK} AND is_test = 1',
    'has-note': 'deleted = 0 AND note IS NOT NULL',
    'found-nothing': f'{_WORK} AND {_FOUND_NOTHING}',
    'mine': f'{_WORK} AND assigned_to_me',
    'unassigned': f'{_WORK} AND assignee IS NULL',
    'handed-in': f"{_WORK} AND review = 'handed_in'",
    'partly-handed-in': f"{_WORK} AND review = 'partly_handed_in'",
    'sent-back': f"{_WORK} AND review = 'sent_back'",
    'signed-off': f"{_WORK} AND review = 'signed_off'",
    'deleted': 'deleted = 1',
}

# An annotator works on their own pages and the ones nobody has (#137): every chip, count and
# row they are shown keeps to those. Nothing is locked - a link still opens any page.
_THEIRS_OR_NOBODYS = '(assignee IS NULL OR assigned_to_me)'

# A tile has no boxes and no lines: the Reviewed toggle in the tile editor writes
# layout_checked, and that flag alone is its review.
TILE_FILTERS = {
    'all': FILTERS['all'],
    'reviewed': f'{_WORK} AND layout_checked = 1',
    'layout-unchecked': FILTERS['layout-unchecked'],
    'deleted': FILTERS['deleted'],
}

# What a chip's count counts, where that differs from the rows it lists: the duplicates
# 'all' lists are no pages of work.
COUNTED = {'all': _WORK}

SORTS = {
    'idx': 'idx',
    'filename': 'filename',
    'dimensions': 'width * height',
    'status': 'status',
    'type': f'COALESCE(page_type, {page_types.TEXT})',
    'layout': 'layout_checked',
    'lines': 'lines_checked',
    'checked': 'CAST(lines_reviewed AS REAL) / NULLIF(lines_total, 0)',
    'cer': 'cer',
    'confidence': 'min_confidence',
    'llm': 'llm_models',
    'test': 'is_test',
    'regions': 'CAST(regions_checked AS REAL) / NULLIF(regions_total, 0)',
    # A line job's ratio is always 1, so its column sorts by how many were traced.
    'regions-total': 'regions_total',
    'assignee': 'assignee',
    'review': 'review',
}

MAX_LIMIT = 500

# 'run:<id>': the pages holding a line or box whose newest revision is that run's - what it
# changed and nobody has touched since. Not a chip of its own: it comes from a run's history.
RUN_FILTER = re.compile(r'run:(\d+)')


def last_changed_by(kind: str, run: str) -> str:
    """The ids of the rows of a kind whose newest revision is the run's, read from the run's
    own revisions rather than from every row of the dataset."""
    return (f"SELECT r.target_id FROM revisions r WHERE r.run_id = {run} AND r.target_type = '{kind}' "
            f"AND r.id = (SELECT MAX(id) FROM revisions WHERE target_type = '{kind}' AND target_id = r.target_id)")


_CHANGED_BY_RUN = (
    'id IN (SELECT e.page_id FROM lines l JOIN elements e ON e.id = l.element_id '
    f"WHERE l.id IN ({last_changed_by('line', ':run')}) AND l.deleted = 0 AND e.deleted = 0 "
    f"UNION SELECT page_id FROM elements WHERE id IN ({last_changed_by('element', ':run')}) AND deleted = 0)")


def folded(text: str) -> str:
    """A name as a search compares it: a Mac uploads its umlauts as two code points."""
    return unicodedata.normalize('NFC', text).casefold()


class BadQuery(Exception):
    """A filter or sort the table does not offer, named so the route can refuse it."""


def fetch(conn: sqlite3.Connection, job_id: str, *, task: str, page_filter: str = 'all',
          sort: str = 'idx', descending: bool = False,
          offset: int = 0, limit: int = 100, me: str = '', own_pages_only: bool = False,
          search: str = '') -> dict:
    """One screenful of a dataset's page table, and how many the filter matched in total,
    so the table can say where it is - the detail endpoint's every-page answer is 10 MB of
    JSON on the largest volume here. Filtered and ordered in SQL before the slice: applied
    after it, asking for the first fifty unreviewed pages of a volume whose first fifty are
    reviewed would answer with nothing. `task` is the dataset's, which decides what
    reviewed means on it; `me` is who asks, and `own_pages_only` keeps an annotator to
    their pages and the unassigned. `search` keeps the pages whose name holds it, and the one
    with that number."""
    filters = _filters(conn, job_id, task, own_pages_only)
    by_run = RUN_FILTER.fullmatch(page_filter)
    if page_filter not in filters and by_run is None:
        raise BadQuery(f'filter must be one of {sorted(filters)}, or run:<id>')
    if sort not in SORTS:
        raise BadQuery(f'sort must be one of {sorted(SORTS)}')
    if not ingest.is_tile_task(task):
        page_errors.bring_up_to_date(conn, job_id)
    limit = max(1, min(limit, MAX_LIMIT))
    offset = max(0, offset)

    where = f'{_WORK} AND {_CHANGED_BY_RUN}' if by_run else filters[page_filter]
    # A page with nothing to measure goes last whichever way the sort runs. SQLite puts
    # NULL first ascending, which would open a confidence sort on the pages that have no
    # reading at all - "not read yet" is not "read worst", and the point of that sort is
    # to bring the worst reading to the top. idx breaks every remaining tie, so two rows
    # that sort equally keep a stable order between requests; without it a page can
    # appear on two screens or on neither.
    column = SORTS[sort]
    order = (f'({column}) IS NULL ASC, {column} {"DESC" if descending else "ASC"}, idx ASC')
    if own_pages_only:
        where = f'({where}) AND {_THEIRS_OR_NOBODYS}'
    args = {'job_id': job_id, 'me': me, 'limit': limit, 'offset': offset,
            **({'run': int(by_run[1])} if by_run else {})}
    wanted = folded(search.strip())
    if wanted:
        conn.create_function('folded', 1, folded, deterministic=True)
        by_number = ' OR idx + 1 = :number' if wanted.isdecimal() else ''
        where = f'({where}) AND (instr(folded(filename), :wanted) > 0{by_number})'
        args |= {'wanted': wanted, **({'number': min(int(wanted), sys.maxsize)} if by_number else {})}

    # The chips count every filter already, and hold the answer; only 'all' counts fewer
    # pages than it lists, and neither a run's pages nor a search are a chip.
    if page_filter in COUNTED or by_run or wanted:
        matched = conn.execute(
            f'SELECT COUNT(*) c FROM ({_ROWS}) WHERE {where}', args).fetchone()['c']
    else:
        matched = counts(conn, job_id, task=task, me=me, own_pages_only=own_pages_only)[page_filter]
    offered = '0' if ingest.is_tile_task(task) else f'{_WORK} AND {_FOUND_NOTHING}'
    rows = conn.execute(
        f'SELECT *, ({offered}) blank_offer FROM ({_ROWS}) WHERE {where} ORDER BY {order} LIMIT :limit OFFSET :offset',
        args).fetchall()
    return {
        'rows': [_as_page(r) for r in rows],
        'matched': matched,
        'offset': offset,
        'limit': limit,
    }


_counts_lock = threading.Lock()
_counts: dict[tuple[str, str, str, bool], tuple[float, tuple, dict[str, int]]] = {}
COUNTS_TTL = 15


def counts(conn: sqlite3.Connection, job_id: str, *, task: str, me: str = '',
           own_pages_only: bool = False) -> dict[str, int]:
    """How many pages each chip would show, so the table can label them without asking
    once per chip.

    Held between requests, because this is the one part of opening a dataset that has to
    look at every page whatever the caller asked for: on the largest volume here it is
    600 ms against the 7 ms the first screenful costs. Keyed the same way the list's
    progress is - the database it came from, and the highest ids it depends on - and
    counted again only when those moved for this dataset, so checking a line shows up
    immediately, work elsewhere costs nothing, and the TTL only covers writes that add no
    row. Held for each person apart, since 'mine' and an annotator's view are their own.
    """
    key = (caches.db_key(conn), job_id, me, own_pages_only)
    stamp = caches.change_stamp(conn)
    with _counts_lock:
        held = _counts.get(key)
    if held is not None and time.time() - held[0] < COUNTS_TTL:
        if held[1] != stamp:
            moved = caches.moved_jobs(conn, held[1], stamp)
            if moved is None or job_id in moved:
                held = None
            else:
                held = (held[0], stamp, held[2])
                with _counts_lock:
                    _counts[key] = held
        if held is not None:
            return held[2]
    filters = _filters(conn, job_id, task, own_pages_only)
    selects = ', '.join(
        f'SUM(CASE WHEN {COUNTED.get(name, clause)} THEN 1 ELSE 0 END) "{name}"'
        for name, clause in filters.items())
    seen = f' WHERE {_THEIRS_OR_NOBODYS}' if own_pages_only else ''
    row = conn.execute(f'SELECT {selects} FROM ({_ROWS}){seen}', {'job_id': job_id, 'me': me}).fetchone()
    answer = {name: row[name] or 0 for name in filters}
    with _counts_lock:
        _counts[key] = (time.time(), stamp, answer)
    return answer


def forget_counts(conn: sqlite3.Connection | None = None, job_id: str | None = None) -> None:
    """For a write behind the stamp's back: one dataset's, or every held answer."""
    with _counts_lock:
        if job_id is None:
            _counts.clear()
            return
        for key in list(_counts):
            if key[:2] == (caches.db_key(conn), job_id):
                _counts.pop(key, None)


def _filters(conn: sqlite3.Connection, job_id: str, task: str, own_pages_only: bool = False) -> dict[str, str]:
    """What the chips mean on a dataset of this task: a tile is reviewed by its flag, a
    page by what was checked on it, 'type:<id>' lists a page type's pages and
    'assigned:<username>' the pages handed to one person - other than for an annotator,
    whose view holds no one else's."""
    if ingest.is_tile_task(task):
        return TILE_FILTERS
    types = conn.execute('SELECT type_id FROM job_page_types WHERE job_id = ? ORDER BY type_id', (job_id,))
    people = [] if own_pages_only else conn.execute(
        'SELECT DISTINCT a.username FROM page_assignees a JOIN pages p ON p.id = a.page_id '
        'WHERE p.job_id = ? ORDER BY a.username', (job_id,))
    return {**FILTERS,
            **{f'type:{row["type_id"]}': f'{_WORK} AND COALESCE(page_type, {page_types.TEXT}) = {row["type_id"]}'
               for row in types},
            **{f'assigned:{row["username"]}': f'{_WORK} AND {_quoted(row["username"])} IN (assignee, second_assignee)'
               for row in people}}


def _quoted(text: str) -> str:
    """A name as an SQL string literal, for a filter built from what is stored."""
    return "'" + text.replace("'", "''") + "'"


def _as_page(row: sqlite3.Row) -> dict:
    page = dict(row)
    for flag in ('layout_checked', 'lines_checked', 'layout_skipped', 'deleted', 'is_test', 'document_match',
                 'blank_offer'):
        page[flag] = bool(page[flag])
    del page['assigned_to_me']
    page['note'] = store.note_of(page)
    return page
