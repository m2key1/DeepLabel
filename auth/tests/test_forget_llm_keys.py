"""Disabling an account has its LLM keys deleted in the backend, however long that takes to reach."""
import httpx
import pytest
from fastapi.testclient import TestClient

from app import auth, config, llm_keys, store


class Backend:
    def __init__(self):
        self.status = 200
        self.asked = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.status is None:
            raise httpx.ConnectError('down', request=request)
        self.asked.append((request.method, str(request.url), request.content.decode(),
                           request.headers['X-Frontend-Secret'], request.headers['X-Auth-Role']))
        return httpx.Response(self.status, json={'deleted': 1})


def call(name: str) -> tuple:
    return ('POST', 'http://backend:8000/api/llm/forget-keys', f'{{"owner":"{name}"}}', 'shared-secret', 'admin')


@pytest.fixture
def backend(monkeypatch):
    fake = Backend()
    monkeypatch.setattr(config, 'BACKEND_URL', 'http://backend:8000')
    monkeypatch.setattr(config, 'FRONTEND_SECRET', 'shared-secret')
    monkeypatch.setattr(llm_keys, 'TRANSPORT', httpx.MockTransport(fake))
    return fake


@pytest.fixture
def client(tmp_path, monkeypatch, backend):
    monkeypatch.setattr(config, 'DB_PATH', tmp_path / 'auth.db')
    from app.main import app
    conn = store.connect(config.DB_PATH)
    store.upsert_user(conn, 'sub-admin', 'root', 'admin')
    store.upsert_user(conn, 'sub-alice', 'alice', 'member')
    store.upsert_user(conn, 'sub-new', 'newcomer', 'member', pending=True)
    conn.close()
    return TestClient(app)


def _ids() -> dict:
    conn = store.connect(config.DB_PATH)
    found = {r['username']: r['id'] for r in conn.execute('SELECT id, username FROM users')}
    conn.close()
    return found


def _admin() -> dict:
    conn = store.connect(config.DB_PATH)
    token = auth.new_token()
    store.create_session(conn, _ids()['root'], token, auth.session_expiry())
    conn.close()
    return {config.SESSION_COOKIE: token}


def _set_active(client, active: bool):
    answer = client.patch(f"/api/users/{_ids()['alice']}", json={'active': active}, cookies=_admin())
    assert (answer.status_code, answer.json()['active']) == (200, int(active))


def test_disabling_asks_the_backend_once_and_enabling_does_not(client, backend):
    _set_active(client, False)
    assert backend.asked == [call('alice')]
    _set_active(client, True)
    llm_keys.forget_waiting()
    assert backend.asked == [call('alice')]


def test_a_rejected_sign_up_is_disabled_too(client, backend):
    assert client.post(f"/api/users/{_ids()['newcomer']}/reject", cookies=_admin()).status_code == 200
    assert backend.asked == [call('newcomer')]


@pytest.mark.parametrize('failure', [None, 500, 404])
def test_a_backend_that_fails_is_asked_again_until_it_has_done_it(client, backend, failure):
    backend.status = failure
    _set_active(client, False)
    backend.status = 200
    backend.asked.clear()

    llm_keys.forget_waiting()
    assert backend.asked == [call('alice')]
    llm_keys.forget_waiting()
    assert backend.asked == [call('alice')]


def test_accounts_disabled_before_this_version_are_caught_up(client, backend):
    conn = store.connect(config.DB_PATH)
    conn.execute("UPDATE users SET active = 0 WHERE username = 'alice'")
    conn.execute('ALTER TABLE users DROP COLUMN llm_keys_to_forget')
    conn.commit()
    conn.close()
    llm_keys.forget_waiting()
    assert backend.asked == [call('alice')]


def test_without_a_backend_address_nothing_is_lost(client, backend, monkeypatch):
    monkeypatch.setattr(config, 'BACKEND_URL', '')
    _set_active(client, False)
    assert backend.asked == []
    monkeypatch.setattr(config, 'BACKEND_URL', 'http://backend:8000')
    llm_keys.forget_waiting()
    assert backend.asked == [call('alice')]
