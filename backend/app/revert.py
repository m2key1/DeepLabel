import json

from app import caches, candidates, dataset_sync, geometry, layout_templates, serializers, store, training
from app.deps import conflict_detail, role_reaches


class Conflict(Exception):
    """A span that cannot be taken back as it stands. Carries the 409 body."""

    def __init__(self, detail: dict):
        super().__init__(detail['message'])
        self.detail = detail


class Forbidden(Exception):
    """A revert the caller's role does not allow. Carries the 403 message."""


class Empty(Exception):
    """Nothing in the span touched this page."""


# A check approves the text the line held when it was given, and is never carried onto other text.
REVIEWED_FIELDS = {'line': ('text', 'corrected_text'), 'element': (), 'region': ()}
# The page's own reading order and its Auto-fit boxes are what a span takes back of the page row.
# Its review flags, a turn or its deletion are acts of their own and refuse the span.
REVERTIBLE_PAGE_FIELDS = {'id', 'reading_order', 'fit_boxes'}


def revert_span(conn, page_id: int, job_id: str, from_rev: int, to_rev: int,
                direction: str, user: str, role: str = 'manager') -> dict:
    """Put every object a run of this page's edits touched back the way it stood before
    the run (undo) or after it (redo). The log records how each row stood after every
    write, so the target state is simply the newest snapshot at the cut; a row with no
    snapshot before the run was created in it and is taken off the page again.

    What you changed after the span is a separate edit and stays: those fields keep
    their current value. Where such a later edit changed what the span itself changed,
    the two cannot be pulled apart and the revert is refused.

    Refused, and nothing written, when another person has a hand in it: an edit of
    theirs inside the span, or a later one on anything the span touched. Machines write
    after a person's commit (re-matching, consensus) and never stand in the way.
    Reverting a machine/pipeline revision requires Manager; changing checked state requires
    an Editor. Every revert is logged as a revision of its own, so other tabs hear of it and
    the log keeps both the edit and its undoing. The write lock is taken before the checks,
    so nobody's edit can land between them and the writes."""
    mark = store.begin_span(conn)
    rows = store.page_revisions(conn, page_id, job_id, after=from_rev, upto=to_rev)
    if not rows:
        raise Empty()
    if not role_reaches(role, 'manager'):
        rev_ids = [r['revision'] for r in rows]
        has_run = conn.execute(
            'SELECT 1 FROM revisions WHERE id IN (SELECT value FROM json_each(?)) AND run_id IS NOT NULL LIMIT 1',
            (json.dumps(rev_ids),)).fetchone() is not None
        if has_run or any(
                not store.is_person(r['author']) and r['author'] not in store.FOLLOWS_AN_EDIT for r in rows):
            conn.rollback()
            raise Forbidden('only a Manager may revert a machine or pipeline revision')
    targets = list(dict.fromkeys((r['kind'], r['id']) for r in rows))
    _refuse_foreign(conn, page_id, rows, targets, from_rev, to_rev, user)
    goals = [(kind, target_id, _page_goal(conn, target_id, from_rev, to_rev, direction) if kind == 'page'
              else _goal(conn, kind, target_id, from_rev, to_rev, direction))
             for kind, target_id in targets]
    if not role_reaches(role, 'editor') and _goals_change_checked(conn, goals):
        conn.rollback()
        raise Forbidden('only an Editor or above may change checked state')
    _refuse_missing_classes(conn, job_id, goals)

    touched = _apply(conn, goals, user)
    for element_id in touched['elements']:
        geometry.resequence_lines(conn, element_id)
    touched['elements'] |= geometry.resequence_page(conn, page_id)
    # Readings the span set aside go with it: nobody builds on a reading that is not on
    # offer, and only machines move the ones that are, so none of this is refused for.
    readings = candidates.revert_set_aside(conn, page_id, from_rev, to_rev, direction)
    span = store.end_span(conn, mark)
    conn.commit()
    _drop_crops(conn, touched)

    # What the routes do once an edit has landed.
    if touched['lines'] or readings:
        candidates.rematch_page(conn, page_id)
        for line_id in touched['lines']:
            training.enqueue(line_id)
    if touched['reverted_elements'] or touched['pages']:
        dataset_sync.enqueue(job_id)
    return _payload(conn, page_id, touched, span)


def _refuse_foreign(conn, page_id, rows, targets, from_rev, to_rev, user) -> None:
    for r in rows:
        if r['kind'] == 'page' and not set(_snapshot_of(conn, r['revision'])) <= REVERTIBLE_PAGE_FIELDS:
            raise Conflict(conflict_detail(conn, r['revision'], 'the page itself changed in this span'))
    for r in rows:
        if store.is_person(r['author']) and r['author'] != user:
            raise Conflict(conflict_detail(conn, r['revision']))
    for kind, target_id in targets:
        for later in conn.execute(
                'SELECT id, author FROM revisions WHERE target_type = ? AND target_id = ? AND id > ? '
                'ORDER BY id', (kind, target_id, to_rev)):
            if store.is_person(later['author']) and later['author'] != user:
                raise Conflict(conflict_detail(conn, later['id']))
    # A turn rewrites every shape on the page without a revision per row, so a snapshot
    # from before it describes the scan the wrong way up.
    turned = conn.execute(
        "SELECT id FROM revisions WHERE target_type = 'page' AND target_id = ? AND id > ? "
        "AND json_extract(snapshot, '$.rotation') IS NOT NULL ORDER BY id LIMIT 1",
        (page_id, from_rev)).fetchone()
    if turned is not None:
        raise Conflict(conflict_detail(conn, turned['id'], 'the scan was turned since'))


def _snapshot_of(conn, revision: int) -> dict:
    return json.loads(conn.execute('SELECT snapshot FROM revisions WHERE id = ?', (revision,)).fetchone()['snapshot'])


def _snapshot_at(conn, kind: str, target_id: int, cut: int) -> dict | None:
    """How the row stood at the cut, or None where it did not exist yet. An origin is
    how the row stood before the logged write after it, so the row's first revision
    after the cut answers for it when it is one - a system write inside an edit takes
    its origin there, and a row a change that logs nothing rewrote takes one there."""
    following = conn.execute(
        'SELECT snapshot, action FROM revisions WHERE target_type = ? AND target_id = ? AND id > ? '
        'ORDER BY id LIMIT 1', (kind, target_id, cut)).fetchone()
    if following is not None and following['action'] == 'origin':
        return json.loads(following['snapshot'])
    row = conn.execute(
        'SELECT snapshot FROM revisions WHERE target_type = ? AND target_id = ? AND id <= ? '
        'ORDER BY id DESC LIMIT 1', (kind, target_id, cut)).fetchone()
    return json.loads(row['snapshot']) if row is not None else None


def _goal(conn, kind: str, target_id: int, from_rev: int, to_rev: int, direction: str) -> dict | None:
    """How the row should stand once the span is reverted: as it stood at the cut, except
    for fields a person has changed since. Each such field keeps its current value when
    the span left it alone, and refuses the revert when the span changed it too. A check
    given since refuses it as well when the span changed the line's text. A field only
    machines rewrote since (a re-read after a reshape) followed this edit and goes back
    with it."""
    before, after = _snapshot_at(conn, kind, target_id, from_rev), _snapshot_at(conn, kind, target_id, to_rev)
    expected, goal = (after, before) if direction == 'undo' else (before, after)
    current = conn.execute(f'SELECT * FROM {store.TABLES[kind]} WHERE id = ?', (target_id,)).fetchone()
    if current is None or expected is None:
        return goal
    now = store.SNAPSHOTS[kind](current)
    edited = _edited_by_people_since(conn, kind, target_id, to_rev, after)
    rewrites_reviewed_text = any((goal or {}).get(f) != expected.get(f) for f in REVIEWED_FIELDS[kind])
    goal = dict(goal) if goal is not None else None
    for field in now:
        if field in store.DERIVED_FIELDS[kind] or now[field] == expected.get(field) or field not in edited:
            continue
        if field == 'checked' and rewrites_reviewed_text:
            raise Conflict(conflict_detail(conn, edited[field], 'it was checked since'))
        if goal is not None and goal.get(field) == expected.get(field):
            goal[field] = now[field]
        else:
            raise Conflict(conflict_detail(
                conn, edited[field], f"its {field.replace('_', ' ')} was changed since"))
    return goal


# The page's settings a span may change, with what a refusal calls each and what it was before anyone set it.
_PAGE_SETTINGS = {'reading_order': ('its reading order', None), 'fit_boxes': ('its Auto-fit boxes', 0)}


def _page_goal(conn, page_id: int, from_rev: int, to_rev: int, direction: str) -> dict:
    """The page's settings the span changed, as they stood at its far end. Each is one
    choice, not fields to merge, so a change to it since refuses the revert."""
    goals = {}
    for field, (name, _) in _PAGE_SETTINGS.items():
        before, after = _setting_at(conn, page_id, field, from_rev), _setting_at(conn, page_id, field, to_rev)
        if before[0] == after[0]:
            continue
        expected, goal = (after, before) if direction == 'undo' else (before, after)
        current = _setting_at(conn, page_id, field, store.revision_mark(conn))
        if current[1] != expected[1]:
            raise Conflict(conflict_detail(conn, current[0], f'{name} was changed since'))
        goals[field] = goal[1]
    return goals


def _setting_at(conn, page_id: int, field: str, cut: int) -> tuple[int | None, str | int | None]:
    """The revision that last set this setting of the page by the cut, and what it set."""
    row = conn.execute(
        f"SELECT id, json_extract(snapshot, '$.{field}') AS setting FROM revisions "
        "WHERE target_type = 'page' AND target_id = ? AND id <= ? "
        f"AND json_type(snapshot, '$.{field}') IS NOT NULL ORDER BY id DESC LIMIT 1",
        (page_id, cut)).fetchone()
    return (row['id'], row['setting']) if row is not None else (None, _PAGE_SETTINGS[field][1])


def _edited_by_people_since(conn, kind: str, target_id: int, since: int, at_since: dict | None) -> dict[str, int]:
    """Each field a person's write changed after `since`, with the newest revision that did."""
    edited, previous = {}, at_since or {}
    for r in conn.execute(
            'SELECT id, author, snapshot FROM revisions WHERE target_type = ? AND target_id = ? AND id > ? '
            'ORDER BY id', (kind, target_id, since)):
        snapshot = json.loads(r['snapshot'])
        if store.is_person(r['author']):
            edited.update({field: r['id'] for field, value in snapshot.items() if value != previous.get(field)})
        previous = snapshot
    return edited


def _refuse_missing_classes(conn, job_id, goals) -> None:
    layout = {c['name'].lower() for c in layout_templates.job_classes(conn, job_id)}
    for kind, _, snap in goals:
        if kind == 'region' and snap is not None:
            refuse_missing_class(conn, job_id, snap['class_id'])
        # A box goes back only under a class the dataset still has. One merged
        # away already holds the class it was merged into, a later edit the span keeps; one
        # whose class went with its boxes would come back under a name nothing lists.
        if kind == 'element' and snap is not None and layout and snap['kind'] != 'orphan' \
                and snap['class_name'].lower() not in layout:
            raise Conflict(conflict_detail(
                conn, None, f'the class {snap["class_name"]} was removed from this dataset with its boxes'))


def refuse_missing_class(conn, job_id: str, class_id: int) -> None:
    """A region comes back only into a class the palette still lists: its mask pixels
    would otherwise carry a value class_map.json does not name."""
    if class_id not in store.job_class_names(conn, job_id):
        raise Conflict(conflict_detail(conn, None, f'class {class_id} no longer exists in this dataset'))


def _apply(conn, goals, user) -> dict:
    touched = {'lines': set(), 'elements': set(), 'reverted_elements': set(), 'regions': set(), 'pages': set(),
               'drop_line_crops': [], 'drop_element_crops': []}
    for kind, target_id, snap in goals:
        current = conn.execute(f'SELECT * FROM {store.TABLES[kind]} WHERE id = ?', (target_id,)).fetchone()
        if current is None:
            continue  # purged from the database since; nothing left to put back
        if kind == 'line':
            touched['lines'].add(target_id)
            touched['elements'].add(current['element_id'])
            if snap is None:
                conn.execute('UPDATE lines SET deleted = 1 WHERE id = ?', (target_id,))
            else:
                if _restore_line(conn, target_id, snap, current):
                    touched['drop_line_crops'].append(target_id)
                touched['elements'].add(snap['element_id'])
            store.log_line(conn, target_id, user, 'revert')
        elif kind == 'element':
            touched['elements'].add(target_id)
            touched['reverted_elements'].add(target_id)
            if snap is None:
                conn.execute('UPDATE elements SET deleted = 1 WHERE id = ?', (target_id,))
            else:
                if _restore_element(conn, target_id, snap, current):
                    touched['drop_element_crops'].append(target_id)
            store.log_element(conn, target_id, user, 'revert')
        elif kind == 'page':
            touched['pages'].add(target_id)
            for field, value in snap.items():
                conn.execute(f'UPDATE pages SET {field} = ? WHERE id = ?', (value, target_id))
            store.log_revision(conn, 'page', target_id, current['job_id'], user, 'revert', {'id': target_id, **snap})
            touched['elements'].update(geometry.orphan_buckets(conn, target_id))
        else:
            touched['regions'].add(target_id)
            if snap is None:
                conn.execute('UPDATE regions SET deleted = 1 WHERE id = ?', (target_id,))
            else:
                _restore_region(conn, target_id, snap)
            store.log_region(conn, target_id, user, 'revert')
    return touched


def _drop_crops(conn, touched: dict) -> None:
    for line_id in touched['drop_line_crops']:
        caches.drop_line_crop(conn, line_id)
    for element_id in touched['drop_element_crops']:
        caches.drop_element_crop(conn, element_id)


def _restore_line(conn, line_id: int, snap: dict, current) -> bool:
    # order_idx is left to resequence_lines, as every line route leaves it.
    # Coalesced into one UPDATE so FTS5 and sign-off triggers fire once per row.
    orientation = snap['orientation'] if 'orientation' in snap else current['orientation']
    check_source = snap['check_source'] if 'check_source' in snap else current['check_source']
    conf_profile = None if snap['text'] != current['text'] else current['conf_profile']
    needs_ocr = 0 if (snap['checked'] or snap['corrected_text']) else current['needs_ocr']
    conn.execute(
        'UPDATE lines SET element_id = ?, polygon = ?, text = ?, corrected_text = ?, confidence = ?, '
        'checked = ?, deleted = ?, orientation = ?, check_source = ?, corrected_by = ?, '
        'conf_profile = ?, needs_ocr = ? WHERE id = ?',
        (snap['element_id'], json.dumps(snap['polygon']), snap['text'], snap['corrected_text'],
         snap['confidence'], int(snap['checked']), int(snap['deleted']), orientation, check_source,
         snap.get('corrected_by'), conf_profile, needs_ocr, line_id))
    return snap['polygon'] != json.loads(current['polygon'])


def _restore_element(conn, element_id: int, snap: dict, current) -> bool:
    lines_bbox = (json.dumps(snap['lines_bbox']) if snap['lines_bbox'] is not None else None) \
        if 'lines_bbox' in snap else current['lines_bbox']
    if 'polygon' in snap:
        polygon = json.dumps(snap['polygon']) if snap['polygon'] else None
    elif current['polygon']:
        # Recorded before elements had outlines: the one it has now follows the box back.
        polygon = json.dumps(geometry.fit_ring(
            json.loads(current['polygon']), json.loads(current['bbox']), snap['bbox']))
    else:
        polygon = current['polygon']
    conn.execute(
        'UPDATE elements SET order_idx = ?, class_name = ?, raw_class_name = ?, bbox = ?, conf = ?, '
        'kind = ?, checked = ?, deleted = ?, lines_bbox = ?, polygon = ? WHERE id = ?',
        (snap['order_idx'], snap['class_name'], snap['raw_class_name'], json.dumps(snap['bbox']),
         snap['conf'], snap['kind'], int(snap['checked']), int(snap['deleted']), lines_bbox, polygon, element_id))
    return snap['bbox'] != json.loads(current['bbox'])


def _restore_region(conn, region_id: int, snap: dict) -> None:
    conn.execute(
        'UPDATE regions SET order_idx = ?, class_id = ?, points = ?, holes = ?, kind = ?, checked = ?, '
        'deleted = ? WHERE id = ?',
        (snap['order_idx'], snap['class_id'], json.dumps(snap['points']), json.dumps(snap['holes']),
         snap['kind'], int(snap['checked']), int(snap['deleted']), region_id))


def _payload(conn, page_id: int, touched, span) -> dict:
    """Every element and region the revert reached, as it now stands - so the client
    replaces what it holds without asking for the page again. A line that went comes
    back through its element's list, or drops out of it."""
    elements, removed_elements = [], []
    for element_id in sorted(touched['elements']):
        if conn.execute('SELECT deleted FROM elements WHERE id = ?', (element_id,)).fetchone()['deleted']:
            removed_elements.append(element_id)
        else:
            elements.append(serializers.element_with_lines(conn, element_id))
    regions, removed_regions = [], []
    for region_id in sorted(touched['regions']):
        if conn.execute('SELECT deleted FROM regions WHERE id = ?', (region_id,)).fetchone()['deleted']:
            removed_regions.append(region_id)
        else:
            regions.append(serializers.get_region(conn, region_id))
    page = conn.execute('SELECT reading_order, fit_boxes FROM pages WHERE id = ?', (page_id,)).fetchone()
    return {'elements': elements, 'regions': regions, 'removed_elements': removed_elements,
            'removed_regions': removed_regions, 'span': span,
            'reading_order': page['reading_order'], 'fit_boxes': bool(page['fit_boxes'])}


# What a run wrote to, in the words its history and its revert are told in.
RUN_ROWS = {'line': 'lines', 'element': 'boxes'}


def _no_rows() -> dict:
    return {'lines': 0, 'boxes': 0}


def rows_phrase(counts: dict) -> str:
    lines, boxes = counts['lines'], counts['boxes']
    return ' and '.join([*([f"{lines} line{'' if lines == 1 else 's'}"] if lines else []),
                         *([f"{boxes} box{'' if boxes == 1 else 'es'}"] if boxes else [])])


# What a field held when an older snapshot does not say: the line detection's own create logs
# a partial snapshot, of a row that was live, unchecked and unturned.
SNAPSHOT_DEFAULTS = {'line': {'deleted': False, 'orientation': 0, 'check_source': None, 'corrected_by': None},
                     'element': {'deleted': False, 'checked': False, 'lines_bbox': None, 'polygon': None}}


def _whole(kind: str, snapshot: dict | None) -> dict | None:
    return None if snapshot is None else {**SNAPSHOT_DEFAULTS[kind], **snapshot}


def _since_run(conn, kind: str, target_id: int, first: int, run_id: int, user: str) -> tuple[set, set, bool]:
    """What happened to a row from the run's first write to it on, other than the run's own
    writes - a person may edit a line while the run is still going: the fields `user`
    changed, who else changed it, and whether a later run that still stands wrote to it."""
    mine, others, overrun = set(), set(), False
    previous = _whole(kind, _snapshot_of(conn, first))
    for r in conn.execute(
            'SELECT r.author, r.run_id, r.snapshot, ru.reverted_at FROM revisions r '
            'LEFT JOIN runs ru ON ru.id = r.run_id '
            'WHERE r.target_type = ? AND r.target_id = ? AND r.id > ? ORDER BY r.id', (kind, target_id, first)):
        snapshot = _whole(kind, json.loads(r['snapshot']))
        changed = {f for f, v in snapshot.items() if v != previous.get(f)} - store.DERIVED_FIELDS[kind]
        if r['run_id'] == run_id:
            pass
        elif r['run_id'] is not None and r['reverted_at'] is None:
            overrun = True
        elif changed and store.is_person(r['author']):
            if r['author'] == user:
                mine |= changed
            else:
                others.add(r['author'])
        previous = snapshot
    return mine, others, overrun


def _reading(line: dict) -> str | None:
    return line.get('corrected_text') or line.get('text')


def plan_run_revert(conn, run_id: int, user: str) -> tuple[dict, list]:
    """What reverting the run would do, and the goals that do it. Each row the run wrote goes
    back to how it stood just before the run's first write to it, and a row it made goes. A
    field the reverting person changed since keeps their value, and a line they checked since
    keeps the reading they checked. Another person's edit since, or a later run over the same
    rows that still stands, refuses it: putting back what the run replaced would take theirs
    with it."""
    preview = {'restore': _no_rows(), 'remove': _no_rows(), 'kept': _no_rows(), 'refused': None}
    if conn.execute('SELECT reverted_at FROM runs WHERE id = ?', (run_id,)).fetchone()['reverted_at']:
        return {**preview, 'refused': 'it was reverted already'}, []
    others: dict[str, dict] = {}
    later = _no_rows()
    goals = []
    for target in conn.execute(
            "SELECT target_type kind, target_id id, MIN(id) first, MAX(id) last FROM revisions "
            "WHERE run_id = ? AND action != 'origin' AND target_type IN ('line', 'element') "
            'GROUP BY target_type, target_id ORDER BY MIN(id)', (run_id,)).fetchall():
        kind, noun = target['kind'], RUN_ROWS[target['kind']]
        mine, by_others, overrun = _since_run(conn, kind, target['id'], target['first'], run_id, user)
        if overrun:
            later[noun] += 1
            continue
        for person in by_others:
            others.setdefault(person, _no_rows())[noun] += 1
        current = conn.execute(f'SELECT * FROM {store.TABLES[kind]} WHERE id = ?', (target['id'],)).fetchone()
        if by_others or current is None or _on_a_deleted_page(conn, kind, target['id']):
            continue
        now = store.SNAPSHOTS[kind](current)
        before = _whole(kind, _snapshot_at(conn, kind, target['id'], target['first'] - 1))
        if before is None:
            goal = now if mine else None
        else:
            goal = {**before, **{field: now[field] for field in mine if field in now}}
        if kind == 'line' and 'checked' in mine and now['checked'] and _reading(goal or {}) != _reading(now):
            goal = now
        if mine:
            preview['kept'][noun] += 1
        if goal is None:
            if not now['deleted']:
                preview['remove'][noun] += 1
                goals.append((kind, target['id'], None))
        elif any(goal[f] != now.get(f) for f in goal if f not in store.DERIVED_FIELDS[kind]):
            preview['restore'][noun] += 1
            goals.append((kind, target['id'], goal))
    # A box the revert would take off keeps standing while a line it holds stays: the line
    # would otherwise live on under a box nothing shows. A line the revert takes off, or puts
    # back in another box, does not hold it.
    line_goals = {target_id: goal for kind, target_id, goal in goals if kind == 'line'}
    stays_in = lambda line_id, box: line_id not in line_goals or (
        line_goals[line_id] is not None and line_goals[line_id]['element_id'] == box)
    for kind, target_id, goal in list(goals):
        if kind == 'element' and goal is None and any(
                stays_in(row['id'], target_id) for row in conn.execute(
                    'SELECT id FROM lines WHERE element_id = ? AND deleted = 0', (target_id,))):
            goals.remove((kind, target_id, goal))
            preview['remove']['boxes'] -= 1
            preview['kept']['boxes'] += 1
    if others:
        names = sorted(others)
        who = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
        total = {noun: sum(counts[noun] for counts in others.values()) for noun in ('lines', 'boxes')}
        preview['refused'] = (f"{who} {'has' if len(names) == 1 else 'have'} edited "
                              f'{rows_phrase(total)} this run changed since')
    elif any(later.values()):
        preview['refused'] = f'a later run changed {rows_phrase(later)} this run changed; revert that one first'
    return preview, goals


def _settle_status(conn, page_id: int) -> None:
    """The step a page is through, read off what is on it once a revert has put it back: page
    statuses carry no revisions, and a page a revert empties has to be ready to be read again."""
    lines = conn.execute(
        'SELECT COUNT(*) total, COALESCE(SUM(l.text IS NOT NULL), 0) read FROM lines l '
        'JOIN elements e ON e.id = l.element_id WHERE e.page_id = ? AND e.deleted = 0 AND l.deleted = 0',
        (page_id,)).fetchone()
    boxes = conn.execute("SELECT COUNT(*) FROM elements WHERE page_id = ? AND deleted = 0 AND kind = 'content'",
                         (page_id,)).fetchone()[0]
    status = ('done' if lines['read'] == lines['total'] else 'lines_done') if lines['total'] \
        else 'layout_done' if boxes else 'ingested'
    conn.execute("UPDATE pages SET status = ? WHERE id = ? AND status IN ('ingested', 'layout_done', 'lines_done', 'done')",
                 (status, page_id))


def _goals_change_checked(conn, goals) -> bool:
    """Whether any planned page-revert goal changes the checked state of a line, box or region."""
    for kind, target_id, snap in goals:
        if kind not in ('line', 'element', 'region'):
            continue
        row = conn.execute(f'SELECT checked, deleted FROM {store.TABLES[kind]} WHERE id = ?', (target_id,)).fetchone()
        if row is None:
            continue
        cur_checked = bool(row['checked']) and not bool(row['deleted'])
        new_checked = bool(snap and snap.get('checked')) and not bool(snap.get('deleted'))
        if cur_checked != new_checked:
            return True
    return False


def goals_touch_checked(conn, goals) -> bool:
    """Whether any planned run-revert goal modifies, deletes, unchecks or checks a checked line."""
    for kind, target_id, snap in goals:
        if kind != 'line':
            continue
        row = conn.execute('SELECT checked, deleted FROM lines WHERE id = ?', (target_id,)).fetchone()
        if row is None:
            continue
        if (bool(row['checked']) and not bool(row['deleted'])) or (
                snap is not None and bool(snap.get('checked')) and not bool(snap.get('deleted'))):
            return True
    return False


def revert_run(conn, job_id: str, run_id: int, user: str, allow_checked: bool = True) -> dict:
    """Put back what the run replaced, as plan_run_revert says. The read-only plan runs
    before taking the write lock and is re-checked only if a revision landed meanwhile, so
    concurrent users do not wait on planning."""
    before = store.revision_mark(conn)
    preview, goals = plan_run_revert(conn, run_id, user)
    store.write_lock(conn)
    if store.revision_mark(conn) != before:
        preview, goals = plan_run_revert(conn, run_id, user)
    if preview['refused']:
        conn.rollback()
        raise Conflict({'message': preview['refused']})
    if not allow_checked and goals_touch_checked(conn, goals):
        conn.rollback()
        raise Forbidden('only a Manager may revert a run that changes checked lines')
    marked = _layout_marks_taken(conn, run_id)
    if not goals and not marked:
        conn.rollback()
        # Marked reverted, it could never be taken back once something of it showed again.
        raise Conflict({'message': 'Nothing this run changed is left to put back'})
    try:
        _refuse_missing_classes(conn, job_id, goals)
    except Conflict:
        conn.rollback()
        raise
    touched = _apply(conn, goals, f'system:revert@{user}')
    for element_id in touched['elements']:
        geometry.resequence_lines(conn, element_id)
    pages = [row['page_id'] for row in conn.execute(
        'SELECT DISTINCT page_id FROM elements WHERE id IN (SELECT value FROM json_each(?))',
        (json.dumps(list(touched['elements'])),))] if touched['elements'] else []
    for page_id in pages:
        geometry.resequence_page(conn, page_id)
        _settle_status(conn, page_id)
    for page_id in marked:
        conn.execute('UPDATE pages SET layout_checked = 1 WHERE id = ?', (page_id,))
        store.log_revision(conn, 'page', page_id, job_id, f'system:revert@{user}', 'revert',
                           {'id': page_id, 'layout_checked': True})
    store.recount_pages(conn, job_id, commit=False)
    conn.execute("UPDATE runs SET reverted_at = datetime('now'), reverted_by = ? WHERE id = ?", (user, run_id))
    conn.commit()
    _drop_crops(conn, touched)

    for page_id in pages:
        candidates.rematch_page(conn, page_id)
    for line_id in touched['lines']:
        training.enqueue(line_id)
    if touched['reverted_elements'] or marked:
        dataset_sync.enqueue(job_id)
    return preview


def _on_a_deleted_page(conn, kind: str, target_id: int) -> bool:
    """Whether the row sits on a page deleted since: a page restored later comes back as it
    was when it went, so a revert leaves its rows alone."""
    page = ('SELECT p.deleted FROM lines l JOIN elements e ON e.id = l.element_id JOIN pages p ON p.id = e.page_id '
            'WHERE l.id = ?') if kind == 'line' else \
        'SELECT p.deleted FROM elements e JOIN pages p ON p.id = e.page_id WHERE e.id = ?'
    row = conn.execute(page, (target_id,)).fetchone()
    return bool(row and row['deleted'])


def _layout_marks_taken(conn, run_id: int) -> list[int]:
    """The live pages the run took "layout complete" off, which nobody has marked or unmarked
    since: their mark comes back with the boxes it was given for."""
    return [row['target_id'] for row in conn.execute(
        "SELECT r.target_id FROM revisions r JOIN pages p ON p.id = r.target_id "
        "WHERE r.run_id = ? AND r.target_type = 'page' AND json_extract(r.snapshot, '$.layout_checked') = 0 "
        'AND p.deleted = 0 AND p.layout_checked = 0 AND NOT EXISTS ('
        "  SELECT 1 FROM revisions later WHERE later.target_type = 'page' AND later.target_id = r.target_id "
        "  AND later.id > r.id AND json_type(later.snapshot, '$.layout_checked') IS NOT NULL)", (run_id,))]
