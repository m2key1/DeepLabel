import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import page_errors, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    monkeypatch.setattr('app.config.BLOBS_DIR', tmp_path / 'blobs')
    connection = store.connect(tmp_path / 'app.db')
    # Page 1: one error in 10 characters and 2 words. Page 2: 3 errors in 5 characters, 1 word.
    # Page 3 was read and not checked; page 4 is a duplicate and page 5 deleted.
    connection.executescript("""
        INSERT INTO jobs (id, name, owner, status, task) VALUES ('j1', 'Volume I', 'alice', 'done', 'text');
        INSERT INTO pages (id, job_id, idx, filename, source_file, status, deleted) VALUES
            (1, 'j1', 0, 'a.png', 'a.png', 'done', 0), (2, 'j1', 1, 'b.png', 'b.png', 'done', 0),
            (3, 'j1', 2, 'c.png', 'c.png', 'done', 0), (4, 'j1', 3, 'd.png', 'd.png', 'duplicate', 0),
            (5, 'j1', 4, 'e.png', 'e.png', 'done', 1);
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) VALUES
            (1, 1, 0, 'text', '[]', 'content'), (2, 2, 0, 'text', '[]', 'content'),
            (3, 3, 0, 'text', '[]', 'content'), (4, 4, 0, 'text', '[]', 'content'),
            (5, 5, 0, 'text', '[]', 'content'), (6, 1, 1, 'Table', '[]', 'container');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, checked, confidence) VALUES
            (1, 1, 0, '[]', 'abcd efghi', 'abcd efghx', 1, 0.9),
            (2, 2, 0, '[]', 'abcde', 'abxyz', 1, 0.5),
            (3, 3, 0, '[]', 'abcde', 'vwxyz', 0, 0.5),
            (4, 4, 0, '[]', 'abcde', 'vwxyz', 1, 0.5),
            (5, 5, 0, '[]', 'abcde', 'vwxyz', 1, 0.5),
            (6, 6, 0, '[]', 'abcde', 'vwxyz', 1, 0.5);
    """)
    connection.commit()
    yield connection
    connection.close()


@pytest.fixture
def client(conn, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app)
    app.dependency_overrides.clear()


def dataset(client):
    return client.get('/api/jobs/j1', params={'pages': False}, headers=ALICE).json()['accuracy']


def rows(client, **params):
    body = client.get('/api/jobs/j1/page-rows', params=params, headers=ALICE).json()
    return [(r['id'], r['cer'], r['wer'], r['scored_lines']) for r in body['rows']]


def write(conn, sql):
    conn.execute(sql)
    conn.commit()


def test_the_dataset_pools_every_character_rather_than_averaging_its_pages(client):
    # 4 errors in 15 characters and 2 wrong words in 3; the pages' mean would be 0.35.
    assert dataset(client) == {'cer': pytest.approx(4 / 15), 'wer': pytest.approx(2 / 3), 'lines': 2}


def test_each_page_has_its_own_and_one_with_none_sorts_last(client):
    # The duplicate is listed with its own figure, and counted nowhere.
    worst_first = [(4, 1.0, 1.0, 1), (2, 0.6, 1.0, 1), (1, 0.1, 0.5, 1), (3, None, None, 0)]
    assert rows(client, sort='cer', desc=True) == worst_first
    assert rows(client, sort='cer') == [worst_first[2], worst_first[1], worst_first[0], worst_first[3]]


@pytest.mark.parametrize('change, expected', [
    ("UPDATE lines SET corrected_text = 'abcde' WHERE id = 2", (1 / 15, 2)),
    ("UPDATE lines SET text = 'abxyz' WHERE id = 2", (1 / 15, 2)),
    ('UPDATE lines SET checked = 0 WHERE id = 2', (1 / 10, 1)),
    ('UPDATE lines SET checked = 1 WHERE id = 3', (9 / 20, 3)),
    ("UPDATE lines SET check_source = 'llm' WHERE id = 2", (1 / 10, 1)),
    ('UPDATE lines SET deleted = 1 WHERE id = 2', (1 / 10, 1)),
    ('DELETE FROM lines WHERE id = 2', (1 / 10, 1)),
    ('UPDATE lines SET element_id = 6 WHERE id = 2', (1 / 10, 1)),
    ('UPDATE elements SET deleted = 1 WHERE id = 2', (1 / 10, 1)),
    ("UPDATE elements SET kind = 'content' WHERE id = 6", (9 / 20, 3)),
    ('DELETE FROM elements WHERE id = 2', (1 / 10, 1)),
    ('UPDATE pages SET deleted = 1 WHERE id = 2', (1 / 10, 1)),
    ("INSERT INTO lines (element_id, order_idx, polygon, text, checked, confidence) "
     "VALUES (3, 1, '[]', 'abcde', 1, 0.9)", (4 / 20, 3)),
])
def test_a_change_to_the_text_shows_at_once(client, conn, change, expected):
    assert dataset(client)['lines'] == 2
    write(conn, change)

    now = dataset(client)
    assert (now['cer'], now['lines']) == (pytest.approx(expected[0]), expected[1])


def test_imported_text_no_model_read_is_not_counted_as_read_without_errors(client, conn):
    write(conn, 'UPDATE lines SET confidence = NULL WHERE id IN (1, 2)')

    assert dataset(client) is None
    assert rows(client)[:2] == [(1, None, None, 0), (2, None, None, 0)]


def test_a_line_the_model_read_as_empty_counts_as_missed(client, conn):
    write(conn, "UPDATE lines SET text = '', confidence = NULL WHERE id = 2")

    assert dataset(client) == {'cer': pytest.approx(6 / 15), 'wer': pytest.approx(2 / 3), 'lines': 2}


def test_only_the_changed_page_is_counted_again(client, conn, monkeypatch):
    dataset(client)
    scored = []
    monkeypatch.setattr(page_errors, 'summed_errors',
                        lambda refs, hyps: scored.append(refs) or (0, 5, 0, 1))
    dataset(client)
    assert scored == []

    write(conn, "UPDATE lines SET corrected_text = 'abcde' WHERE id = 2")
    dataset(client)
    assert scored == [['abcde']]


def test_a_busy_database_gives_no_figure_rather_than_a_partial_one(client, conn, tmp_path, monkeypatch):
    monkeypatch.setattr(page_errors, 'BUSY_MS', 10)
    other = sqlite3.connect(tmp_path / 'app.db')
    other.execute('BEGIN IMMEDIATE')
    assert dataset(client) is None

    other.rollback()
    other.close()
    assert dataset(client)['lines'] == 2
