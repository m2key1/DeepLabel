"""Has the backend delete the LLM keys of accounts that were disabled. The keys live there, so an
account waits in this service's database until the backend has answered that it is done."""
import asyncio

import httpx

from app import config, store

RETRY_SECONDS = 300
TIMEOUT_SECONDS = 5
TRANSPORT: httpx.BaseTransport | None = None


def forget_waiting() -> None:
    """Ask for every waiting account; one the backend did not answer for waits on."""
    if not config.BACKEND_URL:
        return
    conn = store.connect(config.DB_PATH)
    try:
        waiting = store.users_with_llm_keys_to_forget(conn)
        if not waiting:
            return
        with httpx.Client(base_url=config.BACKEND_URL, timeout=TIMEOUT_SECONDS, transport=TRANSPORT,
                          trust_env=False) as client:
            for user in waiting:
                try:
                    client.post('/api/llm/forget-keys', json={'owner': store.backend_name(user)}, headers={
                        'X-Frontend-Secret': config.FRONTEND_SECRET,
                        'X-Auth-User': 'auth', 'X-Auth-Role': 'admin',
                    }).raise_for_status()
                except httpx.HTTPError as why:
                    print(f'AUTH: the LLM keys of a disabled account are still to be deleted: {type(why).__name__}',
                          flush=True)
                    return
                store.llm_keys_forgotten(conn, user['id'])
                conn.commit()
    finally:
        conn.close()


async def keep_asking() -> None:
    while True:
        try:
            await asyncio.to_thread(forget_waiting)
        except Exception as why:
            print(f'AUTH: could not look for LLM keys to delete: {type(why).__name__}: {why}', flush=True)
        await asyncio.sleep(RETRY_SECONDS)
