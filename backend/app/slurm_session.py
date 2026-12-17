"""Per-person human-answered login to a cluster that demands a second factor.

Each cluster user keeps their own ed25519 keypair and multiplexed ssh ControlMaster socket,
so every person unlocks with their own one-time code and submits jobs under their own
cluster login. Codes are relayed to ssh over a pty and never stored.
"""

import contextlib
import hashlib
import os
from pathlib import Path
import pty
import re
import secrets
import select
import subprocess
import threading
import time

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519

from app import config

PROMPT_TIMEOUT = 20
ANSWER_TIMEOUT = 30
PENDING_TTL = 180.0
_READ_SLICE = 0.25

CLUSTER_USER_RE = re.compile(r'^[A-Za-z0-9._-]{1,64}$')

_lock = threading.Lock()
_pending: dict[str, dict] = {}


class SessionError(RuntimeError):
    pass


def valid_cluster_user(value: str) -> str:
    clean = (value or '').strip()
    if clean and not CLUSTER_USER_RE.match(clean):
        raise ValueError('cluster username may only contain letters, digits, dot, underscore and hyphen')
    return clean


def _user_slug(username: str) -> str:
    return hashlib.sha256(username.encode('utf-8')).hexdigest()[:16]


def user_key_path(username: str) -> Path:
    """Private ed25519 key path for one DeepLabel user."""
    return config.DATA_DIR / 'slurm_keys' / f'id_ed25519_{_user_slug(username)}'


def _public_key_comment(username: str) -> str:
    safe = re.sub(r'[^A-Za-z0-9._@-]', '_', username)[:48] or 'user'
    return f'deeplabel:{safe}'


def generate_key(conn, username: str) -> dict:
    """Generate (or rotate) an ed25519 SSH keypair for `username`."""
    key = ed25519.Ed25519PrivateKey.generate()
    private_bytes = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.OpenSSH,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_bytes = key.public_key().public_bytes(
        encoding=serialization.Encoding.OpenSSH,
        format=serialization.PublicFormat.OpenSSH,
    )
    public_key = f"{public_bytes.decode('ascii')} {_public_key_comment(username)}"

    path = user_key_path(username)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, private_bytes)
    finally:
        os.close(fd)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    path.with_suffix('.pub').write_text(public_key + '\n', encoding='utf-8')

    existing = conn.execute('SELECT cluster_user FROM slurm_users WHERE username = ?', (username,)).fetchone()
    old_cluster_user = existing['cluster_user'] if existing else ''
    conn.execute(
        'INSERT INTO slurm_users (username, public_key, updated_at) VALUES (?, ?, datetime(\'now\')) '
        "ON CONFLICT(username) DO UPDATE SET public_key = excluded.public_key, updated_at = datetime('now')",
        (username, public_key),
    )
    conn.commit()
    if old_cluster_user:
        with contextlib.suppress(Exception):
            disconnect(owner=username, cluster_user=old_cluster_user)
    return {'public_key': public_key, 'has_key': True}


def get_user_settings(conn, username: str) -> dict:
    row = conn.execute('SELECT cluster_user, public_key FROM slurm_users WHERE username = ?',
                       (username,)).fetchone()
    cluster_user = (row['cluster_user'] if row else '') or ''
    public_key = (row['public_key'] if row else '') or ''
    has_key = bool(public_key) and user_key_path(username).is_file()
    effective_user = cluster_user or config.SLURM_USER
    return {
        'enabled': enabled(),
        'host': config.SLURM_HOST,
        'cluster_user': cluster_user,
        'effective_cluster_user': effective_user,
        'public_key': public_key if has_key else '',
        'has_key': has_key,
        'connected': bool(effective_user) and is_connected(owner=username, cluster_user=effective_user),
    }


def set_cluster_user(conn, username: str, cluster_user: str) -> dict:
    clean = valid_cluster_user(cluster_user)
    existing = conn.execute('SELECT cluster_user FROM slurm_users WHERE username = ?', (username,)).fetchone()
    previous = (existing['cluster_user'] if existing else '') or ''
    conn.execute(
        'INSERT INTO slurm_users (username, cluster_user, updated_at) VALUES (?, ?, datetime(\'now\')) '
        "ON CONFLICT(username) DO UPDATE SET cluster_user = excluded.cluster_user, updated_at = datetime('now')",
        (username, clean),
    )
    conn.commit()
    if previous and previous != clean:
        with contextlib.suppress(Exception):
            disconnect(owner=username, cluster_user=previous)
    return get_user_settings(conn, username)


def resolve_user_session(conn, username: str, explicit_cluster_user: str | None = None
                         ) -> tuple[str, str, str]:
    """Return `(owner, cluster_user, key_path)` for one DeepLabel user.
    Prefers the user's configured cluster username and personal ed25519 key; falls back to
    legacy `SLURM_USER`/`SLURM_SSH_KEY` only when no per-user configuration is present."""
    row = conn.execute('SELECT cluster_user, public_key FROM slurm_users WHERE username = ?',
                       (username,)).fetchone()
    cluster_user = (explicit_cluster_user or '').strip() or (row['cluster_user'] if row else '') or config.SLURM_USER
    personal_key = user_key_path(username)
    if personal_key.is_file():
        key_path = str(personal_key)
    else:
        key_path = config.SLURM_SSH_KEY or ''
    return username, cluster_user, key_path


def control_path(owner: str | None = None, cluster_user: str | None = None) -> str:
    if not config.SLURM_CONTROL_PATH:
        return ''
    if owner is None:
        return config.SLURM_CONTROL_PATH
    base = Path(config.SLURM_CONTROL_PATH)
    digest = hashlib.sha256(f'{owner}:{cluster_user or ""}'.encode('utf-8')).hexdigest()[:16]
    return str(base.parent / f'deeplabel-slurm-{digest}.sock')


def ssh_target(cluster_user: str | None = None) -> str:
    login = (cluster_user if cluster_user is not None else config.SLURM_USER) or ''
    return f'{login}@{config.SLURM_HOST}' if login else config.SLURM_HOST


# How long a connect may go unanswered. A black-holed port otherwise holds a call for the
# kernel's full SYN retry, two minutes on Linux, and a submit sat queued for all of it.
CONNECT_TIMEOUT = 15


def ssh_opts(owner: str | None = None, cluster_user: str | None = None,
             key_path: str | None = None) -> list[str]:
    """Options every non-interactive call shares. ControlMaster=no keeps them clients:
    they reuse the master when it exists and connect on their own when it does not, so
    a cluster without a second factor needs no session at all."""
    opts = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new',
            '-o', f'ConnectTimeout={CONNECT_TIMEOUT}']
    sock = control_path(owner, cluster_user)
    if sock:
        opts += ['-o', f'ControlPath={sock}', '-o', 'ControlMaster=no']
    key = key_path if key_path is not None else config.SLURM_SSH_KEY
    if key:
        opts += ['-i', key]
    return opts


def _master_cmd(owner: str | None = None, cluster_user: str | None = None,
                key_path: str | None = None) -> list[str]:
    """A throwaway remote command, not -N -f: -f implies -n, which redirects stdin from
    /dev/null, and the second factor would have nowhere to be typed. ControlPersist
    detaches the master itself once this first client is done, so it outlives the
    request without ever holding our pty."""
    sock = control_path(owner, cluster_user)
    cmd = ['ssh', '-M',
           '-o', f'ControlPath={sock}',
           '-o', 'ControlPersist=yes',
           '-o', 'StrictHostKeyChecking=accept-new',
           '-o', 'NumberOfPasswordPrompts=1',
           '-o', f'ConnectTimeout={CONNECT_TIMEOUT}']
    key = key_path if key_path is not None else config.SLURM_SSH_KEY
    if key:
        cmd += ['-i', key]
    return cmd + [ssh_target(cluster_user), 'true']


def enabled() -> bool:
    return bool(config.SLURM_HOST and config.SLURM_CONTROL_PATH)


def is_connected(owner: str | None = None, cluster_user: str | None = None) -> bool:
    if not enabled():
        return False
    sock = control_path(owner, cluster_user)
    try:
        proc = subprocess.run(
            ['ssh', '-O', 'check', '-o', f'ControlPath={sock}', ssh_target(cluster_user)],
            capture_output=True, text=True, timeout=10)
    except subprocess.SubprocessError:
        return False
    return proc.returncode == 0


def _call_is_connected(owner: str | None = None, cluster_user: str | None = None) -> bool:
    if owner is None and cluster_user is None:
        return is_connected()
    return is_connected(owner=owner, cluster_user=cluster_user)


def _call_master_cmd(owner: str | None = None, cluster_user: str | None = None,
                     key_path: str | None = None) -> list[str]:
    if owner is None and cluster_user is None and key_path is None:
        return _master_cmd()
    return _master_cmd(owner=owner, cluster_user=cluster_user, key_path=key_path)


def status(owner: str | None = None, cluster_user: str | None = None) -> dict:
    _prune_expired()
    return {'enabled': enabled(), 'connected': _call_is_connected(owner=owner, cluster_user=cluster_user)}


def _last_line(text: str) -> str:
    """The question alone. ssh writes over a terminal, so what arrives is carriage
    returns plus any banner it felt like printing ("Permanently added ... to the list
    of known hosts"), none of which belongs in the prompt the user is shown."""
    lines = [l.strip() for l in text.replace('\r', '\n').splitlines() if l.strip()]
    return lines[-1] if lines else ''


def _close(fd: int) -> None:
    try:
        os.close(fd)
    except OSError:
        pass


def _reap(proc: subprocess.Popen) -> None:
    with contextlib.suppress(OSError):
        proc.kill()
    with contextlib.suppress(subprocess.SubprocessError):
        proc.wait(timeout=2)


def _prune_expired() -> None:
    now = time.monotonic()
    stale = []
    with _lock:
        for sid in list(_pending):
            if now - _pending[sid]['created_at'] > PENDING_TTL:
                stale.append(_pending.pop(sid))
    for entry in stale:
        _reap(entry['proc'])
        _close(entry['fd'])


def _discard_pending(owner: str | None = None) -> None:
    stale = []
    with _lock:
        if owner is None:
            stale = list(_pending.values())
            _pending.clear()
        else:
            for sid in list(_pending):
                if _pending[sid].get('owner') == owner:
                    stale.append(_pending.pop(sid))
    for entry in stale:
        _reap(entry['proc'])
        _close(entry['fd'])


def _wait(fd: int, proc: subprocess.Popen, timeout: float, want_prompt: bool,
          owner: str | None = None, cluster_user: str | None = None) -> str | None:
    """Pump the pty until the master is up (returns None), the cluster prompts
    (returns the prompt) or the attempt fails."""
    buf = ''
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        readable, _, _ = select.select([fd], [], [], _READ_SLICE)
        if readable:
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                chunk = b''
            if chunk:
                buf += chunk.decode('utf-8', 'replace')
                if want_prompt and buf.rstrip().endswith(':'):
                    return _last_line(buf)
                continue
        if proc.poll() is not None:
            if _call_is_connected(owner=owner, cluster_user=cluster_user):
                return None
            raise SessionError(_last_line(buf) or 'the cluster refused the connection')
        if _call_is_connected(owner=owner, cluster_user=cluster_user):
            return None
    raise SessionError('timed out waiting for the cluster')


def start(owner: str | None = None, cluster_user: str | None = None,
          key_path: str | None = None) -> dict:
    """Open the master connection. Returns the prompt to relay, or reports the session
    as connected when the key alone was enough."""
    if not enabled():
        raise SessionError('no cluster configured')
    _prune_expired()
    if _call_is_connected(owner=owner, cluster_user=cluster_user):
        return {'connected': True}
    _discard_pending(owner)
    sock = control_path(owner, cluster_user)
    if sock:
        Path(sock).parent.mkdir(parents=True, exist_ok=True)
        # A socket nothing answers on, left by a restart: ssh -M will not take over its path.
        with contextlib.suppress(FileNotFoundError):
            os.unlink(sock)
    fd, slave = pty.openpty()
    try:
        # login_tty makes the pty the child's controlling terminal. ssh reads a second
        # factor from /dev/tty rather than stdin, so a session without one is refused
        # before it ever prompts. It calls setsid itself, hence no start_new_session.
        proc = subprocess.Popen(_call_master_cmd(owner=owner, cluster_user=cluster_user, key_path=key_path),
                                stdin=slave, stdout=slave, stderr=slave,
                                close_fds=True, preexec_fn=lambda: os.login_tty(0))
    except Exception:
        _close(slave)
        _close(fd)
        raise
    _close(slave)
    try:
        prompt = _wait(fd, proc, PROMPT_TIMEOUT, want_prompt=True,
                       owner=owner, cluster_user=cluster_user)
    except SessionError:
        _reap(proc)
        _close(fd)
        raise
    if prompt is None:
        with contextlib.suppress(subprocess.SubprocessError):
            proc.wait(timeout=2)
        _close(fd)
        return {'connected': True}
    session_id = secrets.token_urlsafe(9)
    with _lock:
        _pending[session_id] = {
            'fd': fd, 'proc': proc, 'owner': owner, 'cluster_user': cluster_user,
            'created_at': time.monotonic(),
        }
    return {'connected': False, 'session_id': session_id, 'prompt': prompt}


def answer(session_id: str, code: str, owner: str | None = None) -> dict:
    """Relay the code the user typed. Never logged, never written to disk."""
    _prune_expired()
    with _lock:
        entry = _pending.get(session_id)
        if entry is None or (owner is not None and entry.get('owner') != owner):
            raise SessionError('that unlock expired, start it again')
        _pending.pop(session_id, None)
    fd, proc = entry['fd'], entry['proc']
    try:
        os.write(fd, code.strip().encode() + b'\n')
        _wait(fd, proc, ANSWER_TIMEOUT, want_prompt=False,
              owner=entry.get('owner'), cluster_user=entry.get('cluster_user'))
        with contextlib.suppress(subprocess.SubprocessError):
            proc.wait(timeout=2)
        return {'connected': True}
    except (SessionError, OSError) as e:
        _reap(proc)
        raise SessionError(str(e)) from e
    finally:
        _close(fd)


def disconnect(owner: str | None = None, cluster_user: str | None = None) -> bool:
    _discard_pending(owner)
    if not enabled():
        return False
    sock = control_path(owner, cluster_user)
    proc = subprocess.run(
        ['ssh', '-O', 'exit', '-o', f'ControlPath={sock}', ssh_target(cluster_user)],
        capture_output=True, text=True, timeout=10)
    return proc.returncode == 0
