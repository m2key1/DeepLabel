"""Pictures set in the wording where they stand (#35): a person's prompt may place a reference
image at any point of its text as {{image:<id>}}, and the model receives exactly that order -
text, picture, text - then the pictures in force the wording does not place, then the page.
Wording that places none is sent as it always was."""
import pytest
from fastapi.testclient import TestClient

from app import llm, llm_client, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}
CHART = b'\x89PNG\r\n\x1a\n a chart of rings and crosses'
ALPHABET = b'\x89PNG\r\n\x1a\n a specimen alphabet'
PAGE = b'the page as jpeg'


def note(count: int) -> str:
    return llm.REFERENCE_NOTE.format(count=count, plural='' if count == 1 else 's')


@pytest.fixture
def conn(tmp_path):
    connection = store.connect(tmp_path / 'app.db')
    yield connection
    connection.close()


@pytest.fixture
def pictures(conn):
    chart = llm.add_reference(conn, 'alice', None, 'chart.png', 'image/png', CHART)
    alphabet = llm.add_reference(conn, 'alice', None, 'alphabet.png', 'image/png', ALPHABET)
    bobs = llm.add_reference(conn, 'bob', None, 'bobs.png', 'image/png', CHART + b'bob')
    return chart, alphabet, bobs


def parts_for(conn, prompt: str) -> list[dict]:
    shown = llm.references(conn, 'alice')
    return llm.ask_parts(prompt, shown, llm.placeable(conn, 'alice', shown))


class TestTheOrderSent:
    def test_wording_that_places_no_picture_goes_as_it_always_went(self, conn, pictures):
        assert parts_for(conn, 'Transcribe.') == [
            {'text': f'Transcribe.\n\n{note(2)}'},
            {'mime': 'image/png', 'data': CHART}, {'mime': 'image/png', 'data': ALPHABET}]

    def test_a_placed_picture_stands_where_it_is_and_the_others_follow_the_wording(self, conn, pictures):
        chart, *_ = pictures
        assert parts_for(conn, f'The rings mean ae: {{{{image:{chart}}}}} Read the page.') == [
            {'text': 'The rings mean ae: '}, {'mime': 'image/png', 'data': CHART},
            {'text': f' Read the page.\n\n{note(2)}'}, {'mime': 'image/png', 'data': ALPHABET}]

    def test_wording_ending_on_a_picture_says_what_the_pictures_are_after_it(self, conn, pictures):
        chart, alphabet, _ = pictures
        assert parts_for(conn, f'Charts: {{{{image:{chart}}}}}{{{{image:{alphabet}}}}}') == [
            {'text': 'Charts: '}, {'mime': 'image/png', 'data': CHART}, {'mime': 'image/png', 'data': ALPHABET},
            {'text': note(2)}]

    def test_a_picture_gone_since_drops_out_of_the_wording(self, conn, pictures):
        assert parts_for(conn, 'Before {{image:999}}after') == [
            {'text': f'Before after\n\n{note(2)}'},
            {'mime': 'image/png', 'data': CHART}, {'mime': 'image/png', 'data': ALPHABET}]

    def test_the_endpoint_is_sent_them_in_that_order_with_the_page_last(self, monkeypatch):
        import json
        import httpx
        sent = {}

        def handle(request: httpx.Request) -> httpx.Response:
            sent['content'] = json.loads(request.content)['messages'][0]['content']
            return httpx.Response(200, json={'choices': [{'message': {'content': 'a line'}}], 'usage': {}})

        monkeypatch.setattr('app.config.LLM_ALLOWED_HOSTS', frozenset({'llm'}))
        monkeypatch.setattr(llm_client, '_client', lambda *a, **k: httpx.Client(transport=httpx.MockTransport(handle)))
        llm_client.transcribe('http://llm/v1', None, 'm', [
            {'text': 'Rings: '}, {'mime': 'image/png', 'data': CHART}, {'text': ' then read.'}], PAGE)
        assert [part['type'] for part in sent['content']] == ['text', 'image_url', 'text', 'image_url']
        assert [part.get('text') for part in sent['content']] == ['Rings: ', None, ' then read.', None]


class TestWhatAPromptMayPlace:
    @pytest.fixture
    def client(self, conn, monkeypatch):
        monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
        monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
        app.dependency_overrides[get_db] = lambda: conn
        yield TestClient(app)
        app.dependency_overrides.clear()

    def test_only_ones_own_pictures_are_kept_in_the_wording(self, client, pictures):
        chart, _, bobs = pictures
        saved = client.put('/api/llm/prompt', headers=ALICE,
                           json={'prompt': f'Mine {{{{image:{chart}}}}}, his {{{{image:{bobs}}}}}.'}).json()
        assert saved['prompt'] == f'Mine {{{{image:{chart}}}}}, his .'

    def test_deleting_a_picture_takes_it_out_of_the_wording(self, client, conn, pictures):
        chart, alphabet, _ = pictures
        client.put('/api/llm/prompt', headers=ALICE,
                   json={'prompt': f'A {{{{image:{chart}}}}} and B {{{{image:{alphabet}}}}}.'})
        assert client.delete(f'/api/llm/references/{chart}', headers=ALICE).status_code == 200
        assert client.get('/api/llm/prompt', headers=ALICE).json()['prompt'] == f'A  and B {{{{image:{alphabet}}}}}.'


class TestCaptionsAndReordering:
    @pytest.fixture
    def client(self, conn, monkeypatch):
        monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
        monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
        app.dependency_overrides[get_db] = lambda: conn
        yield TestClient(app)
        app.dependency_overrides.clear()

    def test_caption_is_saved_sent_with_image_and_included_in_digest(self, client, conn, pictures):
        chart, alphabet, _ = pictures
        before_digest = llm.ask_digest('Read.', llm.references(conn, 'alice'))
        res = client.patch(f'/api/llm/references/{chart}', headers=ALICE,
                           json={'caption': 'long s and r rotunda'})
        assert res.status_code == 200, res.text
        assert res.json()['caption'] == 'long s and r rotunda'

        shown = llm.references(conn, 'alice')
        parts = llm.ask_parts(f'See {{{{image:{chart}}}}} then read.', shown, llm.placeable(conn, 'alice', shown))
        assert parts[0] == {'text': 'See [Image: long s and r rotunda]\n'}
        assert parts[1] == {'mime': 'image/png', 'data': CHART}
        assert llm.ask_digest('Read.', shown) != before_digest

    def test_references_can_be_reordered_and_change_sent_order(self, client, conn, pictures):
        chart, alphabet, _ = pictures
        res = client.put('/api/llm/references/order', headers=ALICE,
                         json={'ids': [alphabet, chart]})
        assert res.status_code == 200, res.text
        assert [r['id'] for r in res.json()['references']] == [alphabet, chart]
        shown = llm.references(conn, 'alice')
        assert [r['id'] for r in shown] == [alphabet, chart]


class TestDatasetPromptAndRunChoice:
    @pytest.fixture
    def env(self, tmp_path, monkeypatch):
        from io import BytesIO
        from PIL import Image
        monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
        monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
        monkeypatch.setattr('app.config.LLM_SECRET_KEY', 'passphrase-for-tests-of-32-characters')
        monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
        conn = store.connect(tmp_path / 'app.db')
        img = tmp_path / 'p1.png'
        buf = BytesIO()
        Image.new('RGB', (40, 40), (255, 255, 255)).save(buf, format='PNG')
        img.write_bytes(buf.getvalue())
        conn.executescript(f"""
            INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'Parish', 'alice', 'done');
            INSERT INTO pages (id, job_id, idx, filename, source_file, content_hash, status)
                VALUES (1, 'j1', 0, 'p1.png', '{img}', 'h-p1', 'done');
            INSERT INTO llm_connections (id, owner, name, base_url, shared, self_hosted)
                VALUES (1, 'alice', 'Test', 'http://llm/v1', 1, 1);
            INSERT INTO llm_models (id, connection_id, model, label, prompt, enabled)
                VALUES (1, 1, 'm1', 'Model 1', 'Legacy model wording', 1);
        """)
        conn.commit()
        app.dependency_overrides[get_db] = lambda: conn
        yield TestClient(app), conn
        app.dependency_overrides.clear()
        conn.close()

    def test_dataset_prompt_places_only_dataset_images_and_strips_on_delete(self, env):
        client, conn = env
        own_id = llm.add_reference(conn, 'alice', None, 'personal.png', 'image/png', CHART)
        job_id = llm.add_reference(conn, 'alice', 'j1', 'dataset.png', 'image/png', ALPHABET)

        res = client.patch('/api/jobs/j1', headers=ALICE,
                           json={'llm_prompt': f'Use {{{{image:{job_id}}}}} not {{{{image:{own_id}}}}}.'})
        assert res.status_code == 200, res.text
        assert res.json()['llm_prompt'] == f'Use {{{{image:{job_id}}}}} not .'

        assert client.delete(f'/api/llm/references/{job_id}', headers=ALICE).status_code == 200
        assert conn.execute("SELECT llm_prompt FROM jobs WHERE id = 'j1'").fetchone()[0] == 'Use  not .'

    def test_per_model_prompt_is_retired_and_reading_records_prompt_source_and_version(self, env, monkeypatch):
        from app import llm_ocr
        client, conn = env
        # Personal prompt saved -> version 1; model's legacy prompt is ignored.
        client.put('/api/llm/prompt', headers=ALICE, json={'prompt': 'My personal prompt.'})
        # Dataset prompt saved -> version 1.
        client.patch('/api/jobs/j1', headers=ALICE, json={'llm_prompt': 'Dataset wording.'})

        captured = []
        monkeypatch.setattr(
            llm_client, 'transcribe',
            lambda *args, **kw: (captured.append(args[3]), {'text': 'line 1', 'prompt_tokens': 1, 'completion_tokens': 1})[1])

        # Default choice is 'dataset': uses dataset wording and records prompt_text/source/version.
        res = client.post('/api/jobs/j1/llm/read', headers=ALICE, json={'model_ids': [1], 'prompt_source': 'dataset'})
        assert res.status_code == 200, res.text
        llm_ocr.drain_once(conn)
        row = dict(conn.execute('SELECT prompt_text, prompt_source, prompt_version FROM llm_reads').fetchone())
        assert row == {'prompt_text': 'Dataset wording.', 'prompt_source': 'dataset', 'prompt_version': 1}
        assert 'Legacy model wording' not in captured[-1][0]['text']

        # Choosing 'user' switches to personal prompt (remembered on job) without erasing dataset prompt.
        preview = client.get('/api/jobs/j1/llm/preview', headers=ALICE,
                             params={'model_ids': [1], 'prompt_source': 'user'}).json()
        assert preview['stale_prompt'] == 1
        res2 = client.post('/api/jobs/j1/llm/read', headers=ALICE,
                           json={'model_ids': [1], 'prompt_source': 'user', 'refresh': True})
        assert res2.status_code == 200, res2.text
        llm_ocr.drain_once(conn)
        row2 = dict(conn.execute('SELECT prompt_text, prompt_source, prompt_version FROM llm_reads').fetchone())
        assert row2 == {'prompt_text': 'My personal prompt.', 'prompt_source': 'user', 'prompt_version': 1}
        assert conn.execute("SELECT llm_prompt, llm_prompt_source FROM jobs WHERE id = 'j1'").fetchone()[:] == (
            'Dataset wording.', 'user')
