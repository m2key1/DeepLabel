"""Tags across a whole dataset: the places that say what a tag says, and the pages with tags
that wait for someone. Apart from app.entities, which model runners load without FastAPI."""
import itertools
import re

from app import entities, keying


def untagged_matches(conn, tag: dict, username: str) -> list[tuple]:
    """Every other place in the dataset that says what `tag` says, also across a line break, as
    (page id, start line, offset, end line, offset, text). A place somebody tagged already, or
    that lies in a tag of the same class, is left alone."""
    words = entities.whole_words(r'\s+'.join(re.escape(word) for word in tag['text'].split()))
    writable = f"p.job_id = :job AND p.deleted = 0 AND {keying.not_keyed_by('p')}"
    rows = conn.execute(entities.LINES_IN_ORDER.format(where=writable), {'job': tag['job_id'], 'me': username})
    places = []
    for page_id, page_lines in itertools.groupby(rows, key=lambda row: row['page_id']):
        lines = [entities.line_of(row) for row in page_lines]
        page = entities.PageText(lines)
        hits = [match.span() for match in words.finditer(page.full)]
        if not hits:
            continue
        tagged = [(ent['class_id'], page.span(ent))
                  for ent in entities.settled(entities.page_rows(conn, page_id), lines) if ent['placed']]
        places += [(page_id, *page.place(start, end), page.full[start:end]) for start, end in hits
                   if not any((start, end) == span or (class_id == tag['class_id'] and start < span[1] and span[0] < end)
                              for class_id, span in tagged)]
    return places


def next_open_page(conn, job_id: str, after_page_id: int, username: str) -> int | None:
    """The next page, going round after this one and ending on it, with a tag that waits for
    someone: unconfirmed, or in need of review."""
    pages = [row['id'] for row in conn.execute(
        'SELECT p.id FROM pages p WHERE p.job_id = :job AND p.deleted = 0 '
        'AND (p.id = :after OR EXISTS (SELECT 1 FROM entities t WHERE t.page_id = p.id AND t.deleted = 0)) '
        f"AND {keying.not_keyed_by('p')} ORDER BY p.idx, p.id",
        {'job': job_id, 'after': after_page_id, 'me': username})]
    here = pages.index(after_page_id) + 1 if after_page_id in pages else 0
    for page_id in pages[here:] + pages[:here]:
        rows = entities.page_rows(conn, page_id)
        if any(not row['checked'] or row['needs_review'] for row in rows) or any(
                ent['needs_review'] for ent in entities.settled(rows, entities.ordered_page_lines(conn, page_id))):
            return page_id
    return None
