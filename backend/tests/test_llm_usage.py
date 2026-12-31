"""The owner of a published LLM connection pays for what others read with it, so they see who
read how many pages and can stop it at a monthly limit."""
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import llm_client, llm_gt, llm_ocr, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
MONTH, NEXT_MONTH = '2026-12', '2027-01'
LIMIT_REACHED = ('House has reached its limit of 2 pages for this month, so this page was not sent. '
                 'root can raise the limit, or read it again next month.')


def headers(name: str, role: str = 'member') -> dict:
    return {'X-Frontend-Secret': SECRET, 'X-Auth-User': name, 'X-Auth-Role': role}


ROOT, ALICE = headers('root', 'admin'), headers('alice')


def person(name: str) -> dict:
    return {'username': name, 'role': 'member'}


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    monkeypatch.setattr('app.llm_usage.this_month', lambda: MONTH, raising=False)
    monkeypatch.setattr('app.llm_queue.POLL_SECONDS', 0.01)
    scan = tmp_path / 'scan.png'
    Image.new('RGB', (40, 20), 'white').save(scan)
    connection = store.connect(tmp_path / 'app.db')
    connection.executescript("""
        INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'First', 'alice', 'done');
        INSERT INTO llm_connections (id, owner, name, base_url, shared)
            VALUES (1, 'root', 'House', 'http://llm:8000/v1', 1);
        INSERT INTO llm_models (id, connection_id, model, label)
            VALUES (1, 1, 'one', 'First reader'), (2, 1, 'two', 'Second reader');
    """)
    for n in range(1, 5):
        connection.execute(
            'INSERT INTO pages (id, job_id, idx, filename, source_file, content_hash, status, width, height, '
            "reference_text) VALUES (?, 'j1', ?, ?, ?, ?, 'done', 40, 20, 'a line')", (n, n, f'p{n}.png', str(scan), f'scan-{n}'))
    connection.commit()
    yield connection
    connection.close()


@pytest.fixture
def provider(monkeypatch):
    """What the provider was sent; `fails` makes it refuse."""
    class Provider:
        calls = 0
        fails = False

    def transcribe(*_args, **_kwargs):
        Provider.calls += 1
        if Provider.fails:
            raise llm_client.LlmError('the provider is down')
        return {'text': '["a line"]', 'prompt_tokens': 1, 'completion_tokens': 1}
    monkeypatch.setattr(llm_client, 'transcribe', transcribe)
    return Provider


@pytest.fixture
def client(conn, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app)
    app.dependency_overrides.clear()


def read(conn, who: str, pages: list[int], models=(1,)) -> None:
    llm_ocr.enqueue(conn, 'j1', list(models), person(who), page_ids=pages)
    llm_ocr.drain_once(conn)


def usage(client) -> dict:
    answer = client.get('/api/llm/connections/1/usage', headers=ROOT)
    assert answer.status_code == 200, answer.text
    return answer.json()


def set_limit(client, limit, who=ROOT):
    return client.patch('/api/llm/connections/1', json={'monthly_page_limit': limit}, headers=who)


def outcomes(conn, table='llm_reads') -> list[tuple]:
    return [(r['status'], r['error']) for r in conn.execute(f'SELECT * FROM {table} ORDER BY id')]


class TestWhoReadWhat:
    def test_pages_are_counted_per_person_and_month_most_first(self, conn, client, provider, monkeypatch):
        read(conn, 'alice', [1])
        monkeypatch.setattr('app.llm_usage.this_month', lambda: NEXT_MONTH)
        read(conn, 'alice', [2])
        read(conn, 'root', [3, 4])
        assert usage(client) == {
            'month': '2027-01', 'last_month': '2026-12', 'monthly_page_limit': None,
            'people': [{'username': 'root', 'this_month': 2, 'last_month': 0},
                       {'username': 'alice', 'this_month': 1, 'last_month': 1}]}

    def test_a_page_counts_once_for_each_model_and_not_when_it_was_already_read(self, conn, client, provider):
        read(conn, 'alice', [1], models=(1, 2))
        read(conn, 'bob', [1], models=(1, 2))
        assert usage(client)['people'] == [{'username': 'alice', 'this_month': 2, 'last_month': 0}]
        assert provider.calls == 2

    def test_a_failed_page_is_not_counted_and_its_retry_belongs_to_who_asked(self, conn, client, provider):
        provider.fails = True
        read(conn, 'alice', [1])
        assert usage(client)['people'] == []
        provider.fails = False
        read(conn, 'bob', [1])
        assert usage(client)['people'] == [{'username': 'bob', 'this_month': 1, 'last_month': 0}]

    def test_ground_truth_readings_count_too(self, conn, client, provider):
        llm_gt.enqueue(conn, 'j1', [1], person('alice'), page_ids=[1, 2])
        llm_gt.drain_once(conn)
        assert usage(client)['people'] == [{'username': 'alice', 'this_month': 2, 'last_month': 0}]

    def test_only_the_owner_sees_it(self, conn, client):
        assert client.get('/api/llm/connections/1/usage', headers=ALICE).status_code == 403
        [theirs] = client.get('/api/llm/connections', headers=ALICE).json()['connections']
        assert not {'monthly_page_limit', 'pages_this_month'} & set(theirs)

    def test_the_owner_sees_the_total_on_the_connection(self, conn, client, provider):
        read(conn, 'alice', [1, 2])
        read(conn, 'root', [3])
        [own] = client.get('/api/llm/connections', headers=ROOT).json()['connections']
        assert (own['pages_this_month'], own['monthly_page_limit']) == (3, None)


class TestLimit:
    def test_pages_past_it_are_not_sent_and_say_why(self, conn, client, provider):
        assert set_limit(client, 2).json()['monthly_page_limit'] == 2
        read(conn, 'alice', [1, 2, 3, 4])
        assert provider.calls == 2
        assert sorted(outcomes(conn), key=str) == sorted(
            [('done', None)] * 2 + [('error', LIMIT_REACHED)] * 2, key=str)
        assert usage(client)['people'] == [{'username': 'alice', 'this_month': 2, 'last_month': 0}]

    def test_the_owner_is_held_to_it_too(self, conn, client, provider):
        set_limit(client, 1)
        read(conn, 'root', [1, 2])
        assert provider.calls == 1

    def test_a_failed_page_gives_its_place_back(self, conn, client, provider):
        set_limit(client, 1)
        provider.fails = True
        read(conn, 'alice', [1])
        provider.fails = False
        read(conn, 'alice', [1])
        assert outcomes(conn) == [('done', None)]

    def test_a_new_month_starts_at_nothing(self, conn, client, provider, monkeypatch):
        set_limit(client, 2)
        read(conn, 'alice', [1, 2, 3])
        monkeypatch.setattr('app.llm_usage.this_month', lambda: NEXT_MONTH)
        read(conn, 'alice', [3])
        assert outcomes(conn) == [('done', None)] * 3

    def test_lifting_it_lets_pages_through_again(self, conn, client, provider):
        set_limit(client, 1)
        read(conn, 'alice', [1, 2])
        assert set_limit(client, None).json()['monthly_page_limit'] is None
        read(conn, 'alice', [2])
        assert outcomes(conn) == [('done', None)] * 2

    def test_it_holds_ground_truth_readings_to_the_same_count(self, conn, client, provider):
        set_limit(client, 2)
        read(conn, 'alice', [1])
        llm_gt.enqueue(conn, 'j1', [1], person('alice'), page_ids=[1, 2])
        llm_gt.drain_once(conn)
        assert sorted(outcomes(conn, 'gt_reads'), key=str) == [('done', None), ('error', LIMIT_REACHED)]

    def test_a_private_connection_is_not_held_to_it(self, conn, client, provider):
        set_limit(client, 1)
        client.patch('/api/llm/connections/1', json={'shared': False}, headers=ROOT)
        conn.execute("UPDATE jobs SET owner = 'root'")
        read(conn, 'root', [1, 2])
        assert provider.calls == 2

    @pytest.mark.parametrize('limit', [0, -1, 2_000_000_000])
    def test_a_limit_that_means_nothing_is_refused(self, client, limit):
        assert set_limit(client, limit).status_code == 422
        assert usage(client)['monthly_page_limit'] is None

    def test_nobody_else_sets_it(self, client):
        assert set_limit(client, 5, who=ALICE).status_code == 403
        assert usage(client)['monthly_page_limit'] is None


class TestTagging:
    @pytest.fixture
    def page(self, conn, monkeypatch):
        conn.executescript("""
            INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind)
                VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content');
            INSERT INTO lines (id, element_id, order_idx, polygon, text)
                VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'Maria in Wien');
        """)
        sent = []
        monkeypatch.setattr(llm_client, 'complete_text', lambda *a, **k: sent.append(1) or {'text': '[]'})
        return sent

    def tag(self, client):
        return client.post('/api/pages/1/entities/pretag', json={'model_id': 1}, headers=ALICE)

    def test_a_tagged_page_counts_and_is_refused_past_the_limit(self, client, page):
        set_limit(client, 1)
        assert self.tag(client).status_code == 200
        assert usage(client)['people'] == [{'username': 'alice', 'this_month': 1, 'last_month': 0}]
        refused = self.tag(client)
        assert (refused.status_code, refused.json()['detail']) == (
            429, LIMIT_REACHED.replace('2 pages', '1 page'))
        assert len(page) == 1

    def test_one_the_provider_failed_is_not_counted(self, client, page, monkeypatch):
        def fails(*_args, **_kwargs):
            raise llm_client.LlmError('down')
        monkeypatch.setattr(llm_client, 'complete_text', fails)
        assert self.tag(client).status_code == 502
        assert usage(client)['people'] == []
