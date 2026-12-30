import json
import math
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCHEMA = """
-- Roles are enforced by the frontend/backend; accounts live in the OIDC provider (subject = its 'sub').
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT UNIQUE NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member',
    -- The role from before accounts were only Admin or Member, which the backend carries over
    -- to what is shared with the person (app/former_roles.py). NULL for an account made since.
    former_role TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    -- Disabled, and the backend has not yet said that this person's LLM keys are deleted.
    llm_keys_to_forget INTEGER NOT NULL DEFAULT 0,
    -- Training is granted per person and per target, because the two cost different
    -- things: the local GPU is one card everyone shares, the cluster is someone's
    -- allocation. Independent, so a person can have the cluster without tying up the
    -- local card. Admins always have both.
    train_local INTEGER NOT NULL DEFAULT 0,
    train_cluster INTEGER NOT NULL DEFAULT 0,
    -- SLURM account this person's jobs are charged to, empty to fall back to the
    -- cluster-wide default. Constrained to account-name characters: it ends up in an
    -- HTTP header and then in a #SBATCH directive.
    slurm_account TEXT NOT NULL DEFAULT '',
    settings TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT,
    -- When the account was last used, which is not when it last signed in: a session
    -- lasts weeks, so someone here half an hour ago can have logged in last month.
    last_seen_at TEXT
);
-- What changed on an account and who did it: admin edits of role, status and grants,
-- plus renames the provider reports at login. Attribution in the backend is keyed by
-- username, so a rename is exactly the kind of event someone will need to trace.
CREATE TABLE IF NOT EXISTS user_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    field TEXT NOT NULL,
    old_value TEXT NOT NULL,
    new_value TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_user_audit_user ON user_audit(user_id, id);
-- Opaque server-side sessions: the cookie carries only the token, so logout and
-- deactivate revoke instantly. Cookies (not headers) because SSE / <img> / <a> carry them.
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    -- Signed in with a password that no longer meets the rules: this session may only
    -- choose a new one.
    must_change_password INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
-- One-time links to set a password on DeepLabel's own page: an invitation, or a reset an
-- admin made. Only the hash of the token is kept, as for API tokens. `username` and
-- `account_pk` name the Authentik account the password is for.
CREATE TABLE IF NOT EXISTS password_links (
    token_hash TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    email TEXT NOT NULL,
    username TEXT NOT NULL,
    account_pk INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    used_at TEXT
);
-- Who an admin invited and with which role, until they first sign in: an invitation is
-- already the decision to let them in, so they skip the wait for approval.
CREATE TABLE IF NOT EXISTS invitations (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    invited_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Wrong passwords, counted per account and per client address. `key` is "account:<email>"
-- or "address:<ip>"; a key is left alone once its wait is over, and starts afresh after
-- an hour without a failure.
CREATE TABLE IF NOT EXISTS sign_in_failures (
    key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    last_at TEXT NOT NULL,
    locked_until TEXT
);
-- A sign-in waiting on its second factor: where Authentik's flow stands (its cookies and
-- flow, as JSON) under the hash of the token the sign-in page holds, for ten minutes.
CREATE TABLE IF NOT EXISTS pending_sign_ins (
    token_hash TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    next TEXT NOT NULL,
    weak INTEGER NOT NULL DEFAULT 0,
    -- The throttle's key for the account, so wrong codes count as wrong passwords do.
    account TEXT NOT NULL DEFAULT '',
    -- When the sign-in began: its ten minutes run from here, however many steps it takes.
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Long-lived credentials for scripts, which have no cookie to send. Only the hash is
-- stored, so a leaked database yields no usable token; `prefix` exists to let a user
-- recognise which token a row is. A read-only token is refused every write by the
-- backend, so one pasted into a notebook cannot destroy a dataset.
CREATE TABLE IF NOT EXISTS api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    token_hash TEXT UNIQUE NOT NULL,
    prefix TEXT NOT NULL DEFAULT '',
    readonly INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT,
    expires_at TEXT,
    -- 'all', or 'recognize': only the recognition API, nothing else of either service.
    scope TEXT NOT NULL DEFAULT 'all',
    -- The models a recognition-only token may use, as a JSON list of ids; NULL is every model.
    models TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
"""

# Two global account roles: admins manage the instance; members work in their own
# Sandbox, create workspaces, and hold per-workspace / per-dataset roles.
ROLES = ('admin', 'member')
# The roles that write: their training grants are kept in the grant columns below.
WRITER_ROLES = ('member',)

# Instance-level capabilities switched per person on top of their account role. Dataset
# and workspace permissions live on the resource itself (Manager / Editor / Viewer).
# Ordered, because the admin page lays them out in this order.
CAPABILITIES = (
    'invite',            # invite new people by email when sharing a dataset or workspace
    'models.manage',     # register, rename, retire and default a model
    'train.local',
    'train.cluster',
    'recognize',         # read scans through the recognition API, which costs GPU time
)

# A role is a name for a set of these. Everyone starts from their role and an admin can
# make an exception per person, which is stored as the exception rather than as the whole
# set - so a role gaining a capability later reaches everybody who never overrode it.
ROLE_CAPS = {
    'admin': frozenset(CAPABILITIES),
    'member': frozenset({'invite'}),
}

# Retained for payload compatibility; no global viewer role exists anymore.
VIEWER_GRANTABLE = frozenset()

# The two grants that predate this and have their own columns. They are capabilities like
# any other now, but for the writing roles these columns are where they are kept: the
# Training column on the admin page and the permission matrix both write here, so the two
# cannot disagree. An admin has every capability and a viewer may not write at all, so
# the columns never meant anything for either.
GRANT_COLUMNS = {'train.local': 'train_local', 'train.cluster': 'train_cluster'}


def role_caps(role: str) -> frozenset:
    return ROLE_CAPS.get(role, frozenset())


def grant_columns(role: str) -> dict:
    return GRANT_COLUMNS if role in WRITER_ROLES else {}


def effective_caps(user) -> set:
    """The role's set with the person's exceptions applied."""
    caps = set(role_caps(user['role']))
    for cap, allowed in overrides_of(user).items():
        caps.add(cap) if allowed else caps.discard(cap)
    return caps


def overrides_of(user) -> dict:
    """Every exception made for this person, wherever it is kept."""
    role = role_caps(user['role'])
    overrides = stored_overrides(user)
    for cap, column in grant_columns(user['role']).items():
        if bool(user[column]) is not (cap in role):
            overrides[cap] = bool(user[column])
    return overrides


def stored_overrides(user) -> dict:
    """The exceptions kept in the permissions column: only what differs from the role,
    only names this build still offers, and none that a grant column holds instead."""
    role = role_caps(user['role'])
    columns = grant_columns(user['role'])
    return {cap: allowed for cap, allowed in _stored_permissions(user).items()
            if cap not in columns and allowed is not (cap in role)}


def dormant_grants(user) -> dict:
    """What is kept for this person that their role ignores: the training columns of an
    admin, read as a Member's."""
    if user['role'] in WRITER_ROLES:
        return {}
    member = role_caps('member')
    return {cap: bool(user[column]) for cap, column in GRANT_COLUMNS.items()
            if bool(user[column]) is not (cap in member)}


def _stored_permissions(user) -> dict:
    try:
        stored = json.loads(user['permissions'] or '{}')
    except (ValueError, TypeError):
        return {}
    if not isinstance(stored, dict):
        return {}
    return {cap: bool(value) for cap, value in stored.items() if cap in CAPABILITIES}


# One-off data moves, numbered in PRAGMA user_version so a connection runs each only once.
TRAINING_OVERRIDES_MOVED = 1
ROLES_RENAMED = 2
GLOBAL_ROLES_SIMPLIFIED = 3


def _move_training_overrides_to_columns(conn: sqlite3.Connection) -> None:
    """The permission matrix once stored a member's training capabilities beside their
    columns, where the backend never looked. Where it differed from the member default
    it won in the capability set, so it wins here too and moves into the column it
    belongs in. Where it matched the default the set ignored it and the column counted,
    so it is dropped and the column stays."""
    member = frozenset({'train.local'})
    rows = conn.execute("SELECT id, permissions FROM users WHERE role = 'member' "
                        """AND permissions LIKE '%"train.%'""").fetchall()
    for row in rows:
        try:
            stored = json.loads(row['permissions'])
        except ValueError:
            continue
        if not isinstance(stored, dict):
            continue
        for cap, column in GRANT_COLUMNS.items():
            if cap not in stored:
                continue
            allowed = bool(stored.pop(cap))
            if allowed is not (cap in member):
                conn.execute(f'UPDATE users SET {column} = ? WHERE id = ?', (int(allowed), row['id']))
        conn.execute('UPDATE users SET permissions = ? WHERE id = ?',
                     (json.dumps(stored, sort_keys=True), row['id']))


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=30, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    if conn.execute('PRAGMA journal_mode').fetchone()[0].lower() != 'wal':
        conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA foreign_keys=ON')
    conn.executescript(SCHEMA)
    if 'account' not in {r[1] for r in conn.execute('PRAGMA table_info(pending_sign_ins)')}:
        conn.execute("ALTER TABLE pending_sign_ins ADD COLUMN account TEXT NOT NULL DEFAULT ''")
    columns = {r[1] for r in conn.execute('PRAGMA table_info(users)')}
    if 'settings' not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'")
    if 'permissions' not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}'")
    if 'train_cluster' not in columns:
        conn.execute('ALTER TABLE users ADD COLUMN train_cluster INTEGER NOT NULL DEFAULT 0')
        if 'cluster_access' in columns:  # the grant this replaced, kept so nobody loses it
            conn.execute('UPDATE users SET train_cluster = cluster_access')
    if 'train_local' not in columns:
        conn.execute('ALTER TABLE users ADD COLUMN train_local INTEGER NOT NULL DEFAULT 1')
    if 'slurm_account' not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN slurm_account TEXT NOT NULL DEFAULT ''")
    if 'email' not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''")
        conn.execute("ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
    if 'last_login_at' not in columns:
        conn.execute('ALTER TABLE users ADD COLUMN last_login_at TEXT')
    if 'last_seen_at' not in columns:
        conn.execute('ALTER TABLE users ADD COLUMN last_seen_at TEXT')
    if 'scope' not in {r[1] for r in conn.execute('PRAGMA table_info(api_tokens)')}:
        conn.execute("ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'all'")
    if 'models' not in {r[1] for r in conn.execute('PRAGMA table_info(api_tokens)')}:
        conn.execute('ALTER TABLE api_tokens ADD COLUMN models TEXT')
    if 'must_change_password' not in {r[1] for r in conn.execute('PRAGMA table_info(sessions)')}:
        conn.execute('ALTER TABLE sessions ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0')
    if 'pending' not in columns:
        # Signed up but not yet let in by an admin: such an account can say who it is and
        # log out, and nothing else.
        conn.execute('ALTER TABLE users ADD COLUMN pending INTEGER NOT NULL DEFAULT 0')
    if 'avatar' not in columns:
        # The token of the picture this person currently has, empty for none. It names the
        # file on disk and versions the URL, so a new picture is a new address and nothing
        # has to ask a cache to forget the old one.
        conn.execute("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")
    if 'llm_keys_to_forget' not in columns:
        conn.execute('ALTER TABLE users ADD COLUMN llm_keys_to_forget INTEGER NOT NULL DEFAULT 0')
        conn.execute('UPDATE users SET llm_keys_to_forget = 1 WHERE active = 0')
    if 'former_role' not in columns:
        conn.execute('ALTER TABLE users ADD COLUMN former_role TEXT')
    if conn.execute('PRAGMA user_version').fetchone()[0] < TRAINING_OVERRIDES_MOVED:
        _move_training_overrides_to_columns(conn)
        conn.execute(f'PRAGMA user_version = {TRAINING_OVERRIDES_MOVED}')
    if conn.execute('PRAGMA user_version').fetchone()[0] < ROLES_RENAMED:
        # A member kept every power they had on their own datasets and on what was shared
        # with them; an admin narrows anyone to Reviewer or Annotator on the Admin page.
        conn.execute("UPDATE users SET role = 'manager' WHERE role = 'member'")
        conn.execute("UPDATE invitations SET role = 'manager' WHERE role = 'member'")
        conn.execute(f'PRAGMA user_version = {ROLES_RENAMED}')
    if conn.execute('PRAGMA user_version').fetchone()[0] < GLOBAL_ROLES_SIMPLIFIED:
        if conn.execute("SELECT 1 FROM users WHERE role IN ('manager', 'viewer')").fetchone():
            print('AUTH: accounts are now Admin or Member. Until app.carry_roles has run in the backend, former '
                  'Managers and Viewers are Editors on what is shared with them - see Upgrading in '
                  'docs/DEPLOYMENT.md', file=sys.stderr, flush=True)
        conn.execute('UPDATE users SET former_role = role WHERE former_role IS NULL')
        # Legacy viewers never held active training grants; zero their dormant columns
        # before switching them to member so they do not inherit local training.
        conn.execute("UPDATE users SET train_local = 0, train_cluster = 0 WHERE role = 'viewer'")
        conn.execute("UPDATE users SET role = 'member' WHERE role NOT IN ('admin', 'member')")
        conn.execute("UPDATE invitations SET role = 'member' WHERE role NOT IN ('admin', 'member')")
        conn.execute(f'PRAGMA user_version = {GLOBAL_ROLES_SIMPLIFIED}')
    conn.commit()
    return conn


def get_user_settings(conn: sqlite3.Connection, user_id: int) -> str:
    row = conn.execute('SELECT settings FROM users WHERE id = ?', (user_id,)).fetchone()
    return row['settings'] if row else '{}'


def merge_user_settings(conn: sqlite3.Connection, user_id: int, patch: dict) -> dict:
    """Write the named settings and leave the rest alone. The document is one blob, so a
    client that sends all of it overwrites whatever it had not heard about yet - a fold
    saved from one tab taking back a keyboard changed in another. Read and write are one
    immediate transaction, so two writers cannot interleave here either.

    One level deep on purpose: an overlay set or a key list is one setting, and merging
    into it would leave no way to remove a member."""
    conn.execute('BEGIN IMMEDIATE')
    try:
        row = conn.execute('SELECT settings FROM users WHERE id = ?', (user_id,)).fetchone()
        stored = row['settings'] if row is not None else None
        merged = {**json.loads(stored or '{}'), **patch}
        conn.execute('UPDATE users SET settings = ? WHERE id = ?', (json.dumps(merged), user_id))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return merged


def set_user_settings(conn: sqlite3.Connection, user_id: int, settings_json: str):
    conn.execute('UPDATE users SET settings = ? WHERE id = ?', (settings_json, user_id))
    conn.commit()


LOGIN_ACTOR = 'login'


def upsert_user(conn: sqlite3.Connection, subject: str, username: str, role: str | None = None,
                email: str = '', display_name: str = '', pending: bool = False):
    """Return the user for an OIDC subject, creating it on first sight. `role` applies
    only when creating (bootstrap admin); an existing user's role is left to the admin
    UI. The profile fields are refreshed to the latest the provider reports; a changed
    username is logged because the backend attributes work by that name."""
    row = conn.execute('SELECT * FROM users WHERE subject = ?', (subject,)).fetchone()
    if row is None:
        role = role or 'member'
        conn.execute('INSERT INTO users (subject, username, email, display_name, role, pending, train_local, '
                     'train_cluster) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(subject) DO NOTHING',
                     (subject, username or '', email or '', display_name or '', role, int(pending),
                      *grant_column_defaults(role)))
    else:
        reported = {'username': username, 'email': email, 'display_name': display_name}
        for field, value in reported.items():
            if value and value != row[field]:
                conn.execute(f'UPDATE users SET {field} = ? WHERE id = ?', (value, row['id']))
                if field == 'username':
                    log_user_change(conn, row['id'], LOGIN_ACTOR, field, row[field], value)
    conn.commit()
    return conn.execute('SELECT * FROM users WHERE subject = ?', (subject,)).fetchone()


def create_session(conn: sqlite3.Connection, user_id: int, token: str, expires_at: str,
                   must_change_password: bool = False):
    conn.execute('INSERT INTO sessions (token, user_id, expires_at, must_change_password) VALUES (?, ?, ?, ?)',
                 (token, user_id, expires_at, int(must_change_password)))
    conn.execute("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", (user_id,))
    conn.commit()


def get_user_by_session(conn: sqlite3.Connection, token: str | None):
    """Active user behind a live (unexpired) session, or None."""
    if not token:
        return None
    return conn.execute(
        "SELECT u.*, s.must_change_password AS password_change_due FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token = ? AND u.active = 1 AND s.expires_at > datetime('now')",
        (token,)).fetchone()


SEEN_RESOLUTION_SECONDS = 60


def seen_is_stale(last_seen_at: str | None) -> bool:
    """Whether the account's last-seen time is old enough to be worth rewriting. Every
    authenticated request would otherwise take a write lock on the whole database for a
    column that is read at a minute's resolution, so the row already in hand is asked
    first and the write happens about once a minute per person."""
    if not last_seen_at:
        return True
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=SEEN_RESOLUTION_SECONDS)
    return last_seen_at < cutoff.strftime('%Y-%m-%d %H:%M:%S')


def touch_seen(conn: sqlite3.Connection, user_id: int):
    conn.execute("UPDATE users SET last_seen_at = datetime('now') WHERE id = ?", (user_id,))
    conn.commit()


def delete_session(conn: sqlite3.Connection, token: str | None):
    if token:
        conn.execute('DELETE FROM sessions WHERE token = ?', (token,))
        conn.commit()


# One account as the admin page shows it: profile, role, grants, and how it is being
# used right now. Live means unexpired - a revoked session is deleted, not expired.
_USER_SUMMARY = """
    SELECT u.id, u.subject, u.username, u.email, u.display_name, u.role, u.active, u.pending,
           u.train_local, u.train_cluster, u.slurm_account, u.permissions, u.created_at,
           u.last_login_at, u.last_seen_at, u.avatar,
           (SELECT COUNT(*) FROM sessions s
             WHERE s.user_id = u.id AND s.expires_at > datetime('now')) AS sessions,
           (SELECT COUNT(*) FROM api_tokens t
             WHERE t.user_id = u.id AND (t.expires_at IS NULL OR t.expires_at > datetime('now'))) AS tokens,
           (SELECT COUNT(*) FROM api_tokens t
             WHERE t.user_id = u.id AND t.expires_at <= datetime('now')) AS expired_tokens
    FROM users u
"""


def list_users(conn: sqlite3.Connection):
    return conn.execute(_USER_SUMMARY + ' ORDER BY u.created_at').fetchall()


def get_user(conn: sqlite3.Connection, user_id: int):
    return conn.execute(_USER_SUMMARY + ' WHERE u.id = ?', (user_id,)).fetchone()


def get_user_by_username(conn: sqlite3.Connection, username: str):
    """By the name the rest of the app knows someone as. The backend attributes work by
    username - a dataset's owner, who a line was checked by - so that is the only handle
    it can ask a picture for. Falls back to the subject for an account that never got one."""
    return conn.execute(
        _USER_SUMMARY + ' WHERE u.active = 1 AND (u.username = ? OR (u.username = ? AND u.subject = ?))',
        (username, '', username)).fetchone()


def get_user_by_email(conn: sqlite3.Connection, email: str):
    return conn.execute(_USER_SUMMARY + ' WHERE lower(u.email) = lower(?)', (email,)).fetchone()


def set_avatar(conn: sqlite3.Connection, user_id: int, token: str) -> None:
    conn.execute('UPDATE users SET avatar = ? WHERE id = ?', (token, user_id))
    conn.commit()


def password_changed(conn: sqlite3.Connection, token: str | None):
    """The session that chose a new password may go anywhere again. Never commits."""
    conn.execute('UPDATE sessions SET must_change_password = 0 WHERE token = ?', (token,))


def revoke_other_sessions(conn: sqlite3.Connection, user_id: int, keep: str | None) -> int:
    """Every session of a person but the one they are using. Never commits."""
    return conn.execute('DELETE FROM sessions WHERE user_id = ? AND token IS NOT ?', (user_id, keep)).rowcount


def revoke_sessions(conn: sqlite3.Connection, user_id: int) -> int:
    """Sign a person out everywhere. Their API tokens stay: those are revoked one by one.
    Never commits, so the caller can log the revocation in the same transaction."""
    return conn.execute('DELETE FROM sessions WHERE user_id = ?', (user_id,)).rowcount


def log_user_change(conn: sqlite3.Connection, user_id: int, actor: str, field: str,
                    old_value, new_value):
    """Never commits: the caller's transaction carries the change and its log together."""
    conn.execute('INSERT INTO user_audit (user_id, actor, field, old_value, new_value) '
                 'VALUES (?, ?, ?, ?, ?)', (user_id, actor, field, str(old_value), str(new_value)))


def list_user_audit(conn: sqlite3.Connection, user_id: int):
    return conn.execute('SELECT id, actor, field, old_value, new_value, created_at FROM user_audit '
                        'WHERE user_id = ? ORDER BY id DESC', (user_id,)).fetchall()


# The account setters never commit: patch_user records each change in the audit log
# inside the same transaction, so a logged change and an applied one are the same thing.
def set_user_role(conn: sqlite3.Connection, user_id: int, role: str):
    conn.execute('UPDATE users SET role = ? WHERE id = ?', (role, user_id))


def grant_column_defaults(role: str) -> tuple[int, int]:
    """train_local and train_cluster as the role has them: a writing role's own, and a
    Member's for an admin, whose columns mean nothing until a role writes."""
    defaults = role_caps(role if role in WRITER_ROLES else 'member')
    return int('train.local' in defaults), int('train.cluster' in defaults)


def clear_exceptions(conn: sqlite3.Connection, user_id: int, role: str):
    """Back to exactly what the role says, grant columns included."""
    conn.execute('UPDATE users SET permissions = ?, train_local = ?, train_cluster = ? WHERE id = ?',
                 ('{}', *grant_column_defaults(role), user_id))


def set_user_permissions(conn: sqlite3.Connection, user_id: int, overrides: dict):
    conn.execute('UPDATE users SET permissions = ? WHERE id = ?',
                 (json.dumps(overrides, sort_keys=True), user_id))


def set_user_train_local(conn: sqlite3.Connection, user_id: int, allowed: bool):
    conn.execute('UPDATE users SET train_local = ? WHERE id = ?', (int(allowed), user_id))


def set_user_train_cluster(conn: sqlite3.Connection, user_id: int, allowed: bool):
    conn.execute('UPDATE users SET train_cluster = ? WHERE id = ?', (int(allowed), user_id))


def set_user_slurm_account(conn: sqlite3.Connection, user_id: int, account: str):
    conn.execute('UPDATE users SET slurm_account = ? WHERE id = ?', (account, user_id))


def set_user_active(conn: sqlite3.Connection, user_id: int, active: bool):
    conn.execute('UPDATE users SET active = ? WHERE id = ?', (int(active), user_id))
    if not active:  # revoke any live sessions and tokens immediately
        conn.execute('DELETE FROM sessions WHERE user_id = ?', (user_id,))
        conn.execute('DELETE FROM api_tokens WHERE user_id = ?', (user_id,))
        conn.execute('UPDATE users SET llm_keys_to_forget = 1 WHERE id = ?', (user_id,))


def users_with_llm_keys_to_forget(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    return conn.execute('SELECT id, username, subject FROM users WHERE llm_keys_to_forget = 1 ORDER BY id').fetchall()


def llm_keys_forgotten(conn: sqlite3.Connection, user_id: int):
    conn.execute('UPDATE users SET llm_keys_to_forget = 0 WHERE id = ?', (user_id,))


def backend_name(user) -> str:
    """What the backend knows an account by, fit for a header."""
    return (user['username'] or user['subject']).replace('\n', ' ').replace('\r', ' ')


def create_api_token(conn: sqlite3.Connection, user_id: int, name: str, token_hash: str,
                     prefix: str, readonly: bool, expires_at: str | None, scope: str = 'all',
                     models: list[int] | None = None):
    cur = conn.execute(
        'INSERT INTO api_tokens (user_id, name, token_hash, prefix, readonly, expires_at, scope, models) '
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        (user_id, name, token_hash, prefix, int(readonly), expires_at, scope,
         None if models is None else json.dumps(models)))
    conn.commit()
    return conn.execute('SELECT * FROM api_tokens WHERE id = ?', (cur.lastrowid,)).fetchone()


def get_user_by_api_token(conn: sqlite3.Connection, token_hash: str | None):
    """Active user behind a live token, plus the token row, or None. Mirrors
    get_user_by_session: a deactivated account authenticates by no means at all."""
    if not token_hash:
        return None
    row = conn.execute(
        'SELECT u.*, t.id token_id, t.readonly, t.scope, t.models FROM api_tokens t JOIN users u ON u.id = t.user_id '
        "WHERE t.token_hash = ? AND u.active = 1 "
        "AND (t.expires_at IS NULL OR t.expires_at > datetime('now'))",
        (token_hash,)).fetchone()
    return row


def touch_api_token(conn: sqlite3.Connection, token_id: int):
    """Every proxied request validates, so the write is skipped unless the stamp is
    actually stale - a scripted batch must not cost one commit per call."""
    conn.execute("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ? "
                 "AND (last_used_at IS NULL OR last_used_at < datetime('now', '-60 seconds'))",
                 (token_id,))
    conn.commit()


TOKEN_LISTING = ('SELECT t.id, t.user_id, t.name, t.prefix, t.readonly, t.scope, t.models, t.created_at, '
                 "t.last_used_at, t.expires_at, t.expires_at <= datetime('now') AS expired, u.username, u.subject "
                 'FROM api_tokens t JOIN users u ON u.id = t.user_id ')


def list_api_tokens(conn: sqlite3.Connection, user_id: int | None = None):
    """Every token, or one user's. The hash never leaves the database."""
    where = 'WHERE t.user_id = ?' if user_id is not None else ''
    args = (user_id,) if user_id is not None else ()
    return conn.execute(f'{TOKEN_LISTING}{where} ORDER BY t.created_at DESC', args).fetchall()


def get_api_token(conn: sqlite3.Connection, token_id: int, user_id: int | None = None):
    """One token as the list shows it; user_id scopes it to its owner, None finds anyone's."""
    where = 'WHERE t.id = ?' + (' AND t.user_id = ?' if user_id is not None else '')
    args = (token_id, user_id) if user_id is not None else (token_id,)
    return conn.execute(f'{TOKEN_LISTING}{where}', args).fetchone()


def set_api_token_models(conn: sqlite3.Connection, token_id: int, models: list[int] | None):
    conn.execute('UPDATE api_tokens SET models = ? WHERE id = ?',
                 (None if models is None else json.dumps(models), token_id))
    conn.commit()


def delete_api_token(conn: sqlite3.Connection, token_id: int, user_id: int | None = None) -> bool:
    """user_id scopes the delete to its owner; None revokes as an admin."""
    where = 'WHERE id = ?' + (' AND user_id = ?' if user_id is not None else '')
    args = (token_id, user_id) if user_id is not None else (token_id,)
    deleted = conn.execute(f'DELETE FROM api_tokens {where}', args).rowcount
    conn.commit()
    return bool(deleted)


# Wrong passwords before the first wait, per account and per address; from then on each one
# makes the next attempt wait twice as long as the last, up to SIGN_IN_LONGEST_WAIT. An
# address gets more, because a lab or an office shares one. New accounts are counted the
# same way per address, so a script cannot fill Authentik. A quiet hour forgives the lot.
SIGN_IN_TRIES = {'account': 5, 'address': 20, 'sign-up': 3}
SIGN_IN_FIRST_WAIT = 60
SIGN_IN_LONGEST_WAIT = 15 * 60
SIGN_IN_FORGIVEN_AFTER = 60 * 60


def _utc(moment: datetime) -> str:
    return moment.strftime('%Y-%m-%d %H:%M:%S')


def sign_in_wait(conn: sqlite3.Connection, keys: list[str], now: datetime | None = None) -> int:
    """Seconds before any of these keys may try again; 0 when all of them may now."""
    now = now or datetime.now(timezone.utc)
    marks = ','.join('?' * len(keys))
    rows = conn.execute(f'SELECT locked_until FROM sign_in_failures WHERE key IN ({marks}) '
                        'AND locked_until IS NOT NULL', keys).fetchall()
    waits = [(datetime.strptime(r[0], '%Y-%m-%d %H:%M:%S').replace(tzinfo=timezone.utc) - now).total_seconds()
             for r in rows]
    return max([0, *(math.ceil(w) for w in waits if w > 0)])


PENDING_MINUTES = 10


def hold_sign_in(conn: sqlite3.Connection, token_hash: str, state: dict, next_page: str, weak: bool,
                 account: str, began: str | None = None) -> None:
    conn.execute('INSERT OR REPLACE INTO pending_sign_ins (token_hash, state, next, weak, account, created_at) '
                 "VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))",
                 (token_hash, json.dumps(state), next_page, int(weak), account, began))


def peek_sign_in(conn: sqlite3.Connection, token_hash: str):
    """Inspect a pending second-factor sign-in without removing it."""
    conn.execute(f"DELETE FROM pending_sign_ins WHERE created_at < datetime('now', '-{PENDING_MINUTES} minutes')")
    row = conn.execute('SELECT * FROM pending_sign_ins WHERE token_hash = ?', (token_hash,)).fetchone()
    return None if row is None else {**dict(row), 'state': json.loads(row['state'])}


def held_sign_in(conn: sqlite3.Connection, token_hash: str):
    """A sign-in still waiting on its second factor, taken off the list: each step holds it anew."""
    conn.execute(f"DELETE FROM pending_sign_ins WHERE created_at < datetime('now', '-{PENDING_MINUTES} minutes')")
    # One statement, so two answers arriving together cannot both take it.
    row = conn.execute('DELETE FROM pending_sign_ins WHERE token_hash = ? RETURNING *', (token_hash,)).fetchone()
    return None if row is None else {**dict(row), 'state': json.loads(row['state'])}


def note_sign_in_failure(conn: sqlite3.Connection, keys: list[str], now: datetime | None = None):
    now = now or datetime.now(timezone.utc)
    forgiven = _utc(now - timedelta(seconds=SIGN_IN_FORGIVEN_AFTER))
    for key in keys:
        row = conn.execute('SELECT failures, last_at FROM sign_in_failures WHERE key = ?', (key,)).fetchone()
        failures = 1 if row is None or row[1] < forgiven else row[0] + 1
        over = failures - SIGN_IN_TRIES[key.partition(':')[0]]
        wait = min(SIGN_IN_FIRST_WAIT * 2 ** over, SIGN_IN_LONGEST_WAIT) if over >= 0 else 0
        locked = _utc(now + timedelta(seconds=wait)) if wait else None
        conn.execute('INSERT INTO sign_in_failures (key, failures, last_at, locked_until) VALUES (?, ?, ?, ?) '
                     'ON CONFLICT(key) DO UPDATE SET failures = excluded.failures, last_at = excluded.last_at, '
                     'locked_until = excluded.locked_until', (key, failures, _utc(now), locked))
    conn.commit()


def clear_sign_in_failures(conn: sqlite3.Connection, key: str):
    conn.execute('DELETE FROM sign_in_failures WHERE key = ?', (key,))
    conn.commit()


def known_user(conn: sqlite3.Connection, subject: str):
    return conn.execute('SELECT * FROM users WHERE subject = ?', (subject,)).fetchone()


def find_user_for_identity(conn: sqlite3.Connection, username: str, email: str = ''):
    """Find a local user by OIDC subject, username, or email (case-insensitive)."""
    row = conn.execute(
        'SELECT * FROM users WHERE subject = ? OR lower(username) = lower(?) '
        "OR (? != '' AND lower(email) = lower(?)) LIMIT 1",
        (username, username, email or '', email or '')).fetchone()
    return row


def count_pending(conn: sqlite3.Connection) -> int:
    return conn.execute('SELECT COUNT(*) FROM users WHERE pending = 1 AND active = 1').fetchone()[0]


def approve_user(conn: sqlite3.Connection, user_id: int, role: str):
    """Let a pending account in with this role, starting from its grants. Never commits."""
    conn.execute('UPDATE users SET pending = 0, role = ?, train_local = ?, train_cluster = ? WHERE id = ?',
                 (role, *grant_column_defaults(role), user_id))


def invite(conn: sqlite3.Connection, email: str, role: str, invited_by: str):
    conn.execute('INSERT INTO invitations (email, role, invited_by) VALUES (?, ?, ?) '
                 'ON CONFLICT(email) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, '
                 "created_at = datetime('now')", (email.lower(), role, invited_by))
    conn.commit()


def invited_emails(conn: sqlite3.Connection) -> list[str]:
    """Whoever has an invitation they have not used yet, by the name they will sign in as."""
    return [row[0] for row in conn.execute('SELECT email FROM invitations ORDER BY email')]


def get_invitation(conn: sqlite3.Connection, email: str):
    return conn.execute('SELECT * FROM invitations WHERE email = ?', (email.lower(),)).fetchone()


def count_open_invitations(conn: sqlite3.Connection, created_by: str) -> int:
    """Active unused invite links created by this account (for the per-member invite cap)."""
    return conn.execute(
        "SELECT COUNT(*) FROM password_links "
        "WHERE purpose = 'invite' AND created_by = ? AND used_at IS NULL AND expires_at > datetime('now')",
        (created_by,)).fetchone()[0]


def list_open_invitations(conn: sqlite3.Connection, created_by: str | None = None):
    """Unused, unexpired invitation links, optionally scoped to one inviter."""
    where = "WHERE p.purpose = 'invite' AND p.used_at IS NULL AND p.expires_at > datetime('now')"
    args: tuple = ()
    if created_by is not None:
        where += ' AND p.created_by = ?'
        args = (created_by,)
    return conn.execute(
        'SELECT p.email, p.username, COALESCE(i.role, ?) AS role, p.created_by AS invited_by, '
        'p.created_at, p.expires_at '
        'FROM password_links p LEFT JOIN invitations i ON lower(i.email) = lower(p.email) '
        f'{where} ORDER BY p.created_at DESC',
        ('member', *args)).fetchall()


def revoke_invitation(conn: sqlite3.Connection, email: str, created_by: str | None = None) -> bool:
    """Cancel an unused invite link and its pending invitation row. When created_by is set,
    only revokes invitations created by that person."""
    email = email.lower()
    if created_by is not None:
        links = conn.execute(
            "DELETE FROM password_links WHERE lower(email) = ? AND purpose = 'invite' "
            "AND used_at IS NULL AND created_by = ?", (email, created_by)).rowcount
        inv = conn.execute('DELETE FROM invitations WHERE lower(email) = ? AND invited_by = ?',
                           (email, created_by)).rowcount
    else:
        links = conn.execute(
            "DELETE FROM password_links WHERE lower(email) = ? AND purpose = 'invite' "
            "AND used_at IS NULL", (email,)).rowcount
        inv = conn.execute('DELETE FROM invitations WHERE lower(email) = ?', (email,)).rowcount
    conn.commit()
    return bool(links or inv)


def take_invitation(conn: sqlite3.Connection, email: str) -> str | None:
    """The role someone was invited with, once: the invitation is spent on first sign-in."""
    row = conn.execute('SELECT role FROM invitations WHERE email = ?', (email.lower(),)).fetchone()
    if row is not None:
        conn.execute('DELETE FROM invitations WHERE email = ?', (email.lower(),))
    return row[0] if row else None


def create_password_link(conn: sqlite3.Connection, token_hash: str, *, purpose: str, email: str,
                         username: str, account_pk: int, created_by: str, valid_days: int):
    """A new link, which cancels any unused one for the same person."""
    conn.execute('DELETE FROM password_links WHERE email = ? AND used_at IS NULL', (email,))
    conn.execute('INSERT INTO password_links (token_hash, purpose, email, username, account_pk, created_by, '
                 "expires_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now', ?))",
                 (token_hash, purpose, email, username, account_pk, created_by, f'+{valid_days} days'))
    conn.commit()


def password_link(conn: sqlite3.Connection, token_hash: str):
    """A link that may still be used, or None."""
    return conn.execute("SELECT * FROM password_links WHERE token_hash = ? AND used_at IS NULL "
                        "AND expires_at > datetime('now')", (token_hash,)).fetchone()


def claim_password_link(conn: sqlite3.Connection, token_hash: str):
    """Atomically claim a valid unused password link, returning it or None."""
    row = conn.execute(
        "UPDATE password_links SET used_at = datetime('now') "
        "WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now') RETURNING *",
        (token_hash,)).fetchone()
    conn.commit()
    return row


def release_password_link(conn: sqlite3.Connection, token_hash: str):
    """Return a claimed link to unused after a rejected password or transient provider error."""
    conn.execute('UPDATE password_links SET used_at = NULL WHERE token_hash = ?', (token_hash,))
    conn.commit()


def spend_password_link(conn: sqlite3.Connection, token_hash: str):
    conn.execute("UPDATE password_links SET used_at = datetime('now') WHERE token_hash = ?", (token_hash,))
    conn.commit()
