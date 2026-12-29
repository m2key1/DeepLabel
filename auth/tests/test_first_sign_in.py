from app import store

SUBJECT = 'sub-alice'


def test_two_first_sign_ins_at_once_share_one_account(tmp_path):
    db_path = tmp_path / 'auth.db'
    first, second = store.connect(db_path), store.connect(db_path)
    created = []

    def second_browser_overtakes(statement):
        # The first has looked for the account and is about to create it.
        if statement.startswith('BEGIN') and not created:
            created.append(store.upsert_user(second, SUBJECT, 'alice', 'admin')['id'])

    first.set_trace_callback(second_browser_overtakes)
    user = store.upsert_user(first, SUBJECT, 'alice', 'member')

    assert created == [user['id']]
    assert user['role'] == 'admin'
    assert [tuple(row) for row in second.execute('SELECT id, subject, username FROM users')] == [
        (user['id'], SUBJECT, 'alice')]
