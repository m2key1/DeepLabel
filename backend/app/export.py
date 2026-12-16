import json
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

from app import formats, iiif, layout_shapes, metadata, page_types, rights
from app.caches import counted_page


def _line_text(line: dict) -> str:
    return line['corrected_text'] if line['corrected_text'] is not None else (line['text'] or '')


# Five places is a tenth of a pixel on a ten-thousand pixel scan, and the geometry arrives
# as doubles: one corner of one line spells 0.07833333333333334 where 0.07833 says the same
# thing. Over a volume that is most of the payload, to send and to parse alike.
PLACES = 5


def _rounded(polygon: list) -> list:
    return [[round(x, PLACES), round(y, PLACES)] for x, y in polygon]


def collect_job(conn, job_id: str, checked_only: bool = False) -> dict:
    job = conn.execute('SELECT id, name, owner, created_at, layout_shape, iiif_source, metadata, rights, '
                       'transcription_licence FROM jobs WHERE id = ?', (job_id,)).fetchone()
    outlines = job is not None and layout_shapes.outlines(job['layout_shape'])
    page_rows = conn.execute(
        f'SELECT * FROM pages WHERE job_id = ? AND {counted_page()} ORDER BY idx', (job_id,)).fetchall()
    elements_by_page: dict[int, list] = defaultdict(list)
    for element in conn.execute(
            f'SELECT e.* FROM elements e JOIN pages p ON p.id = e.page_id '
            f'WHERE p.job_id = ? AND {counted_page("p")} AND e.deleted = 0 '
            'ORDER BY e.page_id, e.order_idx', (job_id,)):
        elements_by_page[element['page_id']].append(element)
    lines_by_element: dict[int, list] = defaultdict(list)
    checked_clause = ' AND l.checked = 1' if checked_only else ''
    for line in conn.execute(
            f'SELECT l.* FROM lines l JOIN elements e ON e.id = l.element_id '
            f'JOIN pages p ON p.id = e.page_id '
            f'WHERE p.job_id = ? AND {counted_page("p")} AND e.deleted = 0 AND l.deleted = 0'
            f'{checked_clause} ORDER BY l.element_id, l.order_idx', (job_id,)):
        lines_by_element[line['element_id']].append(line)
    pages = []
    for page in page_rows:
        entry = _build_page_entry(page, elements_by_page.get(page['id'], ()), lines_by_element, outlines)
        if checked_only and not any(element['lines'] for element in entry['elements']):
            continue
        pages.append(entry)
    held = rights.of_job(job) if job else {}
    described = {**{k: job[k] for k in ('id', 'name', 'owner', 'created_at')},
                 'metadata': metadata.of(job['metadata']),
                 'rights': {field: held[field] for field in ('status', *(f for f, _ in rights.TEXT_FIELDS))},
                 'transcription_licence': held['transcription_licence'],
                 'page_types': page_types.listed(conn, job_id)} if job else {}
    if job and job['iiif_source']:
        described['iiif_source'] = json.loads(job['iiif_source'])
    return {'job': described, 'pages': pages}


def _build_page_entry(page, page_elements, lines_by_element: dict[int, list], outlines: bool) -> dict:
    elements = []
    for element in page_elements:
        lines = [
            {'id': l['id'], 'order_idx': l['order_idx'],
             'polygon': _rounded(json.loads(l['polygon'])),
             'text': l['text'], 'corrected_text': l['corrected_text'],
             'confidence': l['confidence'], 'checked': bool(l['checked'])}
            for l in lines_by_element.get(element['id'], ())
        ]
        elements.append({'order_idx': element['order_idx'], 'class_name': element['class_name'],
                         'bbox': [round(v, PLACES) for v in json.loads(element['bbox'])],
                         'conf': element['conf'],
                         'kind': element['kind'], 'lines': lines,
                         **({'polygon': _rounded(json.loads(element['polygon']))}
                            if outlines and element['polygon'] else {})})
    return {'id': page['id'], 'idx': page['idx'], 'filename': page['filename'],
            'width': page['width'], 'height': page['height'],
            # The way up, because the reader draws the scan from its tiles and
            # those are rewritten when a page is turned - without it the browser
            # would keep handing back the ones from before the turn.
            'rotation': page['rotation'],
            # Which pages were reviewed whole, so an import elsewhere keeps them ground truth.
            'layout_checked': bool(page['layout_checked']), 'lines_checked': bool(page['lines_checked']),
            'metadata': metadata.of(page['metadata']),
            # NULL is Text, a page type of its own when the dataset gave it one.
            'page_type': page['page_type'],
            # Its own rights, where it does not follow the dataset's.
            'rights': rights.of_page(page['rights']),
            'elements': elements,
            **({'iiif': {k: v for k, v in json.loads(page['iiif']).items() if k != 'image'}}
               if page['iiif'] else {})}


def page_entry(conn, page, outlines: bool, checked_only: bool = False) -> dict:
    """One page of an export, its elements and lines in reading order."""
    page_elements = conn.execute(
        'SELECT * FROM elements WHERE page_id = ? AND deleted = 0 ORDER BY order_idx', (page['id'],)).fetchall()
    lines_by_element: dict[int, list] = defaultdict(list)
    checked_clause = ' AND l.checked = 1' if checked_only else ''
    for line in conn.execute(
            f'SELECT l.* FROM lines l JOIN elements e ON e.id = l.element_id '
            f'WHERE e.page_id = ? AND e.deleted = 0 AND l.deleted = 0{checked_clause} '
            'ORDER BY l.element_id, l.order_idx', (page['id'],)):
        lines_by_element[line['element_id']].append(line)
    return _build_page_entry(page, page_elements, lines_by_element, outlines)


def page_markdown(page: dict) -> str:
    parts = [f"## Page {page['idx'] + 1}: {page['filename']}\n"]
    for element in page['elements']:
        text = '\n'.join(_line_text(l) for l in element['lines']).strip()
        if not text:
            continue
        parts.append(f"**{element['class_name']}**\n\n{text}\n")
    return '\n'.join(parts)


def to_markdown(data: dict) -> str:
    parts = [f"# {data['job'].get('name', '')}\n"]
    parts += [page_markdown(page) for page in data['pages']]
    return '\n'.join(parts)


def to_text(data: dict) -> str:
    parts = []
    for page in data['pages']:
        lines = [_line_text(l) for e in page['elements'] for l in e['lines']]
        parts.append('\n'.join(l for l in lines if l))
    return '\n\n'.join(parts)


def _archive_filenames(pages: list[dict]) -> dict[int, str]:
    """Each page's filename under images/ in an archive: its own when unique, or prefixed
    with its page stem when two pages share a filename so neither overwrites the other."""
    counts = Counter(page['filename'] for page in pages)
    taken: set[str] = set()
    names: dict[int, str] = {}
    for page in pages:
        name = page['filename']
        if counts[name] > 1 or name in taken:
            candidate = f'{page_stem(page)}_{name}'
            while candidate in taken:
                candidate = f'{page_stem(page)}_{page["id"]}_{name}'
            name = candidate
        taken.add(name)
        names[page['id']] = name
    return names


def write_archive(conn, data: dict, files: dict[str, str], out, scans: bool = True) -> None:
    """A zip of these text files and every page's scan under images/, written to `out` (a
    path or a file object) so a volume's worth of scans never has to fit in memory. The
    scans are stored as they are - they are compressed already."""
    source = data['job'].get('iiif_source')
    files = {**files, 'RIGHTS.txt': rights.notice(data['job'], data['pages'])}
    if source:
        files = {**files, 'SOURCE.txt': source_note(source)}
    names = _archive_filenames(data['pages'])
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, text in files.items():
            zf.writestr(name, text)
        written = set()
        for page in data['pages'] if scans else []:
            name = f"images/{names[page['id']]}"
            if name in written:
                continue
            row = conn.execute('SELECT source_file FROM pages WHERE id = ?', (page['id'],)).fetchone()
            if row and row['source_file'] and Path(row['source_file']).is_file():
                zf.write(row['source_file'], name, compress_type=zipfile.ZIP_STORED)
                written.add(name)


def source_note(source: dict) -> str:
    rows = [('Imported from the IIIF manifest', source['manifest']), ('Title', source.get('label')),
            ('Attribution', source.get('attribution')), ('Rights', source.get('rights'))]
    return ''.join(f'{label}: {value}\n' for label, value in rows if value)


def iiif_files(data: dict) -> dict[str, str]:
    """Each IIIF page's lines as an annotation page on its original canvas."""
    stems = _file_stems(data)
    return {f'annotations/{stems[page["id"]]}.json':
            json.dumps(iiif.annotation_page(page, data['job']['id']), ensure_ascii=False, indent=2)
            for page in data['pages'] if page.get('iiif')}


def page_stem(page: dict) -> str:
    return f"page_{page['idx'] + 1:04d}"


def deeplabel_files(data: dict) -> dict[str, str]:
    """DeepLabel's own archive: the whole dataset as job.json, which an import elsewhere
    reads back with every class, correction and check, and each page as JSON and Markdown."""
    names = _archive_filenames(data['pages'])
    archive_pages = [{**page, 'filename': names[page['id']]} for page in data['pages']]
    payload = {**data, 'pages': archive_pages}
    files = {'job.json': json.dumps(payload, ensure_ascii=False, indent=2)}
    for page in archive_pages:
        files[f'pages/{page_stem(page)}.json'] = json.dumps(page, ensure_ascii=False, indent=2)
        files[f'pages/{page_stem(page)}.md'] = page_markdown(page)
    return files


def _file_stems(data: dict) -> dict[int, str]:
    """Each page's file named after its scan, as Transkribus and eScriptorium name theirs;
    two scans of one name fall back to the page number."""
    stems = [Path(page['filename']).stem for page in data['pages']]
    return {page['id']: stem if stems.count(stem) == 1 else page_stem(page)
            for page, stem in zip(data['pages'], stems)}


def standard_files(data: dict, fmt: str) -> dict[str, str]:
    """The dataset in a standard format: PAGE XML, ALTO or hOCR as a file per page, TEI as
    one document. The scans go beside them in the archive."""
    names = _archive_filenames(data['pages'])
    sized = [{**page, 'filename': names[page['id']]} for page in data['pages']
             if page.get('width') and page.get('height')]
    if fmt == 'tei':
        return {'tei.xml': formats.tei({**data, 'pages': sized})}
    stems = _file_stems(data)
    title = data['job'].get('name', '')
    source = data['job'].get('iiif_source')
    described = data['job'].get('metadata', [])
    render = {'page': (lambda page: formats.page_xml(page, source, described), 'xml'), 'alto': (formats.alto, 'xml'),
              'hocr': (lambda page: formats.hocr(page, title), 'hocr')}[fmt]
    return {f'{fmt}/{stems[page["id"]]}.{render[1]}': render[0](page) for page in sized}
