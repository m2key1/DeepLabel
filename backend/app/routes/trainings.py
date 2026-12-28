import json
import threading
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app import (augmentations, backend_client, config, data_use, layout_comparison, line_shapes, preflight, registry,
                 remote_training, rights, slurm_session, store, train_snapshot, trainer, tunables)
from app.deps import (WRITERS, can_access_job, current_user, get_db, require_job_access, require_job_role,
                      require_role, role_on_job, role_reaches)

router = APIRouter(tags=['training'])

# Validations without a better score after which a run from a trained model stops (decision 313).
DEFAULT_PATIENCE = 10


def _is_admin(user: dict) -> bool:
    return user.get('role') == 'admin'


def _can_cluster(user: dict) -> bool:
    """Admins always may; everyone else needs the grant an admin sets per person."""
    return _is_admin(user) or bool(user.get('train_cluster'))


def _can_train_local(user: dict) -> bool:
    """The local GPU is one card the whole instance shares, so using it is a grant of its
    own - independent of the cluster, which costs an allocation instead of everyone's queue."""
    return _is_admin(user) or bool(user.get('train_local'))


def _require_training_grant(user: dict, target: str) -> None:
    """Asked again on every retry, not only at creation: a grant an admin takes away
    must keep a failed run off the GPU or the cluster too."""
    if target == 'slurm' and not _can_cluster(user):
        raise HTTPException(403, 'you do not have cluster access - ask an admin to grant it')
    if target == 'local' and not _can_train_local(user):
        raise HTTPException(403, 'you may not train on the local GPU - ask an admin to grant it')


class ClusterSettingsBody(BaseModel):
    cluster_user: str


@router.get('/api/slurm/settings')
def get_cluster_settings(conn=Depends(get_db), user: dict = Depends(current_user)):
    """This person's cluster login and generated ed25519 public key."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    return slurm_session.get_user_settings(conn, user['username'])


@router.put('/api/slurm/settings')
def put_cluster_settings(body: ClusterSettingsBody, conn=Depends(get_db),
                         user: dict = Depends(current_user)):
    """Save this person's cluster username."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    try:
        return slurm_session.set_cluster_user(conn, user['username'], body.cluster_user)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post('/api/slurm/key')
def generate_cluster_key(conn=Depends(get_db), user: dict = Depends(current_user)):
    """Generate (or rotate) this person's ed25519 SSH key for the cluster."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    return slurm_session.generate_key(conn, user['username'])


@router.get('/api/slurm/accounts')
def cluster_accounts(conn=Depends(get_db), user: dict = Depends(current_user)):
    """The billing accounts this person's own cluster login may charge to, from sacctmgr."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    session = trainer.session_for_user(conn, user['username'])
    return {'accounts': trainer.cluster_accounts(session), 'assigned': user.get('slurm_account') or ''}


@router.get('/api/slurm/storage')
def cluster_storage(conn=Depends(get_db), user: dict = Depends(current_user)):
    """The cluster folders this person's own login may keep a run in, and their free space."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    return trainer.cluster_storage(trainer.session_for_user(conn, user['username']))


def _require_personal_cluster_login(conn, user: dict) -> tuple[str, str, str]:
    owner, cluster_user, key_path = slurm_session.resolve_user_session(conn, user['username'])
    if not cluster_user:
        raise HTTPException(400, 'set your cluster username in Settings -> Cluster first')
    if not key_path:
        raise HTTPException(400, 'generate your cluster SSH key in Settings -> Cluster first')
    return owner, cluster_user, key_path


@router.get('/api/slurm/session')
def cluster_session(conn=Depends(get_db), user: dict = Depends(current_user)):
    """Whether this person's own cluster ssh session is currently open."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    owner, cluster_user, key_path = slurm_session.resolve_user_session(conn, user['username'])
    st = slurm_session.status(owner=owner, cluster_user=cluster_user)
    return {**st, 'cluster_user': cluster_user, 'configured': bool(cluster_user and key_path)}


@router.post('/api/slurm/session')
def open_cluster_session(conn=Depends(get_db), user: dict = Depends(current_user)):
    """Start unlocking this person's own cluster session."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    owner, cluster_user, key_path = _require_personal_cluster_login(conn, user)
    try:
        result = slurm_session.start(owner=owner, cluster_user=cluster_user, key_path=key_path)
    except slurm_session.SessionError as e:
        raise HTTPException(400, str(e))
    if result.get('connected'):
        threading.Thread(target=trainer.poll_slurm_now, daemon=True).start()
    return result


class ClusterCode(BaseModel):
    session_id: str
    code: str


@router.post('/api/slurm/session/answer')
def answer_cluster_session(body: ClusterCode, user: dict = Depends(current_user)):
    """Answer the cluster's second-factor prompt to finish this person's login."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    try:
        result = slurm_session.answer(body.session_id, body.code, owner=user['username'])
    except slurm_session.SessionError as e:
        raise HTTPException(400, str(e))
    if result.get('connected'):
        threading.Thread(target=trainer.poll_slurm_now, daemon=True).start()
    return result


@router.delete('/api/slurm/session')
def close_cluster_session(conn=Depends(get_db), user: dict = Depends(current_user)):
    """Close this person's own cluster ssh session."""
    if not _can_cluster(user):
        raise HTTPException(403, 'not permitted')
    owner, cluster_user, _ = slurm_session.resolve_user_session(conn, user['username'])
    return {'closed': slurm_session.disconnect(owner=owner, cluster_user=cluster_user)}


def _seen_by(training: dict, user: dict) -> dict:
    """Everyone sees every run, but whose cluster login and account it ran under is the
    business of its owner and the admins."""
    if training['owner'] != user['username'] and not _is_admin(user):
        training = {**training, 'cluster_user': None, 'slurm_account': None, 'storage_project': None}
    return training


@router.get('/api/trainings')
def list_trainings(conn=Depends(get_db), user: dict = Depends(current_user)):
    """Training runs, the targets this caller may use, and cluster reachability."""
    rows = conn.execute('SELECT * FROM trainings ORDER BY created_at DESC').fetchall()
    cluster_info = None
    if trainer.slurm_available() and _can_cluster(user):
        owner, cluster_user, key_path = slurm_session.resolve_user_session(conn, user['username'])
        connected = bool(cluster_user) and slurm_session.is_connected(owner=owner, cluster_user=cluster_user)
        needs_reconnect = trainer.owner_needs_reconnect(conn, user['username'])
        cluster_info = {
            'reachable': trainer.cluster_reachable(user['username']) and not needs_reconnect,
            'needs_reconnect': needs_reconnect,
            'connected': connected,
            'configured': bool(cluster_user and key_path),
            'cluster_user': cluster_user,
        }
    return {'trainings': [_seen_by(trainer.training_payload(r), user) for r in rows],
            'targets': {'local': _can_train_local(user),
                        'slurm': trainer.slurm_available() and _can_cluster(user)},
            'cluster': cluster_info,
            'gpu_types': trainer.GPU_TYPES,
            'trainable_tasks': list(trainer.TRAINABLE_TASKS)}


class PreviewRequest(BaseModel):
    task: str
    job_ids: list[str] = []
    # What to count: what a run may train on, the test pages, or every page.
    pages: Literal['train', 'test', 'all'] = 'train'


# A read, but a POST: the dialog opens by previewing every dataset there is, and past
# 626 of them that many ids no longer fit in a request line a proxy will accept.
@router.post('/api/trainings/preview')
def preview(body: PreviewRequest, conn=Depends(get_db), user: dict = Depends(current_user)):
    """How much reviewed material the chosen datasets would contribute to a training, and
    how many of their pages it leaves out for sharing a scan with test pages."""
    task = body.task
    if task not in registry.TASKS:
        raise HTTPException(400, f'task must be one of {registry.TASKS}')
    ids = body.job_ids
    for job_id in ids:
        require_job_access(conn, job_id, user)
    # Besides the totals, what language models settled among themselves - a run may leave
    # it out and train only on what a person verified.
    left_out = train_snapshot.left_out(conn, ids) if body.pages == 'train' else []
    return {**trainer.preview_counts(conn, task, ids, body.pages), 'left_out': left_out}


def _trained_on(conn, task: str, base_model_id: int | None):
    """(client, its train declaration) of the model backend a run would train on. A run
    no backend can train answers 400 with why."""
    try:
        client = remote_training.training_backend(conn, {'task': task, 'base_model_id': base_model_id})
    except remote_training.CannotTrain as error:
        raise HTTPException(400, str(error)) from None
    except backend_client.BackendError as error:
        raise HTTPException(502, error.message) from None
    return client, client.info()['train']


@router.get('/api/trainings/options')
def training_options(task: str, base_model_id: int | None = None, conn=Depends(get_db),
                     _user: dict = Depends(current_user)):
    """The knobs a run of this task may tune on the model backend it would train on, each
    with the default that backend declares, so the dialog's placeholders are what an
    untuned run actually uses."""
    if task not in trainer.TRAINABLE_TASKS:
        raise HTTPException(400, f'task must be one of {", ".join(trainer.TRAINABLE_TASKS)}')
    client, train = _trained_on(conn, task, base_model_id)

    def batch(target: str, gpu: str | None = None) -> int:
        return trainer.run_scaling(conn, task, target, gpu, 1, base_model_id, None)['batch_size']

    resources = train.get('resources') or {}
    # The cheapest card that holds the model, which the form starts on; one the cluster
    # does not offer is no default.
    preferred = resources.get('preferred_gpu')
    return {**tunables.declared_options(train, client.backend.name,
                                        decoder=registry.model_decoder(conn, base_model_id)),
            'backend': client.backend.name,
            'builds_lm': task == 'ocr' and _builds_lm(train),
            'line_shape': trainer.line_shape_for(conn, task, base_model_id),
            'batch': {'local': batch('local'), 'cluster': {gpu: batch('slurm', gpu) for gpu in trainer.GPU_TYPES}},
            'effective_batch': resources.get('effective_batch'),
            'preferred_gpu': preferred if preferred in trainer.GPU_TYPES else None}


def _builds_lm(train: dict) -> bool:
    return 'lm' in (train.get('outputs') or [])


class TrainingCreate(BaseModel):
    task: str
    name: str
    dataset_job_ids: list[str]
    base_model_id: int | None = None
    target: str = 'local'
    description: str | None = None
    epochs: int | None = None
    batch_size: int | None = None
    gpu_type: str | None = None
    gpu_count: int | None = None
    # A null switches a knob off, where a run would otherwise get a default for it.
    hyperparams: dict[str, bool | int | float | str | None] = {}
    val_fraction: float = 0.1
    split_strategy: str = 'uniform'
    valid_job_ids: list[str] = []
    test_job_ids: list[str] = []
    # Fit a KenLM to this run's own ground truth instead of inheriting the base's.
    build_lm: bool = False
    # Leave out lines that language models settled among themselves, training only on what
    # a person verified.
    human_checked_only: bool = False
    # Train, for OCR, only on signed-off pages (#36).
    signed_off_only: bool = False
    # The augmentation stack to train with, either by naming a pipeline the caller can
    # see or as a spec built for this run. Neither leaves the train module on its own
    # stack; a spec with no steps trains on clean crops.
    augmentation_pipeline_id: int | None = None
    augmentation: dict | None = None
    # The pre-flight the form showed. Kept with the run when it was computed for these
    # very settings; otherwise the run gets one of its own.
    preflight_id: int | None = None
    # What a lines run trains each line as; unset takes the model's default (line_shapes).
    line_shape: str | None = None
    # Project account picked from the submitter's own sacctmgr associations (#10).
    slurm_account: str | None = None
    # The project folder the cluster run keeps its data in; unset is the submitter's home.
    storage_project: str | None = None


class PreflightCreate(TrainingCreate):
    name: str = ''


def _preflight_request(body: TrainingCreate) -> dict:
    """The settings a pre-flight is computed for: the whole training body, less what
    only labels, charges or stores the run."""
    return body.model_dump(exclude={'name', 'description', 'preflight_id', 'slurm_account', 'storage_project'})


def _dataset_names(conn, job_ids, user: dict) -> tuple[dict[str, str], set[str]]:
    """Each dataset's name, and which of them the caller cannot open - named only as
    another dataset, so a run's material does not hand over what its reader may not see."""
    names, hidden = {}, set()
    for job_id in sorted(set(job_ids)):
        row = conn.execute('SELECT name FROM jobs WHERE id = ?', (job_id,)).fetchone()
        if row is not None and can_access_job(conn, job_id, user):
            names[job_id] = row['name']
        else:
            names[job_id] = 'another dataset'
            hidden.add(job_id)
    return names, hidden


def _preflight_payload(conn, found: dict, user: dict) -> dict:
    """A pre-flight as its reader may see it: dataset names resolved, and redacted - with
    the lines it points at - for datasets the caller cannot open."""
    result = found['result']
    names, hidden = _dataset_names(conn, preflight.job_order(found['request']), user)
    if result is not None:
        for section in (result.get('crops') or {}, result.get('text') or {}):
            for entry in section.values():
                if not isinstance(entry, dict):
                    continue
                for listed in (entry, *entry.get('bins', [])):
                    if 'examples' in listed:
                        listed['examples'] = [e for e in listed['examples'] if e['job_id'] not in hidden]
        for duplicate in result['split']['duplicates']:
            duplicate['pages'] = [p for p in duplicate['pages'] if p['job_id'] not in hidden]
    return {'id': found['id'], 'status': found['status'], 'error': found['error'],
            'created_at': found['created_at'], 'result': result, 'datasets': names}


@router.post('/api/trainings/preflights')
def create_preflight(body: PreflightCreate, conn=Depends(get_db),
                     user: dict = Depends(require_role(*WRITERS))):
    """Start reviewing the material a training with these settings would be cut from.
    Answers at once; the review is computed in the background and polled."""
    _validate_settings(conn, body, user)
    preflight_id = preflight.begin(conn, user['username'], _preflight_request(body))
    return {'id': preflight_id, 'status': 'running'}


@router.get('/api/trainings/preflights/{preflight_id}')
def get_preflight(preflight_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """A pre-flight its requester polls until it is done."""
    found = preflight.get(conn, preflight_id)
    if found is None or (found['owner'] != user['username'] and not _is_admin(user)):
        raise HTTPException(404)
    return _preflight_payload(conn, found, user)


@router.get('/api/trainings/{training_id}/preflight')
def training_preflight(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """The pre-flight a run was started with, for its page."""
    training = trainer.get_training(conn, training_id)
    if training is None or training.get('preflight_id') is None:
        raise HTTPException(404)
    found = preflight.get(conn, training['preflight_id'])
    if found is None:
        raise HTTPException(404)
    return _preflight_payload(conn, found, user)


def _augmentation_for(conn, body: 'TrainingCreate', user: dict) -> tuple[dict | None, str]:
    """The stack a run will train with, frozen now: the named pipeline's steps as they
    stand today, or the spec built for this run alone. Returns (None, '') for a run that
    leaves the train module on its own stack."""
    if body.augmentation_pipeline_id is not None and body.augmentation is not None:
        raise HTTPException(400, 'name a pipeline or give a stack, not both')
    if body.augmentation_pipeline_id is not None:
        pipeline = augmentations.get_pipeline(conn, body.augmentation_pipeline_id)
        if pipeline is None or not augmentations.visible_to(pipeline, user):
            raise HTTPException(404, 'augmentation pipeline not found')
        if pipeline['task'] != body.task:
            raise HTTPException(400, 'the augmentation pipeline belongs to another task')
        return json.loads(pipeline['spec']), pipeline['name']
    if body.augmentation is None:
        return None, ''
    try:
        error = augmentations.check_spec(body.augmentation, body.task)
    except augmentations.NoTrainer as exc:
        raise HTTPException(503, f'the augmentation stack could not be checked: {exc}')
    if error:
        raise HTTPException(400, error)
    return body.augmentation, ''


def _refuse_archived_base(base: dict | None) -> None:
    if base is not None and base['archived']:
        raise HTTPException(409, f"base model {base['name']} is archived - unarchive it first")


def _validate_settings(conn, body: TrainingCreate, user: dict) -> dict:
    """Everything a run's settings must satisfy before material is cut or reviewed for
    them, shared by the submit and its pre-flight. Returns the validated hyperparameters."""
    if body.task not in registry.TASKS:
        raise HTTPException(400, f'task must be one of {registry.TASKS}')
    if body.task not in trainer.TRAINABLE_TASKS:
        raise HTTPException(400, f'{body.task} training is coming soon - only '
                                 f'{", ".join(trainer.TRAINABLE_TASKS)} can be trained for now')
    if body.signed_off_only and body.task != 'ocr':
        raise HTTPException(400, 'Only an OCR run trains on signed-off pages alone')
    if not body.dataset_job_ids:
        raise HTTPException(400, 'select at least one dataset')
    for job_id in body.dataset_job_ids:
        require_job_role(conn, job_id, user, 'annotator')
        if store.get_job(conn, job_id) is None:
            raise HTTPException(404, f'dataset {job_id} not found')
    data_use.require(conn, body.dataset_job_ids, 'training')
    if body.base_model_id is not None:
        base = registry.get_model(conn, body.base_model_id)
        if base is None or base['task'] != body.task:
            raise HTTPException(400, 'base model must be an existing model of the same task')
        _refuse_archived_base(base)
    if body.target not in ('local', 'slurm'):
        raise HTTPException(400, 'target must be local or slurm')
    _require_training_grant(user, body.target)
    if body.target == 'slurm' and not trainer.slurm_available():
        raise HTTPException(409, 'no SLURM cluster is configured')
    if body.epochs is not None and body.epochs < 1:
        raise HTTPException(400, 'epochs must be at least 1')
    if body.batch_size is not None and body.batch_size < 1:
        raise HTTPException(400, 'batch_size must be at least 1')
    if body.gpu_type is not None:
        if body.target != 'slurm':
            raise HTTPException(400, 'gpu_type only applies to SLURM trainings')
        if body.gpu_type not in trainer.GPU_TYPES:
            raise HTTPException(400, f'gpu_type must be one of {sorted(trainer.GPU_TYPES)}')
        limit = trainer.gpu_limit(body.task, body.gpu_type)
        if body.gpu_count is None or not 1 <= body.gpu_count <= limit:
            reason = (f' for {body.gpu_type}' if body.task in trainer.MULTI_GPU_TASKS
                      else f': {body.task} training runs on one card')
            raise HTTPException(400, f'gpu_count must be between 1 and {limit}{reason}')
    elif body.gpu_count is not None:
        raise HTTPException(400, 'gpu_count needs a gpu_type')
    client, train = _trained_on(conn, body.task, body.base_model_id)
    if body.line_shape is not None:
        if body.task != 'lines':
            raise HTTPException(400, 'line_shape only applies to a lines run')
        if body.line_shape not in line_shapes.LINE_SHAPES:
            raise HTTPException(400, f'line_shape must be one of {", ".join(line_shapes.LINE_SHAPES)}')
    if body.build_lm and body.task != 'ocr':
        raise HTTPException(400, 'a language model is only fitted for an OCR run')
    if body.build_lm and not _builds_lm(train):
        raise HTTPException(400, f'model backend "{client.backend.name}" builds no language model')
    knobs = tunables.declared(train)
    try:
        hyperparams = tunables.validate(_with_defaults(body.hyperparams, body.base_model_id, knobs), knobs)
    except tunables.TunableError as e:
        raise HTTPException(400, str(e))
    if body.split_strategy not in ('uniform', 'stratified', 'holdout'):
        raise HTTPException(400, 'split_strategy must be uniform, stratified, or holdout')
    if body.split_strategy == 'holdout':
        if not body.valid_job_ids:
            raise HTTPException(400, 'holdout needs at least one validation dataset')
        overlap = set(body.valid_job_ids) & set(body.dataset_job_ids)
        if overlap:
            raise HTTPException(400, 'validation datasets must not also be training datasets')
        for job_id in body.valid_job_ids:
            require_job_access(conn, job_id, user)
            if store.get_job(conn, job_id) is None:
                raise HTTPException(404, f'dataset {job_id} not found')
        data_use.require(conn, body.valid_job_ids, 'training')
        valid_counts = trainer.eligible_counts(conn, body.task, body.valid_job_ids,
                                               body.human_checked_only, signed_off_only=body.signed_off_only)
        if sum(valid_counts.values()) == 0:
            raise HTTPException(400, 'the validation datasets contain no checked material for this task')
    else:
        if body.valid_job_ids:
            raise HTTPException(400, 'valid_job_ids only applies to the holdout strategy')
        if not 0.0 < body.val_fraction <= 0.5:
            raise HTTPException(400, 'val_fraction must be between 0 and 0.5')
    for job_id in body.test_job_ids:
        require_job_access(conn, job_id, user)
        job = store.get_job(conn, job_id)
        if job is None:
            raise HTTPException(404, f'dataset {job_id} not found')
        if conn.execute('SELECT 1 FROM pages WHERE job_id = ? AND is_test = 1 AND deleted = 0',
                        (job_id,)).fetchone() is None:
            raise HTTPException(400, f'{job["name"]} has no test pages')
    data_use.require(conn, body.test_job_ids, 'test')
    if body.test_job_ids:
        test_counts = trainer.eligible_counts(conn, body.task, body.test_job_ids,
                                              body.human_checked_only, pages='test',
                                              signed_off_only=body.signed_off_only)
        if sum(test_counts.values()) == 0:
            raise HTTPException(400, 'the test pages contain no checked material for this task')
    counts = trainer.eligible_counts(conn, body.task, body.dataset_job_ids,
                                     body.human_checked_only, signed_off_only=body.signed_off_only)
    if sum(counts.values()) == 0:
        raise HTTPException(400, 'the selected datasets contain no checked material for this task')
    return hyperparams


def _with_defaults(values: dict, base_model_id: int | None, knobs) -> dict:
    """The knobs a run sets, a null being one switched off, with early stopping on for a run
    from a trained model whose backend offers it (decision 313)."""
    chosen = {key: value for key, value in values.items() if value is not None}
    if base_model_id is not None and 'patience' not in values and any(knob.key == 'patience' for knob in knobs):
        chosen['patience'] = DEFAULT_PATIENCE
    return chosen


def _own_login_and_account(conn, body: TrainingCreate, user: dict) -> tuple[str, str]:
    """The cluster username and project account a run is submitted under. Neither has a
    shared default: a run always says whose hours it spends."""
    _, cluster_user, _ = slurm_session.resolve_user_session(conn, user['username'])
    if not cluster_user:
        raise HTTPException(400, 'set your cluster username in Settings -> Cluster before submitting')
    requested = (body.slurm_account or '').strip()
    account = trainer.sanitize_slurm_account(requested)
    if requested and not account:
        raise HTTPException(400, 'invalid SLURM billing account')
    account = account or user.get('slurm_account') or ''
    if not account:
        raise HTTPException(400, 'choose the project account this run is charged to')
    return cluster_user, account


def _storage_project(body: TrainingCreate) -> str:
    project = body.storage_project or ''
    if project and not trainer.PROJECT_FOLDER_RE.fullmatch(project):
        raise HTTPException(400, 'invalid project folder')
    if project and not config.SLURM_PROJECTS_DIR:
        raise HTTPException(400, 'this deployment has no project folders on the cluster')
    return project


@router.post('/api/trainings')
def create_training(body: TrainingCreate, conn=Depends(get_db),
                    user: dict = Depends(require_role(*WRITERS))):
    """Start a training run on the local GPU or the cluster."""
    hyperparams = _validate_settings(conn, body, user)
    name = body.name.strip()
    if not name:
        raise HTTPException(400, 'name must not be empty')
    clash = registry.name_clash(conn, body.task, name)
    if clash:
        raise HTTPException(409, clash)
    scaling = trainer.run_scaling(conn, body.task, body.target, body.gpu_type, body.gpu_count,
                                  body.base_model_id, body.batch_size, body.hyperparams)
    augmentation, augmentation_name = _augmentation_for(conn, body, user)
    chosen_account = user.get('slurm_account') or ''
    cluster_user = storage_project = ''
    if body.target == 'slurm':
        cluster_user, chosen_account = _own_login_and_account(conn, body, user)
        storage_project = _storage_project(body)
    settings = _preflight_request(body)
    preflight_id = (preflight.adopt(conn, body.preflight_id, user['username'], settings)
                    or preflight.begin(conn, user['username'], settings, kept=True))

    cur = conn.execute(
        'INSERT INTO trainings (task, name, owner, base_model_id, target, dataset_job_ids, '
        'description, epochs, batch_size, gpu_type, gpu_count, hyperparams, val_fraction, '
        'split_strategy, valid_job_ids, test_job_ids, build_lm, human_checked_only, signed_off_only, '
        'slurm_account, cluster_user, storage_project, augmentation, augmentation_name, preflight_id, grad_accum_steps, '
        'lr_scale, line_shape, default_epochs) '
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        (body.task, name, user['username'], body.base_model_id, body.target,
         json.dumps(body.dataset_job_ids), (body.description or '').strip() or None,
         body.epochs, scaling['batch_size'], body.gpu_type, body.gpu_count,
         json.dumps(hyperparams), body.val_fraction,
         body.split_strategy, json.dumps(body.valid_job_ids), json.dumps(body.test_job_ids),
         int(body.build_lm), int(body.human_checked_only), int(body.signed_off_only),
         chosen_account, cluster_user, storage_project,
         json.dumps(augmentation) if augmentation is not None else None, augmentation_name,
         preflight_id, scaling['grad_accum_steps'], scaling['lr_scale'],
         trainer.line_shape_for(conn, body.task, body.base_model_id, body.line_shape),
         None if body.epochs else preflight.default_epochs(conn, body.task, body.base_model_id)))
    conn.commit()
    training_id = cur.lastrowid
    # Local runs wait in the shared GPU queue; SLURM submissions leave immediately.
    if body.target == 'slurm':
        threading.Thread(target=_submit_slurm_bg, args=(training_id,), daemon=True).start()
    return trainer.training_payload(
        conn.execute('SELECT * FROM trainings WHERE id = ?', (training_id,)).fetchone())


def _submit_slurm_bg(training_id: int, attempt: int | None = None):
    conn = store.connect(config.DB_PATH)
    try:
        trainer.submit_slurm(conn, training_id, attempt)
    finally:
        conn.close()


@router.get('/api/trainings/{training_id}/progress')
def training_progress(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Loss and CER points plus the tail of the run's log. Points may carry a
    cer_by_dataset map keyed by job id; `datasets` resolves those ids to names,
    redacted for datasets the caller cannot open. The log itself is the owner's: it
    carries those same names and the paths under them, which redacting the map beside
    it would otherwise hand over anyway."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    progress_file = config.training_dir(training_id) / 'output' / trainer.PROGRESS_NAME
    points = trainer.parse_progress(progress_file)
    # File mtime, so the chart can say how fresh the last point is even when the
    # trainer emits no timestamps of its own.
    updated_at = progress_file.stat().st_mtime if progress_file.is_file() else None
    ids = [job_id for field in ('dataset_job_ids', 'valid_job_ids', 'test_job_ids')
           for job_id in json.loads(training.get(field) or '[]')]
    datasets, _hidden = _dataset_names(conn, ids, user)
    mine = user['role'] == 'admin' or training['owner'] == user['username']
    can_stop = training['owner'] == user['username'] if training['target'] == 'slurm' else mine
    return {'points': points, 'log_tail': trainer.read_log_tail(training) if mine else '',
            'updated_at': updated_at, 'datasets': datasets,
            'can_finish': can_stop and training['status'] == 'running' and trainer.can_finish(conn, training)}


@router.get('/api/trainings/{training_id}/rights')
def training_rights(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """The rights of the material a run trained and validated on: each dataset's statement,
    the statements its pages carry of their own and how many, and the owner's confirmation
    that training is permitted. A dataset its reader cannot open is not named, nor who confirmed it."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    used = [(job_id, role) for role, field in (('train', 'dataset_job_ids'), ('valid', 'valid_job_ids'))
            for job_id in json.loads(training.get(field) or '[]')]
    names, hidden = _dataset_names(conn, [job_id for job_id, _ in used], user)
    datasets = []
    for job_id, role in used:
        job = conn.execute('SELECT rights FROM jobs WHERE id = ?', (job_id,)).fetchone()
        if job is None:
            continue
        counts = dict(conn.execute("SELECT json_extract(rights, '$.status'), COUNT(*) FROM pages "
                                   'WHERE job_id = ? AND rights IS NOT NULL AND deleted = 0 GROUP BY 1', (job_id,)))
        permitted = rights.training_permitted(conn, job_id)
        if permitted and job_id in hidden:
            permitted = {**permitted, 'by': None}
        datasets.append({'job_id': job_id, 'name': names[job_id], 'role': role,
                         'status': json.loads(job['rights'] or '{}').get('status'),
                         'pages': [{'status': status, 'count': counts[status]} for status in rights.in_order(counts)],
                         'permitted': permitted})
    return {'datasets': datasets}


@router.delete('/api/trainings/{training_id}')
def delete_training(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Delete a finished training and its artefacts."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    if user['role'] != 'admin' and training['owner'] != user['username']:
        raise HTTPException(403, 'not permitted')
    if training['status'] not in ('done', 'error', 'cancelled'):
        raise HTTPException(409, 'cancel the training before deleting it')
    if training.get('model_id'):
        model = registry.get_model(conn, training['model_id'])
        if model and not model['archived']:
            raise HTTPException(409, 'archive the model first - its checkpoint lives in this training')
    trainer.delete(conn, training)
    return {'ok': True}


def _require_datasets_still_reached(conn, training: dict, user: dict) -> None:
    """What starting the run asked of its caller, asked again: a retry may cut its material afresh.
    A dataset they can no longer open goes unnamed, as on the run's progress page."""
    trained_on = json.loads(training['dataset_job_ids'])
    measured_on = [*json.loads(training.get('valid_job_ids') or '[]'),
                   *json.loads(training.get('test_job_ids') or '[]')]
    roles = {job_id: role_on_job(conn, job_id, user) for job_id in [*trained_on, *measured_on]}
    if None in roles.values():
        raise HTTPException(403, 'you can no longer open one of the datasets this run uses')
    for job_id in trained_on:
        if not role_reaches(roles[job_id], 'editor'):
            name = store.get_job(conn, job_id)['name']
            raise HTTPException(403, f'you can no longer train on "{name}" - this takes an Editor')


@router.post('/api/trainings/{training_id}/retry')
def retry_training(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Submit a failed run again. A cluster submit dies on a closed session before the
    job exists, and the snapshot it already cut is frozen material worth keeping - so
    the run resumes from where it stopped instead of being recreated from scratch."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    if user['role'] != 'admin' and training['owner'] != user['username']:
        raise HTTPException(403, 'not permitted')
    _require_training_grant(user, training['target'])
    if training['status'] != 'error':
        raise HTTPException(409, 'only a failed training can be retried')
    _require_datasets_still_reached(conn, training, user)
    # Failing freed the name; a model registered under it since would be joined by a
    # second one when this run finishes, the pair a new run under the name is refused for.
    clash = registry.name_clash(conn, training['task'], training['name'])
    if clash:
        current = trainer.get_training(conn, training_id)
        if current is None:
            raise HTTPException(404)
        still_failed = current['status'] == 'error'
        # A run queued under the name may be this one, taken by a concurrent retry's claim.
        if still_failed:
            raise HTTPException(409, clash)
    if training['base_model_id'] is not None:
        _refuse_archived_base(registry.get_model(conn, training['base_model_id']))
    data_use.require(conn, [*json.loads(training['dataset_job_ids']),
                            *json.loads(training.get('valid_job_ids') or '[]')], 'training')
    data_use.require(conn, json.loads(training.get('test_job_ids') or '[]'), 'test')
    if training['target'] == 'slurm' and not trainer.slurm_available():
        raise HTTPException(409, 'no cluster is configured')
    if training['target'] == 'slurm' and not (training['cluster_user'] and training['slurm_account']):
        raise HTTPException(409, 'this run has no cluster username or project account of its own - '
                                 'start a new one with its settings')
    # Claimed rather than simply set: two retries arriving together would otherwise each
    # start a transfer of the same snapshot to the same place.
    attempt = trainer.claim_retry(conn, training_id)
    if attempt is None:
        raise HTTPException(409, 'this run is already being retried')
    if training['target'] == 'slurm':
        threading.Thread(target=_submit_slurm_bg, args=(training_id, attempt), daemon=True).start()
    return trainer.training_payload(
        conn.execute('SELECT * FROM trainings WHERE id = ?', (training_id,)).fetchone())


@router.post('/api/trainings/{training_id}/compare')
def compare_training(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Compare a finished layout run with its base model, as a run finishing now is."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    if user['role'] != 'admin' and training['owner'] != user['username']:
        raise HTTPException(403, 'not permitted')
    if training['task'] != 'layout' or training['status'] != 'done' or not training['model_id']:
        raise HTTPException(409, 'only a finished layout run is compared with its base model')
    if layout_comparison.compared(conn, training_id):
        raise HTTPException(409, 'this run is already compared with its base model')
    scheduled = layout_comparison.schedule(conn, training, training['model_id'])
    if not scheduled:
        raise HTTPException(409, 'the run kept no pages to compare on')
    return {'evaluations': scheduled}


@router.post('/api/trainings/{training_id}/finish')
def finish_training(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """End a running training now as finished, with the best epoch it reached as its model."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    if training['target'] == 'slurm':
        if training['owner'] != user['username']:
            raise HTTPException(403, 'only the owner can stop a cluster run')
    elif user['role'] != 'admin' and training['owner'] != user['username']:
        raise HTTPException(403, 'not permitted')
    if training['status'] != 'running':
        raise HTTPException(409, f'this training is {training["status"]} - only a running one can be stopped')
    try:
        trainer.finish(conn, training)
    except trainer.CannotFinish as e:
        raise HTTPException(409, str(e))
    return {'ok': True}


@router.post('/api/trainings/{training_id}/cancel')
def cancel_training(training_id: int, conn=Depends(get_db), user: dict = Depends(current_user)):
    """Cancel a queued or running training."""
    training = trainer.get_training(conn, training_id)
    if training is None:
        raise HTTPException(404)
    if training['target'] == 'slurm':
        if training['owner'] != user['username']:
            raise HTTPException(403, 'only the owner can cancel a cluster run')
    elif user['role'] != 'admin' and training['owner'] != user['username']:
        raise HTTPException(403, 'not permitted')
    if not trainer.cancel(conn, training_id):
        raise HTTPException(409, f'this training is already {training["status"]} - '
                                 'only a queued or running one can be cancelled')
    return {'ok': True}
