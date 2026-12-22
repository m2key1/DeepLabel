"""Upgrading from the five account roles keeps what people could do on what is shared with them."""
import io
import json
import sqlite3

import pytest

from app import carry_roles, config, deps, store

FORMER = {'anna': 'annotator', 'mona': 'manager', 'olga': 'manager', 'rita': 'reviewer', 'vera': 'viewer'}


@pytest.fixture
def upgraded(tmp_path, monkeypatch):
    """A database from before roles were kept per workspace, opened by this version: olga owns
    the workspace and the datasets, and the others are in the workspace and given `lent`."""
    path = tmp_path / 'app.db'
    store.connect(path).close()
    raw = sqlite3.connect(path)
    raw.executescript("""
        DROP TABLE group_assignees;
        CREATE TABLE group_assignees (
            group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
            username TEXT NOT NULL, PRIMARY KEY (group_id, username));
        DROP TABLE job_assignees;
        CREATE TABLE job_assignees (
            job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
            username TEXT NOT NULL, role TEXT, PRIMARY KEY (job_id, username));
        INSERT INTO groups (id, name, owner) VALUES (1, 'Letters', 'olga');
        INSERT INTO groups (id, name, owner, sandbox_of) VALUES (2, '', 'olga', 'olga');
        INSERT INTO jobs (id, name, owner, group_id) VALUES ('shared', 'Band I', 'olga', 1), ('lent', 'Band II', 'olga', 2);
        INSERT INTO group_assignees VALUES (1, 'anna'), (1, 'mona'), (1, 'olga'), (1, 'rita'), (1, 'vera');
        -- Left from when vera and mona were Reviewers; a Viewer's or Manager's own role won over it.
        INSERT INTO job_assignees VALUES ('lent', 'anna', NULL), ('lent', 'mona', 'reviewer'), ('lent', 'rita', NULL),
                                         ('lent', 'vera', 'reviewer');
        PRAGMA user_version = 9;
    """)
    raw.close()
    monkeypatch.setattr(config, 'DB_PATH', path)
    conn = store.connect(path)
    yield conn
    conn.close()


def _access(conn) -> dict:
    """What each person may do in the workspace, on its dataset and on the one given to them."""
    me = lambda name: {'username': name, 'role': 'member', 'caps': set()}
    return {name: (deps.role_on_group(conn, 1, me(name)), deps.role_on_job(conn, 'shared', me(name)),
                   deps.role_on_job(conn, 'lent', me(name))) for name in FORMER}


EVERYONE_AN_EDITOR = {name: ('editor',) * 3 for name in FORMER} | {'olga': ('manager',) * 3}


def test_former_viewers_and_managers_keep_their_role_on_what_is_shared_with_them(upgraded):
    assert _access(upgraded) == EVERYONE_AN_EDITOR
    assert carry_roles.carry(upgraded, FORMER, apply=True) == {'mona': ('manager', 1, 1), 'vera': ('viewer', 1, 1)}
    assert _access(upgraded) == {
        'anna': ('editor',) * 3, 'rita': ('editor',) * 3,
        'mona': ('manager',) * 3, 'olga': ('manager',) * 3, 'vera': ('viewer',) * 3}
    assert carry_roles.carry(upgraded, FORMER, apply=True) == {}


def test_a_dry_run_names_what_each_person_would_get_and_changes_nothing(upgraded):
    assert carry_roles.carry(upgraded, FORMER, apply=False) == {'mona': ('manager', 1, 1), 'vera': ('viewer', 1, 1)}
    assert _access(upgraded) == EVERYONE_AN_EDITOR


def test_the_command_reads_the_roles_the_auth_service_prints(upgraded, monkeypatch, capsys):
    monkeypatch.setattr('sys.stdin', io.StringIO(json.dumps(FORMER)))
    carry_roles.main([])
    assert capsys.readouterr().out == (
        'mona: Manager in 1 workspace and on 1 shared dataset\n'
        'vera: Viewer in 1 workspace and on 1 shared dataset\n'
        'Nothing changed. Run again with --apply to give them these roles.\n')
    assert _access(upgraded) == EVERYONE_AN_EDITOR

    monkeypatch.setattr('sys.stdin', io.StringIO(json.dumps(FORMER)))
    carry_roles.main(['--apply'])
    assert capsys.readouterr().out.endswith('These 2 people have their former roles back.\n')
    assert _access(upgraded)['vera'] == ('viewer',) * 3


def test_someone_with_another_role_than_editor_keeps_it(upgraded):
    upgraded.execute("UPDATE group_assignees SET role = 'viewer' WHERE username = 'mona'")
    upgraded.commit()
    assert carry_roles.carry(upgraded, {'mona': 'manager'}, apply=True) == {'mona': ('manager', 0, 1)}
    assert _access(upgraded)['mona'] == ('viewer', 'viewer', 'manager')
