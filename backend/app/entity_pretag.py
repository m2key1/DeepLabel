"""LLM-assisted named entity pre-tagging kept separate from app.entities so model runner
subprocesses importing app.store never pull httpx or cryptography into a model venv."""
import json
import unicodedata

from app import entities, llm, llm_client


def _parse_json_array(raw: str) -> list[dict]:
    text = (raw or '').strip()
    if text.startswith('```'):
        text = text.split('\n', 1)[1] if '\n' in text else text[3:]
        text = text.rsplit('```', 1)[0].strip()
    start = text.find('[')
    end = text.rfind(']')
    if start == -1 or end == -1 or end < start:
        return []
    try:
        parsed = json.loads(text[start:end + 1])
    except ValueError:
        return []
    return [item for item in parsed if isinstance(item, dict)] if isinstance(parsed, list) else []


def _locate_span(lines: list[dict], start_idx: int, end_idx: int, needle: str
                 ) -> tuple[int, int, int, int] | None:
    if not needle or start_idx < 0 or end_idx >= len(lines) or start_idx > end_idx:
        return None
    if start_idx == end_idx:
        pos = lines[start_idx]['text'].find(needle)
        if pos == -1:
            return None
        return lines[start_idx]['id'], pos, lines[start_idx]['id'], pos + len(needle)
    parts = [p for p in needle.split('\n')]
    first_part = parts[0]
    last_part = parts[-1]
    s_pos = lines[start_idx]['text'].find(first_part) if first_part else 0
    if s_pos == -1:
        return None
    e_pos = lines[end_idx]['text'].find(last_part)
    if e_pos == -1:
        return None
    return lines[start_idx]['id'], s_pos, lines[end_idx]['id'], e_pos + len(last_part)


def pretag_page(conn, page_id: int, model_id: int, user: dict) -> list[dict]:
    """Ask a configured language model to propose entity spans on one page."""
    page = conn.execute('SELECT id, job_id FROM pages WHERE id = ? AND deleted = 0', (page_id,)).fetchone()
    if page is None:
        raise LookupError('page not found')
    job_id = page['job_id']
    classes = entities.ensure_job_classes(conn, job_id)
    lines = entities.ordered_page_lines(conn, page_id)
    if not lines or not classes:
        return []

    model, connection, api_key = llm.credentials(conn, model_id)
    class_desc = '\n'.join(f"- {c['name']} (BIO: {c['bio_label']}, TEI: <{c['tei_tag']}>)" for c in classes)
    numbered = '\n'.join(f'[{i}] {ln["text"]}' for i, ln in enumerate(lines))
    prompt = (
        'Identify named entities in the following numbered lines of historical text.\n'
        'Allowed classes:\n'
        f'{class_desc}\n\n'
        'Return ONLY a JSON array of objects, each with:\n'
        '{"class": "<class name>", "start_line": <int>, "end_line": <int>, "text": "<exact substring, with \\n across line breaks>"}\n'
        'Use exact character substrings from the lines. Do not invent text or add commentary.\n\n'
        f'Lines:\n{numbered}'
    )
    answer = llm_client.complete_text(
        connection['base_url'], api_key, model['model'], prompt,
        temperature=model['temperature'], max_tokens=model['max_tokens'], extra=llm.extra_body(model))

    by_name = {c['name'].lower(): c for c in classes}
    by_bio = {c['bio_label'].lower(): c for c in classes}
    existing = {
        (r['class_id'], r['start_line_id'], r['start_offset'], r['end_line_id'], r['end_offset'])
        for r in conn.execute(
            'SELECT class_id, start_line_id, start_offset, end_line_id, end_offset '
            'FROM entities WHERE page_id = ? AND deleted = 0', (page_id,)).fetchall()
    }
    created_ids: list[int] = []
    author = f"llm:{model['label']}"
    for item in _parse_json_array(answer.get('text', '')):
        raw_cls = str(item.get('class') or '').strip().lower()
        cls = by_name.get(raw_cls) or by_bio.get(raw_cls)
        if cls is None:
            continue
        try:
            si = int(item.get('start_line', -1))
            ei = int(item.get('end_line', si))
        except (TypeError, ValueError):
            continue
        needle = unicodedata.normalize('NFC', str(item.get('text') or '').strip())
        located = _locate_span(lines, si, ei, needle)
        if located is None:
            continue
        s_id, s_off, e_id, e_off = located
        key = (cls['id'], s_id, s_off, e_id, e_off)
        if key in existing:
            continue
        try:
            snap = entities.slice_span_text(lines, s_id, s_off, e_id, e_off)
        except ValueError:
            continue
        cur = conn.execute(
            'INSERT INTO entities (job_id, page_id, class_id, start_line_id, start_offset, '
            'end_line_id, end_offset, text_snapshot, needs_review, source, author, checked) '
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'llm', ?, 0)",
            (job_id, page_id, cls['id'], s_id, s_off, e_id, e_off, snap, author))
        created_ids.append(int(cur.lastrowid))
        existing.add(key)
    conn.commit()
    classes_by_id = {c['id']: c for c in classes}
    lines_by_page = {page_id: lines}
    if not created_ids:
        return []
    marks = ','.join('?' * len(created_ids))
    rows = conn.execute(f'SELECT * FROM entities WHERE id IN ({marks}) ORDER BY id', created_ids).fetchall()
    return [entities.entity_payload(r, classes_by_id, lines_by_page) for r in rows]
