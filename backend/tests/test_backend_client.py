"""DeepLabel's side of the model backend contract: how it loads weights, sends a batch and
reads what comes back, against a small backend served from the test itself."""
import json
import threading
import time
import urllib.error
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import ClassVar

import pytest
from PIL import Image

from app import backend_client, config, store, text_job
from app.backend_client import BackendClient, BackendError, Item
from app.remote_models import RemoteOcrEngine

SECRET = 'backend-secret'
SHA = 'ab' * 32
GB = 1 << 30


class FakeBackend(BaseHTTPRequestHandler):
    """Records what it was sent; answers as the stub backend would."""
    calls: ClassVar[list] = []
    script: ClassVar[dict] = {}
    # Per path, how many of the next answers come too late to be read.
    slow: ClassVar[dict] = {}
    builtin = False
    # How long a predict takes, and the most predicts it was ever answering at once.
    predict_seconds = 0.0
    busy = 0
    most_busy = 0
    busy_lock = threading.Lock()

    def log_message(self, *args):
        pass

    def answer(self, status: int, body: dict | bytes):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def scripted(self, path: str) -> bool:
        if self.slow.get(path):
            self.slow[path] -= 1
            time.sleep(0.4)
            self.close_connection = True
            return True
        queue = self.script.get(path)
        if queue:
            status, body = queue.pop(0)
            self.answer(status, body)
            return True
        return False

    def do_GET(self):
        FakeBackend.calls.append(('GET', self.path, self.headers.get(backend_client.SECRET_HEADER), None))
        if self.scripted(self.path):
            return
        if self.path == '/v1/info':
            return self.answer(200, {'contract': '1.0', 'model_type': 'deepocr', 'tasks': ['ocr'],
                                     'tasks_detail': {'ocr': {'batch': {'max_items': 2},
                                                              'conventions': ['long_s', 'oblique_hyphen']}},
                                     'weights': {'builtin': FakeBackend.builtin}})
        self.answer(200, {'state': 'loaded', 'facts': {'target_height': 128, 'max_width': 4096,
                                                       'conventions': ['long_s', 'oblique_hyphen']}})

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        FakeBackend.calls.append(('POST', self.path, self.headers.get(backend_client.SECRET_HEADER), body))
        if self.scripted(self.path):
            return
        if self.path == '/v1/weights/load':
            return self.answer(202, {'state': 'downloading'})
        message = BytesParser(policy=default).parsebytes(
            f'Content-Type: {self.headers["Content-Type"]}\r\n\r\n'.encode() + body)
        parts = {part.get_param('name', header='content-disposition'): part.get_content()
                 for part in message.iter_parts()}
        request = json.loads(parts['request'])
        if FakeBackend.predict_seconds:
            with FakeBackend.busy_lock:
                FakeBackend.busy += 1
                FakeBackend.most_busy = max(FakeBackend.most_busy, FakeBackend.busy)
            time.sleep(FakeBackend.predict_seconds)
            with FakeBackend.busy_lock:
                FakeBackend.busy -= 1
        asked = request['params'].get('convention', {})
        honoured = [name for name in ('long_s', 'oblique_hyphen') if asked.get(name)]
        self.answer(200, {'decode': 'rescored', 'conventions': honoured, 'results': [
            {'id': item['id'], 'text': f"read {item.get('context', {}).get('line_index')} of {len(parts) - 1}",
             'confidence': 0.9, 'conf_profile': [{'x0': 0.0, 'x1': 1.0, 'c': 90}]}
            if item['image'] in parts else {'id': item['id'], 'error': {'code': 'bad_image', 'message': 'x'}}
            for item in request['items']]})


@pytest.fixture
def backend(monkeypatch, tmp_path):
    FakeBackend.calls, FakeBackend.script, FakeBackend.builtin = [], {}, False
    FakeBackend.slow = {}
    FakeBackend.predict_seconds, FakeBackend.busy, FakeBackend.most_busy = 0.0, 0, 0
    monkeypatch.setattr(config, 'DATA_DIR', tmp_path)
    server = ThreadingHTTPServer(('127.0.0.1', 0), FakeBackend)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    described = config.ModelBackend('ocr', f'http://127.0.0.1:{server.server_port}', SECRET, 'default')
    monkeypatch.setattr(config, 'MODEL_BACKENDS', {'ocr': described})
    monkeypatch.setattr(config, 'MODEL_BACKEND_FETCH_URL', 'http://deeplabel:8000')
    monkeypatch.setattr(backend_client, 'LOAD_POLL_SECONDS', 0.01)
    yield described
    server.shutdown()


@pytest.fixture
def conn(tmp_path):
    connection = store.connect(tmp_path / 'app.db')
    connection.executescript(f"""
        INSERT INTO models (id, task, name, checkpoint) VALUES (1, 'ocr', 'DeepOCR v12', '/o.ckpt');
        INSERT INTO model_files (model_id, role, filename, sha256, size) VALUES
            (1, 'weights', 'model.ckpt', '{SHA}', 10), (1, 'lm', 'lm.bin', '{'cd' * 32}', 5);
    """)
    yield connection
    connection.close()


def test_a_model_runs_on_its_backend_only_while_that_backend_has_a_url(conn, backend, monkeypatch):
    assert backend_client.client_for(conn, 1).backend.name == 'ocr'

    monkeypatch.setattr(config, 'MODEL_BACKENDS', {'ocr': config.ModelBackend('ocr', '', SECRET, 'default')})
    assert backend_client.client_for(conn, 1) is None
    assert backend_client.client_for(conn, None) is None


def test_loading_sends_the_files_with_their_urls_and_waits_until_loaded(conn, backend):
    weights, facts = BackendClient(backend).load(conn, 1)

    assert weights == {'sha256': SHA, 'files': {'lm': 'cd' * 32}}
    assert facts['target_height'] == 128
    load = next(c for c in FakeBackend.calls if c[1] == '/v1/weights/load')
    request = json.loads(load[3])
    assert request['files']['weights'] == {'sha256': SHA, 'size': 10,
                                           'url': f'http://deeplabel:8000/backend-api/v1/files/{SHA}'}
    assert [c[1] for c in FakeBackend.calls] == ['/v1/info', '/v1/weights/load', f'/v1/weights/{SHA}']
    assert {c[2] for c in FakeBackend.calls} == {SECRET}


class Neighbour(BaseHTTPRequestHandler):
    """Another backend on the same machine: records which calls reached it, and answers
    /v1/memory from `memory` by its port - a port missing there is a backend too old to say."""
    calls: ClassVar[list] = []
    memory: ClassVar[dict] = {}

    def log_message(self, *args):
        pass

    def do_GET(self):
        Neighbour.calls.append((self.server.server_port, self.path, None))
        known = Neighbour.memory.get(self.server.server_port)
        status, body = (200, known) if known is not None else (
            404, {'error': {'code': 'not_found', 'message': 'no such route'}})
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        Neighbour.calls.append((self.server.server_port, self.path, json.loads(self.rfile.read(
            int(self.headers['Content-Length'])) or b'null')))
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'{}')


@pytest.fixture
def neighbours(backend, monkeypatch):
    """The ocr backend with a neighbour on its card, one on another card, one with no URL,
    one that does not answer, and itself under a second name."""
    Neighbour.calls, Neighbour.memory = [], {}
    servers = [ThreadingHTTPServer(('127.0.0.1', 0), Neighbour) for _ in range(2)]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    same, other = (server.server_port for server in servers)
    monkeypatch.setattr(config, 'MODEL_BACKENDS', {
        'ocr': backend,
        'lines': config.ModelBackend('lines', f'http://127.0.0.1:{same}', SECRET, 'default'),
        'layout': config.ModelBackend('layout', f'http://127.0.0.1:{other}', SECRET, 'second-card'),
        'mapseg': config.ModelBackend('mapseg', '', SECRET, 'default'),
        'edges': config.ModelBackend('edges', 'http://127.0.0.1:9', SECRET, 'default'),
        'stub': config.ModelBackend('stub', backend.url, SECRET, 'default'),
    })
    yield same, other
    for server in servers:
        server.shutdown()


@pytest.mark.parametrize('weights, memory', [
    ({'state': 'cached'}, {'card': {'total': 10 * GB, 'free': 9 * GB}, 'loaded': []}),
    ({'state': 'cached', 'gpu_memory': 4 * GB}, {'card': None, 'loaded': []}),
], ids=['size never measured', 'backend sees no card'])
def test_loading_a_model_whose_fit_is_unknown_frees_the_card_from_the_other_backends_on_it(
        conn, neighbours, weights, memory):
    same, _ = neighbours
    FakeBackend.script = {f'/v1/weights/{SHA}': [(200, weights)], '/v1/memory': [(200, memory)]}

    BackendClient(config.MODEL_BACKENDS['ocr']).load(conn, 1)

    assert Neighbour.calls == [(same, '/v1/weights/unload', {})]
    assert [c[1] for c in FakeBackend.calls if c[1] == '/v1/weights/unload'] == []


def test_a_training_first_frees_the_card_from_the_other_backends_on_it(neighbours):
    same, _ = neighbours
    FakeBackend.script = {'/v1/train': [(202, {'train_id': 'run-1'})]}

    training = backend_client.start_training(BackendClient(config.MODEL_BACKENDS['ocr']), {'task': 'ocr'})

    assert training.id == 'run-1'
    assert Neighbour.calls == [(same, '/v1/weights/unload', {})]


OUT_OF_MEMORY = (503, {'error': {'code': 'out_of_memory', 'message': 'CUDA out of memory', 'retryable': True}})


@pytest.fixture
def crowded(backend, monkeypatch):
    """The ocr backend sharing a 10 GB card with a line finder and a layout model, and an
    RF-DETR server on another card. Each neighbour holds nothing until `holding` says so."""
    Neighbour.calls, Neighbour.memory = [], {}
    servers = {name: ThreadingHTTPServer(('127.0.0.1', 0), Neighbour) for name in ('lines', 'layout', 'rfdetr')}
    for server in servers.values():
        threading.Thread(target=server.serve_forever, daemon=True).start()
    ports = {name: server.server_port for name, server in servers.items()}
    for port in ports.values():
        Neighbour.memory[port] = {'card': {'total': 10 * GB, 'free': 0}, 'loaded': []}
    url = lambda name: f'http://127.0.0.1:{ports[name]}'
    monkeypatch.setattr(config, 'MODEL_BACKENDS', {
        'ocr': backend,
        'lines': config.ModelBackend('lines', url('lines'), SECRET, 'default'),
        'layout': config.ModelBackend('layout', url('layout'), SECRET, 'default'),
        'rfdetr-lines': config.ModelBackend('rfdetr-lines', url('rfdetr'), SECRET, 'second-card'),
    })
    yield ports
    for server in servers.values():
        server.shutdown()


def holding(port: int, idle_seconds: float) -> None:
    Neighbour.memory[port]['loaded'] = [{'sha256': 'ef' * 32, 'gpu_memory': GB, 'idle_seconds': idle_seconds}]


def needs(gpu_memory: int, *free: int) -> None:
    """The ocr backend measured these weights at gpu_memory, and its card has `free` bytes
    free when first asked, then after each neighbour it saw unloaded."""
    FakeBackend.script = {f'/v1/weights/{SHA}': [(200, {'state': 'cached', 'gpu_memory': gpu_memory})],
                          '/v1/memory': [(200, {'card': {'total': 10 * GB, 'free': f}, 'loaded': []}) for f in free]}


def unloaded(ports: dict) -> list[str]:
    names = {port: name for name, port in ports.items()}
    return [names[port] for port, path, _ in Neighbour.calls if path == '/v1/weights/unload']


@pytest.mark.parametrize('free, expected', [
    ((20 * GB,), []),
    ((5 * GB,), []),
    ((5 * GB - 1, 5 * GB), ['lines']),
    ((2 * GB, 3 * GB, 5 * GB), ['lines', 'layout']),
    ((2 * GB, 3 * GB, 4 * GB), ['lines', 'layout']),
], ids=['fits', 'fits with exactly a tenth of the card to spare', 'one short of that',
        'needs both unloaded', 'still short with nothing left to unload'])
def test_a_model_loads_beside_its_neighbours_unloading_the_least_recently_used_until_it_fits(
        conn, crowded, free, expected):
    holding(crowded['lines'], idle_seconds=100)
    holding(crowded['layout'], idle_seconds=5)
    holding(crowded['rfdetr'], idle_seconds=1000)
    needs(4 * GB, *free)

    BackendClient(config.MODEL_BACKENDS['ocr']).load(conn, 1)

    assert unloaded(crowded) == expected
    assert [c[1] for c in FakeBackend.calls].count('/v1/weights/load') == 1


def test_a_neighbour_too_old_to_report_its_memory_is_unloaded_first_and_one_holding_nothing_never(
        conn, crowded):
    holding(crowded['lines'], idle_seconds=100)
    del Neighbour.memory[crowded['layout']]
    needs(4 * GB, 2 * GB, 4 * GB, 5 * GB)
    Neighbour.memory[crowded['rfdetr']]['loaded'] = []
    config.MODEL_BACKENDS['rfdetr-lines'] = config.ModelBackend(
        'rfdetr-lines', config.MODEL_BACKENDS['rfdetr-lines'].url, SECRET, 'default')

    BackendClient(config.MODEL_BACKENDS['ocr']).load(conn, 1)

    assert unloaded(crowded) == ['layout', 'lines']


def test_weights_already_loaded_need_no_room(conn, crowded):
    holding(crowded['lines'], idle_seconds=100)
    holding(crowded['layout'], idle_seconds=5)
    FakeBackend.script = {f'/v1/weights/{SHA}': [(200, {'state': 'loaded', 'gpu_memory': 4 * GB, 'facts': {}})]}

    BackendClient(config.MODEL_BACKENDS['ocr']).load(conn, 1)

    assert unloaded(crowded) == []
    assert [c[1] for c in FakeBackend.calls].count('/v1/weights/load') == 1
    assert '/v1/memory' not in [c[1] for c in FakeBackend.calls]


def test_a_load_that_runs_out_of_memory_frees_the_card_and_is_tried_once_more(conn, crowded):
    holding(crowded['lines'], idle_seconds=100)
    holding(crowded['layout'], idle_seconds=5)
    needs(4 * GB, 20 * GB)
    FakeBackend.script['/v1/weights/load'] = [OUT_OF_MEMORY]

    _, facts = BackendClient(config.MODEL_BACKENDS['ocr']).load(conn, 1)

    assert facts['target_height'] == 128
    assert unloaded(crowded) == ['lines', 'layout']
    assert [c[1] for c in FakeBackend.calls].count('/v1/weights/load') == 2


def loaded_beside(conn, crowded) -> tuple[BackendClient, dict]:
    holding(crowded['lines'], idle_seconds=100)
    holding(crowded['layout'], idle_seconds=5)
    FakeBackend.script = {f'/v1/weights/{SHA}': [(200, {'state': 'loaded', 'facts': {}})]}
    client = BackendClient(config.MODEL_BACKENDS['ocr'])
    weights, _ = client.load(conn, 1)
    FakeBackend.calls, Neighbour.calls = [], []
    return client, weights


def test_a_predict_that_runs_out_of_memory_frees_the_card_and_is_tried_once_more(conn, crowded):
    client, weights = loaded_beside(conn, crowded)
    FakeBackend.script = {'/v1/predict/ocr': [OUT_OF_MEMORY]}

    answer = client.predict('ocr', weights, {}, [Item('0', Image.new('RGB', (40, 10)))])

    assert [r['text'] for r in answer['results']] == ['read None of 1']
    assert unloaded(crowded) == ['lines', 'layout']
    assert [c[1] for c in FakeBackend.calls] == ['/v1/predict/ocr', '/v1/predict/ocr']


def test_a_predict_out_of_memory_again_after_freeing_the_card_fails(conn, crowded):
    client, weights = loaded_beside(conn, crowded)
    FakeBackend.script = {'/v1/predict/ocr': [OUT_OF_MEMORY, OUT_OF_MEMORY]}

    with pytest.raises(BackendError) as raised:
        client.predict('ocr', weights, {}, [Item('0', Image.new('RGB', (40, 10)))])

    assert raised.value.code == 'out_of_memory'
    assert unloaded(crowded) == ['lines', 'layout']
    assert [c[1] for c in FakeBackend.calls] == ['/v1/predict/ocr', '/v1/predict/ocr']


def test_a_model_with_no_stored_files_is_refused_unless_the_backend_has_its_own(conn, backend):
    conn.execute('DELETE FROM model_files')
    with pytest.raises(BackendError, match='weight store'):
        BackendClient(backend).load(conn, 1)

    FakeBackend.builtin = True
    assert BackendClient(backend).load(conn, 1) == (None, {'target_height': 128, 'max_width': 4096,
                                                          'conventions': ['long_s', 'oblique_hyphen']})
    assert FakeBackend.calls[-1][:2] == ('GET', '/v1/weights/builtin')


def test_a_load_that_fails_says_why(conn, backend):
    FakeBackend.script = {f'/v1/weights/{SHA}': [(200, {'state': 'error', 'error': {
        'code': 'weights_checksum_mismatch', 'message': 'the download hashes to something else'}})]}

    with pytest.raises(BackendError) as raised:
        BackendClient(backend).load(conn, 1)
    assert raised.value.code == 'weights_checksum_mismatch'


def test_a_predict_is_retried_once_on_a_transient_refusal_and_not_after(backend):
    client = BackendClient(backend)
    image = Image.new('RGB', (20, 8), 'white')
    FakeBackend.script = {'/v1/predict/ocr': [(503, {'error': {'code': 'out_of_memory', 'message': 'oom',
                                                               'retryable': True}})]}
    assert client.predict('ocr', None, {}, [Item('1', image)])['results'][0]['text'] == 'read None of 1'

    FakeBackend.script = {'/v1/predict/ocr': [(503, {'error': {'code': 'starting', 'message': 'x',
                                                               'retryable': True}})] * 2}
    with pytest.raises(BackendError) as raised:
        client.predict('ocr', None, {}, [Item('1', image)])
    assert raised.value.code == 'starting'

    FakeBackend.script = {'/v1/predict/ocr': [(400, {'error': {'code': 'bad_request', 'message': 'no'}})]}
    with pytest.raises(BackendError, match='bad_request'):
        client.predict('ocr', None, {}, [Item('1', image)])
    # Retried after each 503, never after the 400: 2 + 2 + 1 calls.
    assert sum(1 for c in FakeBackend.calls if c[1] == '/v1/predict/ocr') == 5


def test_an_unreachable_backend_is_named_in_the_error():
    gone = config.ModelBackend('ocr', 'http://127.0.0.1:9', SECRET, 'default')
    with pytest.raises(BackendError) as raised:
        BackendClient(gone).info()
    assert raised.value.code == 'unreachable'
    assert 'model backend "ocr"' in raised.value.message


@pytest.fixture
def impatient(monkeypatch):
    """One question waits 0.2 s for its answer; a load request, which may wait longer, as well."""
    monkeypatch.setattr(backend_client, 'CONNECT_TIMEOUT', 0.2)
    monkeypatch.setattr(backend_client, 'LOAD_REQUEST_TIMEOUT', 0.2)


STATE = f'/v1/weights/{SHA}'


@pytest.mark.parametrize('path', ['/v1/weights/load', STATE])
def test_a_slow_answer_while_weights_load_is_asked_for_again(conn, backend, impatient, path):
    """#244: a backend busy loading took over ten seconds to answer once, and the run failed."""
    FakeBackend.slow = {path: 2}

    weights, facts = BackendClient(backend).load(conn, 1)

    assert (weights['sha256'], facts['target_height']) == (SHA, 128)
    assert [c[1] for c in FakeBackend.calls].count(path) == 3


def test_a_slow_answer_before_making_room_is_asked_for_again(conn, crowded, impatient):
    FakeBackend.slow = {STATE: 1}
    FakeBackend.script = {STATE: [(200, {'state': 'loaded'})]}

    BackendClient(config.MODEL_BACKENDS['ocr']).make_room(SHA)

    assert [c[1] for c in FakeBackend.calls] == [STATE, STATE]


def test_a_backend_silent_for_too_long_fails_the_load(conn, backend, impatient, monkeypatch):
    monkeypatch.setattr(backend_client, 'SILENCE_SECONDS', 0.5)
    FakeBackend.slow = {STATE: 100}

    with pytest.raises(BackendError, match='model backend "ocr" at .*timed out') as raised:
        BackendClient(backend).load(conn, 1)

    assert raised.value.code == 'unreachable'
    assert [c[1] for c in FakeBackend.calls].count(STATE) == 3


def test_a_backend_that_is_gone_fails_the_load_at_once(conn, monkeypatch):
    asked = []

    def refused(request, timeout):
        asked.append(request.full_url)
        raise urllib.error.URLError(ConnectionRefusedError(111, 'Connection refused'))
    monkeypatch.setattr(backend_client.urllib.request, 'urlopen', refused)

    with pytest.raises(BackendError, match='Connection refused'):
        BackendClient(config.ModelBackend('ocr', 'http://gone', SECRET, 'default'))._loaded({'sha256': SHA})

    assert asked == ['http://gone/v1/weights/load']


@pytest.mark.parametrize('body', [b'<html>proxy error</html>', b'["not", "an", "object"]'])
def test_an_answer_that_is_not_a_json_object_is_a_backend_error(backend, body):
    FakeBackend.script['/v1/info'] = [(200, body)]
    with pytest.raises(BackendError) as raised:
        BackendClient(backend).info()
    assert (raised.value.code, raised.value.message) == \
        ('bad_answer', 'model backend "ocr" answered GET /v1/info with something other than a JSON object')


def test_the_engine_batches_by_the_backends_limit_and_records_what_ran(conn, backend):
    engine = RemoteOcrEngine(conn, BackendClient(backend), 1, 'beam', {'long_s': True, 'ligatures': True})
    images = [Image.new('RGB', (10 + i, 8), 'white') for i in range(3)]

    texts, confs, profiles = engine.predict_batch(images, contexts=[{'line_index': i} for i in range(3)])

    # Three crops at two a request: two requests, each image sent once, in order.
    assert texts == ['read 0 of 2', 'read 1 of 2', 'read 2 of 1']
    assert confs == [0.9] * 3 and profiles[0] == [{'x0': 0.0, 'x1': 1.0, 'c': 90}]
    assert (engine.decode, engine.honoured) == ('rescored', ['long_s'])
    sent = [json.loads(BytesParser(policy=default).parsebytes(
        b'Content-Type: ' + b'multipart/form-data; boundary=' + c[3].split(b'\r\n')[0][2:] + b'\r\n\r\n' + c[3])
        .get_payload()[0].get_content()) for c in FakeBackend.calls if c[1] == '/v1/predict/ocr']
    assert sent[0]['params'] == {'decode': 'beam', 'convention': {'long_s': True, 'ligatures': True}}
    assert sent[0]['weights'] == {'sha256': SHA, 'files': {'lm': 'cd' * 32}}
    row = conn.execute('SELECT target_height, max_width, conventions FROM models WHERE id = 1').fetchone()
    assert tuple(row) == (128, 4096, '["long_s", "oblique_hyphen"]')


def test_the_engine_sends_a_flag_that_is_not_offered_as_off(conn, backend):
    conn.execute("INSERT INTO convention_flags (name, label, offered) VALUES ('long_s', 'Keep long s', 0)")
    engine = RemoteOcrEngine(conn, BackendClient(backend), 1, 'beam', {'long_s': True, 'ligatures': True})

    engine.predict_batch([Image.new('RGB', (10, 8), 'white')])

    assert engine.honoured == []
    sent = [json.loads(BytesParser(policy=default).parsebytes(
        b'Content-Type: ' + b'multipart/form-data; boundary=' + c[3].split(b'\r\n')[0][2:] + b'\r\n\r\n' + c[3])
        .get_payload()[0].get_content()) for c in FakeBackend.calls if c[1] == '/v1/predict/ocr']
    assert sent[0]['params']['convention'] == {'ligatures': True}


def test_the_engine_keeps_text_composed_whatever_form_the_backend_returns(conn, backend):
    FakeBackend.script = {'/v1/predict/ocr': [(200, {'results': [{'id': '0', 'text': 'März', 'confidence': 0.9}]})]}
    engine = RemoteOcrEngine(conn, BackendClient(backend), 1, 'beam', {})

    texts, _, _ = engine.predict_batch([Image.new('RGB', (10, 8), 'white')])

    assert texts == ['März']


NOT_LOADED = (409, {'error': {'code': 'weights_not_loaded', 'retryable': False,
                              'message': f'weights {SHA} are not loaded; call /v1/weights/load first'}})


def test_a_predict_whose_weights_were_unloaded_under_it_loads_them_again(conn, backend):
    """Another backend on the card - a recognition request, an evaluation - unloaded them
    between two batches of a running job; the job's next batch must not fail for it."""
    client = BackendClient(backend)
    weights, _ = client.load(conn, 1)
    first_load = next(c for c in FakeBackend.calls if c[1] == '/v1/weights/load')
    FakeBackend.calls = []
    FakeBackend.script = {'/v1/predict/ocr': [NOT_LOADED]}

    answer = client.predict('ocr', weights, {}, [Item('0', Image.new('RGB', (40, 10)))])

    assert [r['text'] for r in answer['results']] == ['read None of 1']
    assert [c[1] for c in FakeBackend.calls] == ['/v1/predict/ocr', '/v1/weights/load',
                                                 f'/v1/weights/{SHA}', '/v1/predict/ocr']
    assert json.loads(FakeBackend.calls[1][3]) == json.loads(first_load[3])


def test_a_predict_refused_again_after_reloading_fails(conn, backend):
    client = BackendClient(backend)
    weights, _ = client.load(conn, 1)
    FakeBackend.script = {'/v1/predict/ocr': [NOT_LOADED, NOT_LOADED]}

    with pytest.raises(BackendError) as raised:
        client.predict('ocr', weights, {}, [Item('0', Image.new('RGB', (40, 10)))])
    assert raised.value.code == 'weights_not_loaded'
    assert [c[1] for c in FakeBackend.calls].count('/v1/weights/load') == 2


def _predict_in_turns(clients: list[BackendClient], batches: int):
    def read(client):
        for _ in range(batches):
            client.predict('ocr', None, {}, [Item('0', Image.new('RGB', (40, 10)))])
    threads = [threading.Thread(target=read, args=(client,)) for client in clients]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()


def test_backends_on_one_card_take_turns_batch_by_batch(backend):
    FakeBackend.predict_seconds = 0.05
    beside = config.ModelBackend('lines', backend.url, SECRET, 'default')

    _predict_in_turns([BackendClient(backend), BackendClient(beside)], batches=3)

    assert FakeBackend.most_busy == 1
    assert [c[1] for c in FakeBackend.calls].count('/v1/predict/ocr') == 6


def test_backends_on_different_cards_do_not_wait_for_each_other(backend):
    FakeBackend.predict_seconds = 0.2
    elsewhere = config.ModelBackend('lines', backend.url, SECRET, 'second-card')

    _predict_in_turns([BackendClient(backend), BackendClient(elsewhere)], batches=1)

    assert FakeBackend.most_busy == 2


def test_a_predict_that_takes_no_turn_runs_while_another_has_the_card(backend):
    """The tile editor's area detect: someone waits on it, and it loads nothing."""
    with backend_client.card_turn('default'):
        answer = BackendClient(backend).predict('ocr', None, {}, [Item('0', Image.new('RGB', (40, 10)))],
                                                takes_turn=False)
    assert [r['text'] for r in answer['results']] == ['read None of 1']


def test_a_dataset_on_auto_reads_with_the_models_own_decoder(conn, backend):
    conn.execute("UPDATE models SET decoder = 'token' WHERE id = 1")
    conn.execute("INSERT INTO jobs (id, name, owner, status, ocr_decode) VALUES ('j1', 'set', 'o', 'running', 'auto')")

    stage = text_job._remote_ocr(conn, 'j1', BackendClient(backend), 1)
    stage.read([Image.new('RGB', (10, 8), 'white')], [{}])

    sent = [json.loads(BytesParser(policy=default).parsebytes(
        b'Content-Type: ' + b'multipart/form-data; boundary=' + c[3].split(b'\r\n')[0][2:] + b'\r\n\r\n' + c[3])
        .get_payload()[0].get_content()) for c in FakeBackend.calls if c[1] == '/v1/predict/ocr']
    assert sent[0]['params']['decode'] == 'decoder'
    assert stage.author == 'model:ocr@DeepOCR v12'
