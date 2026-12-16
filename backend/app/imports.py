"""Parsers for preexisting dataset exports: PAGE XML (Transkribus, eScriptorium,
OCR-D) and ALTO XML (library world, eScriptorium's second format). Both arrive
as a zip of one XML per page plus the page images; regions, line geometry and
transcriptions are ingested directly - nothing needs to be recognized."""

import json
import posixpath
import re
import shutil
import zipfile
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree

from app import config, ingest, metadata, page_types, rights, store


class ImportError_(Exception):
    def __init__(self, detail: str):
        self.detail = detail


# PAGE region @type -> our layout vocabulary. Unknown types stay text-bearing
# paragraphs rather than failing an import over taxonomy differences.
REGION_CLASSES = {
    'paragraph': 'Paragraph',
    'heading': 'Header',
    'header': 'PageHeader',
    'page-number': 'Pagenumber',
    'footnote': 'Footnote',
    'caption': 'Paragraph',
    'marginalia': 'Paragraph',
}


def _local(tag: str) -> str:
    return tag.rsplit('}', 1)[-1]


class UnreadableXml(ValueError):
    pass


def _number(value, what: str) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        raise UnreadableXml(f'{what} "{value}" is not a number')


def _page_size(page, width_attr: str, height_attr: str) -> tuple[int, int]:
    size = []
    for attr in (width_attr, height_attr):
        if not page.get(attr):
            raise UnreadableXml(f'the Page element has no {attr}')
        value = int(_number(page.get(attr), attr))
        if value <= 0:
            raise UnreadableXml(f'the Page element\'s {attr} is {value}')
        size.append(value)
    return size[0], size[1]


def _page_element(root):
    page = next((el for el in root.iter() if _local(el.tag) == 'Page'), None)
    if page is None:
        raise UnreadableXml('it has no Page element')
    return page


def _points(value: str) -> list[tuple[float, float]]:
    pairs = [_number(token, 'coordinate') for token in value.replace(',', ' ').split()]
    return list(zip(pairs[0::2], pairs[1::2]))


def _bbox(points: list[tuple[float, float]], width: int, height: int) -> list[float]:
    xs = [max(0.0, min(x / width, 1.0)) for x, _ in points]
    ys = [max(0.0, min(y / height, 1.0)) for _, y in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def _quad(bbox: list[float]) -> list[list[float]]:
    x0, y0, x1, y1 = bbox
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def _polygon(points: list[tuple[float, float]], width: int, height: int) -> list[list[float]]:
    return [[max(0.0, min(x / width, 1.0)), max(0.0, min(y / height, 1.0))] for x, y in points]


# Elements whose own TextLines make one region of ours. Transkribus and eScriptorium put
# lines in table cells and in regions nested inside regions as well as directly under
# the Page, so every one of them is read wherever it sits, in document order.
LINE_CONTAINERS = {'TextRegion', 'TableCell'}
# What another tool's file says is a table or a separator, the structures read from anyone's
# files; their other boxes without lines are left out.
TABLE_TYPES = {'tableregion', 'table', 'ocr_table'}
SEPARATOR_TYPES = {'separatorregion', 'separator', 'ocr_separator'}


def _structure(name: str) -> dict | None:
    """Another tool's table or separator, as the class and kind it becomes."""
    if name.lower() in TABLE_TYPES:
        return {'class_name': 'Table', 'raw_type': name, 'kind': 'container'}
    if name.lower() in SEPARATOR_TYPES:
        return {'class_name': 'Divider', 'raw_type': name, 'kind': 'container'}
    return None


def _in_reading_order(regions: list[dict]) -> list[dict]:
    """Our own export nests a container's boxes inside it, so its file order is not the
    reading order; each box carries its place, which puts them back."""
    indexed = [(region.pop('order', i), i, region) for i, region in enumerate(regions)]
    indexed.sort(key=lambda item: (item[0], item[1]))
    return [region for _, _, region in indexed]


def _order_from_id(value: str | None) -> int:
    match = re.search(r'r(\d+)$|block_(\d+)$', value or '')
    return int(match.group(1) or match.group(2)) if match else 0


def _region_type(region) -> str:
    if _local(region.tag) == 'TableCell':
        return 'table-cell'
    rtype = region.get('type') or ''
    if not rtype:
        match = re.search(r'type\s*:\s*([\w-]+)', region.get('custom') or '')
        rtype = match.group(1) if match else ''
    return rtype


def _custom(el, tag: str, key: str) -> str | None:
    """One value of PAGE's @custom, which reads `tag {key:value; ...}`."""
    match = re.search(rf'{tag}\s*{{[^}}]*\b{key}\s*:\s*([^;}}]+)', el.get('custom') or '')
    return match.group(1).strip() if match else None


def _page_line(line, width: int, height: int) -> dict | None:
    line_points, text = None, ''
    for part in line:
        if _local(part.tag) == 'Coords':
            line_points = _points(part.get('points') or '')
        if _local(part.tag) == 'TextEquiv':
            unicode_el = next((u for u in part if _local(u.tag) == 'Unicode'), None)
            if unicode_el is not None and unicode_el.text:
                text = unicode_el.text
    if not line_points:
        return None
    # A slanted line's bounding box reaches into the lines above and below, and the
    # crop is deskewed from the polygon - so keep the polygon. Fewer than three points
    # cannot enclose anything, and fall back to the box.
    polygon = (_polygon(line_points, width, height) if len(line_points) >= 3
               else _quad(_bbox(line_points, width, height)))
    return {'polygon': polygon, 'text': text.strip()}


def _written_by_deeplabel(root) -> bool:
    return any(_local(el.tag) in ('Creator', 'softwareName') and (el.text or '').strip() == 'DeepLabel'
               for el in root.iter())


def parse_page_xml(data: bytes) -> dict:
    root = ElementTree.fromstring(data)
    page = _page_element(root)
    width, height = _page_size(page, 'imageWidth', 'imageHeight')
    # Our own export says the dataset's class and which lines were checked; anyone else's is
    # read by PAGE's types alone, and its lines take the import's review setting.
    ours = _written_by_deeplabel(root)
    regions = []
    for region in page.iter():
        tag = _local(region.tag)
        own_class = _custom(region, 'structure', 'type') if ours else None
        structure = None if own_class else _structure(tag)
        if tag not in LINE_CONTAINERS and not own_class and not structure:
            continue
        lines, region_points = [], None
        for child in region:
            if _local(child.tag) == 'Coords':
                region_points = _points(child.get('points') or '')
            if _local(child.tag) == 'TextLine':
                line = _page_line(child, width, height)
                if line and ours:
                    line['checked'] = _custom(child, 'deeplabel', 'checked') == 'true'
                if line:
                    lines.append(line)
        if not lines and not region_points:
            continue
        if not lines and not own_class and not structure:
            continue
        bbox = (_bbox(region_points, width, height) if region_points
                else _region_bbox_from_lines(lines))
        if own_class:
            entry = {'class_name': own_class, 'raw_type': own_class,
                     'kind': _custom(region, 'deeplabel', 'kind') or 'content',
                     'order': int(_custom(region, 'readingOrder', 'index') or 0)}
        elif structure:
            entry = structure
        else:
            rtype = _region_type(region)
            entry = {'class_name': REGION_CLASSES.get(rtype.lower(), 'Paragraph'), 'raw_type': rtype or 'paragraph'}
        regions.append({**entry, 'bbox': bbox, 'lines': lines})
    return {'image': page.get('imageFilename') or '', 'width': width, 'height': height,
            'regions': _in_reading_order(regions) if ours else regions}


def parse_alto(data: bytes) -> dict:
    root = ElementTree.fromstring(data)
    page = _page_element(root)
    width, height = _page_size(page, 'WIDTH', 'HEIGHT')
    image = ''
    for el in root.iter():
        if _local(el.tag) == 'fileName' and el.text:
            image = el.text.strip()
    # A block's class, where our own export named it in a layout tag.
    ours = _written_by_deeplabel(root)
    labels = {el.get('ID'): el.get('LABEL') for el in root.iter() if _local(el.tag) == 'LayoutTag'} if ours else {}
    regions = []
    for block in page.iter():
        tag = _local(block.tag)
        refs = (block.get('TAGREFS') or '').split()
        label = next((labels[ref] for ref in refs if ref in labels), None)
        structure = _structure(block.get('TYPE') or '') if tag == 'ComposedBlock' and not label else None
        if not (tag == 'TextBlock' or (label and tag in ('ComposedBlock', 'GraphicalElement')) or structure):
            continue
        lines = []
        for line in (el for el in block if _local(el.tag) == 'TextLine'):
            words = _alto_words(line)
            x, y, w, h = _alto_box(line)
            outline = next((el.get('POINTS') for el in line.iter() if _local(el.tag) == 'Polygon'), None)
            points = _points(outline) if outline else []
            polygon = (_polygon(points, width, height) if len(points) >= 3
                       else _quad(_bbox([(x, y), (x + w, y + h)], width, height)))
            entry = {'polygon': polygon, 'text': ' '.join(w for w in words if w).strip()}
            # Our own export says which lines were checked; anyone else's leaves it to the text.
            if ours:
                entry['checked'] = 'checked' in (line.get('TAGREFS') or '').split()
            lines.append(entry)
        if not lines and not label and not structure:
            continue
        x, y, w, h = _alto_box(block)
        if not lines and not (w and h):
            continue
        bbox = (_bbox([(x, y), (x + w, y + h)], width, height) if w and h
                else _region_bbox_from_lines(lines))
        if label:
            entry = {'class_name': label, 'raw_type': label, 'kind': 'container' if 'container' in refs else 'content',
                     'order': _order_from_id(block.get('ID'))}
        else:
            entry = structure or {'class_name': 'Paragraph', 'raw_type': 'TextBlock'}
        regions.append({**entry, 'bbox': bbox, 'lines': lines})
    return {'image': image, 'width': width, 'height': height,
            'regions': _in_reading_order(regions) if ours else regions}


def _hocr_props(el) -> dict[str, str]:
    """hOCR's title, `bbox 0 0 10 10; image a.png; x_class Header`, as a dict."""
    props = {}
    for part in (el.get('title') or '').split(';'):
        key, _, value = part.strip().partition(' ')
        if key:
            props[key] = value.strip().strip('"')
    return props


def _hocr_classes(el) -> set[str]:
    return set((el.get('class') or '').split())


def _hocr_bbox(props: dict, what: str) -> tuple[float, float, float, float]:
    values = (props.get('bbox') or '').split()
    if len(values) != 4:
        raise UnreadableXml(f'{what} has no bbox')
    x0, y0, x1, y1 = (_number(v, 'bbox') for v in values)
    return x0, y0, x1, y1


def parse_hocr(data: bytes) -> dict:
    """An hOCR page (Tesseract, OCRopus, Kraken and our own export): its areas as regions and
    their lines with the text of their words. hOCR keeps boxes, so lines arrive upright."""
    root = ElementTree.fromstring(data)
    page = next((el for el in root.iter() if 'ocr_page' in _hocr_classes(el)), None)
    if page is None:
        raise UnreadableXml('it has no ocr_page')
    props = _hocr_props(page)
    _, _, width, height = _hocr_bbox(props, 'the ocr_page')
    width, height = int(width), int(height)
    if width <= 0 or height <= 0:
        raise UnreadableXml('the ocr_page has no size')
    ours = any(el.get('content') == 'DeepLabel' for el in root.iter() if _local(el.tag) == 'meta')
    # Areas hold paragraphs; a page written without areas has only paragraphs. A line belongs
    # to the innermost area around it; one that only a table holds becomes a box of its own,
    # since a table is a container and containers are not read.
    area_class = 'ocr_carea' if any('ocr_carea' in _hocr_classes(el) for el in page.iter()) else 'ocr_par'
    structures = {'ocr_table', 'ocr_separator'}
    parent = {child: el for el in page.iter() for child in el}
    boxes = [el for el in page.iter() if _hocr_classes(el) & ({area_class} | structures)]
    held: dict[int, list] = {id(box): [] for box in boxes}
    for line in (el for el in page.iter() if _hocr_classes(el) & {'ocr_line', 'ocr_textfloat', 'ocr_header', 'ocr_caption'}):
        holder = parent.get(line)
        while holder is not None and id(holder) not in held:
            holder = parent.get(holder)
        if holder is not None:
            held[id(holder)].append(line)
    regions = []
    for box in boxes:
        lines = []
        for line in held[id(box)]:
            line_props = _hocr_props(line)
            x0, y0, x1, y1 = _hocr_bbox(line_props, 'an ocr_line')
            words = [''.join(w.itertext()).strip() for w in line.iter() if 'ocrx_word' in _hocr_classes(w)]
            text = ' '.join(w for w in words if w) or ' '.join(''.join(line.itertext()).split())
            entry = {'polygon': _quad(_bbox([(x0, y0), (x1, y1)], width, height)), 'text': text}
            if ours:
                entry['checked'] = line_props.get('x_checked') == '1'
            lines.append(entry)
        box_props = _hocr_props(box)
        x0, y0, x1, y1 = _hocr_bbox(box_props, 'an ocr_carea')
        bbox = _bbox([(x0, y0), (x1, y1)], width, height)
        label = box_props.get('x_class') if ours else None
        if label:
            regions.append({'class_name': label, 'raw_type': label, 'bbox': bbox, 'lines': lines,
                            'kind': 'container' if box_props.get('x_container') == '1' else 'content',
                            'order': _order_from_id(box.get('id'))})
            continue
        structure = next((_structure(c) for c in _hocr_classes(box) & structures), None)
        if structure:
            regions.append({**structure, 'bbox': bbox, 'lines': []})
            if lines:
                regions.append({'class_name': 'Paragraph', 'raw_type': 'ocr_table', 'bbox': bbox, 'lines': lines})
        elif lines:
            regions.append({'class_name': 'Paragraph', 'raw_type': 'ocr_carea', 'bbox': bbox, 'lines': lines})
    return {'image': props.get('image') or '', 'width': width, 'height': height,
            'regions': _in_reading_order(regions) if ours else regions}


XML_ID = '{http://www.w3.org/XML/1998/namespace}id'


def _px_size(value: str | None, what: str) -> int:
    return int(_number((value or '').removesuffix('px'), what))


def parse_tei(data: bytes) -> list[dict]:
    """A TEI document with a facsimile (Transkribus, eScriptorium and our own export): a page
    per surface, a region per zone with lines inside, and each line's text from the <lb>
    that points at its zone. Lines no <lb> points at are kept, with no text."""
    root = ElementTree.fromstring(data)
    texts: dict[str, str] = {}
    for body in (el for el in root.iter() if _local(el.tag) == 'body'):
        current, buffer = None, []

        def close():
            if current is not None:
                texts[current] = ''.join(buffer).strip()

        for el in body.iter():
            if _local(el.tag) == 'lb':
                close()
                current, buffer = (el.get('facs') or '').lstrip('#') or None, []
                if el.tail:
                    buffer.append(el.tail)
            elif current is not None and _local(el.tag) in ('pb', 'ab', 'p'):
                # A page or region boundary ends the line before it.
                close()
                current, buffer = None, []
            elif current is not None:
                buffer.append((el.text or '') + (el.tail or ''))
        close()
    ours = any(
        'Exported from DeepLabel' in ''.join(el.itertext())
        or any(_local(child.tag) == 'distributor' and (child.text or '').strip() == 'DeepLabel'
               for child in el.iter())
        for el in root.iter() if _local(el.tag) == 'publicationStmt'
    )
    pages = []
    for surface in (el for el in root.iter() if _local(el.tag) == 'surface'):
        graphic = next((el for el in surface if _local(el.tag) == 'graphic'), None)
        width = _px_size(surface.get('lrx') or (graphic.get('width') if graphic is not None else None), 'lrx')
        height = _px_size(surface.get('lry') or (graphic.get('height') if graphic is not None else None), 'lry')
        if width <= 0 or height <= 0:
            raise UnreadableXml('a surface has no size')
        regions = []
        for zone, lines in _tei_regions(surface):
            line_entries = []
            for line_zone in lines:
                points = _points(line_zone.get('points') or '')
                if not points:
                    continue
                polygon = (_polygon(points, width, height) if len(points) >= 3
                           else _quad(_bbox(points, width, height)))
                entry = {'polygon': polygon, 'text': texts.get(line_zone.get(XML_ID), '')}
                if ours:
                    entry['checked'] = line_zone.get('subtype') == 'checked'
                line_entries.append(entry)
            points = _points(zone.get('points') or '')
            zone_type = zone.get('type') or ''
            structure = None if ours else _structure(zone_type)
            if not points and not line_entries:
                continue
            if not line_entries and not ours and not structure:
                continue
            bbox = _bbox(points, width, height) if points else _region_bbox_from_lines(line_entries)
            if ours:
                entry = {'class_name': zone_type or 'Paragraph', 'raw_type': zone_type or 'zone',
                         'kind': 'container' if zone.get('subtype') == 'container' else 'content',
                         'order': _order_from_id(zone.get(XML_ID))}
            else:
                entry = structure or {'class_name': 'Paragraph', 'raw_type': zone_type or 'zone'}
            regions.append({**entry, 'bbox': bbox, 'lines': line_entries})
        if ours:
            regions = _in_reading_order(regions)
        url = graphic.get('url') if graphic is not None else ''
        pages.append({'image': PurePosixPath(url or '').name, 'width': width, 'height': height, 'regions': regions})
    if not pages:
        raise UnreadableXml('it has no facsimile surface')
    return pages


def _tei_regions(surface):
    """Each region zone with its line zones, at any depth: zones nest as regions hold one
    another. A zone is a line when it says so, or when it is untyped and holds no zones."""
    def is_line(zone) -> bool:
        holds_zones = any(_local(el.tag) == 'zone' for el in zone)
        return zone.get('type') == 'line' or (not zone.get('type') and not holds_zones)

    def walk(zone):
        children = [el for el in zone if _local(el.tag) == 'zone']
        yield zone, [c for c in children if is_line(c)]
        for child in children:
            if not is_line(child):
                yield from walk(child)

    for zone in (el for el in surface if _local(el.tag) == 'zone'):
        yield from walk(zone)


def _alto_box(el) -> tuple[float, float, float, float]:
    return tuple(_number(el.get(attr, 0), attr) for attr in ('HPOS', 'VPOS', 'WIDTH', 'HEIGHT'))


def _alto_words(line) -> list[str]:
    """A line's words as printed. A HYP is the hyphen drawn at the line end; it belongs to
    the word it breaks, since a diplomatic transcription keeps the hyphen as written."""
    words = []
    for part in line:
        kind, content = _local(part.tag), part.get('CONTENT') or ''
        if kind == 'HYP' and words:
            words[-1] += content
        elif kind in ('String', 'HYP'):
            words.append(content)
    return words


def _region_bbox_from_lines(lines: list[dict]) -> list[float]:
    xs = [x for line in lines for x, _ in line['polygon']]
    ys = [y for line in lines for _, y in line['polygon']]
    return [min(xs), min(ys), max(xs), max(ys)]


def ingest_pages(conn, job_id: str, pages: list[dict], author: str, reviewed: bool) -> dict:
    """Writes the parsed geometry and transcriptions straight into the job.
    Coordinates are normalized against each XML's own page size, so nothing
    here needs the image itself - the runner's ingest phase only has to build
    renditions afterwards."""
    counts = {'pages': 0, 'lines': 0}
    page_rows = conn.execute(
        'SELECT id, filename FROM pages WHERE job_id = ? ORDER BY idx', (job_id,)).fetchall()
    by_name: dict[str, list[int]] = {}
    for row in page_rows:
        by_name.setdefault(row['filename'], []).append(row['id'])
    for parsed in pages:
        ids = by_name.get(parsed['image_name'])
        if not ids:
            continue
        page_id = ids.pop(0)
        counts['pages'] += 1
        conn.execute('UPDATE pages SET width = ?, height = ?, layout_checked = ?, lines_checked = ?, '
                     'page_type = ?, metadata = ? WHERE id = ?',
                     (parsed['width'], parsed['height'], int(parsed.get('layout_checked', False)),
                      int(parsed.get('lines_checked', False)), parsed.get('page_type'),
                      json.dumps(parsed.get('metadata') or []), page_id))
        for order_idx, region in enumerate(parsed['regions']):
            cur = conn.execute(
                'INSERT INTO elements (page_id, order_idx, class_name, raw_class_name, bbox, conf, kind, polygon) '
                'VALUES (?,?,?,?,?,?,?,?)',
                (page_id, order_idx, region['class_name'], region['raw_type'],
                 json.dumps(region['bbox']), region.get('conf') or 1.0, region.get('kind') or 'content',
                 json.dumps(region['polygon']) if region.get('polygon') else None))
            element_id = cur.lastrowid
            store.log_element(conn, element_id, author, 'create')
            for line_idx, line in enumerate(region['lines']):
                # An export says which lines were checked; XML only implies it by their text.
                checked = line['checked'] if 'checked' in line else reviewed and bool(line['text'])
                cur = conn.execute(
                    'INSERT INTO lines (element_id, order_idx, polygon, text, corrected_text, checked) '
                    'VALUES (?,?,?,?,?,?)',
                    (element_id, line_idx, json.dumps(line['polygon']), line['text'], line.get('corrected_text'),
                     int(checked)))
                store.log_line(conn, cur.lastrowid, author, 'create')
                counts['lines'] += 1
    conn.commit()
    return counts


IMAGE_SUFFIXES = {'.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp', '.webp'}


def _nearest(candidates: list[str], xml_name: str) -> str | None:
    """Of the images an XML could mean, the one sharing the most folders with it: volumes
    exported side by side each hold their own 0001.png."""
    xml_dir = PurePosixPath(xml_name).parent.parts

    def shared_folders(member: str) -> int:
        count = 0
        for ours, theirs in zip(PurePosixPath(member).parent.parts, xml_dir):
            if ours != theirs:
                break
            count += 1
        return count
    return max(sorted(candidates), key=shared_folders, default=None)


ANNOTATION_SUFFIXES = {'.xml', '.hocr', '.html', '.xhtml'}


class ScansOnly(ImportError_):
    """A zip with scans and nothing that describes them: a set of pages to upload, not an
    export to import."""


TEXT_MEMBER_LIMIT = 64 << 20


def read_within_limit(archive: zipfile.ZipFile, name: str) -> bytes:
    """One zip member an import reads whole: a job.json, METS or XML file. Only when the
    size it declares fits the limit, and never more than a limit's worth even if its
    header lies, so a tiny zip cannot name a copy that unpacks to gigabytes. Images are
    not read whole - extract_images streams them to disk."""
    declared = archive.getinfo(name).file_size
    if declared > TEXT_MEMBER_LIMIT:
        raise ImportError_(f'{name} unpacks to {ingest.readable_size(declared)}, '
                           f'over the import limit of {ingest.readable_size(TEXT_MEMBER_LIMIT)}')
    with archive.open(name) as member:
        data = member.read(TEXT_MEMBER_LIMIT + 1)
    if len(data) > TEXT_MEMBER_LIMIT:
        raise ImportError_(f'{name} unpacks to {ingest.readable_size(len(data))}, '
                           f'over the import limit of {ingest.readable_size(TEXT_MEMBER_LIMIT)}')
    return data


def _parse_export_xml(xml_name: str, content: bytes) -> list[dict]:
    """The pages one file describes: one for PAGE, ALTO and hOCR, as many as it has
    surfaces for TEI, none for a file in none of these formats."""
    head = content[:4000].decode('utf-8', errors='replace')
    try:
        if 'PcGts' in head:
            return [{**parse_page_xml(content), 'format': 'page-xml'}]
        if '<alto' in head or 'alto' in head[:200].lower():
            return [{**parse_alto(content), 'format': 'alto'}]
        if b'ocr_page' in content:
            return [{**parse_hocr(content), 'format': 'hocr'}]
        if '<TEI' in head:
            return [{**page, 'format': 'tei'} for page in parse_tei(content)]
    except ElementTree.ParseError as e:
        raise ImportError_(f'{xml_name}: not well-formed XML ({e})')
    except UnreadableXml as e:
        raise ImportError_(f'{xml_name}: {e}')
    return []


def _page_names(members: list[str]) -> list[str]:
    """Each image named by its path below the folder all of them share, so a flat export
    keeps its file names and folders that repeat a name keep their pages apart."""
    common = posixpath.commonpath([posixpath.dirname(m) for m in members])
    return [(m[len(common) + 1:] if common else m).replace('/', '_') for m in members]


def _deeplabel_pages(archive: zipfile.ZipFile, members: list[str], manifest: str) -> list[dict]:
    """A DeepLabel export (job.json, as /api/jobs/{id}/export writes it, with each page's
    image under images/): every class, container and checked flag as it was, coordinates
    already the page fractions DeepLabel stores."""
    try:
        exported = json.loads(read_within_limit(archive, manifest))
    except ValueError:
        raise ImportError_(f'{manifest} is not readable JSON')
    root = PurePosixPath(manifest).parent
    images = {PurePosixPath(m).name: m for m in members if PurePosixPath(m).parent == root / 'images'}
    job = exported.get('job') if isinstance(exported.get('job'), dict) else {}
    type_ids = {row['id'] for row in _page_types(job.get('page_types'))}
    pages = []
    for page in sorted(exported.get('pages') or [], key=lambda p: p.get('idx', 0)):
        member = images.get(page['filename'])
        if member is None:
            raise ImportError_(f"job.json names {page['filename']}, which is not under images/ in the archive")
        held_type = page.get('page_type')
        pages.append({
            'format': 'deeplabel', 'image': page['filename'], 'image_member': member, 'image_name': page['filename'],
            'width': page['width'], 'height': page['height'],
            'layout_checked': bool(page.get('layout_checked')), 'lines_checked': bool(page.get('lines_checked')),
            'rights': _page_rights(page.get('rights')),
            'metadata': _metadata(page.get('metadata')),
            'page_type': held_type if isinstance(held_type, int) and held_type in type_ids else None,
            'regions': [{'class_name': element['class_name'], 'raw_type': element['class_name'],
                         'kind': element.get('kind') or 'content', 'bbox': element['bbox'],
                         'polygon': element.get('polygon'), 'conf': element.get('conf'),
                         'lines': [{'polygon': line['polygon'], 'text': line.get('text') or '',
                                    'corrected_text': line.get('corrected_text'),
                                    'checked': bool(line.get('checked'))}
                                   for line in sorted(element.get('lines') or [], key=lambda l: l.get('order_idx', 0))]}
                        for element in sorted(page.get('elements') or [], key=lambda e: e.get('order_idx', 0))]})
    if not pages:
        raise ImportError_(f'{manifest} lists no pages')
    return pages


def _text_fields(held: dict) -> dict:
    return {field: value.strip()[:rights.MAX_TEXT] if isinstance(value := held.get(field), str) else ''
            for field, _ in rights.TEXT_FIELDS}


def _page_rights(held) -> dict | None:
    """A page's own rights as an export gave them, kept only under a statement on offer."""
    status = rights.canonical(held.get('status')) if isinstance(held, dict) else None
    return {'status': status, **_text_fields(held)} if status else None


def _exported_job(fileobj) -> dict:
    """A DeepLabel export's job object from its job.json; anything unreadable gives an empty one."""
    try:
        with zipfile.ZipFile(fileobj) as archive:
            manifests = sorted((n for n in archive.namelist() if PurePosixPath(n).name == 'job.json'),
                               key=lambda n: n.count('/'))
            exported = json.loads(read_within_limit(archive, manifests[0])) if manifests else {}
    except (zipfile.BadZipFile, ValueError, ImportError_):
        exported = {}
    finally:
        fileobj.seek(0)
    job = exported.get('job') if isinstance(exported, dict) else None
    return job if isinstance(job, dict) else {}


def _metadata(held) -> list[dict]:
    """Free fields as an export gave them, kept only as a metadata edit would keep them."""
    if not isinstance(held, list):
        return []
    try:
        return metadata.cleaned([entry for entry in held if isinstance(entry, dict)
                                 and isinstance(entry.get('key'), str) and isinstance(entry.get('value'), str)])
    except metadata.Refused:
        return []


def _page_types(held) -> list[dict]:
    """A dataset's page types as an export gave them, each kept only when whole."""
    rows = []
    for entry in held if isinstance(held, list) else []:
        if isinstance(entry, dict) and isinstance(entry.get('id'), int) and isinstance(entry.get('name'), str) \
                and all(isinstance(entry.get(f'run_{step}'), bool) for step in page_types.STEPS) \
                and entry['name'].strip():
            rows.append({'id': entry['id'], 'name': entry['name'].strip(),
                         **{f'run_{step}': entry[f'run_{step}'] for step in page_types.STEPS},
                         'run_ocr': entry['run_ocr'] and entry['run_lines']})
    return rows


def dataset_of_export(fileobj) -> dict:
    """A DeepLabel export's dataset metadata and page types from its job.json, as an import
    keeps them; anything malformed gives the defaults' nothing."""
    job = _exported_job(fileobj)
    return {'metadata': _metadata(job.get('metadata')), 'page_types': _page_types(job.get('page_types'))}


def rights_of_export(fileobj) -> dict:
    """The rights a DeepLabel export's job.json gives its dataset, as fields to fill: statements
    only when they are on offer, the free fields as they are."""
    job = _exported_job(fileobj)
    held = job.get('rights') if isinstance(job.get('rights'), dict) else {}
    fields = {'status': rights.canonical(held.get('status')),
              'transcription_licence': rights.canonical(job.get('transcription_licence')), **_text_fields(held)}
    return {field: value for field, value in fields.items() if value}


def read_export_zip(fileobj) -> list[dict]:
    """Parsed XML pages from a Transkribus/eScriptorium-style export, each naming
    the zip member holding its image. Images are matched by the filename the XML
    references, falling back to an identical stem, and among several of that name
    the one nearest the XML wins. Their bytes stay in the zip until extract_images
    streams them out, so an export of any size never has to fit in memory. One XML
    that cannot be read refuses the whole import, naming the file."""
    try:
        archive = zipfile.ZipFile(fileobj)
    except zipfile.BadZipFile:
        raise ImportError_('this is not a readable zip archive')
    with archive:
        ingest.require_zip_within_limit(archive)
        members = [n for n in archive.namelist() if not n.endswith('/') and not ingest.is_system_entry(n)]
        manifests = sorted((n for n in members if PurePosixPath(n).name == 'job.json'), key=lambda n: n.count('/'))
        if manifests:
            return _deeplabel_pages(archive, members, manifests[0])
        xml_names = [n for n in members
                     if PurePosixPath(n).suffix.lower() in ANNOTATION_SUFFIXES and not n.endswith('mets.xml')
                     and not Path(n).name.startswith(('metadata', 'METS'))]
        by_name, by_stem = {}, {}
        for member in members:
            path = PurePosixPath(member)
            if path.suffix.lower() in IMAGE_SUFFIXES:
                by_name.setdefault(path.name, []).append(member)
                by_stem.setdefault(path.stem, []).append(member)
        pages = []
        for xml_name in sorted(xml_names):
            for parsed in _parse_export_xml(xml_name, read_within_limit(archive, xml_name)):
                image_member = _nearest(by_name.get(PurePosixPath(parsed['image']).name)
                                        or by_stem.get(PurePosixPath(xml_name).stem, []), xml_name)
                # A blank leaf has an image and no regions; it is still a page of the export.
                if image_member is None:
                    continue
                parsed['image_member'] = image_member
                pages.append(parsed)
    if not pages and by_name and not xml_names:
        raise ScansOnly('this zip holds scans and nothing describing them - upload it as pages instead')
    if not pages:
        raise ImportError_('no PAGE XML, ALTO, hOCR or TEI with matching images found in the zip - '
                           'export with images included (Transkribus and eScriptorium offer this)')
    for parsed, name in zip(pages, _page_names([p['image_member'] for p in pages])):
        parsed['image_name'] = name
    return pages


def extract_images(fileobj, pages: list[dict], uploads_dir: Path) -> list[tuple[str, str]]:
    """Stream each page's image out of the export zip into the job's uploads dir;
    returns (image_name, saved path) pairs in page order."""
    entries, written = [], []
    limit = config.MAX_ZIP_EXTRACT_GB * 1e9
    written_total = 0
    try:
        with zipfile.ZipFile(fileobj) as archive:
            for idx, parsed in enumerate(pages):
                ingest.require_short_name(parsed['image_name'])
                dest = uploads_dir / f'{idx:05d}_{parsed["image_name"]}'
                written.append(dest)
                with archive.open(parsed['image_member']) as src:
                    written_total = ingest.copy_within_limit(src, dest, limit, written_total)
                ingest.require_pixels_within_limit(dest, parsed['image_name'])
                entries.append((parsed['image_name'], str(dest)))
    except BaseException:
        for path in written:
            path.unlink(missing_ok=True)
        raise
    return entries
