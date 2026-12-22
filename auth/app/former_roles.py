import json

from app import config, store


def main() -> None:
    """Prints the role each account had before accounts were only Admin or Member, by the name
    the backend knows it by, for the backend's app.carry_roles to read."""
    conn = store.connect(config.DB_PATH)
    try:
        rows = conn.execute('SELECT username, subject, former_role FROM users WHERE former_role IS NOT NULL')
        print(json.dumps({row['username'] or row['subject']: row['former_role'] for row in rows}))
    finally:
        conn.close()


if __name__ == '__main__':
    main()
