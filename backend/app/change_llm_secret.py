"""Moves every saved LLM key to a new LLM_SECRET_KEY, so nobody has to enter theirs again.

Set the new secret in .env and restart the backend first; this then asks for the old one. It can
be run again: keys already under the new secret are left alone.
"""
import argparse
import getpass
import sys

from cryptography.fernet import InvalidToken

from app import config, llm, store


def _old_secret() -> str:
    if sys.stdin.isatty():
        return getpass.getpass('The old LLM_SECRET_KEY: ')
    return sys.stdin.readline().rstrip('\n')


def move(conn, old: str) -> tuple[int, int, list[str]]:
    """How many keys were moved, how many already were, and whose neither secret opens."""
    old_box, new_box = llm.box_for(old), llm.box_for(config.LLM_SECRET_KEY)
    moved, unreadable = 0, []
    # Held from the first read, so a key entered meanwhile is not overwritten with the one before.
    conn.execute('BEGIN IMMEDIATE')
    rows = conn.execute('SELECT id, owner, name, api_key FROM llm_connections WHERE api_key IS NOT NULL').fetchall()
    for row in rows:
        token = row['api_key'].encode()
        try:
            new_box.decrypt(token)
            continue
        except InvalidToken:
            pass
        try:
            plain = old_box.decrypt(token)
        except InvalidToken:
            unreadable.append(f"{row['owner']}: {row['name']}")
            continue
        conn.execute('UPDATE llm_connections SET api_key = ? WHERE id = ?',
                     (new_box.encrypt(plain).decode(), row['id']))
        moved += 1
    conn.commit()
    return moved, len(rows) - moved - len(unreadable), unreadable


def main(argv: list[str] | None = None) -> None:
    argparse.ArgumentParser(prog='python -m app.change_llm_secret', description=__doc__,
                            formatter_class=argparse.RawDescriptionHelpFormatter).parse_args(argv)
    if not config.LLM_SECRET_KEY:
        raise SystemExit('LLM_SECRET_KEY is not set. Set the new secret and restart the backend first.')
    try:
        llm.check_secret()
    except llm.SecretUnavailable as why:
        raise SystemExit(str(why)) from None
    conn = store.connect(config.DB_PATH)
    try:
        moved, already, unreadable = move(conn, _old_secret())
    finally:
        conn.close()
    print(f"{moved} key{'' if moved == 1 else 's'} moved to the new secret, {already} already under it.")
    if unreadable:
        print('Neither secret opens these. Check the old secret and run this again, or have them entered again:')
        for name in unreadable:
            print(f'  {name}')
        raise SystemExit(1)


if __name__ == '__main__':
    main()
