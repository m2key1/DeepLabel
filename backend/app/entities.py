"""Named entity tagging (#38): built-in TEI template, per-dataset classes, cross-line
text spans, offset realignment on line text edits, and TEI / JSON / BIO exports."""
import bisect
import difflib
import re
import unicodedata
from collections import defaultdict
from xml.sax.saxutils import escape, quoteattr

BUILTIN_TEMPLATE_NAME = 'TEI Standard'
BUILTIN_TEI_CLASSES = (
    ('persName', 'persName', 'PER', '#2563eb', '1'),
    ('placeName', 'placeName', 'LOC', '#059669', '2'),
    ('orgName', 'orgName', 'ORG', '#d97706', '3'),
    ('roleName', 'roleName', 'ROLE', '#7c3aed', '4'),
    ('date', 'date', 'DATE', '#db2777', '5'),
    ('term', 'term', 'TERM', '#0891b2', '6'),
)

TAG_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_.-]{0,63}$')
BIO_RE = re.compile(r'^[A-Za-z0-9_-]{1,32}$')
COLOR_RE = re.compile(r'^#[0-9a-fA-F]{6}$')
# Marks above a letter and the private-use letters of medieval fonts belong to their word.
WORD_CHARS = r'\w\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ue000-\uf8ff\ufe20-\ufe2f'
TOKEN_RE = re.compile(rf'[{WORD_CHARS}]+|[^{WORD_CHARS}\s]')
NOT_XML_RE = re.compile('[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]')


def display_text(corrected: str | None, ocr: str | None) -> str:
    raw = corrected if corrected is not None else (ocr or '')
    return unicodedata.normalize('NFC', raw)


def seed_builtin_template(conn) -> int:
    row = conn.execute('SELECT id FROM entity_templates WHERE name = ?',
                       (BUILTIN_TEMPLATE_NAME,)).fetchone()
    if row is not None:
        return int(row['id'])
    cur = conn.execute('INSERT INTO entity_templates (name, builtin) VALUES (?, 1)',
                       (BUILTIN_TEMPLATE_NAME,))
    tpl_id = int(cur.lastrowid)
    for idx, (name, tei_tag, bio_label, color, shortcut) in enumerate(BUILTIN_TEI_CLASSES):
        conn.execute(
            'INSERT INTO entity_template_classes (template_id, name, tei_tag, bio_label, color, shortcut, order_idx) '
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
            (tpl_id, name, tei_tag, bio_label, color, shortcut, idx))
    return tpl_id


def list_templates(conn) -> list[dict]:
    seed_builtin_template(conn)
    templates = []
    for row in conn.execute('SELECT * FROM entity_templates ORDER BY builtin DESC, lower(name)').fetchall():
        classes = [dict(c) for c in conn.execute(
            'SELECT id, name, tei_tag, bio_label, color, shortcut, order_idx '
            'FROM entity_template_classes WHERE template_id = ? ORDER BY order_idx, id',
            (row['id'],)).fetchall()]
        templates.append({'id': row['id'], 'name': row['name'], 'builtin': bool(row['builtin']), 'classes': classes})
    return templates


def ensure_job_classes(conn, job_id: str, template_id: int | None = None) -> list[dict]:
    existing = conn.execute(
        'SELECT * FROM job_entity_classes WHERE job_id = ? ORDER BY order_idx, id',
        (job_id,)).fetchall()
    if existing:
        return [dict(r) for r in existing]
    tpl_id = template_id if template_id is not None else seed_builtin_template(conn)
    copy_template_into_job(conn, job_id, tpl_id)
    conn.commit()
    return [dict(r) for r in conn.execute(
        'SELECT * FROM job_entity_classes WHERE job_id = ? ORDER BY order_idx, id',
        (job_id,)).fetchall()]


def copy_template_into_job(conn, job_id: str, template_id: int) -> list[dict]:
    rows = conn.execute(
        'SELECT name, tei_tag, bio_label, color, shortcut, order_idx '
        'FROM entity_template_classes WHERE template_id = ? ORDER BY order_idx, id',
        (template_id,)).fetchall()
    if not rows:
        raise ValueError('entity template not found')
    existing_names = {r['name'] for r in conn.execute(
        'SELECT name FROM job_entity_classes WHERE job_id = ?', (job_id,)).fetchall()}
    next_idx = conn.execute(
        'SELECT COALESCE(MAX(order_idx), -1) + 1 FROM job_entity_classes WHERE job_id = ?',
        (job_id,)).fetchone()[0]
    for r in rows:
        if r['name'] in existing_names:
            continue
        conn.execute(
            'INSERT INTO job_entity_classes (job_id, name, tei_tag, bio_label, color, shortcut, order_idx) '
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
            (job_id, r['name'], r['tei_tag'], r['bio_label'], r['color'],
             '' if class_with_key(conn, job_id, r['shortcut']) else r['shortcut'], next_idx))
        next_idx += 1
    return [dict(r) for r in conn.execute(
        'SELECT * FROM job_entity_classes WHERE job_id = ? ORDER BY order_idx, id',
        (job_id,)).fetchall()]


def class_with_key(conn, job_id: str, shortcut: str, besides: int | None = None) -> str | None:
    """The class of the dataset this key already tags, by name. Upper and lower case are one key."""
    if not shortcut:
        return None
    return next((r['name'] for r in conn.execute(
        'SELECT id, name, shortcut FROM job_entity_classes WHERE job_id = ? ORDER BY order_idx, id', (job_id,))
        if r['id'] != besides and r['shortcut'].lower() == shortcut.lower()), None)


def clean_class_fields(name: str, tei_tag: str, bio_label: str, color: str, shortcut: str) -> tuple[str, str, str, str, str]:
    name = name.strip()
    if not name or len(name) > 64:
        raise ValueError('class name must be 1 to 64 characters')
    tei_tag = tei_tag.strip() or name
    if not TAG_RE.match(tei_tag):
        raise ValueError('TEI tag must be a valid XML element name')
    bio_label = bio_label.strip().upper()
    if not BIO_RE.match(bio_label):
        raise ValueError('BIO label must be 1 to 32 letters, digits, underscore or hyphen')
    color = color.strip() or '#2563eb'
    if not COLOR_RE.match(color):
        raise ValueError('color must be a 6-digit hex color like #2563eb')
    shortcut = shortcut.strip()[:1]
    return name, tei_tag, bio_label, color, shortcut


LINES_IN_ORDER = (
    'SELECT l.id, l.element_id, l.text, l.corrected_text, l.checked, e.page_id '
    'FROM lines l JOIN elements e ON l.element_id = e.id JOIN pages p ON p.id = e.page_id '
    'WHERE {where} AND l.deleted = 0 AND e.deleted = 0 '
    'ORDER BY p.idx, p.id, e.order_idx, l.order_idx, l.id')


def line_of(row) -> dict:
    return {'id': int(row['id']), 'element_id': int(row['element_id']),
            'text': display_text(row['corrected_text'], row['text']), 'checked': bool(row['checked'])}


def ordered_page_lines(conn, page_id: int) -> list[dict]:
    return [line_of(row) for row in conn.execute(LINES_IN_ORDER.format(where='p.id = ?'), (page_id,))]


def slice_span_text(lines: list[dict], start_line_id: int, start_offset: int,
                    end_line_id: int, end_offset: int) -> str:
    idx_by_id = {line['id']: idx for idx, line in enumerate(lines)}
    if start_line_id not in idx_by_id or end_line_id not in idx_by_id:
        raise ValueError('entity span references a line not on this page')
    si, ei = idx_by_id[start_line_id], idx_by_id[end_line_id]
    if si > ei:
        raise ValueError('start line must come before or equal end line')
    start_text = lines[si]['text']
    end_text = lines[ei]['text']
    if start_offset < 0 or start_offset > len(start_text):
        raise ValueError('start_offset out of range')
    if end_offset < 0 or end_offset > len(end_text):
        raise ValueError('end_offset out of range')
    if si == ei:
        if start_offset >= end_offset:
            raise ValueError('entity span must be non-empty')
        return start_text[start_offset:end_offset]
    parts = [start_text[start_offset:]]
    for mid in range(si + 1, ei):
        parts.append(lines[mid]['text'])
    parts.append(end_text[:end_offset])
    text = '\n'.join(parts)
    if not text.strip():
        raise ValueError('entity span must be non-empty')
    return text


def trimmed_span(lines: list[dict], start_line_id: int, start_offset: int,
                 end_line_id: int, end_offset: int) -> tuple[int, int, int, int]:
    """The span without the blanks a selection drags along at either end."""
    text = slice_span_text(lines, start_line_id, start_offset, end_line_id, end_offset)
    if not text.strip():
        raise ValueError('entity span must be non-empty')
    flat = PageText(lines)
    start = flat.starts[start_line_id] + start_offset
    return flat.place(start + len(text) - len(text.lstrip()), start + len(text.rstrip()))


def whole_words(pattern: str) -> re.Pattern:
    return re.compile(rf'(?<![{WORD_CHARS}]){pattern}(?![{WORD_CHARS}])')


def occurrences(needle: str, text: str) -> list[int]:
    """Where `needle` stands in `text` as words of its own."""
    if not needle:
        return []
    return [m.start() for m in whole_words(re.escape(needle)).finditer(text)]


class PageText:
    """A page's lines as one newline-joined text, and the way between a position in it and
    a line's own offsets."""

    def __init__(self, lines: list[dict]):
        self.lines = lines
        self.full = '\n'.join(line['text'] for line in lines)
        self.starts: dict[int, int] = {}
        self.offsets: list[int] = []
        cursor = 0
        for line in lines:
            self.starts[line['id']] = cursor
            self.offsets.append(cursor)
            cursor += len(line['text']) + 1

    def span(self, ent) -> tuple[int, int] | None:
        """Where a tag's stored offsets lie, or None if they no longer name any text."""
        try:
            slice_span_text(self.lines, ent['start_line_id'], ent['start_offset'],
                            ent['end_line_id'], ent['end_offset'])
        except ValueError:
            return None
        return (self.starts[ent['start_line_id']] + ent['start_offset'],
                self.starts[ent['end_line_id']] + ent['end_offset'])

    def place(self, start: int, end: int) -> tuple[int, int, int, int]:
        first = bisect.bisect_right(self.offsets, start) - 1
        last = bisect.bisect_left(self.offsets, end) - 1
        return (self.lines[first]['id'], start - self.offsets[first],
                self.lines[last]['id'], end - self.offsets[last])


def settled(rows, lines: list[dict]) -> list[dict]:
    """A page's tags where their text stands now. A line's text also changes past the line
    routes - a new reading, a merge, a reverted run - so a tag is held to the text it was put
    on: found once more on its line it moves along, anywhere else or in doubt it moves and
    needs review, and with its text gone it stays where it was and needs review. `placed` is
    False once its offsets name no text at all."""
    page = PageText(lines)
    ents = [{**dict(row), 'needs_review': bool(row['needs_review'])} for row in rows]
    spans = [page.span(ent) for ent in ents]
    in_place = [span is not None and page.full[span[0]:span[1]] == ent['text_snapshot']
                for ent, span in zip(ents, spans)]
    taken = {(ent['class_id'], span) for ent, span, kept in zip(ents, spans, in_place) if kept}
    found: dict[str, list[int]] = {}
    for i, ent in enumerate(ents):
        ent['placed'] = spans[i] is not None
        if in_place[i]:
            continue
        needle = ent['text_snapshot']
        if needle not in found:
            found[needle] = occurrences(needle, page.full)
        free = [at for at in found[needle] if (ent['class_id'], (at, at + len(needle))) not in taken]
        line_start = page.starts.get(ent['start_line_id'])
        line_text = next((line['text'] for line in lines if line['id'] == ent['start_line_id']), '')
        on_line = [at for at in free if line_start is not None and line_start <= at <= line_start + len(line_text)]
        sure = len(on_line) == 1
        if on_line:
            at = min(on_line, key=lambda pos: abs(pos - line_start - ent['start_offset']))
        elif len(free) == 1:
            at = free[0]
        else:
            ent['needs_review'] = True
            continue
        spans[i] = (at, at + len(needle))
        taken.add((ent['class_id'], spans[i]))
        (ent['start_line_id'], ent['start_offset'],
         ent['end_line_id'], ent['end_offset']) = page.place(*spans[i])
        ent['placed'] = True
        ent['needs_review'] = ent['needs_review'] or not sure
    return ents


def entity_payload(ent: dict, classes_by_id: dict[int, dict], lines: list[dict]) -> dict:
    """One settled tag as the API shows it."""
    cls = classes_by_id.get(ent['class_id'], {})
    return {
        'id': ent['id'],
        'job_id': ent['job_id'],
        'page_id': ent['page_id'],
        'class_id': ent['class_id'],
        'class_name': cls.get('name', ''),
        'tei_tag': cls.get('tei_tag', ''),
        'bio_label': cls.get('bio_label', ''),
        'color': cls.get('color', '#2563eb'),
        'start_line_id': ent['start_line_id'],
        'start_offset': ent['start_offset'],
        'end_line_id': ent['end_line_id'],
        'end_offset': ent['end_offset'],
        'text': slice_span_text(lines, ent['start_line_id'], ent['start_offset'], ent['end_line_id'],
                                ent['end_offset']) if ent['placed'] else ent['text_snapshot'],
        'text_snapshot': ent['text_snapshot'],
        'needs_review': ent['needs_review'],
        'placed': ent['placed'],
        'source': ent['source'],
        'author': ent['author'],
        'checked': bool(ent['checked']),
        'created_at': ent['created_at'],
    }


def page_payloads(rows, classes_by_id: dict[int, dict], lines: list[dict]) -> list[dict]:
    return [entity_payload(ent, classes_by_id, lines) for ent in settled(rows, lines)]


def page_rows(conn, page_id: int) -> list:
    return conn.execute('SELECT * FROM entities WHERE page_id = ? AND deleted = 0 ORDER BY id',
                        (page_id,)).fetchall()


def one_payload(conn, entity_id: int, page_id: int, classes_by_id: dict[int, dict], lines: list[dict]) -> dict:
    """One tag settled among the others of its page, as listing the page would show it."""
    return next(e for e in page_payloads(page_rows(conn, page_id), classes_by_id, lines) if e['id'] == entity_id)


def _realign_interval(opcodes: list, start: int, end: int, new_len: int) -> tuple[int, int, bool]:
    """Map interval `[start, end)` from old text to new text using difflib opcodes.
    Returns `(new_start, new_end, unambiguous)`. Never drops an interval."""
    if start == end:
        return min(start, new_len), min(end, new_len), False
    # Check if every character inside [start, end) belongs exclusively to 'equal' blocks
    # with no insertions strictly inside (start, end).
    new_s: int | None = None
    new_e: int | None = None
    unambiguous = True
    for tag, i1, i2, j1, j2 in opcodes:
        if tag == 'equal':
            if i1 <= start < i2:
                new_s = j1 + (start - i1)
            if i1 < end <= i2:
                new_e = j1 + (end - i1)
        else:
            # Insertion strictly inside (start, end) or any delete/replace overlapping [start, end).
            if tag == 'insert' and start < i1 < end:
                unambiguous = False
            elif tag != 'insert' and i1 < end and i2 > start:
                unambiguous = False
            if new_s is None and i1 <= start <= i2:
                new_s = j1
            if new_e is None and i1 <= end <= i2:
                new_e = j2
    if new_s is None:
        new_s = min(start, new_len)
        unambiguous = False
    if new_e is None:
        new_e = min(end, new_len)
        unambiguous = False
    new_s = max(0, min(new_s, new_len))
    new_e = max(new_s, min(new_e, new_len))
    return new_s, new_e, unambiguous


def realign_line_entities(conn, line_id: int, old_text: str, new_text: str) -> None:
    """Adjust entity offsets on `line_id` after its text changes. Unambiguous edits shift
    offsets silently; edits that touch inside a tagged span keep the span clamped and set
    `needs_review = 1`. Entities are never dropped."""
    old_nfc = unicodedata.normalize('NFC', old_text or '')
    new_nfc = unicodedata.normalize('NFC', new_text or '')
    if old_nfc == new_nfc:
        return
    # Locate the page so we can also detect cross-line spans passing through this middle line.
    page_row = conn.execute(
        'SELECT e.page_id FROM lines l JOIN elements e ON l.element_id = e.id WHERE l.id = ?',
        (line_id,)).fetchone()
    if page_row is None:
        return
    page_id = int(page_row['page_id'])
    rows = page_rows(conn, page_id)
    if not rows:
        return

    lines = ordered_page_lines(conn, page_id)
    before = [{**line, 'text': old_nfc} if line['id'] == line_id else line for line in lines]
    idx_by_id = {ln['id']: i for i, ln in enumerate(lines)}
    line_idx = idx_by_id.get(line_id)
    opcodes = difflib.SequenceMatcher(None, old_nfc, new_nfc, autojunk=False).get_opcodes()
    new_len = len(new_nfc)

    for row in settled(rows, before):
        if not row['placed']:
            continue
        s_id, e_id = int(row['start_line_id']), int(row['end_line_id'])
        s_off, e_off = int(row['start_offset']), int(row['end_offset'])
        if s_id == line_id and e_id == line_id:
            ns, ne, ok = _realign_interval(opcodes, s_off, e_off, new_len)
            flag = int(row['needs_review']) if ok else 1
            conn.execute(
                "UPDATE entities SET start_line_id = ?, end_line_id = ?, start_offset = ?, end_offset = ?, "
                "needs_review = ?, updated_at = datetime('now') WHERE id = ?",
                (line_id, line_id, ns, ne, flag, row['id']))
        elif s_id == line_id:
            ns, _, ok = _realign_interval(opcodes, s_off, len(old_nfc), new_len)
            flag = int(row['needs_review']) if ok else 1
            conn.execute(
                "UPDATE entities SET start_line_id = ?, start_offset = ?, end_line_id = ?, end_offset = ?, "
                "needs_review = ?, updated_at = datetime('now') WHERE id = ?",
                (line_id, ns, e_id, e_off, flag, row['id']))
        elif e_id == line_id:
            _, ne, ok = _realign_interval(opcodes, 0, e_off, new_len)
            flag = int(row['needs_review']) if ok else 1
            conn.execute(
                "UPDATE entities SET start_line_id = ?, start_offset = ?, end_line_id = ?, end_offset = ?, "
                "needs_review = ?, updated_at = datetime('now') WHERE id = ?",
                (s_id, s_off, line_id, ne, flag, row['id']))
        elif line_idx is not None and s_id in idx_by_id and e_id in idx_by_id:
            if idx_by_id[s_id] < line_idx < idx_by_id[e_id]:
                conn.execute(
                    "UPDATE entities SET needs_review = 1, updated_at = datetime('now') WHERE id = ?",
                    (row['id'],))


def _page_entity_data(conn, job_id: str) -> tuple[dict, list[dict], list[dict]]:
    job = conn.execute('SELECT id, name FROM jobs WHERE id = ?', (job_id,)).fetchone()
    if job is None:
        raise LookupError('dataset not found')
    classes = ensure_job_classes(conn, job_id)
    classes_by_id = {c['id']: c for c in classes}
    pages = conn.execute(
        'SELECT id, idx, filename FROM pages WHERE job_id = ? AND deleted = 0 ORDER BY idx, id',
        (job_id,)).fetchall()
    lines_by_page: dict[int, list[dict]] = defaultdict(list)
    for row in conn.execute(
            'SELECT e.page_id, l.id, l.text, l.corrected_text FROM lines l '
            'JOIN elements e ON e.id = l.element_id '
            'JOIN pages p ON p.id = e.page_id '
            "WHERE p.job_id = ? AND p.deleted = 0 AND e.deleted = 0 AND e.kind != 'container' "
            'AND l.deleted = 0 ORDER BY e.page_id, e.order_idx, e.id, l.order_idx, l.id',
            (job_id,)):
        lines_by_page[int(row['page_id'])].append({
            'id': int(row['id']),
            'text': display_text(row['corrected_text'], row['text']),
        })
    ents_by_page: dict[int, list] = defaultdict(list)
    for row in conn.execute(
            'SELECT * FROM entities WHERE job_id = ? AND deleted = 0 ORDER BY page_id, id',
            (job_id,)):
        ents_by_page[int(row['page_id'])].append(row)
    pages_out = []
    for p in pages:
        pid = int(p['id'])
        lines = lines_by_page.get(pid, [])
        entities = page_payloads(ents_by_page.get(pid, ()), classes_by_id, lines)
        pages_out.append({'page_id': pid, 'idx': int(p['idx']), 'filename': p['filename'],
                          'lines': lines, 'entities': entities})
    return dict(job), classes, pages_out


def _confirmed_spans(lines: list[dict], entities: list[dict]) -> tuple[str, list[tuple[int, int, dict]]]:
    """A page's text and the tags a person stands behind, each as `(start, end, entity)`,
    by start and with the longer one first."""
    page = PageText(lines)
    spans = [(*page.span(ent), ent) for ent in entities
             if ent['checked'] and not ent['needs_review'] and ent['placed']]
    spans.sort(key=lambda item: (item[0], -item[1], item[2]['id']))
    return page.full, spans


def _xml_text(text: str) -> str:
    return escape(NOT_XML_RE.sub('', text)).replace('\n', '<lb/>\n')


def _tei_inline(full: str, spans: list[tuple[int, int, dict]]) -> tuple[str, list[dict]]:
    """The text with its tags as elements, one inside another where they nest, and the tags
    left out because they cross one that is already open."""
    out: list[str] = []
    crossing: list[dict] = []
    still_open: list[tuple[int, str]] = []
    pos = 0

    def close_until(limit: int) -> None:
        nonlocal pos
        while still_open and still_open[-1][0] <= limit:
            end, tag = still_open.pop()
            out.append(f'{_xml_text(full[pos:end])}</{tag}>')
            pos = end

    for start, end, ent in spans:
        close_until(start)
        if still_open and end > still_open[-1][0]:
            crossing.append(ent)
            continue
        tag = ent['tei_tag'] if TAG_RE.match(ent['tei_tag'] or '') else 'rs'
        out.append(f'{_xml_text(full[pos:start])}<{tag}>')
        pos = start
        still_open.append((end, tag))
    close_until(len(full))
    out.append(_xml_text(full[pos:]))
    return ''.join(out), crossing


def export_json(conn, job_id: str) -> dict:
    job, classes, pages = _page_entity_data(conn, job_id)
    return {
        'job_id': job['id'],
        'job_name': job['name'],
        'classes': classes,
        'pages': pages,
    }


def export_tei(conn, job_id: str) -> str:
    """The dataset's text with its confirmed tags as inline TEI elements. A tag that crosses
    another cannot be one; it is named in a comment under its page break."""
    job, _, pages = _page_entity_data(conn, job_id)
    out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<TEI xmlns="http://www.tei-c.org/ns/1.0">',
        '  <teiHeader>',
        '    <fileDesc>',
        f'      <titleStmt><title>{_xml_text(job["name"])}</title></titleStmt>',
        '      <publicationStmt><p>Exported from DeepLabel</p></publicationStmt>',
        '      <sourceDesc><p>Transcribed and annotated in DeepLabel</p></sourceDesc>',
        '    </fileDesc>',
        '  </teiHeader>',
        '  <text>',
        '    <body>',
    ]
    for page in pages:
        facs = quoteattr(NOT_XML_RE.sub('', page['filename']))
        out.append(f'      <pb n="{page["idx"] + 1}" facs={facs}/>')
        inline, crossing = _tei_inline(*_confirmed_spans(page['lines'], page['entities']))
        for ent in crossing:
            named = NOT_XML_RE.sub('', f'{ent["class_name"]} "{ent["text"]}"').replace('\n', ' ').replace('--', '- -')
            out.append(f'      <!-- left out, as it crosses another tag: {named} -->')
        out.append(f'      <p>{inline}</p>')
    out += ['    </body>', '  </text>', '</TEI>', '']
    return '\n'.join(out)


def export_bio(conn, job_id: str) -> str:
    """Export CoNLL/BIO-tagged text (`token\\tTAG`) per page for NER training, from confirmed
    tags. A token has one label, so of tags inside one another the outer one counts."""
    _, _, pages = _page_entity_data(conn, job_id)
    out: list[str] = []
    for page in pages:
        out.append(f'# page {page["idx"] + 1} {page["filename"]}')
        full, spans = _confirmed_spans(page['lines'], page['entities'])
        kept: list[tuple[int, int, dict]] = []
        last_end = 0
        for gs, ge, ent in spans:
            if gs >= last_end:
                kept.append((gs, ge, ent))
                last_end = ge
        span_idx = 0
        active_id: int | None = None
        for match in TOKEN_RE.finditer(full):
            ts, te = match.start(), match.end()
            while span_idx < len(kept) and kept[span_idx][1] <= ts:
                span_idx += 1
            tag = 'O'
            if span_idx < len(kept):
                gs, ge, ent = kept[span_idx]
                if ts < ge and te > gs:
                    label = ent['bio_label'] or 'ENT'
                    if active_id == ent['id']:
                        tag = f'I-{label}'
                    else:
                        tag = f'B-{label}'
                        active_id = ent['id']
                else:
                    active_id = None
            else:
                active_id = None
            out.append(f'{match.group(0)}\t{tag}')
        out.append('')
    return '\n'.join(out)
