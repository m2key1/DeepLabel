"""Who read how many pages with each LLM connection, per calendar month (UTC), and the owner's
monthly limit. A page is counted as it is sent, so calls going out together cannot pass the limit,
and taken off again when the provider fails to answer it."""
from datetime import datetime, timedelta, timezone
from typing import NamedTuple


class LimitReached(RuntimeError):
    """The connection's owner allows no more pages this month."""


class Sent(NamedTuple):
    connection_id: int
    username: str
    month: str


def this_month() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m')


def _month_before(month: str) -> str:
    first = datetime.strptime(month, '%Y-%m')
    return (first - timedelta(days=1)).strftime('%Y-%m')


def count_sent(conn, model_id: int, username: str) -> Sent:
    """Count one page as sent, or raise LimitReached. Checked and counted in one statement: the
    worker and a tagging request may ask at the same moment."""
    connection = conn.execute('SELECT c.* FROM llm_connections c JOIN llm_models m ON m.connection_id = c.id '
                              'WHERE m.id = ?', (model_id,)).fetchone()
    limit = connection['monthly_page_limit'] if connection['shared'] else None
    sent = Sent(connection['id'], username, this_month())
    counted = conn.execute(
        'INSERT INTO llm_usage (connection_id, username, month, pages) SELECT ?, ?, ?, 1 '
        'WHERE ? IS NULL OR (SELECT COALESCE(SUM(pages), 0) FROM llm_usage '
        'WHERE connection_id = ? AND month = ?) < ? '
        'ON CONFLICT (connection_id, username, month) DO UPDATE SET pages = pages + 1',
        (*sent, limit, sent.connection_id, sent.month, limit)).rowcount
    conn.commit()
    if not counted:
        pages = f"{limit:,} page{'' if limit == 1 else 's'}"
        raise LimitReached(f"{connection['name']} has reached its limit of {pages} for this month, so this page "
                           f"was not sent. {connection['owner']} can raise the limit, or read it again next month.")
    return sent


def take_back(conn, sent: Sent) -> None:
    """A page that got no answer is not one that was read."""
    conn.execute('UPDATE llm_usage SET pages = pages - 1 '
                 'WHERE connection_id = ? AND username = ? AND month = ? AND pages > 0', sent)
    conn.commit()


def pages_this_month(conn, connection_id: int) -> int:
    return conn.execute('SELECT COALESCE(SUM(pages), 0) FROM llm_usage WHERE connection_id = ? AND month = ?',
                        (connection_id, this_month())).fetchone()[0]


def report(conn, connection: dict) -> dict:
    """This month and the one before, whoever read most first."""
    month = this_month()
    before = _month_before(month)
    people = conn.execute(
        'SELECT username, SUM(CASE WHEN month = ? THEN pages ELSE 0 END) AS this_month, '
        'SUM(CASE WHEN month = ? THEN pages ELSE 0 END) AS last_month '
        'FROM llm_usage WHERE connection_id = ? AND month IN (?, ?) '
        'GROUP BY username HAVING SUM(pages) > 0 '
        'ORDER BY this_month DESC, last_month DESC, lower(username)',
        (month, before, connection['id'], month, before)).fetchall()
    return {'month': month, 'last_month': before, 'monthly_page_limit': connection['monthly_page_limit'],
            'people': [dict(row) for row in people]}
