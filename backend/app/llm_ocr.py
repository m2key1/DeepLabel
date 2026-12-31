"""Reading whole pages with language models: what a run would cost, the queue it becomes,
the worker that drains it, and what happens to an answer once it arrives.

A reading is keyed by the scan's content hash rather than by the page, so the same scan in
a second dataset reuses what was already paid for, and the raw answer is kept for good -
re-matching it against re-detected lines is then free. The rows themselves are the queue:
one per (scan, model), drained oldest first, and cancelling withdraws a dataset's request
for the pending ones.

None of this touches the GPU queue. A page image needs no layout or line detection to be
read, so these run alongside the pipeline rather than behind it.
"""
import json
from io import BytesIO
from pathlib import Path

from PIL import Image

from app import candidates, config, consensus, data_use, llm, llm_client, llm_queue
from app.caches import counted_page

# What the cached page rendition is written at; asking for no more than this costs no
# rendering at all.
SCREEN_EDGE = 1600


def page_image(page, max_edge: int) -> bytes:
    """The page as JPEG, no larger than the model was configured for."""
    rendition = config.job_dir(page['job_id']) / 'renditions' / f"{page['id']}_screen.jpg"
    source = rendition if max_edge <= SCREEN_EDGE and rendition.exists() else Path(page['source_file'])
    with Image.open(source) as image:
        image = image.convert('RGB')
        if max(image.size) > max_edge:
            image.thumbnail((max_edge, max_edge))
        buffer = BytesIO()
        image.save(buffer, 'JPEG', quality=88)
    return buffer.getvalue()


def job_prompt(conn, job_id: str | None) -> str:
    """A dataset's own wording, which replaces the personal default."""
    if not job_id:
        return ''
    row = conn.execute('SELECT llm_prompt FROM jobs WHERE id = ?', (job_id,)).fetchone()
    return (row['llm_prompt'] if row else '') or ''


def job_prompt_source(conn, job_id: str | None) -> str:
    """Whether this dataset last ran under its own wording ('dataset') or the runner's ('user')."""
    if not job_id:
        return 'dataset'
    row = conn.execute('SELECT llm_prompt_source FROM jobs WHERE id = ?', (job_id,)).fetchone()
    val = (row['llm_prompt_source'] if row else None) or 'dataset'
    return val if val in llm.PROMPT_SOURCES else 'dataset'


def _readable_pages(conn, job_id: str, page_ids: list[int] | None = None) -> list:
    """Pages with an image to send. A page still waiting to be ingested has no content
    hash yet, so it cannot be read - or reused - and is left for the next run. Given page
    ids narrow it to a selection; an unreadable one among them is skipped like any other
    rather than failing the run."""
    if page_ids is not None and not page_ids:
        return []
    query = ('SELECT id, job_id, content_hash, source_file FROM pages WHERE job_id = ? '
             f'AND {counted_page()} AND content_hash IS NOT NULL')
    args: list = [job_id]
    if page_ids is not None:
        query += ' AND id IN (SELECT value FROM json_each(?))'
        args.append(json.dumps(list(page_ids)))
    return conn.execute(query, args).fetchall()


def selected_models(conn, job_id: str) -> list[int]:
    row = conn.execute('SELECT llm_model_ids FROM jobs WHERE id = ?', (job_id,)).fetchone()
    return json.loads(row['llm_model_ids']) if row else []


def _models(conn, model_ids: list[int], user: dict) -> list[dict]:
    """The chosen models, restricted to what this person may actually use."""
    usable = {model['id']: model for model in llm.usable_models(conn, user)}
    return [usable[model_id] for model_id in model_ids if model_id in usable]


def expected_digest(conn, model: dict, username: str, job_id: str,
                    prompt_source: str | None = None) -> str:
    """The digest a reading taken now would carry for this dataset and person: the wording
    and whatever the model would be shown before the page."""
    choice = prompt_source if prompt_source in llm.PROMPT_SOURCES else job_prompt_source(conn, job_id)
    return llm.resolve_ask(conn, job_id, username, choice)['prompt_hash']


def _stale_reads(conn, job_id: str, model: dict, username: str, hashes: list,
                 prompt_source: str | None = None) -> list:
    """Readings of these scans taken under wording other than what would be used now.
    They are never re-fetched on their own - a prompt edit costs nothing until asked."""
    if not hashes:
        return []
    return conn.execute(
        "SELECT id, content_hash FROM llm_reads WHERE llm_model_id = ? AND status = 'done' "
        'AND content_hash IN (SELECT value FROM json_each(?)) '
        'AND (prompt_hash IS NULL OR prompt_hash != ?)',
        (model['id'], json.dumps(list(hashes)),
         expected_digest(conn, model, username, job_id, prompt_source))).fetchall()


def preview(conn, job_id: str, model_ids: list[int], user: dict,
            page_ids: list[int] | None = None, prompt_source: str | None = None) -> dict:
    """What a run would cost, per model: the pages it would read, and the ones already
    read - by this dataset or any other holding the same scan - which cost nothing."""
    pages = _readable_pages(conn, job_id, page_ids)
    hashes = {page['content_hash'] for page in pages}
    models = []
    calls = 0
    stale_hashes = set()
    for model in _models(conn, model_ids, user):
        done = {row['content_hash'] for row in conn.execute(
            "SELECT content_hash FROM llm_reads WHERE llm_model_id = ? AND status = 'done'",
            (model['id'],))}
        to_read = len(hashes - done)
        calls += to_read
        stale = _stale_reads(conn, job_id, model, user['username'], list(hashes), prompt_source)
        stale_hashes.update(row['content_hash'] for row in stale)
        models.append({'id': model['id'], 'label': model['label'],
                       'calls': to_read, 'reused': len(hashes & done), 'stale_prompt': len(stale)})
    return {'pages': len(pages), 'models': models, 'calls': calls,
            # Readings taken under other wording. Asking for them again is a separate,
            # explicit choice - and one the dialog can then offer with a price on it: the
            # readings are what it costs, the pages are what it covers.
            'stale_prompt': sum(m['stale_prompt'] for m in models),
            'stale_pages': sum(page['content_hash'] in stale_hashes for page in pages)}


def enqueue(conn, job_id: str, model_ids: list[int], user: dict, refresh: bool = False,
            page_ids: list[int] | None = None, update_models: bool = True,
            prompt_source: str | None = None) -> dict:
    """Queue what is missing and hand over what is not. A reading that failed before is
    retried; one that succeeded is never paid for twice, unless `refresh` asks for the ones
    taken under wording this dataset has since changed. Given page ids read only those,
    while what is already on file still lands on every page of the dataset holding it."""
    pages = _readable_pages(conn, job_id, page_ids)
    models = _models(conn, model_ids, user)
    choice = prompt_source if prompt_source in llm.PROMPT_SOURCES else job_prompt_source(conn, job_id)
    if prompt_source in llm.PROMPT_SOURCES:
        conn.execute('UPDATE jobs SET llm_prompt_source = ? WHERE id = ?', (choice, job_id))
    queued = reused = refreshed = 0
    for model in models:
        if refresh:
            stale = _stale_reads(conn, job_id, model, user['username'],
                                 [p['content_hash'] for p in pages], choice)
            for read in stale:
                conn.execute(
                    "UPDATE llm_reads SET status = 'pending', error = NULL, job_id = ?, "
                    'requested_by = ?, prompt_choice = ? WHERE id = ?',
                    (job_id, user['username'], choice, read['id']))
            refreshed += len(stale)
        for page in pages:
            conn.execute(
                'INSERT OR IGNORE INTO llm_reads (content_hash, llm_model_id, model, label, '
                'job_id, requested_by, prompt_choice) VALUES (?,?,?,?,?,?,?)',
                (page['content_hash'], model['id'], model['model'], model['label'],
                 job_id, user['username'], choice))
            # Whoever asked, so an answer still out reaches every dataset waiting on it and
            # no others. The read row keeps only the first asker's job_id.
            conn.execute(
                'INSERT OR IGNORE INTO llm_read_jobs (read_id, job_id) '
                'SELECT id, ? FROM llm_reads WHERE content_hash = ? AND llm_model_id = ?',
                (job_id, page['content_hash'], model['id']))
            # A failed reading is worth another try, as this person's; a finished one is not.
            conn.execute(
                "UPDATE llm_reads SET status = 'pending', error = NULL, job_id = ?, "
                'requested_by = ?, prompt_choice = ? '
                "WHERE content_hash = ? AND llm_model_id = ? AND status = 'error'",
                (job_id, user['username'], choice, page['content_hash'], model['id']))
        hashes_json = json.dumps([p['content_hash'] for p in pages]) if pages else None
        rows = conn.execute(
            'SELECT status, COUNT(*) c FROM llm_reads WHERE llm_model_id = ? '
            'AND content_hash IN (SELECT value FROM json_each(?)) GROUP BY status',
            (model['id'], hashes_json)).fetchall() if hashes_json else []
        for row in rows:
            if row['status'] == 'done':
                reused += row['c']
            elif row['status'] in ('pending', 'running'):
                queued += row['c']
    if update_models:
        conn.execute('UPDATE jobs SET llm_model_ids = ? WHERE id = ?',
                     (json.dumps([m['id'] for m in models]), job_id))
    conn.commit()
    # Anything already read is put on this dataset's lines right away, without a call -
    # and only the readings of the scans this dataset holds, not every one the model has
    # ever taken across the instance.
    hashes = [page['content_hash'] for page in pages]
    if hashes:
        hashes_json = json.dumps(hashes)
        for model in models:
            for row in conn.execute(
                    "SELECT * FROM llm_reads WHERE llm_model_id = ? AND status = 'done' "
                    'AND content_hash IN (SELECT value FROM json_each(?))', (model['id'], hashes_json)):
                distribute(conn, row, job_id=job_id)
    return {'queued': queued, 'reused': reused, 'refreshed': refreshed,
            'models': [{'id': m['id'], 'label': m['label']} for m in models]}


def _split_error(error: str | None) -> dict:
    """The sentence a failure is recorded in, apart from what the provider answered after
    it, which is for whoever has to look closer. "ValueError: ..." names a type and stays whole."""
    sentence, _, said = (error or '').partition(': ')
    if not said or ' ' not in sentence:
        return {'summary': error or '', 'detail': ''}
    return {'summary': sentence, 'detail': said}


def retry_failed(conn, job_id: str, user: dict) -> dict:
    """Ask again for the readings of this dataset that failed, and only those: pages no
    model was asked about stay unasked."""
    pages = {page['content_hash']: page['id'] for page in _readable_pages(conn, job_id, None)}
    models = selected_models(conn, job_id)
    if not pages or not models:
        return {'queued': 0}
    failed: dict[int, list[int]] = {}
    for row in conn.execute(
            "SELECT llm_model_id, content_hash FROM llm_reads WHERE status = 'error' "
            'AND content_hash IN (SELECT value FROM json_each(?)) '
            'AND llm_model_id IN (SELECT value FROM json_each(?))',
            (json.dumps(list(pages)), json.dumps(list(models)))):
        failed.setdefault(row['llm_model_id'], []).append(pages[row['content_hash']])
    queued = sum(enqueue(conn, job_id, [model], user, page_ids=ids, update_models=False)['queued']
                 for model, ids in failed.items())
    return {'queued': queued}


def status(conn, job_id: str, page_ids: list[int] | None = None) -> dict:
    """Progress of every reading this dataset is waiting on, and what it has. Given page
    ids narrow it to those pages, which is what somebody looking at one page needs: a run
    still working through the rest of the dataset is not this page being read."""
    pages = _readable_pages(conn, job_id, page_ids)
    hashes = [page['content_hash'] for page in pages]
    hashes_json = json.dumps(hashes) if hashes else None
    model_ids = selected_models(conn, job_id)
    counts = {'pending': 0, 'running': 0, 'done': 0, 'error': 0}
    per_model = []
    for model_id in model_ids:
        row_counts = {'pending': 0, 'running': 0, 'done': 0, 'error': 0}
        label = ''
        if hashes_json:
            for row in conn.execute(
                    'SELECT status, label, COUNT(*) c FROM llm_reads WHERE llm_model_id = ? '
                    'AND content_hash IN (SELECT value FROM json_each(?)) GROUP BY status',
                    (model_id, hashes_json)):
                row_counts[row['status']] = row['c']
                label = label or row['label']
        for key, value in row_counts.items():
            counts[key] += value
        per_model.append({'id': model_id, 'label': label, **row_counts})
    # Scoped to the dataset's own models, like the counts above: another dataset's failed
    # reading of the same scan is not this dataset's problem to report.
    errors = [{**dict(row), **_split_error(row['error'])} for row in conn.execute(
        "SELECT llm_model_id id, label, error, COUNT(*) c FROM llm_reads WHERE status = 'error' "
        'AND content_hash IN (SELECT value FROM json_each(?)) '
        'AND llm_model_id IN (SELECT value FROM json_each(?)) '
        'GROUP BY llm_model_id, label, error LIMIT 5',
        (hashes_json, json.dumps(list(model_ids))))] if hashes_json and model_ids else []
    return {'pages': len(pages), 'models': per_model, 'errors': errors,
            # Whether the dataset is still waiting on anything, next to the counts that
            # say what it is waiting on.
            'active': counts['pending'] + counts['running'] > 0, **counts}


def cancel(conn, job_id: str, page_ids: list[int] | None = None, in_flight: bool = False) -> int:
    """Withdraw what this dataset asked for, on all its pages or only `page_ids`. A reading
    is shared by every dataset holding the scan, so one another dataset still waits on
    stays for it, and a re-read goes back to the answer already on file rather than
    losing it. A reading not sent yet is always withdrawn; one in flight only with
    `in_flight`, which is what stopping a page's reading means - its answer, already paid
    for, is then thrown away when it arrives rather than put on the page."""
    hashes = [page['content_hash'] for page in _readable_pages(conn, job_id, page_ids)]
    if not hashes:
        return 0
    statuses = ('pending', 'running') if in_flight else ('pending',)
    # A first reading is this dataset's to withdraw if it is among those that asked - or,
    # for one queued before askers were recorded, the one that queued it. A re-read is only
    # the re-reading dataset's: the others already hold the answer it would replace. A
    # re-read in flight holds that answer in previous_text.
    withdrawn = conn.execute(
        f"SELECT id, COALESCE(raw_text, previous_text) kept FROM llm_reads r "
        f"WHERE status IN ({','.join('?' * len(statuses))}) "
        'AND content_hash IN (SELECT value FROM json_each(?)) AND CASE '
        'WHEN COALESCE(raw_text, previous_text) IS NOT NULL THEN job_id = ? '
        'ELSE EXISTS (SELECT 1 FROM llm_read_jobs a WHERE a.read_id = r.id AND a.job_id = ?) '
        '  OR (job_id = ? AND NOT EXISTS (SELECT 1 FROM llm_read_jobs a WHERE a.read_id = r.id)) '
        'END', (*statuses, json.dumps(hashes), job_id, job_id, job_id)).fetchall()
    for read in withdrawn:
        if read['kept'] is not None:
            conn.execute("UPDATE llm_reads SET status = 'done', raw_text = ? WHERE id = ?",
                         (read['kept'], read['id']))
            continue
        conn.execute('DELETE FROM llm_read_jobs WHERE read_id = ? AND job_id = ?',
                     (read['id'], job_id))
        conn.execute('DELETE FROM llm_reads WHERE id = ? AND NOT EXISTS '
                     '(SELECT 1 FROM llm_read_jobs WHERE read_id = ?)', (read['id'], read['id']))
    conn.commit()
    return len(withdrawn)


class CannotRemove(ValueError):
    """A reading that is not this call's to remove, with the sentence to say so."""


# A checked line keeps the reading behind it, whoever checked it: removing readings never
# takes back a line that was checked on their word.
# COALESCE, because a reading sitting on no line has a NULL line_id, and NOT of a NULL
# test is NULL rather than true - it would never be removed.
ON_A_CHECKED_LINE = 'COALESCE(line_id IN (SELECT l.id FROM lines l WHERE l.checked = 1 AND l.deleted = 0), 0)'


def _scans(conn, job_id: str, page_id: int | None = None) -> list[str]:
    """The scans of a dataset's pages, or of the one page named."""
    one_page = '' if page_id is None else ' AND id = ?'
    return [row['content_hash'] for row in conn.execute(
        'SELECT DISTINCT content_hash FROM pages WHERE job_id = ? AND deleted = 0 AND content_hash IS NOT NULL'
        f'{one_page}', (job_id, *(() if page_id is None else (page_id,))))]


def removable(conn, job_id: str, page_id: int | None = None) -> list[dict]:
    """The models with readings on this dataset - or on one page of it. Removal is scoped
    strictly to this dataset, so other datasets holding the same scans are never touched
    or counted."""
    hashes = _scans(conn, job_id, page_id)
    if not hashes:
        return []
    hashes_json = json.dumps(hashes)
    one_page = '' if page_id is None else ' AND p.id = ?'
    page_args = () if page_id is None else (page_id,)
    return [dict(row) for row in conn.execute(
        'SELECT r.llm_model_id id, MAX(r.label) label, COUNT(*) readings, 0 other_datasets '
        'FROM llm_reads r WHERE r.content_hash IN (SELECT value FROM json_each(?)) '
        'AND (EXISTS (SELECT 1 FROM llm_read_jobs a WHERE a.read_id = r.id AND a.job_id = ?) '
        '     OR r.job_id = ? '
        '     OR EXISTS (SELECT 1 FROM pages p JOIN candidates c ON c.page_id = p.id '
        f'               WHERE p.job_id = ? AND p.deleted = 0{one_page} '
        "                 AND p.content_hash = r.content_hash AND c.source = 'llm' "
        f'                 AND c.llm_model_id = r.llm_model_id AND NOT ({ON_A_CHECKED_LINE}))) '
        'GROUP BY r.llm_model_id ORDER BY r.llm_model_id',
        (hashes_json, job_id, job_id, job_id, *page_args))]


def remove(conn, job_id: str, model_id: int | None = None, page_id: int | None = None) -> dict:
    """Delete this dataset's (or one page's) LLM readings - every model's, or one's - without
    touching any other dataset holding the same scan. Candidates on this dataset's pages are
    removed (sparing checked lines), this dataset's link to each shared reading is withdrawn,
    and a cached `llm_reads` row is deleted only once no other dataset still references it.
    Each affected page in this dataset is then settled again."""
    hashes = _scans(conn, job_id, page_id)
    if not hashes:
        return {'readings': 0}
    hashes_json = json.dumps(hashes)
    only_model = '' if model_id is None else ' AND llm_model_id = ?'
    model_args = () if model_id is None else (model_id,)
    one_page = '' if page_id is None else ' AND p.id = ?'
    page_args = () if page_id is None else (page_id,)
    reads = conn.execute(
        'SELECT r.id, r.content_hash, r.llm_model_id, r.job_id FROM llm_reads r '
        f'WHERE r.content_hash IN (SELECT value FROM json_each(?)){only_model} '
        'AND (EXISTS (SELECT 1 FROM llm_read_jobs a WHERE a.read_id = r.id AND a.job_id = ?) '
        '     OR r.job_id = ? '
        '     OR EXISTS (SELECT 1 FROM pages p JOIN candidates c ON c.page_id = p.id '
        f'               WHERE p.job_id = ? AND p.deleted = 0{one_page} '
        "                 AND p.content_hash = r.content_hash AND c.source = 'llm' "
        '                 AND c.llm_model_id = r.llm_model_id))',
        (hashes_json, *model_args, job_id, job_id, job_id, *page_args)).fetchall()
    if page_id is not None:
        pages = [row['id'] for row in conn.execute(
            'SELECT id FROM pages WHERE id = ? AND job_id = ? AND deleted = 0', (page_id, job_id))]
    else:
        pages = [row['id'] for row in conn.execute(
            'SELECT id FROM pages WHERE job_id = ? AND deleted = 0 AND content_hash IN (SELECT value FROM json_each(?))',
            (job_id, hashes_json))]
    if pages:
        conn.execute(
            "DELETE FROM candidates WHERE source = 'llm' "
            f'AND page_id IN (SELECT value FROM json_each(?)){only_model} AND NOT ({ON_A_CHECKED_LINE})',
            (json.dumps(pages), *model_args))
    for read in reads:
        # When removing only one page, keep this dataset's link if another live page in
        # the same dataset still holds the same scan.
        still_here = page_id is not None and conn.execute(
            'SELECT 1 FROM pages WHERE job_id = ? AND id != ? AND deleted = 0 AND content_hash = ? LIMIT 1',
            (job_id, page_id, read['content_hash'])).fetchone() is not None
        if still_here:
            continue
        conn.execute('DELETE FROM llm_read_jobs WHERE read_id = ? AND job_id = ?', (read['id'], job_id))
        other_link = conn.execute(
            'SELECT job_id FROM llm_read_jobs WHERE read_id = ? LIMIT 1', (read['id'],)).fetchone()
        other_candidate = None if other_link is not None else conn.execute(
            'SELECT p.job_id FROM pages p JOIN candidates c ON c.page_id = p.id '
            "WHERE p.job_id != ? AND p.deleted = 0 AND p.content_hash = ? AND c.source = 'llm' "
            f'AND c.llm_model_id = ? AND NOT ({ON_A_CHECKED_LINE}) LIMIT 1',
            (job_id, read['content_hash'], read['llm_model_id'])).fetchone()
        keeper = other_link or other_candidate
        if keeper is not None:
            if read['job_id'] == job_id:
                conn.execute('UPDATE llm_reads SET job_id = ? WHERE id = ?', (keeper['job_id'], read['id']))
        else:
            conn.execute('DELETE FROM llm_reads WHERE id = ?', (read['id'],))
    conn.commit()
    for pid in pages:
        consensus.settle_page(conn, pid)
    return {'readings': len(reads)}


def remove_candidate(conn, candidate_id: int) -> int:
    """Delete one line's reading by a language model, and settle its page again. The
    stored answer stays: it is the whole page's, and only asking again replaces it.
    Returns the page it was on."""
    row = conn.execute('SELECT * FROM candidates WHERE id = ?', (candidate_id,)).fetchone()
    if row is None or row['source'] != 'llm':
        raise CannotRemove('only a language model\'s reading can be removed')
    if conn.execute(f'SELECT 1 FROM candidates WHERE id = ? AND {ON_A_CHECKED_LINE}',
                    (candidate_id,)).fetchone():
        raise CannotRemove('this reading is behind a checked line, which keeps it')
    conn.execute('DELETE FROM candidates WHERE id = ?', (candidate_id,))
    conn.commit()
    consensus.settle_page(conn, row['page_id'])
    return row['page_id']


def _already_on(conn, page_id: int, model_id: int, lines: list[str]) -> bool:
    """Whether this page already carries exactly what this model said. Handing an answer
    out again is meant to cost nothing, and re-matching a page that has not changed is not
    nothing - it would pull a reading somebody attached by hand back off its line."""
    wanted = [(i, text.strip()) for i, text in enumerate(lines) if text.strip()]
    held = {(row['order_idx'], row['text']) for row in conn.execute(
        "SELECT order_idx, text FROM candidates WHERE page_id = ? AND llm_model_id = ? "
        "AND source = 'llm' AND dismissed = 0", (page_id, model_id))}
    return bool(wanted) and all(item in held for item in wanted)


def distribute(conn, read, job_id: str | None = None) -> int:
    """Turn one answer into candidates on every page that holds this scan - or only on one
    dataset's pages when a job is named. A page that already holds this answer is left
    exactly as it is."""
    lines = llm_client.parse_lines(read['raw_text'] or '')
    if not lines:
        return 0
    query = 'SELECT id FROM pages WHERE content_hash = ? AND deleted = 0'
    args = [read['content_hash']]
    if job_id is not None:
        query += ' AND job_id = ?'
        args.append(job_id)
    author = f"llm:{read['label']}"
    touched = 0
    for page in conn.execute(query, args).fetchall():
        if _already_on(conn, page['id'], read['llm_model_id'], lines):
            continue
        # What this model said here before is set aside rather than deleted: a line it no
        # longer reads that way stops counting towards agreement, but is still on record.
        conn.execute('UPDATE candidates SET dismissed = 1 WHERE page_id = ? AND llm_model_id = ?',
                     (page['id'], read['llm_model_id']))
        for order_idx, text in enumerate(lines):
            candidates.add(conn, page['id'], author, text, order_idx=order_idx,
                           llm_model_id=read['llm_model_id'])
        conn.commit()
        candidates.rematch_page(conn, page['id'])
        consensus.settle_page(conn, page['id'])
        touched += 1
    return touched


def _prepare(conn, read) -> dict:
    """Everything one call needs, gathered on the worker's own thread: the image, the
    endpoint and the key. Anything missing becomes the failure, without a call."""
    page = conn.execute(
        'SELECT id, job_id, source_file FROM pages WHERE content_hash = ? AND deleted = 0 LIMIT 1',
        (read['content_hash'],)).fetchone()
    if page is None:
        return {'error': 'the page this reading was queued for is gone'}
    refused = data_use.llm_refusal(conn, read['job_id'], [read['llm_model_id']])
    if refused:
        return {'error': refused}
    try:
        model, connection, key = llm.credentials(conn, read['llm_model_id'])
    except (LookupError, llm.SecretUnavailable) as exc:
        return {'error': str(exc)}
    try:
        image = page_image(page, model['max_image_edge'])
    except (OSError, ValueError) as exc:
        return {'error': f'the page image could not be read: {exc}'}
    choice = (read['prompt_choice'] if 'prompt_choice' in read.keys() else None) or job_prompt_source(conn, read['job_id'])
    ask = llm.resolve_ask(conn, read['job_id'], read['requested_by'], choice)
    return {'base_url': connection['base_url'], 'key': key, 'model': model['model'],
            'parts': llm.ask_parts(ask['prompt'], ask['shown'], ask['pictures']),
            'prompt_hash': ask['prompt_hash'], 'prompt_text': ask['prompt'],
            'prompt_source': ask['prompt_source'], 'prompt_version': ask['prompt_version'],
            'image': image,
            'temperature': model['temperature'], 'max_tokens': model['max_tokens'],
            'extra': llm.extra_body(model)}


def _finish(conn, read, result: dict) -> None:
    if 'error' in result:
        # A failed re-read keeps the answer it was meant to replace.
        conn.execute("UPDATE llm_reads SET status = 'error', error = ?, raw_text = ?, "
                     "finished_at = datetime('now') WHERE id = ? AND status = 'running'",
                     (result['error'], read['raw_text'], read['id']))
        conn.commit()
        return
    # The answer is stored first and only then called done, so nothing can observe a
    # finished reading whose text has not reached the pages yet. A crash in between leaves
    # a running row that already has its text, which the worker completes rather than
    # re-fetches on the next start - an answer is never paid for twice.
    conn.execute(
        'UPDATE llm_reads SET raw_text = ?, error = NULL, prompt_tokens = ?, completion_tokens = ?, '
        'prompt_hash = ?, prompt_text = ?, prompt_source = ?, prompt_version = ? '
        "WHERE id = ? AND status = 'running'",
        (result['text'], result.get('prompt_tokens'), result.get('completion_tokens'),
         result.get('prompt_hash'), result.get('prompt_text'), result.get('prompt_source'),
         result.get('prompt_version'), read['id']))
    conn.commit()
    stored = conn.execute("SELECT * FROM llm_reads WHERE id = ? AND status = 'running'", (read['id'],)).fetchone()
    if stored is None:
        # Withdrawn while it was out: the answer is not wanted any more.
        return
    asked = [row['job_id'] for row in conn.execute(
        'SELECT job_id FROM llm_read_jobs WHERE read_id = ?', (read['id'],))]
    for job_id in asked or [stored['job_id']]:
        distribute(conn, stored, job_id=job_id)
    conn.execute("UPDATE llm_reads SET status = 'done', finished_at = datetime('now') WHERE id = ?",
                 (read['id'],))
    conn.commit()


QUEUE = llm_queue.Queue('llm_reads', _prepare, _finish, distribute)


def drain_once(conn) -> int:
    """This queue alone, for callers that have no interest in the other one."""
    return llm_queue.drain_once(conn, [QUEUE])


def recover(conn) -> None:
    return llm_queue.recover(conn, [QUEUE])
