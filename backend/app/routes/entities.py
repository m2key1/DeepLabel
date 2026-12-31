import json
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel

from app import (
    config, data_use, entities, entity_matches, entity_pretag, keying, llm, llm_client, llm_usage, store,
)
from app.deps import current_user, get_db, require_job_access, require_job_role, require_page_access, require_role_on

router = APIRouter(tags=['entities'])


@router.get('/api/entity-templates')
def list_entity_templates(conn=Depends(get_db), _user: dict = Depends(current_user)):
    """List reusable named-entity templates (including the built-in TEI template)."""
    return {'templates': entities.list_templates(conn)}


@router.get('/api/jobs/{job_id}/entities/classes')
def list_job_entity_classes(job_id: str, conn=Depends(get_db), user: dict = Depends(current_user)):
    """List the dataset's active entity classes, seeding from the built-in template on first read."""
    require_job_access(conn, job_id, user)
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    return {'classes': entities.ensure_job_classes(conn, job_id)}


def _refuse_taken_key(conn, job_id: str, shortcut: str, besides: int | None = None) -> None:
    holder = entities.class_with_key(conn, job_id, shortcut, besides)
    if holder is not None:
        raise HTTPException(409, f'the key "{shortcut}" already tags {holder}')


class EntityClassBody(BaseModel):
    name: str
    tei_tag: str = ''
    bio_label: str
    color: str = '#2563eb'
    shortcut: str = ''


@router.post('/api/jobs/{job_id}/entities/classes', status_code=201)
def create_entity_class(job_id: str, body: EntityClassBody, conn=Depends(get_db),
                        user: dict = Depends(current_user)):
    """Add a custom entity class to a dataset."""
    require_job_role(conn, job_id, user, 'annotator')
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    entities.ensure_job_classes(conn, job_id)
    try:
        name, tei_tag, bio_label, color, shortcut = entities.clean_class_fields(
            body.name, body.tei_tag, body.bio_label, body.color, body.shortcut)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    if conn.execute('SELECT 1 FROM job_entity_classes WHERE job_id = ? AND lower(name) = lower(?)',
                    (job_id, name)).fetchone():
        raise HTTPException(409, f'entity class "{name}" already exists')
    _refuse_taken_key(conn, job_id, shortcut)
    next_idx = conn.execute(
        'SELECT COALESCE(MAX(order_idx), -1) + 1 FROM job_entity_classes WHERE job_id = ?',
        (job_id,)).fetchone()[0]
    cur = conn.execute(
        'INSERT INTO job_entity_classes (job_id, name, tei_tag, bio_label, color, shortcut, order_idx) '
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
        (job_id, name, tei_tag, bio_label, color, shortcut, next_idx))
    conn.commit()
    return dict(conn.execute('SELECT * FROM job_entity_classes WHERE id = ?', (cur.lastrowid,)).fetchone())


class EntityClassPatch(BaseModel):
    name: str | None = None
    tei_tag: str | None = None
    bio_label: str | None = None
    color: str | None = None
    shortcut: str | None = None


@router.patch('/api/jobs/{job_id}/entities/classes/{class_id}')
def patch_entity_class(job_id: str, class_id: int, body: EntityClassPatch, conn=Depends(get_db),
                       user: dict = Depends(current_user)):
    """Update a dataset entity class's name, TEI tag, BIO label, colour or shortcut."""
    require_job_role(conn, job_id, user, 'annotator')
    row = conn.execute('SELECT * FROM job_entity_classes WHERE id = ? AND job_id = ?',
                       (class_id, job_id)).fetchone()
    if row is None:
        raise HTTPException(404)
    try:
        name, tei_tag, bio_label, color, shortcut = entities.clean_class_fields(
            body.name if body.name is not None else row['name'],
            body.tei_tag if body.tei_tag is not None else row['tei_tag'],
            body.bio_label if body.bio_label is not None else row['bio_label'],
            body.color if body.color is not None else row['color'],
            body.shortcut if body.shortcut is not None else row['shortcut'],
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    clash = conn.execute(
        'SELECT id FROM job_entity_classes WHERE job_id = ? AND lower(name) = lower(?) AND id != ?',
        (job_id, name, class_id)).fetchone()
    if clash:
        raise HTTPException(409, f'entity class "{name}" already exists')
    if body.shortcut is not None:
        _refuse_taken_key(conn, job_id, shortcut, besides=class_id)
    conn.execute(
        'UPDATE job_entity_classes SET name = ?, tei_tag = ?, bio_label = ?, color = ?, shortcut = ? '
        'WHERE id = ?',
        (name, tei_tag, bio_label, color, shortcut, class_id))
    conn.commit()
    return dict(conn.execute('SELECT * FROM job_entity_classes WHERE id = ?', (class_id,)).fetchone())


@router.delete('/api/jobs/{job_id}/entities/classes/{class_id}')
def delete_entity_class(job_id: str, class_id: int, conn=Depends(get_db),
                        user: dict = Depends(current_user)):
    """Remove an entity class and its tagged spans from a dataset."""
    require_job_role(conn, job_id, user, 'annotator')
    deleted = conn.execute('DELETE FROM job_entity_classes WHERE id = ? AND job_id = ?',
                           (class_id, job_id)).rowcount
    if not deleted:
        raise HTTPException(404)
    conn.commit()
    return {'ok': True}


class ApplyTemplateBody(BaseModel):
    template_id: int


@router.post('/api/jobs/{job_id}/entities/classes/apply-template')
def apply_entity_template(job_id: str, body: ApplyTemplateBody, conn=Depends(get_db),
                          user: dict = Depends(current_user)):
    """Copy a named-entity template's classes into a dataset."""
    require_job_role(conn, job_id, user, 'annotator')
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    try:
        classes = entities.copy_template_into_job(conn, job_id, body.template_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    conn.commit()
    return {'classes': classes}


@router.get('/api/jobs/{job_id}/entities')
def list_job_entities(job_id: str, page_id: int | None = Query(default=None),
                      conn=Depends(get_db), user: dict = Depends(current_user)):
    """List tagged entity spans for a dataset or one page alongside its entity classes."""
    require_job_access(conn, job_id, user)
    if store.get_job(conn, job_id) is None:
        raise HTTPException(404)
    classes = entities.ensure_job_classes(conn, job_id)
    classes_by_id = {c['id']: c for c in classes}
    shown = f"EXISTS (SELECT 1 FROM pages p WHERE p.id = entities.page_id AND {keying.not_blind('p')})"
    if page_id is not None:
        rows = conn.execute(
            f'SELECT * FROM entities WHERE job_id = :job AND page_id = :page AND deleted = 0 AND {shown} ORDER BY id',
            {'job': job_id, 'page': page_id, 'me': user['username']}).fetchall()
    else:
        rows = conn.execute(
            f'SELECT * FROM entities WHERE job_id = :job AND deleted = 0 AND {shown} ORDER BY page_id, id',
            {'job': job_id, 'me': user['username']}).fetchall()
    by_page: dict[int, list] = defaultdict(list)
    for row in rows:
        by_page[row['page_id']].append(row)
    return {
        'classes': classes,
        'entities': [payload for pid, page_rows in by_page.items() for payload in entities.page_payloads(
            page_rows, classes_by_id, entities.ordered_page_lines(conn, pid))],
    }


class EntityCreateBody(BaseModel):
    class_id: int
    start_line_id: int
    start_offset: int
    end_line_id: int
    end_offset: int
    # The text as selected; the tag is refused if the page says something else there by now.
    text: str | None = None


@router.post('/api/pages/{page_id}/entities', status_code=201)
def create_entity(page_id: int, body: EntityCreateBody, conn=Depends(get_db),
                  user: dict = Depends(current_user)):
    """Tag a single-line or cross-line character span on a page with an entity class."""
    require_page_access(conn, page_id, user)
    require_role_on(conn, 'page', page_id, user, 'annotator')
    keying.refuse(conn, 'page', page_id, user)
    page = conn.execute('SELECT id, job_id FROM pages WHERE id = ? AND deleted = 0', (page_id,)).fetchone()
    if page is None:
        raise HTTPException(404)
    job_id = page['job_id']
    classes = entities.ensure_job_classes(conn, job_id)
    classes_by_id = {c['id']: c for c in classes}
    if body.class_id not in classes_by_id:
        raise HTTPException(400, 'unknown entity class for this dataset')
    lines = entities.ordered_page_lines(conn, page_id)
    span = (body.start_line_id, body.start_offset, body.end_line_id, body.end_offset)
    changed = 'the text of this page has changed - select it again'
    try:
        selected = entities.slice_span_text(lines, *span)
        if body.text is not None and entities.display_text(body.text, None) != selected:
            raise HTTPException(409, changed)
        span = entities.trimmed_span(lines, *span)
    except ValueError as exc:
        raise HTTPException(409, changed) if body.text is not None else HTTPException(400, str(exc))
    if any(tag['class_id'] == body.class_id and span == (
            tag['start_line_id'], tag['start_offset'], tag['end_line_id'], tag['end_offset'])
           for tag in entities.settled(entities.page_rows(conn, page_id), lines)):
        raise HTTPException(409, f'already tagged as {classes_by_id[body.class_id]["name"]}')
    cur = conn.execute(
        'INSERT INTO entities (job_id, page_id, class_id, start_line_id, start_offset, '
        'end_line_id, end_offset, text_snapshot, needs_review, source, author, checked) '
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'human', ?, 1)",
        (job_id, page_id, body.class_id, *span, entities.slice_span_text(lines, *span), user['username']))
    conn.commit()
    return entities.one_payload(conn, cur.lastrowid, page_id, classes_by_id, lines)


class EntityPatchBody(BaseModel):
    class_id: int | None = None
    start_line_id: int | None = None
    start_offset: int | None = None
    end_line_id: int | None = None
    end_offset: int | None = None
    checked: bool | None = None
    needs_review: bool | None = None


@router.patch('/api/entities/{entity_id}')
def patch_entity(entity_id: int, body: EntityPatchBody, conn=Depends(get_db),
                 user: dict = Depends(current_user)):
    """Reclassify, adjust bounds, or confirm an existing entity span."""
    row = conn.execute('SELECT * FROM entities WHERE id = ? AND deleted = 0', (entity_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    page_id = int(row['page_id'])
    job_id = row['job_id']
    require_page_access(conn, page_id, user)
    require_role_on(conn, 'page', page_id, user, 'annotator')
    keying.refuse(conn, 'page', page_id, user)
    classes = entities.ensure_job_classes(conn, job_id)
    classes_by_id = {c['id']: c for c in classes}

    class_id = body.class_id if body.class_id is not None else int(row['class_id'])
    if class_id not in classes_by_id:
        raise HTTPException(400, 'unknown entity class for this dataset')
    lines = entities.ordered_page_lines(conn, page_id)
    now = next(tag for tag in entities.settled(entities.page_rows(conn, page_id), lines) if tag['id'] == entity_id)
    span_fields = ('start_line_id', 'start_offset', 'end_line_id', 'end_offset')
    span = tuple(row[field] for field in span_fields)
    text_snapshot = row['text_snapshot']
    if any(field in body.model_fields_set for field in span_fields):
        given = [getattr(body, field) for field in span_fields]
        try:
            span = entities.trimmed_span(lines, *(now[f] if g is None else g for f, g in zip(span_fields, given)))
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        text_snapshot = entities.slice_span_text(lines, *span)
    elif body.checked:
        # A check is given to the text the tag covers now, so that is what it is held to from here.
        if not now['placed']:
            raise HTTPException(409, 'its text is no longer on the page - tag it again or delete it')
        span = tuple(now[field] for field in span_fields)
        text_snapshot = entities.slice_span_text(lines, *span)
    checked = int(body.checked) if body.checked is not None else int(row['checked'])
    needs_review = int(body.needs_review) if body.needs_review is not None else (0 if body.checked else int(row['needs_review']))
    conn.execute(
        'UPDATE entities SET class_id = ?, start_line_id = ?, start_offset = ?, end_line_id = ?, '
        "end_offset = ?, text_snapshot = ?, checked = ?, needs_review = ?, updated_at = datetime('now') "
        'WHERE id = ?',
        (class_id, *span, text_snapshot, checked, needs_review, entity_id))
    conn.commit()
    return entities.one_payload(conn, entity_id, page_id, classes_by_id, lines)


@router.delete('/api/entities/{entity_id}')
def delete_entity(entity_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Soft-delete a tagged entity span."""
    row = conn.execute('SELECT page_id FROM entities WHERE id = ? AND deleted = 0', (entity_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    page_id = int(row['page_id'])
    require_page_access(conn, page_id, user)
    require_role_on(conn, 'page', page_id, user, 'annotator')
    keying.refuse(conn, 'page', page_id, user)
    conn.execute("UPDATE entities SET deleted = 1, updated_at = datetime('now') WHERE id = ?", (entity_id,))
    conn.commit()
    return {'ok': True}


def _tag_to_spread(conn, entity_id: int, user: dict) -> dict:
    row = conn.execute('SELECT job_id, page_id FROM entities WHERE id = ? AND deleted = 0', (entity_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    require_page_access(conn, row['page_id'], user)
    require_job_role(conn, row['job_id'], user, 'annotator')
    keying.refuse(conn, 'page', row['page_id'], user)
    classes_by_id = {c['id']: c for c in entities.ensure_job_classes(conn, row['job_id'])}
    return entities.one_payload(conn, entity_id, row['page_id'], classes_by_id,
                                entities.ordered_page_lines(conn, row['page_id']))


def _tally(page_ids: list[int]) -> dict:
    return {'count': len(page_ids), 'pages': len(set(page_ids))}


@router.get('/api/entities/{entity_id}/matches')
def count_entity_matches(entity_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Count the untagged places in the dataset that say what this tag says."""
    tag = _tag_to_spread(conn, entity_id, user)
    return _tally([place[0] for place in entity_matches.untagged_matches(conn, tag, user['username'])])


@router.post('/api/entities/{entity_id}/matches', status_code=201)
def suggest_entity_matches(entity_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Tag those places with the same class, as suggestions somebody still has to confirm."""
    tag = _tag_to_spread(conn, entity_id, user)
    if not tag['placed'] or not tag['checked'] or tag['needs_review']:
        raise HTTPException(409, 'confirm this tag first')
    places = entity_matches.untagged_matches(conn, tag, user['username'])
    conn.executemany(
        'INSERT INTO entities (job_id, page_id, class_id, start_line_id, start_offset, '
        'end_line_id, end_offset, text_snapshot, needs_review, source, author, checked) '
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'match', ?, 0)",
        [(tag['job_id'], page_id, tag['class_id'], *span, user['username']) for page_id, *span in places])
    conn.commit()
    return _tally([place[0] for place in places])


@router.delete('/api/entities/{entity_id}/matches')
def dismiss_entity_matches(entity_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Take back the suggestions with this tag's class and text that nobody confirmed."""
    tag = _tag_to_spread(conn, entity_id, user)
    words = tag['text_snapshot'].split()
    alike = [row for row in conn.execute(
        'SELECT t.id, t.page_id, t.text_snapshot FROM entities t JOIN pages p ON p.id = t.page_id '
        "WHERE t.job_id = :job AND t.class_id = :class AND t.source = 'match' AND t.checked = 0 AND t.deleted = 0 "
        f"AND {keying.not_keyed_by('p')}",
        {'job': tag['job_id'], 'class': tag['class_id'], 'me': user['username']})
        if row['text_snapshot'].split() == words]
    conn.executemany("UPDATE entities SET deleted = 1, updated_at = datetime('now') WHERE id = ?",
                     [(row['id'],) for row in alike])
    conn.commit()
    return _tally([row['page_id'] for row in alike])


@router.get('/api/jobs/{job_id}/entities/next-open')
def next_open_entity_page(job_id: str, after: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """The next page with a tag to confirm or review, going round after the given one."""
    require_job_access(conn, job_id, user)
    return {'page_id': entity_matches.next_open_page(conn, job_id, after, user['username'])}


class PretagBody(BaseModel):
    model_id: int


@router.post('/api/pages/{page_id}/entities/pretag')
def pretag_page_entities(page_id: int, body: PretagBody, conn=Depends(get_db),
                         user: dict = Depends(current_user)):
    """Ask a configured language model to pre-tag named entities on one page for review."""
    if not config.ENABLE_LLM_OCR:
        raise HTTPException(403, 'LLM pre-annotation is disabled on this deployment')
    require_page_access(conn, page_id, user)
    require_role_on(conn, 'page', page_id, user, 'annotator')
    keying.refuse(conn, 'page', page_id, user)
    page = conn.execute('SELECT id, job_id FROM pages WHERE id = ? AND deleted = 0', (page_id,)).fetchone()
    if page is None:
        raise HTTPException(404)
    usable = {m['id'] for m in llm.usable_models(conn, user)}
    if body.model_id not in usable:
        raise HTTPException(400, 'that LLM model is not available to you')
    data_use.require_llm(conn, page['job_id'], [body.model_id])
    try:
        created = entity_pretag.pretag_page(conn, page_id, body.model_id, user)
    except LookupError as exc:
        raise HTTPException(404, str(exc))
    except llm.SecretUnavailable as exc:
        raise HTTPException(503, str(exc))
    except llm_usage.LimitReached as exc:
        raise HTTPException(429, str(exc))
    except llm_client.LlmError as exc:
        raise HTTPException(502, str(exc))
    return {'entities': created}


@router.get('/api/jobs/{job_id}/entities/export')
def export_job_entities(job_id: str, format: str = Query(default='tei'),
                        conn=Depends(get_db), user: dict = Depends(current_user)):
    """Export a dataset's tagged entities as TEI XML, JSON, or BIO/CoNLL."""
    require_job_role(conn, job_id, user, 'annotator')
    data_use.require_export(conn, job_id, user)
    job = store.get_job(conn, job_id)
    if job is None:
        raise HTTPException(404)
    slug = ''.join(ch if ch.isalnum() or ch in '-_' else '_' for ch in job['name']).strip('_') or job_id
    fmt = format.lower().strip()
    if fmt == 'tei':
        xml = entities.export_tei(conn, job_id)
        return Response(content=xml.encode('utf-8'), media_type='application/xml',
                        headers={'Content-Disposition': f'attachment; filename="{slug}_entities.tei.xml"'})
    if fmt == 'json':
        data = entities.export_json(conn, job_id)
        return Response(content=json.dumps(data, ensure_ascii=False, indent=2).encode('utf-8'),
                        media_type='application/json',
                        headers={'Content-Disposition': f'attachment; filename="{slug}_entities.json"'})
    if fmt == 'bio':
        bio = entities.export_bio(conn, job_id)
        return Response(content=bio.encode('utf-8'), media_type='text/plain; charset=utf-8',
                        headers={'Content-Disposition': f'attachment; filename="{slug}_entities.bio.txt"'})
    raise HTTPException(400, 'format must be one of tei, json, bio')
