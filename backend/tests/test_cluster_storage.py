"""Where a cluster run keeps its data (#231): a project's folder or the submitter's home,
chosen in the training form and kept with the run."""
import os
import subprocess

import pytest
from fastapi.testclient import TestClient

from app import store, trainer
from app.deps import get_db
from app.main import app
from tests.fakes import FakeTrainer

SECRET = 'test-secret'
ADMIN = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'root', 'X-Auth-Role': 'admin'}
MEMBER = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}
PROJECT_RUN = '/tank/projects/letters-0042/deeplabel-trainings-root_hpc'


def completed(stdout='', returncode=0, stderr=''):
    return subprocess.CompletedProcess([], returncode, stdout, stderr)


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.SLURM_HOST', 'cluster.example')
    monkeypatch.setattr('app.config.SLURM_REMOTE_DIR', 'deeplabel-trainings')
    monkeypatch.setattr('app.config.SLURM_PROJECTS_DIR', '/tank/projects')
    monkeypatch.setattr('app.config.SLURM_PROJECTS_DIR_ON_NODES', '/mnt/nfs/projects')
    monkeypatch.setattr('app.config.TRAININGS_DIR', tmp_path / 'trainings')
    monkeypatch.setattr('app.config.DB_PATH', tmp_path / 'app.db')
    connection = store.connect(tmp_path / 'app.db')
    connection.executescript("""
        INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'data', 'root', 'done');
        INSERT INTO pages (id, job_id, idx, filename, source_file, status)
            VALUES (1, 'j1', 0, 'p1.png', '/nonexistent.png', 'done');
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind)
            VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, checked)
            VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'Wien', 1);
        INSERT INTO slurm_users (username, cluster_user) VALUES ('root', 'root_hpc');
    """)
    connection.commit()
    yield connection
    connection.close()


@pytest.fixture
def api(conn, monkeypatch, training_backend):
    monkeypatch.setattr(trainer, 'submit_slurm', lambda *a, **k: None)
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app)
    app.dependency_overrides.clear()


def create(api, **extra):
    return api.post('/api/trainings', headers=ADMIN, json={
        'task': 'ocr', 'name': 'stored', 'dataset_job_ids': ['j1'], 'target': 'slurm',
        'slurm_account': 'letters-0042', **extra})


class TestChoosingTheFolder:
    def test_the_picker_lists_the_home_and_every_writable_project_with_its_free_space(self, api, monkeypatch):
        asked = []
        monkeypatch.setattr(trainer, '_ssh', lambda cmd: asked.append(cmd) or completed(
            '10737418240\t\n85899345920\tletters-0042\n107374182400\tarchive-0007\n12\t..\n'))
        assert api.get('/api/slurm/storage', headers=ADMIN).json() == {
            'home_free': 10737418240,
            'projects': [{'name': 'archive-0007', 'free': 107374182400},
                         {'name': 'letters-0042', 'free': 85899345920}]}
        assert [cmd[-1] for cmd in asked] == ['/tank/projects']

    def test_the_listing_leaves_out_a_project_the_login_cannot_write_to(self, tmp_path):
        for name in ('mine-0001', 'theirs-0002'):
            (tmp_path / name).mkdir()
        (tmp_path / 'theirs-0002').chmod(0o500)
        if os.access(tmp_path / 'theirs-0002', os.W_OK):
            pytest.skip('root may write anywhere')
        out = subprocess.run(['bash', '-c', trainer.STORAGE_SCRIPT, 'storage', str(tmp_path)],
                             capture_output=True, text=True, check=True).stdout
        rows = [line.split('\t') for line in out.splitlines()]
        assert [name for _, name in rows] == ['', 'mine-0001']
        assert all(int(free) > 0 for free, _ in rows)

    def test_a_deployment_without_project_folders_asks_the_cluster_nothing(self, api, monkeypatch):
        monkeypatch.setattr('app.config.SLURM_PROJECTS_DIR', '')
        asked = []
        monkeypatch.setattr(trainer, '_ssh', lambda cmd: asked.append(cmd) or completed())
        assert api.get('/api/slurm/storage', headers=ADMIN).json() == {'home_free': None, 'projects': []}
        assert asked == []

    def test_a_locked_cluster_lists_nothing_rather_than_failing(self, api, monkeypatch):
        monkeypatch.setattr(trainer, '_ssh', lambda cmd: completed(returncode=255, stderr='Permission denied'))
        assert api.get('/api/slurm/storage', headers=ADMIN).json() == {'home_free': None, 'projects': []}

    def test_the_picker_is_for_those_who_may_use_the_cluster(self, api):
        assert api.get('/api/slurm/storage', headers=MEMBER).status_code == 403


class TestKeepingTheChoice:
    def test_the_project_is_stored_on_the_run(self, api, conn):
        assert create(api, storage_project='letters-0042').status_code == 200
        assert conn.execute('SELECT storage_project FROM trainings').fetchone()[0] == 'letters-0042'

    def test_a_run_that_names_none_goes_to_the_home_folder(self, api, conn):
        assert create(api).status_code == 200
        assert conn.execute('SELECT storage_project FROM trainings').fetchone()[0] == ''

    @pytest.mark.parametrize('forged', ['..', '.', '../etc', 'a/b', '-rf', 'a b', '$(id)', 'x\ny'])
    def test_a_name_that_is_not_a_folder_name_is_refused(self, api, conn, forged):
        refused = create(api, storage_project=forged)
        assert (refused.status_code, refused.json()['detail']) == (400, 'invalid project folder')
        assert conn.execute('SELECT count(*) FROM trainings').fetchone()[0] == 0

    def test_a_deployment_without_project_folders_refuses_one(self, api, conn, monkeypatch):
        monkeypatch.setattr('app.config.SLURM_PROJECTS_DIR', '')
        refused = create(api, storage_project='letters-0042')
        assert (refused.status_code, refused.json()['detail']) == (
            400, 'this deployment has no project folders on the cluster')

    def test_only_the_owner_and_admins_see_where_a_run_is_kept(self, api):
        create(api, storage_project='letters-0042')
        seen = {who['X-Auth-User']: api.get('/api/trainings', headers=who).json()['trainings'][0]['storage_project']
                for who in (ADMIN, MEMBER)}
        assert seen == {'root': 'letters-0042', 'alice': None}


@pytest.fixture
def cluster(conn, monkeypatch):
    """submit_slurm with the cluster replaced at its edges, and every call it made."""
    sent = []
    free = {'answer': '1000000000\t0\n'}

    def ssh(cmd):
        sent.append(cmd)
        return completed(free['answer'] if cmd[:2] == ['bash', '-c'] else '4711\n')

    backend = FakeTrainer({'entrypoint': ['/srv/train.py']})
    monkeypatch.setattr(trainer, 'probe_cluster', lambda: None)
    monkeypatch.setattr(trainer, 'prepare_snapshot', lambda conn, training, **kwargs: {})
    monkeypatch.setattr(trainer, 'write_augmentation', lambda training: None)
    monkeypatch.setattr('app.remote_training.training_backend', lambda _conn, _training: backend)
    monkeypatch.setattr('app.remote_training.prepare_cluster_run', lambda *a, **k: None)
    monkeypatch.setattr(trainer, '_ssh_target', lambda: 'root_hpc@cluster')
    monkeypatch.setattr(trainer, '_ssh', ssh)
    monkeypatch.setattr(trainer, '_rsync', lambda src, dst, on_pid=None: sent.append(['rsync', dst]) or completed())

    def submit(project):
        conn.execute("INSERT INTO trainings (id, name, task, status, owner, target, dataset_job_ids, cluster_user, "
                     "slurm_account, storage_project) VALUES (7, 'A run', 'ocr', 'queued', 'root', 'slurm', '[]', "
                     "'root_hpc', 'letters-0042', ?)", (project,))
        conn.commit()
        folder = trainer.config.training_dir(7)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'crops.bin').write_bytes(b'x' * 5 * 1024 * 1024)
        trainer.submit_slurm(conn, 7)
        run = conn.execute('SELECT status, error FROM trainings WHERE id = 7').fetchone()
        return run['status'], run['error'], (folder / 'train.sbatch').read_text(encoding='utf-8')

    submit.sent, submit.free = sent, free
    return submit


class TestRunningFromTheFolder:
    def test_a_project_run_is_uploaded_to_a_folder_only_its_owner_can_open(self, cluster):
        status, error, _ = cluster('letters-0042')
        assert (status, error) == ('running', None)
        assert ['mkdir', '-p', '-m', '700', PROJECT_RUN] in cluster.sent
        assert ['mkdir', '-p', f'{PROJECT_RUN}/7'] in cluster.sent
        assert ['rsync', f'root_hpc@cluster:{PROJECT_RUN}/7/'] in cluster.sent
        assert cluster.sent[-1] == ['bash', '-lc', f'cd {PROJECT_RUN}/7 && sbatch --parsable train.sbatch']

    def test_its_job_works_in_the_folder_as_the_compute_nodes_see_it(self, cluster):
        """The login node has the projects under another path than the nodes, so the folder
        the job was submitted from does not exist where it runs."""
        _, _, script = cluster('letters-0042')
        on_nodes = '/mnt/nfs/projects/letters-0042/deeplabel-trainings-root_hpc/7'
        assert f'#SBATCH --chdir={on_nodes}\n' in script
        assert script.index(f'SLURM_SUBMIT_DIR={on_nodes}\n') < script.index('cd "${SLURM_SUBMIT_DIR}"')
        assert '/tank/projects' not in script

    def test_a_home_run_stays_where_it_always_was(self, cluster):
        status, _, script = cluster('')
        assert status == 'running'
        assert ['mkdir', '-p', '-m', '700', 'deeplabel-trainings'] in cluster.sent
        assert ['rsync', 'root_hpc@cluster:deeplabel-trainings/7/'] in cluster.sent
        assert '--chdir' not in script and 'SLURM_SUBMIT_DIR=' not in script

    @pytest.mark.parametrize('project, place', [
        ('letters-0042', 'the project folder letters-0042'), ('', 'your home folder on the cluster')])
    def test_a_run_that_does_not_fit_is_refused_before_the_upload(self, cluster, project, place):
        cluster.free['answer'] = '1024\t0\n'
        status, error, _ = cluster(project)
        assert status == 'error'
        assert error == (f'the run needs 5.0 MB, but {place} has only 1.0 kB free - make room there and retry, '
                         'or start it again with another folder')
        assert [cmd for cmd in cluster.sent if cmd[0] == 'rsync'] == []

    def test_what_an_earlier_attempt_already_uploaded_counts_as_room(self, cluster):
        cluster.free['answer'] = '1024\t9000000\n'
        assert cluster('')[0] == 'running'

    def test_an_unreadable_answer_about_the_space_does_not_stop_the_run(self, cluster):
        cluster.free['answer'] = 'df: no such file\n'
        assert cluster('')[0] == 'running'

    def test_deleting_the_run_removes_the_folder_it_was_kept_in(self, cluster, conn):
        cluster('letters-0042')
        trainer.delete(conn, trainer.get_training(conn, 7))
        assert cluster.sent[-1] == ['rm', '-rf', f'{PROJECT_RUN}/7']

    def test_a_finished_run_is_fetched_from_it_and_removed(self, cluster, conn, monkeypatch):
        cluster('letters-0042')
        fetched = []
        monkeypatch.setattr(trainer, '_ssh', lambda cmd: cluster.sent.append(cmd) or completed('COMPLETED\n'))
        monkeypatch.setattr(trainer, '_rsync', lambda src, dst, excluded=(): fetched.append(src) or completed())
        monkeypatch.setattr(trainer, 'register_result', lambda *a: 1)
        trainer._poll_slurm_once(conn)
        assert f'root_hpc@cluster:{PROJECT_RUN}/7/output/' in fetched
        assert cluster.sent[-1] == ['rm', '-rf', f'{PROJECT_RUN}/7']


def test_the_room_script_reports_free_space_and_what_is_already_there(tmp_path):
    (tmp_path / 'run').mkdir()
    (tmp_path / 'run' / 'a.bin').write_bytes(b'x' * 70000)
    out = subprocess.run(['bash', '-c', trainer.ROOM_SCRIPT, 'room', str(tmp_path / 'run')],
                         capture_output=True, text=True, check=True).stdout
    free, held = (int(value) for value in out.split('\t'))
    assert free > 0
    assert 70000 <= held < 90000


def test_the_reviewed_preflight_is_kept_whatever_the_run_is_charged_to_or_kept_in(api, conn, monkeypatch):
    settings = {'task': 'ocr', 'dataset_job_ids': ['j1'], 'target': 'slurm'}
    reviewed = api.post('/api/trainings/preflights', headers=ADMIN, json=settings).json()['id']
    assert create(api, storage_project='letters-0042', preflight_id=reviewed).status_code == 200
    assert conn.execute('SELECT preflight_id FROM trainings').fetchone()[0] == reviewed
