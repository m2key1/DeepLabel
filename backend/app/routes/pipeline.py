import shutil
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app import (backend_client, candidates, characters, config, ingest, keying, layout_classes, newer_models,
                 page_types, registry, store, text_job)
from app.caches import counted_page
from app.deps import (current_user, get_db, get_user, require_job_access, require_job_role, require_page_access,
                      role_on_job, role_reaches)

router = APIRouter(tags=['pipeline'])


def _stale_lines(conn, job_id: str) -> dict:
    """Elements whose lines no longer match their geometry, and what re-detecting them
    would cost. Re-detection keeps the lines a person drew or checked (decision 394) and
    replaces the rest, whose corrections go with the rows - training.backfill prunes their
    pairs on the next start - so they are counted up front, as the re-run preview does."""
    where = (f'FROM elements e JOIN pages p ON e.page_id = p.id '
             f'WHERE p.job_id = ? AND p.deleted = 0 AND {layout_classes.STALE_LINES_SQL}')
    args = (job_id, *layout_classes.STALE_LINES_ARGS)
    under = f'l.deleted = 0 AND l.element_id IN (SELECT e.id {where})'
    replaced = f'{under} AND NOT {store.settled_line("l")}'
    elements = conn.execute(f'SELECT COUNT(*) c {where}', args).fetchone()['c']
    corrected = conn.execute(
        f"SELECT COUNT(*) c FROM lines l WHERE {replaced} AND l.corrected_text IS NOT NULL "
        f"AND trim(l.corrected_text) != ''", args).fetchone()['c']
    pages = conn.execute(f'SELECT COUNT(DISTINCT e.page_id) c {where}', args).fetchone()['c']
    settled = conn.execute(
        f'SELECT COUNT(*) c FROM lines l WHERE {under} AND {store.settled_line("l")}', args).fetchone()['c']
    # Lines a person edited but neither drew nor checked - re-detection replaces them.
    hand_edited = conn.execute(
        f"SELECT COUNT(DISTINCT r.target_id) c FROM revisions r JOIN lines l ON l.id = r.target_id "
        f"WHERE r.target_type = 'line' AND {store.person_author_sql('r.author')} AND {replaced}",
        args).fetchone()['c']
    return {'elements': elements, 'pages': pages, 'corrected': corrected,
            'settled': settled, 'hand_edited': hand_edited}


@router.get('/api/jobs/{job_id}/redetect')
def redetect_preview(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Elements whose lines no longer match their geometry, and what re-detection costs."""
    require_job_access(conn, job_id, user)
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    return _stale_lines(conn, job_id)


class Redetect(BaseModel):
    page_id: int | None = None


def require_idle(job: dict) -> None:
    if job['status'] in store.JOB_BUSY:
        raise HTTPException(409, 'job is already queued or running')


def redetect_cost(conn, job: dict) -> dict:
    """What re-detecting this dataset would cost, or the reason it would be refused."""
    require_idle(job)
    stale = _stale_lines(conn, job['id'])
    if not stale['elements']:
        raise HTTPException(400, 'no elements need line re-detection')
    return stale


def redetect_one(conn, job_id: str, user: dict | None = None) -> dict:
    """One dataset's line re-detection, short of the commit, so a run over a whole group
    reaches the same code as a run over one dataset rather than a copy of it."""
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    if user is not None:
        require_runner(conn, job, user)
    stale = redetect_cost(conn, job)
    require_answering(conn, job, ('lines', 'ocr') if job['run_ocr'] else ('lines',))
    # Clear lines_bbox on the currently-stale elements so this explicit request is
    # honoured even when auto_redetect is off (phase_relines then keys on NULL).
    conn.execute(
        f"UPDATE elements SET lines_bbox = NULL WHERE id IN "
        f"(SELECT e.id FROM elements e JOIN pages p ON e.page_id = p.id "
        f"WHERE p.job_id = ? AND p.deleted = 0 AND {layout_classes.STALE_LINES_SQL})",
        (job_id, *layout_classes.STALE_LINES_ARGS))
    _queue(conn, job_id)
    store.note_run(conn, job_id, user['username'] if user else None, 'redetect')
    return {'ok': True, **stale}


@router.post('/api/jobs/{job_id}/redetect')
def redetect_lines(job_id: str, body: Redetect | None = None, conn=Depends(get_db),
                   me: dict = Depends(current_user)):
    """Queue the job so the runner's stale pass picks the work up. Every other phase
    selects its own work by status and finds none on a finished job, so nothing else
    is redone."""
    require_job_role(conn, job_id, me, 'annotator')
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    if job['status'] in store.JOB_BUSY:
        raise HTTPException(409, 'job is already queued or running')
    if body is not None and body.page_id is not None:
        # Explicit page-level redo: forget what the lines were detected against, so
        # every content element on the page qualifies regardless of drift.
        page = conn.execute('SELECT id FROM pages WHERE id = ? AND job_id = ?',
                            (body.page_id, job_id)).fetchone()
        if page is None:
            raise HTTPException(404, 'page not in job')
        conn.execute("UPDATE elements SET lines_bbox = NULL "
                     "WHERE page_id = ? AND kind = 'content' AND deleted = 0", (body.page_id,))
    try:
        result = redetect_one(conn, job_id, me)
    except HTTPException:
        conn.rollback()
        raise
    conn.commit()
    return result


_LIVE_LINES = ('FROM lines l JOIN elements e ON l.element_id = e.id '
               'JOIN pages p ON e.page_id = p.id WHERE p.job_id = ? AND p.deleted = 0 '
               "AND e.deleted = 0 AND e.kind != 'container' AND l.deleted = 0")


def _pending_reocr(conn, job_id: str) -> int:
    return conn.execute(
        f'SELECT COUNT(*) c {_LIVE_LINES} AND l.text IS NULL', (job_id,)).fetchone()['c']


def _ocr_authors(conn, job_id: str) -> list[dict]:
    """Which model wrote each line's current text: the latest model:ocr revision
    per live line, grouped - more than one entry means a mixed-provenance dataset."""
    rows = conn.execute(
        'SELECT r.author, COUNT(*) lines FROM revisions r JOIN ('
        f'SELECT MAX(r2.id) mid FROM revisions r2 JOIN lines l ON l.id = r2.target_id '
        'JOIN elements e ON l.element_id = e.id JOIN pages p ON e.page_id = p.id '
        "WHERE r2.job_id = ? AND r2.target_type = 'line' AND r2.author LIKE 'model:ocr@%' "
        "AND p.deleted = 0 AND e.deleted = 0 AND l.deleted = 0 "
        'GROUP BY r2.target_id) latest ON latest.mid = r.id '
        'GROUP BY r.author ORDER BY lines DESC', (job_id,)).fetchall()
    reader = registry.job_reader(conn, job_id)
    # Naming the unnamed makes rows from before and after that change the same reader,
    # so they are summed rather than listed twice under one name.
    counts: dict[str, int] = {}
    for row in rows:
        author = registry.named_reader(row['author'], reader)
        counts[author] = counts.get(author, 0) + row['lines']
    return [{'author': author, 'lines': lines}
            for author, lines in sorted(counts.items(), key=lambda kv: -kv[1])]


@router.get('/api/jobs/{job_id}/characters')
def job_characters(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """What this dataset writes that a keyboard cannot: the palette a person gets when
    they let it fill itself instead of picking the keys by hand."""
    require_job_access(conn, job_id, user)
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    return {'characters': characters.in_job(conn, job_id)}


def reocr_counts(conn, job_id: str) -> dict:
    lines = f'SELECT COUNT(*) c {_LIVE_LINES}'
    return {
        'lines': _pending_reocr(conn, job_id),
        'unchecked': conn.execute(f'{lines} AND l.checked = 0', (job_id,)).fetchone()['c'],
        'checked': conn.execute(f'{lines} AND l.checked = 1', (job_id,)).fetchone()['c'],
    }


@router.get('/api/jobs/{job_id}/reocr')
def reocr_preview(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """How many lines a re-read covers, and which models wrote the current text."""
    require_job_access(conn, job_id, user)
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    return {**reocr_counts(conn, job_id), 'authors': _ocr_authors(conn, job_id)}


class Reocr(BaseModel):
    # 'pending' re-reads only lines without text (edited/added); 'unchecked'
    # re-reads everything a human has not verified - used after a model or
    # decode switch. Checked lines are never touched by either.
    scope: str = 'pending'


def require_reocr_work(conn, job: dict, scope: str) -> None:
    """Refuse a re-read that would find nothing to read, or a dataset already busy."""
    require_idle(job)
    if scope == 'unchecked':
        if not reocr_counts(conn, job['id'])['unchecked']:
            raise HTTPException(400, 'no unchecked lines to re-read')
    elif not _pending_reocr(conn, job['id']):
        raise HTTPException(400, 'no edited lines to re-read')


def reocr_one(conn, job_id: str, scope: str, user: dict) -> dict:
    """One dataset's re-read, short of the commit. Shared with the bulk route so a group
    is refused for the same reasons, and in the same words, as a single dataset."""
    require_job_access(conn, job_id, user)
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    require_runner(conn, job, user)
    if scope not in ('pending', 'unchecked'):
        raise HTTPException(400, 'scope must be pending or unchecked')
    require_reocr_work(conn, job, scope)
    require_answering(conn, job, ('ocr',))
    if scope == 'unchecked':
        conn.execute(
            'UPDATE lines SET needs_ocr = 1 WHERE checked = 0 AND deleted = 0 AND element_id IN ('
            'SELECT e.id FROM elements e JOIN pages p ON e.page_id = p.id '
            "WHERE p.job_id = ? AND p.deleted = 0 AND e.deleted = 0 AND e.kind != 'container')",
            (job_id,))
    store.enable_ocr_phase(conn, job_id)  # asking for a re-read is asking for the phase
    _queue(conn, job_id)
    store.note_run(conn, job_id, user['username'], f'reread:{scope}')
    return {'ok': True, 'lines': _pending_reocr(conn, job_id)}


@router.post('/api/jobs/{job_id}/reocr')
def reocr(job_id: str, body: Reocr = Reocr(), conn=Depends(get_db),
          user: dict = Depends(current_user)):
    """Re-read lines with the dataset's current model and decode settings.
    phase_ocr selects text IS NULL or needs_ocr = 1 on done pages, so queueing
    the job is enough - no phase re-detects anything."""
    result = reocr_one(conn, job_id, body.scope, user)
    conn.commit()
    return result


RERUN_FROM = {
    'layout': ('ingested', "status IN ('layout_done','lines_done','done')"),
    # From the start under the dataset's own settings: the boxes go as for a layout re-run,
    # but layout is left as it is set, so with it off the lines are found on the whole page.
    'start': ('ingested', "status IN ('layout_done','lines_done','done')"),
    'lines': ('layout_done', "status IN ('lines_done','done')"),
    'ocr': ('lines_done', "status = 'done'"),
    # Alignment reads what OCR already produced, so the pages keep their status and
    # nothing is thrown away - the earlier phases simply find no work to redo.
    'align': ('done', "status = 'done'"),
    # The cut reads what OCR produced too, and writes only the reference columns. Re-run
    # it after uploading a corrected corpus, or once recognition has improved.
    'reference': ('done', "status = 'done'"),
}


# The pages a step has not run on while it is switched on, for them as for the dataset: layout
# passed them by, or they wait for their lines or their reading. A re-run of only these leaves
# the rest as they are.
NOT_RUN = {
    'layout': f"layout_skipped = 1 AND status IN ('layout_done','lines_done','done') AND {page_types.runs('layout')}",
    'lines': f"status = 'layout_done' AND {page_types.runs('lines')}",
    'ocr': f"status = 'lines_done' AND {page_types.runs('ocr')}",
}
STEP_SWITCH = {'layout': 'run_layout', 'lines': 'run_lines', 'ocr': 'run_ocr'}


def _layout_checked_pages(conn, job_id: str, among: str = '1') -> int:
    return conn.execute(
        f'SELECT COUNT(*) c FROM pages WHERE job_id = ? AND layout_checked = 1 AND deleted = 0 AND {among}',
        (job_id,)).fetchone()['c']


def _rerun_counts(conn, job_id: str, among: str = '1', lines: str = '1') -> dict:
    """What a re-run would touch, over the pages `among` names - all of them by default -
    and the lines `lines` names among them. `settled` counts every line on those pages a
    person drew or checked."""
    q = ('SELECT COUNT(*) c FROM lines l JOIN elements e ON l.element_id = e.id '
         'JOIN pages p ON e.page_id = p.id WHERE p.job_id = ? AND p.deleted = 0 AND e.deleted = 0 AND l.deleted = 0 '
         f'AND p.id IN (SELECT id FROM pages WHERE {among})')
    one = lambda extra='': conn.execute(f'{q} AND {lines}{extra}', (job_id,)).fetchone()['c']
    layout_checked = _layout_checked_pages(conn, job_id, among)
    edited = conn.execute(
        'SELECT COUNT(DISTINCT r.target_id) c FROM revisions r JOIN elements e ON e.id = r.target_id '
        'JOIN pages p ON e.page_id = p.id '
        "WHERE p.job_id = ? AND p.deleted = 0 AND r.target_type = 'element' "
        f"AND {store.person_author_sql('r.author')} AND p.id IN (SELECT id FROM pages WHERE {among})",
        (job_id,)).fetchone()['c']
    return {'lines': one(), 'corrected': one(' AND l.corrected_text IS NOT NULL'),
            'checked': one(' AND l.checked = 1'),
            'settled': conn.execute(f'{q} AND {store.settled_line("l")}', (job_id,)).fetchone()['c'],
            'layout_checked': layout_checked, 'elements_edited': edited}


# Re-matching reads what OCR already produced: no correction, sign-off or box is lost.
REMATCH_PHASES = ('align', 'reference')
# Both start the pages over and take the boxes with them.
BOX_PHASES = ('layout', 'start')


def kept_by_type(from_phase: str | None) -> str:
    """The pages a re-run of a step may take: not those whose type switches the step off,
    whose results nothing would make again once cleared."""
    return page_types.runs(from_phase) if from_phase in page_types.STEPS else '1'


def rerun_discards(conn, job_id: str, from_phase: str, only_missing: bool = False,
                   keep_checked: bool = True) -> dict:
    """What re-running from this phase throws away, in the re-run preview's terms: over the
    pages the step has not run on, where the re-run is of those alone. A line re-run keeps
    the lines a person drew or checked unless `keep_checked` is off, and says how many
    there are, kept or not."""
    keeps = from_phase == 'lines' and keep_checked
    among = _missing(from_phase) if only_missing else kept_by_type(from_phase)
    counts = _rerun_counts(conn, job_id, among, f'NOT {store.settled_line("l")}' if keeps else '1')
    if from_phase != 'lines':
        del counts['settled']
    if from_phase in REMATCH_PHASES:
        return {**counts, 'corrected': 0, 'layout_checked': 0, 'elements_edited': 0}
    return counts


def group_rerun_cost(conn, job_id: str, from_phase: str, keep_checked: bool = True) -> dict:
    """A re-run's cost as the group preview lists it, where a row means one thing whatever
    the step (decision 397): checked lines the step replaces are discarded, those it keeps
    are left alone, an OCR re-read that spares them counts only the lines it reads, and the
    boxes' rows are there only where the boxes go."""
    cost = rerun_discards(conn, job_id, from_phase, keep_checked=keep_checked)
    if rerun_discards_checked(from_phase, keep_checked):
        cost = {('checked_discarded' if key == 'checked' else key): value for key, value in cost.items()}
    elif from_phase == 'lines':
        del cost['checked']
    elif from_phase == 'ocr':
        spared = _rerun_counts(conn, job_id, kept_by_type('ocr'), 'l.checked = 1')
        cost['lines'] -= spared['lines']
        cost['corrected'] -= spared['corrected']
    if from_phase not in BOX_PHASES:
        del cost['layout_checked'], cost['elements_edited']
    return cost


def require_rerun(conn, job: dict, from_phase: str, force: bool, among: str = '1') -> None:
    """Refuse a re-run of a busy dataset, or one that would retire a layout sign-off
    without force - asked by the re-run itself and by the preview of one."""
    require_idle(job)
    if from_phase in BOX_PHASES and not force:
        signed_off = _layout_checked_pages(conn, job['id'], among)
        if signed_off:
            raise HTTPException(409, f'{signed_off} page(s) are marked layout complete; '
                                     'pass force to re-run anyway')


@router.get('/api/jobs/{job_id}/rerun')
def rerun_preview(job_id: str, from_phase: str | None = None, only_missing: bool = False,
                  keep_checked: bool = True, conn=Depends(get_db), user: dict = Depends(current_user)):
    """What a re-run would discard, so the UI can confirm with real numbers - over the pages
    a step has not run on, where the re-run is of those alone. The re-run reports the same."""
    require_job_access(conn, job_id, user)
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    return rerun_discards(conn, job_id, from_phase, only_missing, keep_checked)


def _missing(from_phase: str | None) -> str:
    if from_phase not in NOT_RUN:
        raise HTTPException(400, f"only {', '.join(NOT_RUN)} can be run on just the pages they missed")
    return NOT_RUN[from_phase]


@router.get('/api/jobs/{job_id}/steps-not-run')
def steps_not_run(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)) -> dict:
    """How many pages each switched-on step has not run on, so the dataset can offer to run
    it there - nothing while the dataset is busy, which will get to them itself."""
    require_job_access(conn, job_id, user)
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    idle = job['status'] not in (*store.JOB_BUSY, 'uploading') and not ingest.is_tile_task(job['task'])
    # A run that stopped gets to the pages still waiting for its own steps when it is tried again.
    resumed = ('lines', 'ocr') if job['status'] in STOPPED else ()
    return {step: conn.execute(f'SELECT COUNT(*) c FROM pages WHERE job_id = ? AND {counted_page()} AND {where}',
                               (job_id,)).fetchone()['c'] if idle and job[STEP_SWITCH[step]] and step not in resumed else 0
            for step, where in NOT_RUN.items()}


class Rerun(BaseModel):
    from_phase: str
    force: bool = False
    # A line somebody checked is the one thing on a page that is settled. A re-read
    # leaves it alone unless this is explicitly turned off, which is what "re-read
    # everything, checked too" means and costs those readings.
    keep_checked: bool = True
    # Detection replaces the lines; their text goes to the pool first and is re-offered
    # on whatever is found this time. Off starts the page clean instead.
    keep_text: bool = True
    # Only the pages the step has not run on, leaving those it went through as they are.
    only_missing: bool = False


@router.post('/api/jobs/{job_id}/rerun')
def rerun_job(job_id: str, body: Rerun, conn=Depends(get_db), me: dict = Depends(current_user)):
    """Re-run the pipeline from a phase, discarding what that phase produced -
    except alignment, which only re-matches transcriptions against the text on hand."""
    require_job_access(conn, job_id, me)
    job = store.get_job(conn, job_id)
    if job is not None:
        require_runner(conn, job, me)
    user = me['username']
    result = rerun_one(conn, job_id, body.from_phase, body.force, user,
                       keep_checked=body.keep_checked, keep_text=body.keep_text,
                       only_missing=body.only_missing, auth=me)
    conn.commit()
    drop_box_crops(job_id, body.from_phase)
    return result


def drop_box_crops(job_id: str, from_phase: str) -> None:
    """Element ids change when boxes are re-detected, so every cached crop becomes garbage.
    Done after the commit so disk deletes never hold SQLite's write lock."""
    if from_phase in BOX_PHASES:
        shutil.rmtree(config.job_dir(job_id) / 'crops', ignore_errors=True)


def require_runner(conn, job: dict, user: dict) -> None:
    """Running models on a dataset is Annotator and up; discarding checked lines still takes a Manager."""
    if not role_reaches(role_on_job(conn, job['id'], user), 'annotator'):
        raise HTTPException(403, f"only an Annotator or above may run models on {job['name']}")


def require_discard_checked(conn, job: dict, user: dict) -> None:
    """Throwing away checked lines on a re-run takes a Manager."""
    if not role_reaches(role_on_job(conn, job['id'], user), 'manager'):
        raise HTTPException(403, f"only a Manager may discard checked lines on {job['name']}")


def require_rerun_manager(conn, job: dict, user: dict) -> None:
    """Legacy helper retained for callers that specifically require a Manager."""
    if not role_reaches(role_on_job(conn, job['id'], user), 'manager'):
        raise HTTPException(403, f"only a Manager may re-run {job['name']}")


def switch_on_phase(conn, job: dict, phase: str) -> None:
    """Switch on the phase asked for and what it cannot run without, and nothing else - a
    switched-off phase would have its output cleared and never be redone, but a dataset
    built without reading stays unread after its lines are re-detected.

    Layout drops every line with the boxes, so it needs line detection, and so does
    starting over - which leaves layout as it is set. Alignment and the
    reference cut run only inside the reading pass. A map dataset has no text phases."""
    if ingest.is_tile_task(job['task']):
        return
    if phase in ('layout', 'start', 'lines'):
        store.enable_phases(conn, job['id'], layout=phase == 'layout', lines=True)
    else:
        store.enable_ocr_phase(conn, job['id'])


def rerun_discards_checked(from_phase: str, keep_checked: bool = True) -> bool:
    return from_phase in BOX_PHASES or (from_phase in ('lines', 'ocr') and not keep_checked)


# The model tasks a re-run from each phase goes on to run, before the dataset's own
# switches: OCR runs after detection only where the dataset reads its lines.
RERUN_TASKS = {'layout': ('layout', 'lines'), 'start': ('layout', 'lines'), 'lines': ('lines',), 'ocr': ('ocr',)}


def rerun_tasks(job: dict, from_phase: str) -> tuple:
    tasks = RERUN_TASKS.get(from_phase, ())
    if from_phase == 'start' and not job['run_layout']:
        tasks = ('lines',)
    if from_phase in BOX_PHASES + ('lines',) and job['run_ocr']:
        tasks += ('ocr',)
    return tasks


def require_answering(conn, job: dict, tasks) -> None:
    """Refuse before anything is discarded or queued when a model backend the run needs
    does not answer (decision 395): the runner would fail on it and leave the pages
    emptied. A model run in-process has nothing to ask."""
    if ingest.is_tile_task(job['task']):
        return
    for task in tasks:
        model = registry.chosen_model(conn, job, task)
        client = backend_client.client_for(conn, model['id']) if model is not None else None
        if client is None:
            continue
        try:
            client.info()
        except backend_client.BackendError as error:
            raise HTTPException(503, f'the {task} model is not answering: {error.message}') from None


# The page statuses still short of each model step, which a requeued dataset takes through it.
SHORT_OF = {'layout': ('pending', 'ingested'), 'lines': ('pending', 'ingested', 'layout_done'),
            'ocr': ('pending', 'ingested', 'layout_done')}
STOPPED = ('error', 'cancelled')


def _waits_for(conn, job_id: str, step: str) -> bool:
    statuses = ', '.join(f"'{status}'" for status in SHORT_OF[step])
    if conn.execute(f'SELECT 1 FROM pages WHERE job_id = ? AND deleted = 0 AND status IN ({statuses}) '
                    f'AND {page_types.runs(step)} LIMIT 1', (job_id,)).fetchone():
        return True
    if step == 'lines':
        return bool(text_job.stale_elements(conn, job_id))
    if step == 'ocr':
        return conn.execute(f'SELECT 1 {_LIVE_LINES} AND (l.text IS NULL OR l.needs_ocr = 1) LIMIT 1',
                            (job_id,)).fetchone() is not None
    return False


def tasks_left(conn, job: dict) -> tuple:
    """The model steps a stopped dataset still has work for: pages that have not got as far
    as the step, boxes whose lines are stale, lines nobody has read."""
    return tuple(step for step in SHORT_OF if job[STEP_SWITCH[step]] and _waits_for(conn, job['id'], step))


def require_stopped(job: dict) -> None:
    if job['status'] not in STOPPED:
        raise HTTPException(409, 'the dataset has neither failed nor been cancelled')


def resume_one(conn, job: dict, user: dict) -> None:
    """Queue a dataset whose run failed or was cancelled again as it stands (decision 396):
    each step picks out its own work by status, so the runner finishes what is still
    pending and nothing is discarded on the way. The backends of the steps with work left
    are asked first, as a re-run's are."""
    require_runner(conn, job, user)
    require_stopped(job)
    require_answering(conn, job, tasks_left(conn, job))
    _queue(conn, job['id'])


@router.post('/api/jobs/{job_id}/resume')
def resume(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Try a failed dataset again, or continue a cancelled one, discarding nothing."""
    require_job_access(conn, job_id, user)
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    resume_one(conn, job, user)
    conn.commit()
    return {'ok': True}


def rerun_one(conn, job_id: str, from_phase: str, force: bool, user: str,
              keep_checked: bool = True, keep_text: bool = True, only_missing: bool = False,
              auth: dict | None = None) -> dict:
    """One dataset's re-run, short of the commit. Shared with the bulk route, so a group
    discards exactly what the same request over each dataset would have discarded."""
    body = Rerun(from_phase=from_phase, force=force, keep_checked=keep_checked, keep_text=keep_text)
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    if body.from_phase not in RERUN_FROM:
        raise HTTPException(400, f"from_phase must be one of {sorted(RERUN_FROM)}")
    reset_to, match = RERUN_FROM[body.from_phase]
    match = _missing(body.from_phase) if only_missing else f'{match} AND {kept_by_type(body.from_phase)}'
    require_rerun(conn, job, body.from_phase, body.force, match)
    discarded = rerun_discards(conn, job_id, body.from_phase, only_missing, body.keep_checked)
    if auth is not None and rerun_discards_checked(body.from_phase, body.keep_checked) and discarded['checked'] > 0:
        require_discard_checked(conn, job, auth)
    require_answering(conn, job, rerun_tasks(job, body.from_phase))
    since = store.begin_span(conn)
    # Deleted pages must never be handed back to the runner.
    pages = f"SELECT id FROM pages WHERE job_id = ? AND deleted = 0 AND {match}"
    realign = body.from_phase in ('align', 'reference')
    dropped_lines = False
    if not realign and body.keep_text:
        # Everything the re-run is about to overwrite goes to the pool first, so a person's
        # corrections are re-offered on whatever the pipeline detects this time.
        for page in conn.execute(pages, (job_id,)).fetchall():
            candidates.capture_page(conn, page['id'])
    if body.from_phase == 'ocr':
        # A checked line is somebody's settled reading; clearing it is the explicit case,
        # not the default one.
        spare = ' AND checked = 0' if body.keep_checked else ''
        scope = f'deleted = 0 AND element_id IN (SELECT id FROM elements WHERE page_id IN ({pages})){spare}'
        author = f'system:rerun@{user}'
        cleared = [r['id'] for r in conn.execute(f'SELECT id FROM lines WHERE {scope}', (job_id,))]
        for line_id in cleared:
            store.ensure_origin(conn, 'line', line_id, author)
        conn.execute('UPDATE lines SET text = NULL, confidence = NULL, conf_profile = NULL, '
                     f'corrected_text = NULL, corrected_by = NULL, checked = 0 WHERE {scope}', (job_id,))
        for line_id in cleared:
            store.log_line(conn, line_id, author, 'update')
    elif not realign:
        # Soft-delete rather than DELETE, for the same reason the boxes are: detection
        # that finds fewer lines than it replaced would otherwise take every correction
        # on them with it, past recovery. A line re-run keeps the lines a person drew or
        # checked unless told otherwise (decision 394).
        scope = f'element_id IN (SELECT id FROM elements WHERE page_id IN ({pages}))'
        if body.from_phase == 'lines' and body.keep_checked:
            scope += f' AND NOT {store.settled_line()}'
        stale = [r['id'] for r in conn.execute(
            f'SELECT id FROM lines WHERE deleted = 0 AND {scope}', (job_id,))]
        conn.execute(f'UPDATE lines SET deleted = 1 WHERE {scope}', (job_id,))
        for line_id in stale:
            store.log_line(conn, line_id, f'system:rerun@{user}', 'delete')
        dropped_lines = bool(stale)
        reset_pages = [page['id'] for page in conn.execute(pages, (job_id,)).fetchall()]
        if not body.keep_text:
            # Starting clean is a promise about the pool too: left there, what it holds for
            # these lines would come back onto the new ones at the next rematch, which any
            # edit of the page triggers.
            for page_id in reset_pages:
                candidates.set_aside(conn, page_id)
        if body.from_phase == 'lines':
            # Detection files the lines outside every box into a fresh orphan bucket, so
            # an old one left empty would stand beside it.
            for page_id in reset_pages:
                _drop_orphan_buckets(conn, page_id, f'system:rerun@{user}')
    if body.from_phase in BOX_PHASES:
        # Soft-delete rather than DELETE: fresh detection has no correspondence to the
        # old boxes, so it inserts new rows while these keep their history.
        stale = [r['id'] for r in conn.execute(
            f'SELECT id FROM elements WHERE deleted = 0 AND page_id IN ({pages})', (job_id,))]
        conn.execute(f'UPDATE elements SET deleted = 1 WHERE page_id IN ({pages})', (job_id,))
        for element_id in stale:
            store.log_element(conn, element_id, f'system:rerun@{user}', 'delete')
        marked = [row['id'] for row in conn.execute(
            f'SELECT id FROM pages WHERE job_id = ? AND deleted = 0 AND layout_checked = 1 AND {match}', (job_id,))]
        conn.execute(f'UPDATE pages SET layout_checked = 0 WHERE job_id = ? AND deleted = 0 AND {match}',
                     (job_id,))
        # Logged as the run's, so taking the run back marks them complete again (#159).
        for page_id in marked:
            store.log_revision(conn, 'page', page_id, job_id, f'system:rerun@{user}', 'update',
                               {'id': page_id, 'layout_checked': False})
    conn.execute(f'UPDATE pages SET status = ? WHERE job_id = ? AND deleted = 0 AND {match}',
                 (reset_to, job_id))
    # Only the pages a switched-on step missed: nothing else is switched on with it, unless
    # detecting the boxes again took lines that only line detection gives back.
    if not only_missing or dropped_lines:
        switch_on_phase(conn, job, body.from_phase)
    _queue(conn, job_id)
    store.note_run(conn, job_id, user, f'rerun:{body.from_phase}', since)
    # The counters still describe the discarded work, so the bars would read against
    # stale totals (e.g. 76/75) until the re-run happens to overwrite each one.
    store.recount_pages(conn, job_id, commit=False)
    return {'ok': True, 'from_phase': body.from_phase, 'discarded': discarded}


def _owned_job(conn, job_id: str, user: dict) -> dict:
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    require_runner(conn, job, user)
    return job


@router.get('/api/jobs/{job_id}/newer-models')
def newer_models_offer(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """The steps a newer model could be run for, old and new model, and what running each
    would cost. Offered to Annotators and up, who may run them."""
    require_job_access(conn, job_id, user)
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    if not role_reaches(role_on_job(conn, job_id, user), 'annotator'):
        return {'offers': []}
    return {'offers': newer_models.offers(conn, job)}


@router.post('/api/jobs/{job_id}/newer-models/dismiss')
def newer_models_dismiss(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Not now: these models are not offered again, an even newer one is."""
    require_job_access(conn, job_id, user)
    newer_models.decline(conn, _owned_job(conn, job_id, user))
    conn.commit()
    return {'ok': True}


class NewerModelsRun(BaseModel):
    tasks: list[str]


@router.post('/api/jobs/{job_id}/newer-models')
def newer_models_run(job_id: str, body: NewerModelsRun, conn=Depends(get_db),
                     user: dict = Depends(current_user)):
    """Switch the ticked steps to their offered models and run them: from layout or lines
    the pages are detected again (which reads them too), OCR alone re-reads the unchecked
    lines. The steps left unticked count as declined."""
    require_job_access(conn, job_id, user)
    job = _owned_job(conn, job_id, user)
    offered = {o['task']: o for o in newer_models.offers(conn, job)}
    tasks = set(body.tasks)
    if not tasks or not tasks <= set(offered):
        raise HTTPException(400, f'only these steps have a newer model: {", ".join(sorted(offered)) or "none"}')
    first = next(task for task in registry.TASKS if task in tasks)
    force = first == 'layout' and offered['layout']['layout_checked'] > 0
    if first != 'ocr' and rerun_discards(conn, job_id, first)['checked'] > 0:
        require_discard_checked(conn, job, user)
    for task in tasks:
        newer_models.switch_to(conn, job, offered[task])
    for task in set(offered) - tasks:
        conn.execute('INSERT OR REPLACE INTO declined_models (job_id, task, model_id) VALUES (?, ?, ?)',
                     (job_id, task, offered[task]['to']['id']))
    try:
        if first == 'ocr':
            result = reocr_one(conn, job_id, 'unchecked', user)
        else:
            result = rerun_one(conn, job_id, first, force, user['username'], auth=user)
    except HTTPException:
        conn.rollback()
        raise
    conn.commit()
    if first != 'ocr':
        drop_box_crops(job_id, first)
    return result


def _line_tally(conn, page_id: int, holders: str):
    """How many live lines the page's elements matching `holders` hold, how many of those a
    person has corrected, how many are checked, and how many a person drew or checked."""
    return conn.execute(
        'SELECT COUNT(*) lines, '
        "COALESCE(SUM(l.corrected_text IS NOT NULL AND trim(l.corrected_text) != ''), 0) corrections, "
        'COALESCE(SUM(l.checked = 1), 0) checked, '
        f'COALESCE(SUM({store.settled_line("l")}), 0) settled '
        'FROM lines l JOIN elements e ON l.element_id = e.id '
        f'WHERE e.page_id = ? AND e.deleted = 0 AND l.deleted = 0 AND {holders}',
        (page_id,)).fetchone()


def _page_costs(conn, page_id: int) -> dict:
    """What running each phase on this page would replace, so the menu can say it before
    anything is queued rather than after. Each count covers exactly what `_stage_page_run`
    hands that phase: layout drops every element, line detection re-detects inside the
    content boxes (or, where there are none, the orphan bucket), and OCR reads every line
    outside a container."""
    boxes = dict(conn.execute(
        'SELECT kind, COUNT(*) FROM elements WHERE page_id = ? AND deleted = 0 GROUP BY kind',
        (page_id,)).fetchall())
    everything = _line_tally(conn, page_id, '1')
    redetected = _line_tally(conn, page_id, "e.kind = 'content'" if boxes.get('content')
                             else "e.kind = 'orphan'")
    readable = _line_tally(conn, page_id, "e.kind != 'container'")
    return {
        'layout': {'elements': boxes.get('content', 0) + boxes.get('container', 0),
                   'lines': everything['lines'], 'corrections': everything['corrections'],
                   'checked': everything['checked']},
        'lines': {'lines': redetected['lines'], 'corrections': redetected['corrections'],
                  'checked': redetected['checked'], 'settled': redetected['settled']},
        # A verified line is the corpus; re-reading never touches one.
        'ocr': {'unchecked': readable['lines'] - readable['checked'],
                'checked': readable['checked']},
    }


@router.get('/api/pages/{page_id}/run')
def run_costs(page_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """What each phase would replace on this page."""
    require_page_access(conn, page_id, user)
    if conn.execute('SELECT 1 FROM pages WHERE id = ? AND deleted = 0', (page_id,)).fetchone() is None:
        raise HTTPException(404)
    return _page_costs(conn, page_id)


class RunPhase(BaseModel):
    phase: str
    # Line detection keeps the lines a person drew or checked; off replaces them too.
    keep_checked: bool = True


class RunPages(BaseModel):
    phase: str
    page_ids: list[int]
    keep_checked: bool = True


# The model tasks a page run goes on to run: it gives the page everything after the phase.
PAGE_RUN_TASKS = {'layout': ('layout', 'lines', 'ocr'), 'lines': ('lines', 'ocr'), 'ocr': ('ocr',)}


PHASES = ('layout', 'lines', 'ocr')


# What a page of a type that switches a step off goes without, for the reason a page run is refused.
SWITCHED_OFF = {'layout': 'has no layout found', 'lines': 'has no lines found', 'ocr': 'is not read'}


class NotRunnable(Exception):
    """This page cannot take this phase. `status` is what a request for that one page
    answers with; in a batch the reason is reported beside the page instead."""

    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status = status
        self.reason = reason


def _valid_phase(phase: str) -> str:
    """A phase this deployment runs."""
    if phase not in PHASES:
        raise HTTPException(400, f'phase must be {", ".join(PHASES[:-1])} or {PHASES[-1]}')
    return phase


def _runnable_job(conn, job_id: str, user: dict) -> dict:
    """The dataset, if this caller may run phases on it and nothing is running already."""
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    require_runner(conn, job, user)
    if job['status'] in store.JOB_BUSY:
        raise HTTPException(409, 'the dataset is already queued or running')
    return job


def _drop_orphan_buckets(conn, page_id: int, author: str) -> None:
    """The invisible elements a page's lines live in outside every box, once their lines
    are gone. Soft-deleted like any other, so their history stays and the next detection
    inserts a fresh one rather than adding a second set of lines beside the old. One still
    holding a line detection keeps stays."""
    stale = [r['id'] for r in conn.execute(
        "SELECT id FROM elements e WHERE page_id = ? AND kind = 'orphan' AND deleted = 0 "
        'AND NOT EXISTS (SELECT 1 FROM lines l WHERE l.element_id = e.id AND l.deleted = 0)',
        (page_id,))]
    for element_id in stale:
        conn.execute('UPDATE elements SET deleted = 1 WHERE id = ?', (element_id,))
    for element_id in stale:
        store.log_element(conn, element_id, author, 'delete')


def _discard_page_lines(conn, page_id: int, author: str, which: str) -> None:
    """Soft-delete the live lines on a page that `which` names, each with its revision."""
    gone = [r['id'] for r in conn.execute(
        'SELECT l.id FROM lines l JOIN elements e ON e.id = l.element_id '
        f'WHERE e.page_id = ? AND e.deleted = 0 AND l.deleted = 0 AND {which}', (page_id,))]
    for line_id in gone:
        conn.execute('UPDATE lines SET deleted = 1 WHERE id = ?', (line_id,))
        store.log_line(conn, line_id, author, 'delete')


def _stage_page_run(conn, page, phase: str, username: str, can_discard_checked: bool = True,
                    job_name: str = '', keep_checked: bool = True) -> None:
    """Put one page back to the state `phase` selects, keeping whatever that phase is about
    to overwrite. Every reason to refuse is checked before the first write, so a page that
    cannot run leaves nothing behind - which is what lets a batch skip it and carry on.

    The dataset is not queued here: the caller does that once, for however many pages it
    staged."""
    page_id = page['id']
    if page['status'] == 'pending':
        raise NotRunnable(409, 'this page has not been ingested yet')
    # Every phase opens the scan. Refusing here keeps the page as it is; queueing would
    # empty it, load a model, and fail in the runner.
    if not Path(page['source_file']).exists():
        raise NotRunnable(409, 'the image for this page is missing on disk')
    passed_by = page_types.switched_off(conn, page_id, phase)
    if passed_by:
        raise NotRunnable(400, f'a {passed_by} page {SWITCHED_OFF[phase]} - give it another type first')
    if phase == 'ocr':
        readable = _page_costs(conn, page_id)['ocr']
        if not readable['unchecked']:
            raise NotRunnable(400, 'every line on this page is already checked'
                              if readable['checked'] else 'there are no lines on this page')
    elif not can_discard_checked and (phase == 'layout' or not keep_checked) \
            and _page_costs(conn, page_id)[phase]['checked'] > 0:
        raise NotRunnable(403, f'only a Manager may discard checked lines on {job_name or "this dataset"}')

    candidates.capture_page(conn, page_id)
    is_map = ingest.is_tile_task(store.get_job(conn, page['job_id'])['task'])
    if not is_map:
        # Unlike a dataset re-run, a page run gives the page everything after the phase:
        # fresh boxes need lines, fresh lines need reading, and a page left half-detected
        # is not a state worth offering.
        store.enable_phases(conn, page['job_id'], layout=phase == 'layout',
                            lines=phase in ('layout', 'lines'), ocr=True)

    if phase == 'layout':
        stale = [r['id'] for r in conn.execute(
            "SELECT id FROM elements WHERE page_id = ? AND deleted = 0", (page_id,))]
        conn.execute('UPDATE elements SET deleted = 1 WHERE page_id = ?', (page_id,))
        for element_id in stale:
            store.log_element(conn, element_id, f'system:run@{username}', 'delete')
        conn.execute("UPDATE pages SET status = 'ingested', layout_checked = 0 WHERE id = ?",
                     (page_id,))
    elif phase == 'lines':
        author = f'system:run@{username}'
        if not keep_checked:
            # Detection keeps the lines a person drew or checked; asked to replace them too,
            # they go now, and what they said waits in the pool like the rest.
            _discard_page_lines(conn, page_id, author, store.settled_line('l'))
        # Forgetting what the lines were detected against is how phase_relines is asked for
        # an element; it replaces the lines of exactly the elements it is pointed at.
        pointed_at = conn.execute("UPDATE elements SET lines_bbox = NULL WHERE page_id = ? "
                                  "AND kind = 'content' AND deleted = 0", (page_id,)).rowcount
        if not pointed_at:
            # Layout found no box here, so there is nothing for phase_relines to re-detect
            # inside and it would pass the page by. Its lines sit in orphan buckets instead:
            # drop the lines detection replaces, and the buckets left empty, and send the
            # page back to the line phase, which detects across the whole scan when there
            # are no boxes. What they said is already in the pool, and comes back onto
            # whatever is found this time.
            _discard_page_lines(conn, page_id, author, f"e.kind = 'orphan' AND NOT {store.settled_line('l')}")
            _drop_orphan_buckets(conn, page_id, author)
            conn.execute("UPDATE pages SET status = 'layout_done' WHERE id = ?", (page_id,))
    else:
        conn.execute(
            'UPDATE lines SET needs_ocr = 1 WHERE checked = 0 AND deleted = 0 AND element_id IN '
            "(SELECT id FROM elements WHERE page_id = ? AND deleted = 0 AND kind != 'container')",
            (page_id,))
        if not is_map:
            store.enable_ocr_phase(conn, page['job_id'])
        if page['status'] not in ('lines_done', 'done'):
            conn.execute("UPDATE pages SET status = 'lines_done' WHERE id = ?", (page_id,))


def _queue(conn, job_id: str) -> None:
    conn.execute("UPDATE jobs SET status = 'queued', phase = NULL, error = NULL WHERE id = ?",
                 (job_id,))


@router.post('/api/pages/{page_id}/run')
def run_page(page_id: int, body: RunPhase, conn=Depends(get_db),
             user: dict = Depends(current_user)):
    """Run one phase on one page, whether or not it has run there before.

    Each phase already selects its own work by status, so this puts the page back to what
    that phase reads and queues the dataset. Whatever the phase is about to overwrite goes
    to the page's pool first, so corrections come back onto whatever is detected this time
    instead of being lost."""
    require_page_access(conn, page_id, user)
    keying.refuse(conn, 'page', page_id, user)
    page = conn.execute(
        'SELECT id, job_id, status, source_file FROM pages WHERE id = ? AND deleted = 0',
        (page_id,)).fetchone()
    if page is None:
        raise HTTPException(404)
    _valid_phase(body.phase)
    job = _runnable_job(conn, page['job_id'], user)
    can_discard = role_reaches(role_on_job(conn, page['job_id'], user), 'manager')
    costs = _page_costs(conn, page_id)
    require_answering(conn, job, PAGE_RUN_TASKS[body.phase])
    since = store.begin_span(conn)
    try:
        _stage_page_run(conn, page, body.phase, user['username'], can_discard, job['name'], body.keep_checked)
    except NotRunnable as exc:
        raise HTTPException(exc.status, exc.reason)
    _queue(conn, page['job_id'])
    store.note_run(conn, page['job_id'], user['username'], f'page:{body.phase}', since)
    conn.commit()
    return {'ok': True, 'phase': body.phase, **costs[body.phase]}


@router.post('/api/jobs/{job_id}/pages/run')
def run_pages(job_id: str, body: RunPages, conn=Depends(get_db),
              user: dict = Depends(current_user)):
    """Run one phase on a set of the dataset's pages, queueing the dataset once.

    A page the phase has nothing to do on is reported rather than failing the batch - asking
    for a re-read of forty pages should not be refused because one of them is finished. A
    page id from another dataset is a mistake worth reporting, so that is still a 404."""
    require_job_access(conn, job_id, user)
    _valid_phase(body.phase)
    job = _runnable_job(conn, job_id, user)
    can_discard = role_reaches(role_on_job(conn, job_id, user), 'manager')
    if not body.page_ids:
        raise HTTPException(400, 'no pages given')
    held = {row['id']: row for row in conn.execute(
        'SELECT id, job_id, status, source_file FROM pages WHERE job_id = ? AND deleted = 0',
        (job_id,))}
    # The whole selection is resolved before any of it is staged, so a stray id refuses the
    # batch instead of half-running it.
    chosen = []
    for page_id in dict.fromkeys(body.page_ids):
        if page_id not in held:
            raise HTTPException(404, f'no such page in this dataset: {page_id}')
        keying.refuse(conn, 'page', page_id, user)
        chosen.append(held[page_id])
    require_answering(conn, job, PAGE_RUN_TASKS[body.phase])
    staged, skipped = [], []
    first_status = 400
    since = store.begin_span(conn)
    for page in chosen:
        try:
            _stage_page_run(conn, page, body.phase, user['username'], can_discard, job['name'],
                            body.keep_checked)
        except NotRunnable as exc:
            if not skipped:
                first_status = exc.status
            skipped.append({'page_id': page['id'], 'reason': exc.reason})
            continue
        staged.append(page['id'])
    if not staged:
        # Nothing was written - the connection closes without a commit - so the batch is
        # refused with the reason rather than reported as a run that did nothing.
        raise HTTPException(first_status if first_status == 403 else 400, skipped[0]['reason'])
    _queue(conn, job_id)
    store.note_run(conn, job_id, user['username'], f'pages:{body.phase}', since)
    conn.commit()
    return {'ok': True, 'phase': body.phase, 'pages': len(staged), 'skipped': skipped}
