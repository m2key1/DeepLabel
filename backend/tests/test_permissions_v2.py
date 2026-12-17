"""Permissions redesign: global Admin/Member roles + per-workspace & per-dataset
Manager/Editor/Viewer roles, two-way dataset overrides, direct Sandbox sharing,
workspace management rules, and double-keying independent review."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
PNG = b'\x89PNG\r\n\x1a\n'


def member(name: str, role: str = 'member') -> dict:
    return {'X-Frontend-Secret': SECRET, 'X-Auth-User': name, 'X-Auth-Role': role, 'X-Auth-Caps': ''}


ROOT = member('root', 'admin')
ALICE = member('alice')
BOB = member('bob')
CAROL = member('carol')
DAN = member('dan')
EVE = member('eve')


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    conn = store.connect(tmp_path / 'app.db')
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app), conn
    app.dependency_overrides.clear()
    conn.close()


def _seed_page_and_line(conn, job_id: str, page_id: int = 1, line_id: int = 1, text: str = 'hello'):
    conn.execute(
        'INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) '
        "VALUES (?, ?, 0, 'p1.png', '/nonexistent/p1.png', 'done', 1000, 1400)", (page_id, job_id))
    conn.execute(
        'INSERT INTO elements (id, page_id, order_idx, class_name, bbox) '
        "VALUES (?, ?, 0, 'Paragraph', '[0.05, 0.05, 0.95, 0.5]')", (page_id, page_id))
    conn.execute(
        'INSERT INTO lines (id, element_id, order_idx, polygon, text, checked) '
        "VALUES (?, ?, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.15],[0.1,0.15]]', ?, 0)", (line_id, page_id, text))
    conn.commit()


def _create_job(api, headers, name='Vol 1', group_id=None):
    data = {'name': name}
    if group_id is not None:
        data['group_id'] = str(group_id)
    return api.post('/api/jobs', headers=headers, data=data, files=[('files', ('p1.png', PNG, 'image/png'))])


def test_every_member_can_create_workspace_and_sandbox_dataset_directly(env):
    api, _ = env
    ws = api.post('/api/groups', json={'name': 'Project A'}, headers=ALICE)
    assert ws.status_code == 200, ws.text
    assert ws.json()['owner'] == 'alice'

    listed = {g['name']: g for g in api.get('/api/groups', headers=ALICE).json()}
    assert listed['Project A']['my_role'] == 'manager'
    assert listed['Project A']['can_manage'] is True
    assert listed['Project A']['can_delete'] is True
    assert listed['Project A']['roles'] == {'alice': 'manager'}

    # Sandbox dataset created with no group_id
    made = _create_job(api, ALICE, 'Sandbox Vol')
    assert made.status_code == 200, made.text
    job_id = made.json()['job_id']
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=ALICE).json()['my_role'] == 'manager'


def test_direct_sandbox_sharing_with_viewer_editor_manager_roles(env):
    api, conn = env
    job_id = _create_job(api, ALICE, 'My Sandbox Vol').json()['job_id']
    _seed_page_and_line(conn, job_id, page_id=10, line_id=10)

    # Share Sandbox dataset directly (no forced move to Workspace)
    shared = api.put(
        f'/api/jobs/{job_id}/share',
        json={'usernames': ['bob', 'carol', 'dan'],
              'roles': {'bob': 'viewer', 'carol': 'editor', 'dan': 'manager'}},
        headers=ALICE,
    )
    assert shared.status_code == 200, shared.text
    assert shared.json()['roles'] == {'bob': 'viewer', 'carol': 'editor', 'dan': 'manager'}

    # Invitees see the dataset under Shared with you (group_id is None, Sandbox stays private)
    for who, expected_role in ((BOB, 'viewer'), (CAROL, 'editor'), (DAN, 'manager')):
        detail = api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=who).json()
        assert detail['group_id'] is None
        assert detail['my_role'] == expected_role

    # Viewer is blocked from editing, checking, noting, exporting, deleting
    assert api.patch('/api/lines/10', json={'corrected_text': 'nope'}, headers=BOB).status_code == 403
    assert api.patch('/api/lines/10', json={'checked': True}, headers=BOB).status_code == 403
    assert api.put(f'/api/jobs/{job_id}/note', json={'text': 'hi'}, headers=BOB).status_code == 403
    assert api.put('/api/pages/10/note', json={'text': 'hi'}, headers=BOB).status_code == 403
    assert api.get(f'/api/jobs/{job_id}/export', headers=BOB).status_code == 403
    assert api.delete(f'/api/jobs/{job_id}', headers=BOB).status_code == 403

    # Editor can edit, check lines, sign off normal pages, add notes, export — but NOT share or delete
    assert api.patch('/api/lines/10', json={'corrected_text': 'edited', 'checked': True}, headers=CAROL).status_code == 200
    assert api.put('/api/pages/10/review', json={'verdict': 'signed_off'}, headers=CAROL).status_code == 200
    assert api.put(f'/api/jobs/{job_id}/note', json={'text': 'ok'}, headers=CAROL).status_code == 200
    assert api.get(f'/api/jobs/{job_id}/export', headers=CAROL).status_code == 200
    assert api.put(f'/api/jobs/{job_id}/share', json={'usernames': ['eve']}, headers=CAROL).status_code == 403
    assert api.delete(f'/api/jobs/{job_id}', headers=CAROL).status_code == 403

    # Co-Manager can manage members and delete the dataset — but NOT change data-use or transfer
    assert api.put(
        f'/api/jobs/{job_id}/share',
        json={'usernames': ['bob', 'carol', 'dan', 'eve'],
              'roles': {'bob': 'viewer', 'carol': 'editor', 'dan': 'manager', 'eve': 'viewer'}},
        headers=DAN,
    ).status_code == 200
    assert api.put(f'/api/jobs/{job_id}/data-use', json={'train': False}, headers=DAN).status_code == 403
    assert api.delete(f'/api/jobs/{job_id}', headers=DAN).status_code == 200


def test_workspace_cascade_and_two_way_dataset_overrides(env):
    api, conn = env
    ws_id = api.post('/api/groups', json={'name': 'Archive'}, headers=ALICE).json()['id']
    r = api.put(
        f'/api/groups/{ws_id}/share',
        json={'usernames': ['alice', 'bob', 'carol', 'dan'],
              'roles': {'bob': 'viewer', 'carol': 'editor', 'dan': 'manager'}},
        headers=ALICE,
    )
    assert r.status_code == 200, r.text
    assert r.json()['roles'] == {'alice': 'manager', 'bob': 'viewer', 'carol': 'editor', 'dan': 'manager'}

    # Only Owner and co-Managers can create datasets inside the Workspace (not Editors or Viewers)
    assert _create_job(api, BOB, 'By Viewer', group_id=ws_id).status_code == 404
    assert _create_job(api, CAROL, 'By Editor', group_id=ws_id).status_code == 404
    created_by_dan = _create_job(api, DAN, 'By Co-Manager', group_id=ws_id)
    assert created_by_dan.status_code == 200, created_by_dan.text
    job_id = created_by_dan.json()['job_id']
    _seed_page_and_line(conn, job_id, page_id=20, line_id=20)

    # Cascade from Workspace before overrides
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=BOB).json()['my_role'] == 'viewer'
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=CAROL).json()['my_role'] == 'editor'
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=ALICE).json()['my_role'] == 'manager'

    # Two-way override: upgrade Workspace Viewer (bob) -> Editor; downgrade Workspace Editor (carol) -> Viewer
    over = api.put(
        f'/api/jobs/{job_id}/share',
        json={'usernames': [], 'roles': {'bob': 'editor', 'carol': 'viewer'}},
        headers=ALICE,
    )
    assert over.status_code == 200, over.text
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=BOB).json()['my_role'] == 'editor'
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=CAROL).json()['my_role'] == 'viewer'
    assert api.patch('/api/lines/20', json={'corrected_text': 'bob edit', 'checked': True}, headers=BOB).status_code == 200
    assert api.patch('/api/lines/20', json={'corrected_text': 'carol edit'}, headers=CAROL).status_code == 403

    # Clear overrides -> both follow Workspace again
    api.put(f'/api/jobs/{job_id}/share', json={'usernames': [], 'roles': {}}, headers=ALICE)
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=BOB).json()['my_role'] == 'viewer'
    assert api.get(f'/api/jobs/{job_id}', params={'pages': 'false'}, headers=CAROL).json()['my_role'] == 'editor'


def test_workspace_delete_is_owner_or_admin_only_not_co_manager(env):
    api, _ = env
    ws_id = api.post('/api/groups', json={'name': 'Temp WS'}, headers=ALICE).json()['id']
    api.put(f'/api/groups/{ws_id}/share', json={'usernames': ['alice', 'dan'], 'roles': {'dan': 'manager'}},
            headers=ALICE)

    # Co-Manager can rename and manage members, but CANNOT delete or transfer the Workspace
    assert api.patch(f'/api/groups/{ws_id}', json={'name': 'Renamed WS'}, headers=DAN).status_code == 200
    assert api.delete(f'/api/groups/{ws_id}', headers=DAN).status_code == 403
    assert api.post(f'/api/groups/{ws_id}/transfer', json={'to': 'dan'}, headers=DAN).status_code == 403
    dan_ws = next(g for g in api.get('/api/groups', headers=DAN).json() if g['id'] == ws_id)
    assert (dan_ws['can_manage'], dan_ws['can_delete']) == (True, False)

    # Owner CAN delete
    assert api.delete(f'/api/groups/{ws_id}', headers=ALICE).status_code == 200


def test_double_keying_blocks_keyer_from_settling_and_allows_third_editor_or_manager(env):
    api, conn = env
    ws_id = api.post('/api/groups', json={'name': 'DK WS'}, headers=ALICE).json()['id']
    api.put(
        f'/api/groups/{ws_id}/share',
        json={'usernames': ['alice', 'bob', 'carol', 'eve'],
              'roles': {'bob': 'editor', 'carol': 'editor', 'eve': 'editor'}},
        headers=ALICE,
    )
    job_id = _create_job(api, ALICE, 'DK Vol', group_id=ws_id).json()['job_id']
    _seed_page_and_line(conn, job_id, page_id=30, line_id=30, text='raw')

    # Turn on double-keying and assign bob + carol to page 30
    assert api.put(f'/api/jobs/{job_id}/keying', json={'double_keying': True, 'from_empty': False},
                   headers=ALICE).status_code == 200
    assert api.put(f'/api/jobs/{job_id}/assignments',
                   json={'page_ids': [30], 'assignee': 'bob', 'second_keyer': 'carol'}, headers=ALICE).status_code == 200

    # Both keyers type disagreeing text and hand in
    assert api.patch('/api/lines/30', json={'corrected_text': 'alpha'}, headers=BOB).status_code == 200
    assert api.post('/api/pages/30/hand-in', headers=BOB).status_code == 200
    assert api.patch('/api/lines/30', json={'corrected_text': 'beta'}, headers=CAROL).status_code == 200
    assert api.post('/api/pages/30/hand-in', headers=CAROL).status_code == 200

    # Keyers CANNOT settle the line or sign off their own double-keyed page
    assert api.patch('/api/lines/30', json={'corrected_text': 'alpha', 'checked': True}, headers=BOB).status_code == 403
    assert api.put('/api/pages/30/review', json={'verdict': 'signed_off'}, headers=BOB).status_code == 403
    assert api.put('/api/pages/30/review', json={'verdict': 'signed_off'}, headers=CAROL).status_code == 403

    # A 3rd Editor (eve) who did NOT key the page CAN settle and sign it off!
    assert api.patch('/api/lines/30', json={'corrected_text': 'alpha', 'checked': True}, headers=EVE).status_code == 200
    assert api.put('/api/pages/30/review', json={'verdict': 'signed_off'}, headers=EVE).status_code == 200

    # Keyers still cannot take back the review on their own double-keyed page; Manager can
    assert api.delete('/api/pages/30/review', headers=BOB).status_code == 403
    assert api.delete('/api/pages/30/review', headers=ALICE).status_code == 200


def test_resource_roles_migration_backfills_owner_and_normalizes_legacy_roles(tmp_path):
    db = tmp_path / 'legacy.db'
    conn = store.connect(db)
    conn.execute("INSERT INTO groups (id, name, owner) VALUES (1, 'WS', 'alice')")
    conn.execute("INSERT INTO group_assignees (group_id, username) VALUES (1, 'alice'), (1, 'bob')")
    conn.execute("INSERT INTO jobs (id, name, owner, group_id) VALUES ('j1', 'Vol', 'alice', 1)")
    conn.execute("INSERT INTO job_assignees (job_id, username) VALUES ('j1', 'eve')")
    conn.execute("INSERT INTO job_roles (job_id, username, role) VALUES ('j1', 'bob', 'reviewer'), ('j1', 'eve', 'annotator')")
    # Simulate a pre-v13 DB where group_assignees/job_assignees had default 'editor' and legacy job_roles
    conn.execute("UPDATE group_assignees SET role = 'editor'")
    conn.execute("UPDATE job_assignees SET role = 'editor'")
    conn.execute('PRAGMA user_version = 12')
    conn.commit()
    conn.close()

    conn = store.connect(db)
    ga = dict(conn.execute('SELECT username, role FROM group_assignees WHERE group_id = 1').fetchall())
    assert ga == {'alice': 'manager', 'bob': 'editor'}
    jr = dict(conn.execute("SELECT username, role FROM job_roles WHERE job_id = 'j1'").fetchall())
    assert jr['bob'] == 'editor'
    ja = dict(conn.execute("SELECT username, role FROM job_assignees WHERE job_id = 'j1'").fetchall())
    assert ja == {'eve': 'editor'}
    conn.close()
