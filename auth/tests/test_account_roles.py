"""Global account roles: Admin and Member. Resource roles (Manager, Editor, Viewer)
live per workspace and per dataset in the backend."""
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import auth, config, former_roles, store


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'DB_PATH', tmp_path / 'auth.db')
    from app.main import app
    conn = store.connect(config.DB_PATH)
    store.upsert_user(conn, 'sub-root', 'root', 'admin')
    store.upsert_user(conn, 'sub-alice', 'alice', 'member')
    conn.commit()
    conn.close()
    yield TestClient(app)


def _session(username: str) -> dict:
    conn = store.connect(config.DB_PATH)
    user = conn.execute('SELECT * FROM users WHERE username = ?', (username,)).fetchone()
    token = auth.new_token()
    store.create_session(conn, user['id'], token, auth.session_expiry())
    conn.close()
    return {config.SESSION_COOKIE: token}


def _row(username: str) -> dict:
    conn = store.connect(config.DB_PATH)
    row = dict(conn.execute('SELECT role, train_local, train_cluster, permissions FROM users WHERE username = ?',
                            (username,)).fetchone())
    conn.close()
    return row


def _user_id(username: str) -> int:
    conn = sqlite3.connect(config.DB_PATH)
    user_id = conn.execute('SELECT id FROM users WHERE username = ?', (username,)).fetchone()[0]
    conn.close()
    return user_id


def test_the_roles_and_grants_an_admin_page_offers(client):
    response = client.get('/api/users', cookies=_session('root'))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body['capabilities'] == ['invite', 'models.manage', 'train.local', 'train.cluster', 'recognize']
    assert body['roles'] == {
        'admin': ['invite', 'models.manage', 'recognize', 'train.cluster', 'train.local'],
        'member': ['invite'],
    }


def test_legacy_roles_migrate_to_member_preserving_real_training_grants(tmp_path):
    """An auth database from the 5-role model migrates manager/reviewer/annotator/viewer
    to member. Managers keep their existing training grants; legacy viewers have their
    dormant train_local zeroed so they do not suddenly gain GPU training."""
    path = tmp_path / 'old.db'
    conn = store.connect(path)
    conn.execute("INSERT INTO users (subject, username, role, train_local, train_cluster) "
                 "VALUES ('sub-m', 'mia', 'manager', 1, 1)")
    conn.execute("INSERT INTO users (subject, username, role, train_local, train_cluster) "
                 "VALUES ('sub-r', 'ron', 'reviewer', 0, 0)")
    conn.execute("INSERT INTO users (subject, username, role, train_local, train_cluster) "
                 "VALUES ('sub-a', 'ann', 'annotator', 1, 0)")
    conn.execute("INSERT INTO users (subject, username, role, train_local, train_cluster) "
                 "VALUES ('sub-v', 'vera', 'viewer', 1, 1)")
    conn.execute("INSERT INTO users (subject, username, role, train_local, train_cluster) "
                 "VALUES ('sub-ad', 'root', 'admin', 1, 0)")
    conn.execute("INSERT INTO invitations (email, role, invited_by) VALUES ('new@example.org', 'reviewer', 'root')")
    conn.execute('PRAGMA user_version = 2')
    conn.commit()
    conn.close()

    conn = store.connect(path)
    rows = {r['username']: r for r in conn.execute('SELECT * FROM users').fetchall()}
    assert rows['root']['role'] == 'admin'
    for name in ('mia', 'ron', 'ann', 'vera'):
        assert rows[name]['role'] == 'member'
    assert store.effective_caps(rows['mia']) == {'invite', 'train.local', 'train.cluster'}
    assert store.effective_caps(rows['ron']) == {'invite'}
    assert store.effective_caps(rows['ann']) == {'invite', 'train.local'}
    assert (rows['vera']['train_local'], rows['vera']['train_cluster']) == (0, 0)
    assert store.effective_caps(rows['vera']) == {'invite'}
    assert conn.execute("SELECT role FROM invitations WHERE email = 'new@example.org'").fetchone()[0] == 'member'
    conn.close()


def test_the_former_roles_survive_the_move_and_are_printed_for_the_backend(tmp_path, monkeypatch, capsys):
    path = tmp_path / 'old.db'
    conn = store.connect(path)
    conn.execute('ALTER TABLE users DROP COLUMN former_role')
    conn.executemany('INSERT INTO users (subject, username, role) VALUES (?, ?, ?)', [
        ('sub-ad', 'root', 'admin'), ('sub-a', 'ann', 'annotator'), ('sub-m', 'mia', 'manager'),
        ('sub-r', 'ron', 'reviewer'), ('sub-v', '', 'viewer')])
    conn.execute('PRAGMA user_version = 2')
    conn.commit()
    conn.close()
    conn = store.connect(path)
    store.upsert_user(conn, 'sub-new', 'nina', 'member')
    conn.commit()
    conn.close()

    monkeypatch.setattr(config, 'DB_PATH', path)
    former_roles.main()
    # An account without a username goes by its subject, as it does towards the backend.
    assert json.loads(capsys.readouterr().out) == {
        'root': 'admin', 'ann': 'annotator', 'mia': 'manager', 'ron': 'reviewer', 'sub-v': 'viewer'}


@pytest.mark.parametrize('legacy_role', ['manager', 'reviewer', 'annotator', 'viewer'])
def test_legacy_global_roles_are_refused(client, legacy_role):
    response = client.patch(f'/api/users/{_user_id("alice")}', json={'role': legacy_role}, cookies=_session('root'))
    assert response.status_code == 400
    assert response.json()['detail'] == 'invalid role'


def test_a_member_starts_with_invite_only_and_can_be_granted_training(client):
    assert _row('alice') == {'role': 'member', 'train_local': 0, 'train_cluster': 0, 'permissions': '{}'}
    response = client.patch(f'/api/users/{_user_id("alice")}', json={'permissions': {'train.cluster': True}},
                            cookies=_session('root'))
    assert response.status_code == 200, response.text
    assert response.json()['capabilities'] == ['invite', 'train.cluster']


def test_the_role_reaches_the_backend(client):
    for role in ('admin', 'member'):
        client.patch(f'/api/users/{_user_id("alice")}', json={'role': role}, cookies=_session('root'))
        response = client.get('/validate', cookies=_session('alice'))
        assert response.status_code == 200
        assert response.headers['X-Auth-Role'] == role


def test_dataset_powers_are_no_longer_grants(client):
    response = client.patch(f'/api/users/{_user_id("alice")}', json={'permissions': {'dataset.delete': True}},
                            cookies=_session('root'))
    assert response.status_code == 400
    assert response.json()['detail'] == 'no such capability: dataset.delete'


def test_a_new_member_starts_with_member_defaults(tmp_path):
    conn = store.connect(tmp_path / 'auth.db')
    store.upsert_user(conn, 'sub-new', 'newcomer', 'member')
    newcomer = conn.execute("SELECT * FROM users WHERE username = 'newcomer'").fetchone()
    assert (store.effective_caps(newcomer), store.overrides_of(newcomer)) == ({'invite'}, {})
    conn.close()


def test_a_sign_up_approved_as_member_starts_with_member_defaults(tmp_path):
    conn = store.connect(tmp_path / 'auth.db')
    store.upsert_user(conn, 'sub-mia', 'mia', 'member', pending=True)
    mia_id = conn.execute("SELECT id FROM users WHERE username = 'mia'").fetchone()[0]
    store.approve_user(conn, mia_id, 'member')
    mia = conn.execute('SELECT * FROM users WHERE id = ?', (mia_id,)).fetchone()
    assert (mia['role'], store.effective_caps(mia), store.overrides_of(mia)) == ('member', {'invite'}, {})
    conn.close()
