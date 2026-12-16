from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app import auth, config, store
from tests.fake_authentik import install


@pytest.fixture
def fake(tmp_path, monkeypatch):
    fake = install(monkeypatch, tmp_path)
    fake.add('root@example.org', 'root-password', name='Root')
    fake.add('alice@example.org', 'alice-password', name='Alice')
    conn = store.connect(config.DB_PATH)
    store.upsert_user(conn, 'root@example.org', 'root@example.org', 'admin', email='root@example.org')
    store.upsert_user(conn, 'sub-alice-uuid', 'alice@example.org', 'manager', email='alice@example.org')
    conn.close()
    return fake


def browser() -> TestClient:
    from app.main import app
    return TestClient(app, base_url='https://testserver', follow_redirects=False)


def signed_in(subject: str) -> TestClient:
    conn = store.connect(config.DB_PATH)
    user = conn.execute('SELECT id FROM users WHERE subject = ?', (subject,)).fetchone()
    token = auth.new_token()
    store.create_session(conn, user['id'], token, auth.session_expiry())
    conn.close()
    client = browser()
    client.cookies.set(config.SESSION_COOKIE, token)
    return client


def token_of(link: str) -> str:
    return parse_qs(urlsplit(link).query)['token'][0]


def test_claim_password_link_is_atomic(fake):
    conn = store.connect(config.DB_PATH)
    try:
        tok_hash = auth.hash_api_token('one-time-token')
        store.create_password_link(conn, tok_hash, purpose='reset', email='alice@example.org',
                                   username='alice@example.org', account_pk=2, created_by='root', valid_days=7)
        first = store.claim_password_link(conn, tok_hash)
        second = store.claim_password_link(conn, tok_hash)
    finally:
        conn.close()
    assert first is not None
    assert second is None


def test_password_reset_revokes_sessions_when_subject_differs_from_username(fake):
    alice_client = signed_in('sub-alice-uuid')
    assert alice_client.get('/api/me').status_code == 200

    conn = store.connect(config.DB_PATH)
    alice_id = conn.execute("SELECT id FROM users WHERE subject = 'sub-alice-uuid'").fetchone()['id']
    conn.close()
    link_resp = signed_in('root@example.org').post(f'/api/users/{alice_id}/password-link')
    assert link_resp.status_code == 200
    tok = token_of(link_resp.json()['link'])

    done = browser().post('/api/set-password', json={'token': tok, 'password': 'BrandNewPassword123!'})
    assert done.status_code == 200
    # Alice's old session must be revoked even though her OIDC subject != username.
    assert alice_client.get('/api/me').status_code == 401


def test_deactivated_user_cannot_redeem_existing_password_link(fake):
    conn = store.connect(config.DB_PATH)
    alice_id = conn.execute("SELECT id FROM users WHERE subject = 'sub-alice-uuid'").fetchone()['id']
    conn.close()
    link_resp = signed_in('root@example.org').post(f'/api/users/{alice_id}/password-link')
    tok = token_of(link_resp.json()['link'])

    # Deactivate Alice locally after issuing the link.
    conn = store.connect(config.DB_PATH)
    store.set_user_active(conn, alice_id, False)
    conn.commit()
    conn.close()

    resp = browser().post('/api/set-password', json={'token': tok, 'password': 'BrandNewPassword123!'})
    assert resp.status_code in (403, 410)


def test_sign_in_step_preserves_pending_row_when_throttled(fake):
    conn = store.connect(config.DB_PATH)
    tok = auth.new_token()
    tok_hash = auth.hash_api_token(tok)
    store.hold_sign_in(conn, tok_hash, {'flow': 'x'}, '/', False, 'account:alice@example.org')
    # Trigger cooldown for account:alice@example.org.
    for _ in range(10):
        store.note_sign_in_failure(conn, ['account:alice@example.org'])
    conn.commit()
    conn.close()

    resp = browser().post('/api/sign-in/step', json={'pending': tok, 'code': '123456'})
    assert resp.status_code == 429

    conn = store.connect(config.DB_PATH)
    still_there = conn.execute('SELECT 1 FROM pending_sign_ins WHERE token_hash = ?', (tok_hash,)).fetchone()
    conn.close()
    assert still_there is not None


def test_deactivated_local_user_is_refused_new_session(fake):
    conn = store.connect(config.DB_PATH)
    alice_id = conn.execute("SELECT id FROM users WHERE subject = 'sub-alice-uuid'").fetchone()['id']
    store.set_user_active(conn, alice_id, False)
    conn.commit()
    conn.close()

    # Even if Authentik still accepts the password, a locally deactivated user must not get a dead session.
    resp = browser().post('/api/sign-in', json={'email': 'alice@example.org', 'password': 'alice-password'})
    assert resp.status_code == 403
    assert config.SESSION_COOKIE not in resp.cookies
