"""Per-person cluster training (#10) and SLURM poller/session reliability."""
import os
import stat
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from app import config, slurm_session, store, trainer
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ADMIN = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'root', 'X-Auth-Role': 'admin'}
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member',
         'X-Auth-Caps': 'train.cluster'}
BOB = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'bob', 'X-Auth-Role': 'member',
       'X-Auth-Caps': 'train.cluster'}
PLAIN = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'carol', 'X-Auth-Role': 'member'}


@pytest.fixture
def env(tmp_path, monkeypatch, training_backend):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.SLURM_HOST', 'cluster.example.edu')
    monkeypatch.setattr('app.config.SLURM_USER', '')
    monkeypatch.setattr('app.config.SLURM_SSH_KEY', '')
    monkeypatch.setattr('app.config.SLURM_CONTROL_PATH', str(tmp_path / 'slurm.sock'))
    monkeypatch.setattr('app.config.DATA_DIR', tmp_path / 'data')
    monkeypatch.setattr('app.config.DB_PATH', tmp_path / 'app.db')
    monkeypatch.setattr('app.config.TRAININGS_DIR', tmp_path / 'trainings')
    monkeypatch.setattr(trainer, 'submit_slurm', lambda *a, **k: None)
    conn = store.connect(tmp_path / 'app.db')
    conn.executescript("""
        INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'Parish', 'alice', 'done');
        INSERT INTO pages (id, job_id, idx, filename, source_file, status)
            VALUES (1, 'j1', 0, 'p1.png', '/nonexistent.png', 'done');
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind)
            VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, checked)
            VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'Wien', 1);
    """)
    conn.commit()
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app), conn, tmp_path
    app.dependency_overrides.clear()
    slurm_session._discard_pending()
    conn.close()


class TestPerUserKeysAndSettings:
    def test_member_with_cluster_grant_generates_key_and_sets_cluster_username(self, env):
        client, _, _ = env
        assert client.get('/api/slurm/settings', headers=PLAIN).status_code == 403

        before = client.get('/api/slurm/settings', headers=ALICE)
        assert before.status_code == 200, before.text
        assert before.json()['has_key'] is False
        assert before.json()['cluster_user'] == ''

        gen = client.post('/api/slurm/key', headers=ALICE)
        assert gen.status_code == 200, gen.text
        pub = gen.json()['public_key']
        assert pub.startswith('ssh-ed25519 ')

        key_file = slurm_session.user_key_path('alice')
        assert key_file.is_file()
        assert stat.S_IMODE(os.stat(key_file).st_mode) == 0o600

        saved = client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'alice_hpc'})
        assert saved.status_code == 200, saved.text
        assert saved.json()['cluster_user'] == 'alice_hpc'
        assert saved.json()['public_key'] == pub

        bad = client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'bad user;rm'})
        assert bad.status_code == 400

    def test_sessions_are_isolated_per_user_and_member_can_unlock_own_session(self, env, monkeypatch):
        client, _, _ = env
        client.post('/api/slurm/key', headers=ALICE)
        client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'alice_hpc'})
        client.post('/api/slurm/key', headers=BOB)
        client.put('/api/slurm/settings', headers=BOB, json={'cluster_user': 'bob_hpc'})

        alice_sock = slurm_session.control_path('alice', 'alice_hpc')
        bob_sock = slurm_session.control_path('bob', 'bob_hpc')
        assert alice_sock != bob_sock

        up: set[str] = set()
        monkeypatch.setattr(slurm_session, 'is_connected',
                            lambda owner=None, cluster_user=None: f'{owner}:{cluster_user}' in up)
        prompt_script = (
            'import sys\n'
            'sys.stdout.write("(cluster) Verification code: ")\n'
            'sys.stdout.flush()\n'
            'code = sys.stdin.readline().strip()\n'
            'sys.exit(0 if code == "654321" else 1)\n'
        )
        monkeypatch.setattr(slurm_session, '_master_cmd',
                            lambda owner=None, cluster_user=None, key_path=None: [sys.executable, '-c', prompt_script])

        started = client.post('/api/slurm/session', headers=ALICE)
        assert started.status_code == 200, started.text
        sid = started.json()['session_id']
        # Bob cannot answer Alice's pending unlock.
        assert client.post('/api/slurm/session/answer', headers=BOB,
                           json={'session_id': sid, 'code': '654321'}).status_code == 400
        # Alice completes her own unlock.
        up.add('alice:alice_hpc')
        done = client.post('/api/slurm/session/answer', headers=ALICE,
                           json={'session_id': sid, 'code': '654321'})
        assert done.status_code == 200 and done.json()['connected'] is True


class TestPersonalClusterRunsAndOwnership:
    def test_run_stores_cluster_user_and_billing_account_and_only_owner_can_cancel(self, env, monkeypatch):
        client, conn, _ = env
        client.post('/api/slurm/key', headers=ALICE)
        client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'alice_hpc'})

        # Member fetches their own sacctmgr associations.
        seen_cmds = []
        def fake_ssh(cmd, session=None):
            seen_cmds.append((cmd, session))
            return subprocess.CompletedProcess(cmd, 0, stdout='proj_alpha\nproj_beta\n', stderr='')
        monkeypatch.setattr(trainer, '_ssh', fake_ssh)

        accts = client.get('/api/slurm/accounts', headers=ALICE)
        assert accts.status_code == 200, accts.text
        assert accts.json() == {'accounts': ['proj_alpha', 'proj_beta'], 'assigned': ''}
        assert any('user=alice_hpc' in part for part in seen_cmds[-1][0])

        res = client.post('/api/trainings', headers=ALICE, json={
            'task': 'ocr', 'name': 'alice-cluster-run', 'dataset_job_ids': ['j1'],
            'target': 'slurm', 'gpu_type': 'h200', 'gpu_count': 1, 'slurm_account': 'proj_alpha',
        })
        assert res.status_code == 200, res.text
        run = res.json()
        assert run['cluster_user'] == 'alice_hpc'
        assert run['slurm_account'] == 'proj_alpha'

        # Even an admin cannot cancel someone else's cluster run (#10).
        assert client.post(f"/api/trainings/{run['id']}/cancel", headers=ADMIN).status_code == 403
        # The owner can cancel it.
        assert client.post(f"/api/trainings/{run['id']}/cancel", headers=ALICE).status_code == 200

    def test_disconnected_owner_keeps_job_running_with_waiting_phase_and_banner(self, env, monkeypatch):
        client, conn, _ = env
        client.post('/api/slurm/key', headers=ALICE)
        client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'alice_hpc'})
        conn.execute(
            "INSERT INTO trainings (id, task, name, owner, target, dataset_job_ids, status, "
            "phase, slurm_job_id, cluster_user) "
            "VALUES (10, 'ocr', 'run10', 'alice', 'slurm', '[\"j1\"]', 'running', 'slurm:RUNNING', '999', 'alice_hpc')"
        )
        conn.commit()
        monkeypatch.setattr(
            trainer, '_ssh',
            lambda cmd, session=None: subprocess.CompletedProcess(
                cmd, 255, stdout='', stderr='Permission denied (keyboard-interactive).'))

        trainer._poll_slurm_once(conn)
        row = conn.execute('SELECT status, phase FROM trainings WHERE id = 10').fetchone()
        assert row['status'] == 'running'
        assert row['phase'] == 'waiting for alice to reconnect'

        listed = client.get('/api/trainings', headers=ALICE).json()
        assert listed['cluster']['needs_reconnect'] is True


class TestSlurmReliabilityFixes:
    def test_empty_sacct_and_active_states_do_not_mark_job_error(self, env, monkeypatch):
        _, conn, _ = env
        conn.execute(
            "INSERT INTO trainings (id, task, name, owner, target, dataset_job_ids, status, "
            "phase, slurm_job_id, cluster_user) "
            "VALUES (20, 'ocr', 'run20', 'alice', 'slurm', '[\"j1\"]', 'running', 'slurm:PENDING', '1001', 'alice_hpc')"
        )
        conn.commit()

        # Empty sacct output right after sbatch -> stays running, never marked error.
        monkeypatch.setattr(
            trainer, '_ssh',
            lambda cmd, session=None: subprocess.CompletedProcess(cmd, 0, stdout='', stderr=''))
        trainer._poll_slurm_once(conn)
        assert conn.execute('SELECT status FROM trainings WHERE id = 20').fetchone()['status'] == 'running'

        # Non-terminal active states (CONFIGURING, REQUEUED, STAGE_OUT) stay running.
        for state in ('CONFIGURING', 'REQUEUED', 'STAGE_OUT'):
            monkeypatch.setattr(
                trainer, '_ssh',
                lambda cmd, session=None, st=state: subprocess.CompletedProcess(cmd, 0, stdout=f'{st}\n', stderr=''))
            trainer._poll_slurm_once(conn)
            row = conn.execute('SELECT status, phase FROM trainings WHERE id = 20').fetchone()
            assert row['status'] == 'running'
            assert state in row['phase']

    def test_timeout_on_one_job_does_not_abort_polling_other_jobs(self, env, monkeypatch):
        _, conn, _ = env
        conn.executescript("""
            INSERT INTO trainings (id, task, name, owner, target, dataset_job_ids, status,
                phase, slurm_job_id, cluster_user)
            VALUES
                (21, 'ocr', 'run21', 'alice', 'slurm', '["j1"]', 'running', 'slurm:RUNNING', '2001', 'alice_hpc'),
                (22, 'ocr', 'run22', 'bob', 'slurm', '["j1"]', 'running', 'slurm:PENDING', '2002', 'bob_hpc');
        """)
        conn.commit()

        def fake_ssh(cmd, session=None):
            if '2001' in cmd:
                raise subprocess.TimeoutExpired(cmd, 120)
            return subprocess.CompletedProcess(cmd, 0, stdout='RUNNING\n', stderr='')

        monkeypatch.setattr(trainer, '_ssh', fake_ssh)
        monkeypatch.setattr(trainer, '_fetch_live_artifacts', lambda *a, **k: None)
        trainer._poll_slurm_once(conn)

        assert conn.execute('SELECT status, phase FROM trainings WHERE id = 21').fetchone()[:] == (
            'running', 'waiting for alice to reconnect')
        assert conn.execute('SELECT status, phase FROM trainings WHERE id = 22').fetchone()[:] == (
            'running', 'slurm:RUNNING')


def _start(client, headers, **extra):
    return client.post('/api/trainings', headers=headers, json={
        'task': 'ocr', 'name': 'run', 'dataset_job_ids': ['j1'], 'target': 'slurm', 'gpu_type': 'h200',
        'gpu_count': 1, **extra})


class TestOwnLoginAndAccountRequired:
    """Neither a login nor an account is shared: a run says whose hours it spends."""

    @pytest.fixture(autouse=True)
    def shared_login_configured(self, env, monkeypatch):
        monkeypatch.setattr('app.config.SLURM_USER', 'shared')
        monkeypatch.setattr('app.config.SLURM_SSH_KEY', '/run/secrets/slurm_key')

    def test_without_an_own_username_nothing_runs_or_unlocks_under_the_shared_one(self, env):
        client, conn, _ = env
        started = _start(client, ALICE, slurm_account='proj_alpha')
        assert started.status_code == 400
        assert started.json()['detail'] == 'set your cluster username in Settings -> Cluster before submitting'
        assert conn.execute('SELECT count(*) FROM trainings').fetchone()[0] == 0
        assert client.post('/api/slurm/session', headers=ALICE).status_code == 400
        session = client.get('/api/slurm/session', headers=ALICE).json()
        assert (session['cluster_user'], session['configured']) == ('', False)

    @pytest.mark.parametrize('chosen', [{}, {'slurm_account': ''}, {'slurm_account': '  '}])
    def test_without_a_project_account_the_run_is_refused(self, env, chosen):
        client, conn, _ = env
        client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'alice_hpc'})
        started = _start(client, ALICE, **chosen)
        assert started.status_code == 400
        assert started.json()['detail'] == 'choose the project account this run is charged to'
        assert conn.execute('SELECT count(*) FROM trainings').fetchone()[0] == 0
        assert _start(client, ALICE, slurm_account='proj_alpha').status_code == 200

    def test_the_account_an_admin_assigned_counts_as_chosen(self, env):
        client, conn, _ = env
        client.put('/api/slurm/settings', headers=ALICE, json={'cluster_user': 'alice_hpc'})
        assigned = {**ALICE, 'X-Auth-Slurm-Account': 'p_letters'}
        assert client.get('/api/slurm/accounts', headers=assigned).json()['assigned'] == 'p_letters'
        assert _start(client, assigned).status_code == 200
        assert conn.execute('SELECT slurm_account FROM trainings').fetchone()[0] == 'p_letters'

    @pytest.mark.parametrize('stored', [('', 'p_letters'), ('alice_hpc', '')])
    def test_an_older_run_without_them_is_not_retried(self, env, stored):
        client, conn, _ = env
        conn.execute("INSERT INTO trainings (id, task, name, owner, target, dataset_job_ids, status, "
                     "cluster_user, slurm_account) VALUES (9, 'ocr', 'old', 'alice', 'slurm', '[\"j1\"]', 'error', ?, ?)",
                     stored)
        conn.commit()
        retried = client.post('/api/trainings/9/retry', headers=ALICE)
        assert retried.status_code == 409
        assert retried.json()['detail'] == (
            'this run has no cluster username or project account of its own - start a new one with its settings')
        assert conn.execute('SELECT status FROM trainings WHERE id = 9').fetchone()[0] == 'error'

    def test_a_run_from_before_is_still_followed_under_the_login_it_was_started_with(self, env):
        _, conn, _ = env
        assert trainer.session_for(conn, {'owner': 'alice', 'cluster_user': ''})[:2] == ('alice', 'shared')
        assert trainer.session_for(conn, {'owner': 'alice', 'cluster_user': 'alice_hpc'})[:2] == ('alice', 'alice_hpc')
