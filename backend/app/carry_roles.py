import argparse
import json
import sys

from app import config, store
from app.deps import ROLE_NAMES

# The former account roles a person keeps on what is shared with them. The others, Annotator
# and Reviewer, are the Editor everyone gets by upgrading.
KEPT = ('manager', 'viewer')
UNSET = "username = ? AND (role IS NULL OR role = 'editor')"


def carry(conn, former: dict[str, str], apply: bool) -> dict[str, tuple[str, int, int]]:
    """Who still has the Editor they got by upgrading where their former account role says
    Manager or Viewer: that role, and in how many workspaces and on how many shared datasets -
    and with `apply`, given it there."""
    carried = {}
    for username, role in sorted(former.items()):
        if role not in KEPT:
            continue
        workspaces = conn.execute(f'SELECT COUNT(*) FROM group_assignees WHERE {UNSET}', (username,)).fetchone()[0]
        datasets = conn.execute(
            f'SELECT COUNT(*) FROM (SELECT job_id FROM job_assignees WHERE {UNSET} '
            f'UNION SELECT job_id FROM job_roles WHERE {UNSET})', (username, username)).fetchone()[0]
        if not workspaces and not datasets:
            continue
        carried[username] = (role, workspaces, datasets)
        if apply:
            for table in ('group_assignees', 'job_assignees', 'job_roles'):
                conn.execute(f'UPDATE {table} SET role = ? WHERE {UNSET}', (role, username))
    conn.commit()
    return carried


def _count(n: int, noun: str) -> str:
    return f"{n} {noun}{'' if n == 1 else 's'}"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog='python -m app.carry_roles',
        description='Give former Managers and Viewers their role back on what is shared with them. '
                    'Reads the former roles, as app.former_roles in the auth service prints them, from standard input.')
    parser.add_argument('--apply', action='store_true', help='give them; without it, only list them')
    args = parser.parse_args(argv)
    former = json.load(sys.stdin)
    conn = store.connect(config.DB_PATH)
    try:
        carried = carry(conn, former, args.apply)
    finally:
        conn.close()
    if not carried:
        print('Nobody has a former role left to carry over.')
        return
    for username, (role, workspaces, datasets) in carried.items():
        print(f"{username}: {ROLE_NAMES[role]} in {_count(workspaces, 'workspace')} "
              f"and on {_count(datasets, 'shared dataset')}")
    if args.apply:
        print(f"{'This person has' if len(carried) == 1 else f'These {len(carried)} people have'} "
              'their former roles back.')
    else:
        print('Nothing changed. Run again with --apply to give them these roles.')


if __name__ == '__main__':
    main(sys.argv[1:])
