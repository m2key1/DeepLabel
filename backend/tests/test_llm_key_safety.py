"""What keeps people's saved LLM keys safe: gone with a disabled account, never under a secret
that could be guessed, movable to a new secret, and never sent openly over the internet."""
import io

import pytest
from fastapi.testclient import TestClient

from app import change_llm_secret, llm, outbound, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
LONG, OTHER = 'a' * 32, 'b' * 32
KEY = 'sk-secret-value-7788'


def headers(name: str, role: str = 'member') -> dict:
    return {'X-Frontend-Secret': SECRET, 'X-Auth-User': name, 'X-Auth-Role': role}


ADMIN, ALICE = headers('root', 'admin'), headers('alice')


@pytest.fixture
def use_secret(monkeypatch):
    def use(value: str):
        monkeypatch.setattr('app.config.LLM_SECRET_KEY', value)
        monkeypatch.setattr('app.llm._fernet', None)
    use(LONG)
    yield use
    monkeypatch.setattr('app.llm._fernet', None)


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.DB_PATH', tmp_path / 'app.db')
    connection = store.connect(tmp_path / 'app.db')
    yield connection
    connection.close()


@pytest.fixture
def client(conn, monkeypatch, use_secret):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
    monkeypatch.setattr('app.config.LLM_ALLOWED_HOSTS', frozenset({'vllm'}))
    addresses = {'api.example.com': '93.184.215.14', 'nas.home': '192.168.0.7'}

    def resolve(host, _port):
        if host not in addresses:
            raise outbound.socket.gaierror
        return [(2, 1, 6, '', (addresses[host], 0))]
    monkeypatch.setattr('app.outbound.socket.getaddrinfo', resolve)
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app)
    app.dependency_overrides.clear()


def add(client, who=ALICE, name='Provider', base_url='https://api.example.com/v1', api_key=KEY):
    return client.post('/api/llm/connections', headers=who,
                       json={'name': name, 'base_url': base_url, 'api_key': api_key})


def stored(conn) -> dict:
    return {row['name']: (row['api_key'] is not None, row['api_key_hint'], row['shared'])
            for row in conn.execute('SELECT * FROM llm_connections')}


class TestDisabledAccount:
    def test_its_keys_go_and_what_it_published_with_one_is_no_longer_offered(self, client, conn):
        for name, key in (('Paid', KEY), ('Keyless', None)):
            made = add(client, who=ADMIN, name=name, api_key=key).json()
            client.patch(f"/api/llm/connections/{made['id']}", json={'shared': True}, headers=ADMIN)
        add(client, name='Hers')

        answer = client.post('/api/llm/forget-keys', json={'owner': 'root'}, headers=headers('auth', 'admin'))

        assert (answer.status_code, answer.json()) == (200, {'deleted': 1})
        assert stored(conn) == {'Paid': (False, None, 0), 'Keyless': (False, None, 1),
                                'Hers': (True, '7788', 0)}

    def test_nobody_but_an_admin_can_ask_for_it(self, client, conn):
        add(client, name='Hers')
        assert client.post('/api/llm/forget-keys', json={'owner': 'alice'}, headers=headers('bob')).status_code == 403
        assert stored(conn) == {'Hers': (True, '7788', 0)}

    def test_it_works_where_language_models_are_switched_off(self, client, conn, monkeypatch):
        add(client, name='Hers')
        monkeypatch.setattr('app.config.ENABLE_LLM_OCR', False)
        assert client.post('/api/llm/forget-keys', json={'owner': 'alice'}, headers=ADMIN).json() == {'deleted': 1}


class TestShortSecret:
    @pytest.mark.parametrize('length, status', [(31, 503), (32, 201)])
    def test_a_key_is_only_saved_under_a_secret_of_32_characters(self, client, use_secret, length, status):
        use_secret('x' * length)
        answer = add(client)
        assert answer.status_code == status
        if status == 503:
            assert 'LLM_SECRET_KEY is shorter than 32 characters' in answer.json()['detail']
        listing = client.get('/api/llm/connections', headers=ALICE).json()
        assert (listing['secret_configured'], listing['secret_too_short']) == (length == 32, length == 31)

    def test_a_missing_secret_is_not_called_short(self, client, use_secret):
        use_secret('')
        listing = client.get('/api/llm/connections', headers=ALICE).json()
        assert (listing['secret_configured'], listing['secret_too_short']) == (False, False)

    def test_a_key_saved_before_still_works_and_its_connection_can_be_renamed(self, client, use_secret, conn, monkeypatch):
        use_secret('short')
        monkeypatch.setattr('app.llm.MIN_SECRET_LENGTH', 1)
        made = add(client).json()
        monkeypatch.undo()
        monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
        monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
        use_secret('short')

        renamed = client.patch(f"/api/llm/connections/{made['id']}", json={'name': 'Renamed'}, headers=ALICE)
        assert (renamed.status_code, renamed.json()['has_key']) == (200, True)
        row = conn.execute('SELECT api_key FROM llm_connections').fetchone()
        assert llm.decrypt_key(row['api_key']) == KEY


class TestChangingTheSecret:
    def run(self, monkeypatch, old: str) -> None:
        monkeypatch.setattr('sys.stdin', io.StringIO(old + '\n'))
        change_llm_secret.main([])

    def keys(self, conn) -> list[str]:
        return [llm.decrypt_key(row['api_key'])
                for row in conn.execute('SELECT api_key FROM llm_connections WHERE api_key IS NOT NULL ORDER BY id')]

    def test_every_key_moves_to_the_new_secret_and_a_second_run_changes_nothing(
            self, client, conn, use_secret, monkeypatch, capsys):
        add(client, name='One')
        add(client, name='Two', api_key='sk-two')
        add(client, name='None', api_key=None)
        use_secret(OTHER)
        add(client, name='Saved since', api_key='sk-new')

        self.run(monkeypatch, LONG)
        assert self.keys(conn) == [KEY, 'sk-two', 'sk-new']
        assert '2 keys moved to the new secret, 1 already under it.' in capsys.readouterr().out

        self.run(monkeypatch, LONG)
        assert '0 keys moved to the new secret, 3 already under it.' in capsys.readouterr().out
        assert self.keys(conn) == [KEY, 'sk-two', 'sk-new']

    def test_a_wrong_old_secret_changes_nothing_and_names_what_it_could_not_read(
            self, client, conn, use_secret, monkeypatch, capsys):
        add(client, name='One')
        before = conn.execute('SELECT api_key FROM llm_connections').fetchone()['api_key']
        use_secret(OTHER)
        with pytest.raises(SystemExit) as stopped:
            self.run(monkeypatch, 'not the old one')
        assert stopped.value.code == 1
        assert conn.execute('SELECT api_key FROM llm_connections').fetchone()['api_key'] == before
        out = capsys.readouterr().out
        assert 'alice: One' in out
        assert KEY not in out

    def test_it_refuses_a_new_secret_that_is_too_short(self, client, conn, use_secret, monkeypatch):
        add(client, name='One')
        use_secret('short')
        with pytest.raises(SystemExit, match='LLM_SECRET_KEY is shorter than 32 characters'):
            self.run(monkeypatch, LONG)


class TestOpenInternet:
    @pytest.mark.parametrize('base_url, key, status', [
        ('http://api.example.com/v1', KEY, 400),
        ('http://api.example.com/v1', None, 201),
        ('https://api.example.com/v1', KEY, 201),
        ('http://vllm:8000/v1', KEY, 201),
        ('http://nas.home:8000/v1', KEY, 201),
        ('http://unknown.example/v1', KEY, 400),
    ])
    def test_a_key_needs_https_outside_the_own_network(self, client, conn, base_url, key, status):
        answer = add(client, base_url=base_url, api_key=key)
        assert answer.status_code == status
        assert len(stored(conn)) == (status == 201)

    def test_the_refusal_says_what_to_do(self, client):
        assert add(client, base_url='http://api.example.com/v1').json()['detail'] == (
            'the key would cross the internet unencrypted - use an https:// address')

    def test_neither_a_new_address_nor_a_new_key_gets_around_it(self, client, conn):
        with_key = add(client, name='With key').json()['id']
        without = add(client, name='Without', base_url='http://api.example.com/v1', api_key=None).json()['id']

        moved = client.patch(f'/api/llm/connections/{with_key}', headers=ALICE,
                             json={'name': 'With key', 'base_url': 'http://api.example.com/v1'})
        keyed = client.patch(f'/api/llm/connections/{without}', headers=ALICE, json={'api_key': KEY})

        assert (moved.status_code, keyed.status_code) == (400, 400)
        rows = {r['name']: (r['base_url'], r['api_key'] is not None)
                for r in conn.execute('SELECT * FROM llm_connections')}
        assert rows == {'With key': ('https://api.example.com/v1', True),
                        'Without': ('http://api.example.com/v1', False)}

    def test_the_address_and_the_key_can_change_together(self, client):
        made = add(client).json()['id']
        answer = client.patch(f'/api/llm/connections/{made}', headers=ALICE,
                              json={'base_url': 'http://api.example.com/v1', 'api_key': None})
        assert (answer.status_code, answer.json()['has_key']) == (200, False)

    def test_a_connection_from_before_can_still_be_renamed(self, client, conn):
        made = add(client).json()['id']
        conn.execute("UPDATE llm_connections SET base_url = 'http://api.example.com/v1'")
        conn.commit()
        answer = client.patch(f'/api/llm/connections/{made}', headers=ALICE,
                              json={'name': 'Renamed', 'base_url': 'http://api.example.com/v1'})
        assert (answer.status_code, answer.json()['name']) == (200, 'Renamed')
