"""Annotator vs. Manager role split (#176) and dataset policy guards:
Annotators run models, LLM/ground-truth reads, training (with grant), evaluations,
exports, settings and self-started reverts that leave checked lines untouched;
Managers keep members, deletions, workspaces/moves, assignments, discarding checked
lines on re-run, reverting others'/check-changing runs and machine page revisions;
Owners/admins keep loosening restrictive rights and changing data-use on someone else's
dataset; LLM reading removal stays strictly scoped to the current dataset."""
import json
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import candidates, consensus, llm, llm_ocr, rights, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'


def person(name: str, role: str, caps: str = '') -> dict:
    return {'X-Frontend-Secret': SECRET, 'X-Auth-User': name, 'X-Auth-Role': role, 'X-Auth-Caps': caps}


ADMIN = person('root', 'admin')
OWNER = person('bob', 'manager')
MANAGER = person('max', 'manager')
REVIEWER = person('rita', 'reviewer')
ANNOTATOR = person('ann', 'annotator')
ANNOTATOR_TRAIN = person('ann', 'annotator', caps='train.local')
VIEWER = person('vic', 'viewer')


def _png_bytes() -> bytes:
    buf = BytesIO()
    Image.new('RGB', (60, 40), (255, 255, 255)).save(buf, format='PNG')
    return buf.getvalue()


@pytest.fixture
def stack(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.DB_PATH', tmp_path / 'app.db')
    monkeypatch.setattr('app.config.JOBS_DIR', tmp_path / 'jobs')
    monkeypatch.setattr('app.config.BLOBS_DIR', tmp_path / 'blobs')
    monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
    monkeypatch.setattr('app.config.LLM_SECRET_KEY', 'passphrase-for-tests-of-32-characters')
    monkeypatch.setattr('app.config.SAVE_OCR_DATA', False)

    img_path = tmp_path / 'scan1.png'
    img_path.write_bytes(_png_bytes())

    conn = store.connect(tmp_path / 'app.db')
    conn.executescript(f"""
        INSERT INTO models (id, task, name, checkpoint, archived) VALUES
            (1, 'ocr', 'OCR v1', '/models/ocr.pt', 0),
            (2, 'layout', 'Layout v1', '/models/layout.pt', 0);
        INSERT INTO groups (id, name, owner) VALUES (1, 'Workspace A', 'bob'), (2, 'Workspace B', 'bob');
        INSERT INTO group_assignees (group_id, username, role) VALUES
            (1, 'bob', 'manager'), (1, 'max', 'manager'), (1, 'rita', 'editor'),
            (1, 'ann', 'editor'), (1, 'vic', 'viewer'),
            (2, 'bob', 'manager'), (2, 'max', 'manager'), (2, 'ann', 'editor');
        INSERT INTO folders (id, group_id, name, parent_id) VALUES (1, 1, 'Folder 1', NULL);
        INSERT INTO jobs (id, name, owner, status, task, group_id, run_layout, run_lines, run_ocr) VALUES
            ('j-text', 'Volume I', 'bob', 'done', 'text', 1, 1, 1, 1),
            ('j-other', 'Volume II', 'bob', 'done', 'text', 2, 1, 1, 1),
            ('j-ann', 'Ann Own', 'ann', 'done', 'text', 1, 1, 1, 1),
            ('j-map', 'Map I', 'bob', 'done', 'map_segmentation', 1, 0, 0, 0);
        INSERT INTO pages (id, job_id, idx, filename, source_file, content_hash, status, width, height, layout_checked) VALUES
            (1, 'j-text', 0, 'p1.png', '{img_path}', 'shared-hash', 'done', 60, 40, 0),
            (2, 'j-text', 1, 'p2.png', '{img_path}', 'hash-2', 'done', 60, 40, 0),
            (3, 'j-other', 0, 'p1.png', '{img_path}', 'shared-hash', 'done', 60, 40, 0),
            (4, 'j-ann', 0, 'p1.png', '{img_path}', 'hash-ann', 'done', 60, 40, 0),
            (5, 'j-map', 0, 'tile1.png', '{img_path}', 'hash-map', 'done', 60, 40, 1);
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind, lines_bbox) VALUES
            (1, 1, 0, 'Paragraph', '[0.05, 0.05, 0.95, 0.5]', 'content', '[0.05, 0.05, 0.95, 0.5]'),
            (2, 2, 0, 'Paragraph', '[0.05, 0.05, 0.95, 0.5]', 'content', '[0.05, 0.05, 0.95, 0.5]'),
            (3, 3, 0, 'Paragraph', '[0.05, 0.05, 0.95, 0.5]', 'content', '[0.05, 0.05, 0.95, 0.5]'),
            (4, 4, 0, 'Paragraph', '[0.05, 0.05, 0.95, 0.5]', 'content', '[0.05, 0.05, 0.95, 0.5]');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, checked) VALUES
            (1, 1, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]]', 'First', 0),
            (2, 1, 1, '[[0.1,0.25],[0.9,0.25],[0.9,0.35],[0.1,0.35]]', 'Second', 0),
            (3, 2, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]]', 'Third', 0),
            (4, 3, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]]', 'Other', 0),
            (5, 4, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]]', 'Mine', 0);
        INSERT INTO llm_connections (id, owner, name, base_url, shared, self_hosted) VALUES
            (1, 'root', 'Shared LLM', 'http://llm.example/v1', 1, 1);
        INSERT INTO llm_models (id, connection_id, model, label, prompt, enabled) VALUES
            (1, 1, 'gpt-test', 'Reader 1', '', 1);
    """)
    store.seed_job_classes(conn, 'j-map', [{'id': 1, 'name': 'water', 'color': [0, 0, 255], 'priority': 0}])
    conn.execute(
        "INSERT INTO regions (id, page_id, order_idx, class_id, points, holes, kind, checked) "
        "VALUES (1, 5, 0, 1, '[[0.1,0.1],[0.4,0.1],[0.4,0.4]]', '[]', 'polygon', 1)")
    conn.commit()
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app), conn
    app.dependency_overrides.clear()
    conn.close()


class TestAnnotatorDatasetWork:
    def test_annotator_can_edit_dataset_settings_and_rename_but_cannot_move_or_file(self, stack):
        api, conn = stack
        assert api.patch('/api/jobs/j-text', json={'name': 'Volume I renamed', 'ocr_decode': 'greedy'},
                         headers=ANNOTATOR).status_code == 200
        assert conn.execute("SELECT name FROM jobs WHERE id = 'j-text'").fetchone()[0] == 'Volume I renamed'

        assert api.patch('/api/jobs/j-text', json={'group_id': 2}, headers=ANNOTATOR).status_code == 403
        assert api.patch('/api/jobs/j-text', json={'folder_id': 1}, headers=ANNOTATOR).status_code == 403
        assert api.patch('/api/jobs/j-text', json={'checked': True}, headers=VIEWER).status_code == 403
        assert api.patch('/api/jobs/j-text', json={'checked': True}, headers=ANNOTATOR).status_code == 200
        assert api.patch('/api/bulk/group', json={'job_ids': ['j-text'], 'group_id': 2},
                         headers=ANNOTATOR).status_code in (400, 403)
        assert conn.execute("SELECT group_id FROM jobs WHERE id = 'j-text'").fetchone()[0] == 1

    def test_annotator_can_export_text_and_map_maskset_while_viewer_is_refused(self, stack):
        api, _ = stack
        assert api.get('/api/jobs/j-text/export', headers=ANNOTATOR).status_code == 200
        assert api.get('/api/jobs/j-text/export', headers=VIEWER).status_code == 403
        assert api.get('/api/jobs/j-map/maskset', headers=ANNOTATOR).status_code == 200
        assert api.get('/api/jobs/j-map/maskset', headers=VIEWER).status_code == 403

    def test_annotator_can_set_test_pages_page_types_layout_classes_and_documents(self, stack):
        api, _ = stack
        assert api.post('/api/jobs/j-text/test-pages', json={'page_ids': [1], 'test': True},
                        headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/pages/type', json={'page_ids': [1], 'type_id': 2},
                        headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/layout-classes', json={'name': 'Marginalia', 'role': 'content'},
                        headers=ANNOTATOR).status_code == 201
        assert api.post('/api/jobs/j-text/documents',
                        files=[('files', ('doc1.txt', b'First line\nSecond line\n', 'text/plain'))],
                        headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/reference/cut', headers=ANNOTATOR).status_code == 200
        assert api.delete('/api/jobs/j-text/documents/doc1', headers=ANNOTATOR).status_code == 200

    def test_annotator_can_cancel_run_and_manage_llm_readings(self, stack):
        api, conn = stack
        conn.execute("UPDATE jobs SET status = 'queued' WHERE id = 'j-text'")
        conn.commit()
        assert api.post('/api/jobs/j-text/cancel', headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/llm/read', json={'model_ids': [1]}, headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/llm/cancel', json={}, headers=ANNOTATOR).status_code == 200
        assert api.get('/api/jobs/j-text/llm/settle', headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/llm/settle', headers=ANNOTATOR).status_code == 200
        assert api.delete('/api/jobs/j-text/llm/readings', headers=ANNOTATOR).status_code == 200

    def test_annotator_can_run_evaluation_and_check(self, stack):
        api, conn = stack
        conn.execute('UPDATE lines SET checked = 1 WHERE id = 1')
        conn.commit()
        assert api.post('/api/evaluations', json={'model_id': 1, 'job_ids': ['j-text']},
                        headers=ANNOTATOR).status_code == 200
        assert api.post('/api/jobs/j-text/checks', json={'model_id': 1},
                        headers=ANNOTATOR).status_code == 200

    def test_manager_only_actions_stay_refused_for_annotators_and_reviewers(self, stack):
        api, _ = stack
        for headers in (ANNOTATOR, REVIEWER):
            assert api.delete('/api/jobs/j-text', headers=headers).status_code == 403
            assert api.patch('/api/jobs/j-text/pages', json={'page_ids': [1], 'deleted': True},
                             headers=headers).status_code == 403
            assert api.put('/api/jobs/j-text/share', json={'usernames': ['ann']}, headers=headers).status_code == 403
            assert api.put('/api/jobs/j-text/assignments', json={'assignee': 'ann', 'page_ids': [1]},
                           headers=headers).status_code == 403
            assert api.put('/api/jobs/j-text/keying', json={'double_keying': True, 'from_empty': False},
                           headers=headers).status_code == 403
            # Every member can create their own new workspace.
            assert api.delete('/api/groups/1', headers=headers).status_code == 403


class TestRerunAndCheckedLineProtection:
    def test_annotator_can_rerun_when_no_checked_lines_are_discarded(self, stack):
        api, conn = stack
        # Re-OCR unchecked works even with checked lines present.
        conn.execute('UPDATE lines SET checked = 1 WHERE id = 2')
        conn.commit()
        assert api.post('/api/jobs/j-text/reocr', json={'scope': 'unchecked'}, headers=ANNOTATOR).status_code == 200
        conn.execute("UPDATE jobs SET status = 'done' WHERE id = 'j-text'")
        conn.commit()
        assert api.post('/api/jobs/j-text/rerun', json={'from_phase': 'ocr', 'keep_checked': True},
                        headers=ANNOTATOR).status_code == 200
        conn.execute("UPDATE jobs SET status = 'done' WHERE id = 'j-text'")
        # Page 2 has no checked lines: annotator can run layout/lines/ocr on page 2.
        conn.commit()
        assert api.post('/api/pages/2/run', json={'phase': 'lines'}, headers=ANNOTATOR).status_code == 200

    def test_annotator_cannot_discard_checked_lines_on_rerun_page_run_or_line_reocr(self, stack):
        api, conn = stack
        conn.execute('UPDATE lines SET checked = 1 WHERE id = 1')
        conn.execute('UPDATE elements SET lines_bbox = NULL WHERE id = 1')
        conn.commit()

        assert api.post('/api/jobs/j-text/rerun', json={'from_phase': 'ocr', 'keep_checked': False},
                        headers=ANNOTATOR).status_code == 403
        assert api.post('/api/jobs/j-text/rerun', json={'from_phase': 'lines', 'keep_checked': False},
                        headers=ANNOTATOR).status_code == 403
        assert api.post('/api/jobs/j-text/rerun', json={'from_phase': 'layout'},
                        headers=ANNOTATOR).status_code == 403
        assert api.post('/api/pages/1/run', json={'phase': 'layout'}, headers=ANNOTATOR).status_code == 403
        assert api.post('/api/pages/1/run', json={'phase': 'lines', 'keep_checked': False},
                        headers=ANNOTATOR).status_code == 403
        assert api.post('/api/jobs/j-text/pages/run', json={'phase': 'lines', 'page_ids': [1], 'keep_checked': False},
                        headers=ANNOTATOR).status_code == 403
        # Single-line re-OCR stays Annotator and up (and unchecks an uncorrected checked line).
        assert api.post('/api/lines/2/reocr', headers=ANNOTATOR).status_code == 200
        # Manager can still discard checked lines.
        assert api.post('/api/jobs/j-text/rerun', json={'from_phase': 'ocr', 'keep_checked': False},
                        headers=MANAGER).status_code == 200


    @pytest.mark.parametrize('path, body', [
        ('/api/jobs/j-text/rerun', {'from_phase': 'lines'}),
        ('/api/jobs/j-text/redetect', None),
        ('/api/pages/1/run', {'phase': 'lines'}),
        ('/api/jobs/j-text/pages/run', {'phase': 'lines', 'page_ids': [1]}),
    ])
    def test_annotator_may_detect_lines_again_where_the_checked_ones_are_kept(self, stack, path, body):
        """Line detection keeps a checked line unless told to replace it (decision 394), so
        nothing an Annotator may not discard is at stake."""
        api, conn = stack
        conn.execute('UPDATE lines SET checked = 1 WHERE id = 1')
        conn.execute('UPDATE elements SET lines_bbox = NULL WHERE id = 1')
        conn.commit()

        response = api.post(path, json=body, headers=ANNOTATOR)

        assert response.status_code == 200, response.text
        assert tuple(conn.execute('SELECT deleted, checked FROM lines WHERE id = 1').fetchone()) == (0, 1)


class TestRunAndPageRevertPermissions:
    def _make_run(self, conn, started_by: str, line_id: int, new_text: str, check_before: bool = False):
        if check_before:
            conn.execute('UPDATE lines SET checked = 1 WHERE id = ?', (line_id,))
        store.ensure_origin(conn, 'line', line_id, f'system:rerun@{started_by}')
        since = store.begin_span(conn)
        conn.execute('UPDATE lines SET text = ?, checked = 0 WHERE id = ?', (new_text, line_id))
        store.log_line(conn, line_id, f'system:rerun@{started_by}', 'update')
        conn.execute("UPDATE jobs SET status = 'queued' WHERE id = 'j-text'")
        store.note_run(conn, 'j-text', started_by, 'rerun:ocr', since)
        run_id = conn.execute("SELECT run_id FROM jobs WHERE id = 'j-text'").fetchone()[0]
        conn.execute("UPDATE runs SET status = 'done' WHERE id = ?", (run_id,))
        conn.execute("UPDATE jobs SET status = 'done' WHERE id = 'j-text'")
        conn.commit()
        return run_id

    def test_annotator_can_revert_own_run_without_checked_changes_but_not_others_or_checked(self, stack):
        api, conn = stack
        own_run = self._make_run(conn, 'ann', 1, 'Ann run text')
        other_run = self._make_run(conn, 'max', 2, 'Max run text')
        checked_run = self._make_run(conn, 'ann', 3, 'Checked run text', check_before=True)

        # Annotator cannot revert someone else's run.
        assert api.post(f'/api/jobs/j-text/runs/{other_run}/revert', headers=ANNOTATOR).status_code == 403
        # Annotator cannot revert even their own run if reverting restores/changes checked lines.
        assert api.post(f'/api/jobs/j-text/runs/{checked_run}/revert', headers=ANNOTATOR).status_code == 403
        # Annotator CAN revert their own run when no checked lines change.
        res = api.post(f'/api/jobs/j-text/runs/{own_run}/revert', headers=ANNOTATOR)
        assert res.status_code == 200, res.text
        assert conn.execute('SELECT text FROM lines WHERE id = 1').fetchone()[0] == 'First'
        # Manager can revert both others' runs and check-changing runs.
        assert api.post(f'/api/jobs/j-text/runs/{other_run}/revert', headers=MANAGER).status_code == 200
        assert api.post(f'/api/jobs/j-text/runs/{checked_run}/revert', headers=MANAGER).status_code == 200

    def test_page_revert_blocks_machine_revisions_for_non_managers_and_checked_changes_for_annotators(self, stack):
        api, conn = stack
        # Machine revision on line 1.
        store.ensure_origin(conn, 'line', 1, 'model:ocr@v1')
        start = store.revision_mark(conn)
        conn.execute("UPDATE lines SET text = 'Machine' WHERE id = 1")
        store.log_line(conn, 1, 'model:ocr@v1', 'update')
        end = store.revision_mark(conn)
        conn.commit()

        assert api.post('/api/pages/1/revert', json={'from_revision': start, 'to_revision': end, 'direction': 'undo'},
                        headers=ANNOTATOR).status_code == 403
        assert api.post('/api/pages/1/revert', json={'from_revision': start, 'to_revision': end, 'direction': 'undo'},
                        headers=REVIEWER).status_code == 403
        assert api.post('/api/pages/1/revert', json={'from_revision': start, 'to_revision': end, 'direction': 'undo'},
                        headers=MANAGER).status_code == 200

        # Checked-state change via page revert: if someone was demoted to viewer on the dataset,
        # page revert is refused.
        span = api.patch('/api/lines/2', json={'checked': True}, headers=REVIEWER).json()['span']
        conn.execute("INSERT OR REPLACE INTO job_roles (job_id, username, role) VALUES ('j-text', 'rita', 'viewer')")
        conn.commit()
        assert api.post('/api/pages/1/revert',
                        json={'from_revision': span['from'], 'to_revision': span['to'], 'direction': 'undo'},
                        headers=REVIEWER).status_code == 403
        conn.execute("DELETE FROM job_roles WHERE job_id = 'j-text' AND username = 'rita'")
        conn.commit()
        assert api.post('/api/pages/1/revert',
                        json={'from_revision': span['from'], 'to_revision': span['to'], 'direction': 'undo'},
                        headers=REVIEWER).status_code == 200


class TestRightsAndDataUseGuards:
    def test_non_owner_cannot_loosen_restrictive_rights_or_edit_others_data_use(self, stack):
        api, conn = stack
        inc = 'http://rightsstatements.org/vocab/InC/1.0/'
        cc0 = 'http://creativecommons.org/publicdomain/zero/1.0/'
        # Annotator can set rights initially (including making them restrictive).
        assert api.put('/api/jobs/j-text/rights', json={'status': inc}, headers=ANNOTATOR).status_code == 200
        # Non-owner (even a Manager!) cannot loosen InC -> CC0.
        assert api.put('/api/jobs/j-text/rights', json={'status': cc0}, headers=ANNOTATOR).status_code == 403
        assert api.put('/api/jobs/j-text/rights', json={'status': cc0}, headers=MANAGER).status_code == 403
        # Non-owner also cannot override a restrictive dataset status on a page to CC0.
        assert api.put('/api/jobs/j-text/page-rights',
                       json={'page_ids': [1], 'rights': {'status': cc0}}, headers=ANNOTATOR).status_code == 403
        # Owner CAN loosen it.
        assert api.put('/api/jobs/j-text/rights', json={'status': cc0}, headers=OWNER).status_code == 200
        # Page-level restrictive override cannot be cleared back to non-restrictive dataset rights by non-owner.
        assert api.put('/api/jobs/j-text/page-rights',
                       json={'page_ids': [1], 'rights': {'status': inc}}, headers=ANNOTATOR).status_code == 200
        assert api.put('/api/jobs/j-text/page-rights',
                       json={'page_ids': [1], 'rights': None}, headers=ANNOTATOR).status_code == 403
        assert api.put('/api/jobs/j-text/page-rights',
                       json={'page_ids': [1], 'rights': None}, headers=ADMIN).status_code == 200

        # Data-use: annotator can read, cannot write on bob's dataset, CAN write on own dataset.
        assert api.get('/api/jobs/j-text/data-use', headers=ANNOTATOR).status_code == 200
        assert api.put('/api/jobs/j-text/data-use', json={'export': False}, headers=ANNOTATOR).status_code == 403
        assert api.put('/api/jobs/j-text/data-use', json={'export': False}, headers=MANAGER).status_code == 403
        assert api.put('/api/jobs/j-text/data-use', json={'export': False}, headers=OWNER).status_code == 200
        assert api.put('/api/jobs/j-ann/data-use', json={'export': False}, headers=ANNOTATOR).status_code == 200


class TestDatasetScopedLlmRemoval:
    def test_removing_llm_readings_on_one_dataset_leaves_other_dataset_and_shared_read_intact(self, stack):
        api, conn = stack
        # Both j-text (page 1) and j-other (page 3) share content_hash 'shared-hash'.
        conn.execute(
            "INSERT INTO llm_reads (id, content_hash, llm_model_id, model, label, status, raw_text, job_id, requested_by) "
            "VALUES (10, 'shared-hash', 1, 'gpt-test', 'Reader 1', 'done', '[\"First\"]', 'j-text', 'bob')")
        conn.execute("INSERT INTO llm_read_jobs (read_id, job_id) VALUES (10, 'j-text'), (10, 'j-other')")
        candidates.add(conn, 1, 'llm:Reader 1', 'First', line_id=1, order_idx=0, llm_model_id=1)
        candidates.add(conn, 3, 'llm:Reader 1', 'Other', line_id=4, order_idx=0, llm_model_id=1)
        conn.commit()

        # removable() must not leak j-other's existence.
        listed = api.get('/api/jobs/j-text/llm/readings', headers=ANNOTATOR).json()['models']
        assert listed == [{'id': 1, 'label': 'Reader 1', 'readings': 1, 'other_datasets': 0}]

        # Removing on j-text removes j-text's candidates and link, leaving j-other's untouched.
        res = api.delete('/api/jobs/j-text/llm/readings', headers=ANNOTATOR)
        assert res.status_code == 200, res.text
        assert res.json() == {'readings': 1}
        assert conn.execute("SELECT COUNT(*) FROM candidates WHERE page_id = 1 AND source = 'llm'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM candidates WHERE page_id = 3 AND source = 'llm'").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM llm_reads WHERE id = 10").fetchone()[0] == 1
        assert [r[0] for r in conn.execute('SELECT job_id FROM llm_read_jobs WHERE read_id = 10')] == ['j-other']

        # Once j-other also removes its readings, the shared llm_reads row is cleaned up.
        assert api.delete('/api/jobs/j-other/llm/readings', headers=ANNOTATOR).status_code == 200
        assert conn.execute("SELECT COUNT(*) FROM llm_reads WHERE id = 10").fetchone()[0] == 0
