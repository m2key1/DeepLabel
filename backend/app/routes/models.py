from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app import config, newer_models, registry, schemas, store, trainer, weights
from app.deps import WRITERS, get_db, has_capability, require_role

router = APIRouter(tags=['models'])


@router.get('/api/models', responses={200: {'model': schemas.ModelList}})
def list_models(include_archived: bool = False, conn=Depends(get_db)):
    """Registered models per task, with defaults, ownership and archive state."""
    where = '' if include_archived else 'WHERE archived = 0'
    rows = conn.execute(
        'SELECT models.*, trainings.owner AS owner FROM models '
        f'LEFT JOIN trainings ON trainings.model_id = models.id {where} '
        'ORDER BY task, models.created_at').fetchall()
    files = weights.files_by_model(conn)
    return {'models': [registry.model_payload(r) | {'files': files.get(r['id'], []),
                                                    'runs_on': weights.serving_backend(r)}
                       for r in rows if r['task'] in registry.TASKS]}


class ModelPatch(BaseModel):
    name: str | None = None
    notes: str | None = None
    is_default: bool | None = None
    archived: bool | None = None
    lm_path: str | None = None
    lm_dict_path: str | None = None
    # A family's own name, held on its root model. Empty takes the root's name again.
    family_name: str | None = None
    # The model backend that serves it; null hands it back to its task's default backend.
    backend: str | None = None
    # A layout model's template, whose reading order its datasets follow.
    layout_template_id: int | None = None
    # The model this one is the new version of; null says it replaces none.
    supersedes: int | None = None


# The default model silently changes what every new dataset uses, so choosing it is part
# of managing the registry, as is naming a family everyone's fine-tunes sit in or saying
# which model a new release replaces, which offers it to every dataset on the old one. The LM
# paths point into the backend filesystem and which model backend serves a model decides
# where its weights go, so both stay with admins whatever else they grant.
REGISTRY_FIELDS = {'is_default', 'family_name', 'layout_template_id', 'supersedes'}
ADMIN_ONLY_FIELDS = {'lm_path', 'lm_dict_path', 'backend'}


@router.patch('/api/models/{model_id}')
def patch_model(model_id: int, body: ModelPatch, conn=Depends(get_db),
                user: dict = Depends(require_role(*WRITERS))):
    """Rename a model, archive it, or make it the default for its task. Anyone may tidy up
    the models their own trainings produced; the rest of the registry is `models.manage`."""
    row = registry.get_model(conn, model_id)
    if row is None:
        raise HTTPException(404)
    fields = body.model_fields_set
    if not has_capability(user, 'models.manage'):
        producer = conn.execute(
            'SELECT owner FROM trainings WHERE model_id = ?', (model_id,)).fetchone()
        if producer is None or producer['owner'] != user['username']:
            raise HTTPException(403, 'not permitted')
        if fields & REGISTRY_FIELDS:
            raise HTTPException(403, 'not permitted: models.manage')
    if fields & ADMIN_ONLY_FIELDS and user['role'] != 'admin':
        raise HTTPException(403, 'not permitted')
    promoting = bool(body.is_default)
    # Judged on the state the request leaves behind, so a task is never without a live default.
    archived = bool(row['archived'] if body.archived is None else body.archived)
    if archived and promoting:
        raise HTTPException(409, 'an archived model cannot be the default')
    if body.archived and row['is_default']:
        raise HTTPException(409, 'the default model cannot be archived - promote another first')
    if 'name' in fields and body.name is not None:
        name = body.name.strip()
        if not name:
            raise HTTPException(400, 'name must not be empty')
        clash = registry.name_clash(conn, row['task'], name, model_id)
        if clash:
            raise HTTPException(409, clash)
        conn.execute('UPDATE models SET name = ? WHERE id = ?', (name, model_id))
    if 'backend' in fields:
        if body.backend is not None and body.backend not in config.MODEL_BACKENDS:
            raise HTTPException(400, f'no model backend named "{body.backend}" is configured')
        conn.execute('UPDATE models SET backend = ? WHERE id = ?', (body.backend, model_id))
    if 'family_name' in fields:
        if row['trained_from'] is not None and registry.get_model(conn, row['trained_from']) is not None:
            raise HTTPException(400, 'a family is named on its root model')
        conn.execute('UPDATE models SET family_name = ? WHERE id = ?',
                     ((body.family_name or '').strip() or None, model_id))
    if 'layout_template_id' in fields:
        if row['task'] != 'layout':
            raise HTTPException(400, 'only a layout model belongs to a layout template')
        if body.layout_template_id is not None and not conn.execute(
                'SELECT 1 FROM layout_templates WHERE id = ?', (body.layout_template_id,)).fetchone():
            raise HTTPException(400, f'no layout template {body.layout_template_id}')
        conn.execute('UPDATE models SET layout_template_id = ? WHERE id = ?', (body.layout_template_id, model_id))
    if 'supersedes' in fields:
        older = registry.get_model(conn, body.supersedes) if body.supersedes is not None else None
        if body.supersedes is not None:
            if older is None or older['task'] != row['task'] or older['id'] == model_id:
                raise HTTPException(400, f'a model is the new version of another {row["task"]} model')
            if newer_models.chain_loops(conn, model_id, older['id']):
                raise HTTPException(400, f'{older["name"]} is already a newer version of {row["name"]}: '
                                         'the versions would loop')
        conn.execute('UPDATE models SET supersedes = ? WHERE id = ?', (body.supersedes, model_id))
    if 'notes' in fields:
        conn.execute('UPDATE models SET notes = ? WHERE id = ?',
                     ((body.notes or '').strip() or None, model_id))
    for lm_field in ('lm_path', 'lm_dict_path'):
        if lm_field not in fields:
            continue
        if row['task'] != 'ocr':
            raise HTTPException(400, 'only OCR models carry a beam LM')
        value = (getattr(body, lm_field) or '').strip() or None
        if value == row[lm_field]:
            continue
        if value is not None and not Path(value).is_file():
            raise HTTPException(400, f'{lm_field} does not exist on the backend: {value}')
        conn.execute(f'UPDATE models SET {lm_field} = ? WHERE id = ?', (value, model_id))
    if promoting:
        conn.execute('UPDATE models SET is_default = 0 WHERE task = ?', (row['task'],))
        conn.execute('UPDATE models SET is_default = 1 WHERE id = ?', (model_id,))
    if 'archived' in fields and body.archived is not None:
        conn.execute('UPDATE models SET archived = ? WHERE id = ?', (int(body.archived), model_id))
    conn.commit()
    updated = conn.execute(
        'SELECT models.*, trainings.owner AS owner FROM models '
        'LEFT JOIN trainings ON trainings.model_id = models.id WHERE models.id = ?',
        (model_id,)).fetchone()
    return registry.model_payload(updated) | {'runs_on': weights.serving_backend(updated)}


@router.delete('/api/models/{model_id}')
def delete_model(model_id: int, conn=Depends(get_db), user: dict = Depends(require_role(*WRITERS))):
    """Delete an archived model for good. A trained one goes with its run and the checkpoint
    in the run's directory, by its run's owner or an admin; one nobody trained, by an admin."""
    row = registry.get_model(conn, model_id)
    if row is None:
        raise HTTPException(404)
    run = conn.execute('SELECT id FROM trainings WHERE model_id = ?', (model_id,)).fetchone()
    producer = trainer.get_training(conn, run['id']) if run else None
    if user['role'] != 'admin' and (producer is None or producer['owner'] != user['username']):
        raise HTTPException(403, 'not permitted')
    if row['is_default']:
        raise HTTPException(409, 'the default model cannot be deleted - promote another first')
    if not row['archived']:
        raise HTTPException(409, 'archive the model before deleting it')
    if row['source'] == 'backend':
        raise HTTPException(409, 'its backend adds it again every time it starts - leave it archived instead')
    busy = _working_with(conn, row)
    if busy:
        raise HTTPException(409, f'{busy} - wait for it to finish or cancel it')
    if producer is not None:
        trainer.delete(conn, producer)
    else:
        unused = weights.delete_model(conn, model_id)
        conn.commit()
        weights.remove_unused(conn, unused)
    return {'ok': True}


def _working_with(conn, model) -> str | None:
    """Work that holds the model from its start and would lose it halfway, or start without
    it: a run fine-tuning it, a dataset being read with it or waiting to be, an evaluation of
    it running or waiting to."""
    run = conn.execute('SELECT name FROM trainings WHERE base_model_id = ? AND status IN (?, ?, ?)',
                       (model['id'], *trainer.CANCELLABLE_STATUSES)).fetchone()
    if run:
        return f'run "{run["name"]}" starts from this model'
    column = registry.JOB_MODEL_COLUMNS.get(model['task'])
    dataset = column and conn.execute(
        f"SELECT name, status FROM jobs WHERE status IN ({store.JOB_BUSY_SQL}) AND {column} = ? "
        "ORDER BY status = 'running' DESC, name", (model['id'],)).fetchone()
    if dataset:
        doing = 'is being read' if dataset['status'] == 'running' else 'waits to be read'
        return f'dataset "{dataset["name"]}" {doing} with this model'
    evaluation = conn.execute("SELECT status FROM evaluations WHERE model_id = ? AND status IN ('queued', 'running') "
                              "ORDER BY status = 'running' DESC", (model['id'],)).fetchone()
    if evaluation:
        return f"an evaluation of this model {'is running' if evaluation['status'] == 'running' else 'waits to run'}"
    return None


@router.get('/api/models/{model_id}/usage')
def model_usage(model_id: int, conn=Depends(get_db)):
    """How many datasets read with this model: those pinned to it, and for the task's
    default those that follow the default."""
    row = registry.get_model(conn, model_id)
    if row is None:
        raise HTTPException(404)
    column = registry.JOB_MODEL_COLUMNS.get(row['task'])
    if column is None:
        return {'datasets': 0, 'pinned': 0, 'by_default': 0}
    pinned = conn.execute(f"SELECT COUNT(*) FROM jobs WHERE task = 'text' AND {column} = ?",
                          (model_id,)).fetchone()[0]
    following = conn.execute(f"SELECT COUNT(*) FROM jobs WHERE task = 'text' AND {column} IS NULL").fetchone()[0] \
        if row['is_default'] else 0
    return {'datasets': pinned + following, 'pinned': pinned, 'by_default': following}
