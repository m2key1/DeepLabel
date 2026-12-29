import fcntl
import hashlib
import io
import json
import math
import re
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from PIL import Image

from app import config, weights

CONNECT_TIMEOUT = 10
LOAD_REQUEST_TIMEOUT = 30
LOAD_POLL_SECONDS = 2.0
# How long a backend busy loading weights may leave questions unanswered.
SILENCE_SECONDS = 300
# What a model loaded beside others on a card must leave free of it (3.9).
HEADROOM = 0.10
SECRET_HEADER = 'X-Model-Backend-Secret'


class BackendError(Exception):
    """A model backend refused or failed a call, in the contract's own terms (3.7)."""

    def __init__(self, code: str, message: str, retryable: bool = False, status: int | None = None,
                 timed_out: bool = False):
        super().__init__(f'{code}: {message}')
        self.code = code
        self.message = message
        self.retryable = retryable
        self.timed_out = timed_out
        self.status = status


@dataclass(frozen=True)
class Encoded:
    """An image already in a format the contract takes, sent as it is (4.2): a JPEG scan
    passes through rather than being decoded and written again as a far larger PNG."""
    data: bytes
    mime: str


@dataclass(frozen=True)
class Item:
    id: str
    image: Image.Image | Encoded
    context: dict | None = None


def _encode(image: Image.Image | Encoded) -> Encoded:
    if isinstance(image, Encoded):
        return image
    out = io.BytesIO()
    image.save(out, format='PNG')
    return Encoded(out.getvalue(), 'image/png')


def _multipart(request: dict, images: dict[str, Encoded]) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    parts = [(f'--{boundary}\r\nContent-Disposition: form-data; name="request"; filename="request.json"\r\n'
              'Content-Type: application/json\r\n\r\n').encode() + json.dumps(request).encode() + b'\r\n']
    for name, image in images.items():
        suffix = 'jpg' if image.mime == 'image/jpeg' else 'png'
        parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}.{suffix}"\r\n'
                      f'Content-Type: {image.mime}\r\n\r\n').encode() + image.data + b'\r\n')
    parts.append(f'--{boundary}--\r\n'.encode())
    return b''.join(parts), f'multipart/form-data; boundary={boundary}'


@contextmanager
def card_turn(gpu_group: str, waiting: Callable[[bool], None] | None = None) -> Iterator[None]:
    """One turn on a GPU group's card. Everything that loads or predicts on a model backend
    takes it - job runners, evaluations, recognition requests - so they take turns batch by
    batch instead of unloading each other's weights halfway through a run. A file lock,
    because the runners are processes of their own. `waiting` hears True when the turn has
    to be waited for and False once it is ours."""
    directory = config.DATA_DIR / 'gpu-turns'
    directory.mkdir(parents=True, exist_ok=True)
    with open(directory / f"{re.sub(r'[^A-Za-z0-9_.-]', '_', gpu_group)}.lock", 'a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if waiting:
                waiting(True)
            fcntl.flock(handle, fcntl.LOCK_EX)
            if waiting:
                waiting(False)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


class BackendClient:
    """One configured model backend, spoken to over the contract in docs/MODEL-BACKENDS.md.

    Standard library only, so it loads in the app's interpreter and in any model venv alike."""

    def __init__(self, backend: config.ModelBackend):
        self.backend = backend
        self._info: dict | None = None
        # The load request of every weights this client loaded, to load them again when
        # something else on the card unloaded them in between.
        self._loads: dict[str, dict] = {}
        self.on_wait: Callable[[bool], None] | None = None

    def _turn(self):
        return card_turn(self.backend.gpu_group, self.on_wait)

    def _call(self, method: str, path: str, body: bytes | None = None, content_type: str | None = None,
              timeout: float | None = None) -> dict:
        headers = {SECRET_HEADER: self.backend.secret, 'Accept': 'application/json'}
        if content_type:
            headers['Content-Type'] = content_type
        request = urllib.request.Request(f'{self.backend.url}{path}', data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=timeout or CONNECT_TIMEOUT) as response:
                answer = json.loads(response.read() or b'{}')
        except urllib.error.HTTPError as error:
            try:
                detail = json.loads(error.read()).get('error') or {}
            except ValueError:
                detail = {}
            raise BackendError(detail.get('code', 'internal'), detail.get('message', str(error)),
                               bool(detail.get('retryable', error.code == 503)), error.code) from None
        except (urllib.error.URLError, OSError) as error:
            reason = getattr(error, 'reason', error)
            raise BackendError('unreachable', f'model backend "{self.backend.name}" at {self.backend.url}: {reason}',
                               retryable=True, timed_out=isinstance(reason, TimeoutError)) from None
        except ValueError:
            answer = None
        if not isinstance(answer, dict):
            raise BackendError('bad_answer', f'model backend "{self.backend.name}" answered {method} {path} '
                               'with something other than a JSON object')
        return answer

    def _call_patiently(self, *args, **kwargs) -> dict:
        """A call that changes nothing when repeated, asked again while its answer is late:
        a backend loading weights may be too busy to answer. One that is gone refuses the
        connection and fails at once."""
        deadline = time.monotonic() + SILENCE_SECONDS
        while True:
            try:
                return self._call(*args, **kwargs)
            except BackendError as error:
                if not error.timed_out or time.monotonic() > deadline:
                    raise

    def info(self) -> dict:
        if self._info is None:
            self._info = self._call('GET', '/v1/info')
        return self._info

    def max_items(self, task: str) -> int:
        return int(self.info().get('tasks_detail', {}).get(task, {}).get('batch', {}).get('max_items') or 64)

    def max_request_bytes(self) -> int:
        # Headroom under the backend's ceiling for the request part and the multipart framing.
        return int((self.info().get('max_request_mb') or 64) * (1 << 20) * 0.9)

    def _neighbours(self) -> list['BackendClient']:
        """The other backends on this one's card. One at this backend's own address is this
        server, which manages its own memory."""
        return [BackendClient(n) for n in config.MODEL_BACKENDS.values()
                if n.url and n.url != self.backend.url and n.gpu_group == self.backend.gpu_group]

    def _unload(self) -> None:
        """A neighbour that does not answer holds nothing to free."""
        try:
            self._call('POST', '/v1/weights/unload', b'{}', 'application/json')
        except BackendError:
            pass

    def free_card(self) -> None:
        """Unload whatever the other backends on this one's GPU group hold, so the card is
        this backend's alone (3.9)."""
        for neighbour in self._neighbours():
            neighbour._unload()

    def _card(self) -> dict | None:
        try:
            return self._call('GET', '/v1/memory').get('card')
        except BackendError:
            return None

    def _idle_seconds(self) -> float | None:
        """How long what this backend holds has gone unused; None when it holds nothing,
        infinity when it is too old to say, so it is unloaded before any that can."""
        try:
            loaded = self._call('GET', '/v1/memory').get('loaded')
        except BackendError as error:
            if error.code == 'unreachable':
                return None
            loaded = None
        if loaded is None:
            return math.inf
        return min((version.get('idle_seconds') or 0 for version in loaded), default=None)

    def make_room(self, sha256: str) -> None:
        """Leave the other backends of this card loaded when these weights fit beside them
        with HEADROOM of the card to spare; otherwise unload the least recently used of them,
        then the next, until they do (3.9). Weights this backend never measured, or a backend
        that sees no card, free the whole card instead."""
        neighbours = self._neighbours()
        if not neighbours:
            return
        state = self._call_patiently('GET', f'/v1/weights/{sha256}')
        if state.get('state') == 'loaded':
            return
        need, card = state.get('gpu_memory'), self._card()
        if not need or card is None:
            return self.free_card()
        holders = None
        while card is not None and card['free'] - need < HEADROOM * card['total']:
            if holders is None:
                holders = self._least_recently_used_first(neighbours)
            if not holders:
                return
            holders.pop(0)._unload()
            card = self._card()

    @staticmethod
    def _least_recently_used_first(neighbours: list['BackendClient']) -> list['BackendClient']:
        idle = [(neighbour._idle_seconds(), neighbour) for neighbour in neighbours]
        return [neighbour for seconds, neighbour in sorted(idle, key=lambda pair: -(pair[0] or 0))
                if seconds is not None]

    def load(self, conn, model_id: int) -> tuple[dict | None, dict]:
        """Make a model's weights ready on the backend. Returns the weights block predict
        requests carry (None for a backend with builtin weights and no files stored) and the
        facts the backend reports about them."""
        files = weights.model_files(conn, model_id)
        weights_file = next((f for f in files if f['role'] == 'weights'), None)
        if weights_file is None:
            if self.info().get('weights', {}).get('builtin'):
                with self._turn():
                    self.free_card()
                    return None, self._call('GET', '/v1/weights/builtin').get('facts') or {}
            raise BackendError('weights_unavailable',
                               f'model {model_id} has no files in the weight store - run python -m app.weights '
                               'import-existing')
        sha = weights_file['sha256']
        row = conn.execute('SELECT model_type FROM models WHERE id = ?', (model_id,)).fetchone()
        request = {'sha256': sha, 'model_type': (row['model_type'] if row else None) or self.info().get('model_type'),
                   'files': {f['role']: {'sha256': f['sha256'], 'size': f['size'], 'url': weights.file_url(f['sha256'])}
                             for f in files}}
        self._loads[sha] = request
        with self._turn():
            state = self._load(request)
        return {'sha256': sha, 'files': {f['role']: f['sha256'] for f in files if f['role'] != 'weights'}}, \
            state.get('facts') or {}

    def _load(self, request: dict) -> dict:
        """Load weights and wait until they are; the caller holds the card's turn. Running
        out of memory frees the whole card and tries once more, since programs DeepLabel does
        not know of may share it."""
        self.make_room(request['sha256'])
        try:
            return self._loaded(request)
        except BackendError as error:
            if error.code != 'out_of_memory':
                raise
            self.free_card()
            return self._loaded(request)

    def _loaded(self, request: dict) -> dict:
        sha = request['sha256']
        state = self._call_patiently('POST', '/v1/weights/load', json.dumps(request).encode(), 'application/json',
                                     timeout=LOAD_REQUEST_TIMEOUT)
        deadline = time.monotonic() + config.MODEL_BACKEND_LOAD_TIMEOUT
        while state.get('state') != 'loaded':
            if state.get('state') == 'error':
                error = state.get('error') or {}
                raise BackendError(error.get('code', 'weights_unavailable'), error.get('message', 'loading failed'))
            if time.monotonic() > deadline:
                raise BackendError('timeout', f'weights {sha[:12]} not loaded after '
                                              f'{config.MODEL_BACKEND_LOAD_TIMEOUT:.0f} s')
            time.sleep(LOAD_POLL_SECONDS)
            state = self._call_patiently('GET', f'/v1/weights/{sha}')
        return state

    def predict(self, task: str, weights_block: dict | None, params: dict, items: list[Item],
                takes_turn: bool = True) -> dict:
        """One batch. Retried once on a connection error or a transient refusal, since a
        predict changes nothing on the backend (3.6). `takes_turn=False` runs it beside
        whatever has the card, for a call someone is waiting on that loads nothing."""
        encoded: dict[int, Encoded] = {}
        for item in items:
            if id(item.image) not in encoded:
                encoded[id(item.image)] = _encode(item.image)
        return self._predict(task, weights_block, params, items, encoded, takes_turn)

    def predict_all(self, task: str, weights_block: dict | None, params: dict, items: list[Item]) -> dict:
        """Any number of items, split into requests by the backend's item and byte limits.
        The results come back as one list in the items' order; the other fields of the
        response are the last request's."""
        limit, budget = self.max_items(task), self.max_request_bytes()
        response: dict = {'results': []}
        batch: list[Item] = []
        encoded: dict[int, Encoded] = {}
        size = 0

        def send():
            nonlocal response
            answer = self._predict(task, weights_block, params, batch, encoded)
            response = {**answer, 'results': response['results'] + answer['results']}

        for item in items:
            key = id(item.image)
            enc = encoded.get(key)
            if enc is None:
                enc = _encode(item.image)
                cost = len(enc.data)
            else:
                cost = 0
            if batch and (len(batch) >= limit or size + cost > budget):
                send()
                batch, encoded, size = [], {}, 0
                cost = len(enc.data)
            batch.append(item)
            encoded[key] = enc
            size += cost
        if batch:
            send()
        return response

    def _predict(self, task: str, weights_block: dict | None, params: dict, items: list[Item],
                 encoded: dict[int, Encoded], takes_turn: bool = True) -> dict:
        images, names = {}, {}
        for item in items:
            key = id(item.image)
            if key not in names:
                names[key] = f'img{len(names)}'
                images[names[key]] = encoded[key]
        request = {'weights': weights_block, 'params': params,
                   'items': [{'id': item.id, 'image': names[id(item.image)],
                              **({'context': item.context} if item.context else {})} for item in items]}
        body, content_type = _multipart(request, images)
        if not takes_turn:
            return self._send(task, body, content_type)
        with self._turn():
            try:
                return self._send(task, body, content_type)
            except BackendError as error:
                if error.code == 'out_of_memory':
                    self.free_card()
                    return self._send(task, body, content_type)
                # Something else on the card unloaded these weights since they were loaded.
                load = self._loads.get((weights_block or {}).get('sha256'))
                if error.code != 'weights_not_loaded' or load is None:
                    raise
                self._load(load)
                return self._send(task, body, content_type)

    def _send(self, task: str, body: bytes, content_type: str) -> dict:
        for attempt in (1, 2):
            try:
                return self._call('POST', f'/v1/predict/{task}', body, content_type,
                                  timeout=config.MODEL_BACKEND_PREDICT_TIMEOUT)
            except BackendError as error:
                if error.status == 429 and attempt == 1:
                    time.sleep(LOAD_POLL_SECONDS)
                    continue
                # Out of memory again on the same card is no use; the caller frees it first.
                if error.code == 'out_of_memory' or not error.retryable or attempt == 2:
                    raise
        raise AssertionError('unreachable')


class Training:
    """One training run on a backend (6.5), spoken to by its id there."""

    def __init__(self, client: BackendClient, train_id: str):
        self.client = client
        self.id = train_id

    def state(self) -> dict:
        return self.client._call('GET', f'/v1/train/{self.id}')

    def progress(self, start: int) -> list[dict]:
        request = urllib.request.Request(f'{self.client.backend.url}/v1/train/{self.id}/progress?from={start}',
                                         headers={SECRET_HEADER: self.client.backend.secret})
        try:
            with urllib.request.urlopen(request, timeout=CONNECT_TIMEOUT) as response:
                lines = response.read().decode('utf-8', errors='replace').splitlines()
        except (urllib.error.URLError, OSError) as error:
            raise BackendError('unreachable', f'model backend "{self.client.backend.name}": {error}',
                               retryable=True) from None
        return [line for line in lines if line.strip()]

    def cancel(self) -> None:
        self.client._call('POST', f'/v1/train/{self.id}/cancel', b'{}', 'application/json')

    def finish(self) -> None:
        """End the run now as finished, with the best epoch it reached as its result (6.5)."""
        self.client._call('POST', f'/v1/train/{self.id}/finish', b'{}', 'application/json')

    def artifacts(self) -> dict:
        return self.client._call('GET', f'/v1/train/{self.id}/artifacts')

    def read(self, name: str) -> bytes:
        """A small artifact, whole: the metrics the run ended on."""
        request = urllib.request.Request(f'{self.client.backend.url}/v1/train/{self.id}/artifacts/{name}',
                                         headers={SECRET_HEADER: self.client.backend.secret})
        try:
            with urllib.request.urlopen(request, timeout=CONNECT_TIMEOUT) as response:
                return response.read()
        except (urllib.error.URLError, OSError) as error:
            raise BackendError('not_found', f'artifact {name}: {error}') from None

    def download(self, name: str, target, sha256: str) -> None:
        """One artifact, written beside its target and moved into place once its hash
        is the one the backend listed."""
        request = urllib.request.Request(f'{self.client.backend.url}/v1/train/{self.id}/artifacts/{name}',
                                         headers={SECRET_HEADER: self.client.backend.secret})
        partial = target.with_name(target.name + '.part')
        digest = hashlib.sha256()
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            with urllib.request.urlopen(request, timeout=config.MODEL_BACKEND_PREDICT_TIMEOUT) as response, \
                    open(partial, 'wb') as out:
                for block in iter(lambda: response.read(1 << 20), b''):
                    digest.update(block)
                    out.write(block)
            if digest.hexdigest() != sha256:
                raise BackendError('checksum_mismatch', f'artifact {name} does not hash to what the backend listed')
            partial.replace(target)
        except BaseException:
            partial.unlink(missing_ok=True)
            raise

    def delete(self) -> None:
        self.client._call('DELETE', f'/v1/train/{self.id}')


def start_training(client: BackendClient, request: dict) -> Training:
    client.free_card()
    answer = client._call('POST', '/v1/train', json.dumps(request).encode(), 'application/json', timeout=30)
    return Training(client, answer['train_id'])


def _preview(client: BackendClient, request: dict, images: list[Image.Image]) -> dict:
    encoded = {f'img{i}': _encode(image) for i, image in enumerate(images)}
    body, content_type = _multipart(request, encoded)
    return client._call('POST', '/v1/train/augmentations/preview', body, content_type,
                        timeout=config.MODEL_BACKEND_PREDICT_TIMEOUT)


def preview_augmentations(client: BackendClient, spec: dict, images: list[Image.Image], seed: int,
                          draws: int = 1) -> list[str]:
    """A stack applied to the images by the backend's own trainer (7.1), one augmented
    image per input as a data URL - over several draws, the one that strayed furthest."""
    return _preview(client, {'spec': spec, 'seed': seed, 'draws': draws}, images)['images']


def preview_page_augmentations(client: BackendClient, spec: dict, images: list[Image.Image], shapes: list,
                               seed: int, draws: int = 1, kind: str = 'boxes') -> tuple[list[str], list]:
    """As preview_augmentations, for a trainer handed pages: each page's shapes - its boxes
    ([x0, y0, x1, y1]) or its line outlines (polygons of [x, y]) as `kind` says, in its
    pixels - go through the stack with it and come back where the draw put them, None for
    one it cut away."""
    answer = _preview(client, {'spec': spec, 'seed': seed, 'draws': draws, kind: shapes}, images)
    return answer['images'], answer[kind]


def client_for(conn, model_id: int | None) -> BackendClient | None:
    """A client for the backend a model is predicted on, or None while it runs in-process."""
    if model_id is None:
        return None
    row = conn.execute('SELECT task, backend FROM models WHERE id = ?', (model_id,)).fetchone()
    name = weights.serving_backend(row) if row else None
    return BackendClient(config.MODEL_BACKENDS[name]) if name else None
