import io
import json
import math
import struct
import subprocess
import urllib.error
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import (backend_client, config, evaluator, export, formats, imports, ingest, main, map_export,
                   ocr_phase, pdf, preflight, recognize_async, renditions, scoring, store, tunables)
from app.deps import get_db


@pytest.fixture
def conn(tmp_path):
    c = store.connect(tmp_path / 'test.db')
    yield c
    c.close()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'FRONTEND_SECRET', 'test-secret')
    db = tmp_path / 'test.db'
    c = store.connect(db)
    c.close()

    def override():
        connection = store.connect(db)
        try:
            yield connection
        finally:
            connection.close()

    main.app.dependency_overrides[get_db] = override
    try:
        yield TestClient(main.app, headers={
            'X-Frontend-Secret': 'test-secret', 'X-Auth-User': 'eva', 'X-Auth-Role': 'admin',
        }), db
    finally:
        main.app.dependency_overrides.clear()


def test_ocr_phase_crops_from_full_page_not_element_bbox(conn, tmp_path):
    img = Image.new('RGB', (200, 200), (255, 255, 255))
    # Paint a red band directly above the element's top edge (y=40..50) where 12% linecrop padding reaches.
    for y in range(40, 50):
        for x in range(20, 180):
            img.putpixel((x, y), (220, 30, 30))
    scan = tmp_path / 'page.png'
    img.save(scan)

    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'page.png', ?, 'lines_done', 200, 200)", (str(scan),))
    # Element starts at y=0.25 (y=50px); line sits flush at the top of the element (y=50..90px).
    conn.execute(
        "INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
        "VALUES (1, 1, 0, 'Paragraph', ?, 'content')",
        (json.dumps([0.1, 0.25, 0.9, 0.6]),))
    conn.execute(
        "INSERT INTO lines (id, element_id, order_idx, polygon) VALUES (1, 1, 0, ?)",
        (json.dumps([[0.15, 0.25], [0.85, 0.25], [0.85, 0.45], [0.15, 0.45]]),))
    conn.commit()

    seen = []

    def fake_read(crops, contexts):
        seen.extend(crops)
        return ['hello'] * len(crops), [0.99] * len(crops), [None] * len(crops)

    ocr_phase.run(conn, 'j1', fake_read, 'model:ocr', None, chunk_lines=16)

    assert len(seen) == 1
    top_pixel = seen[0].getpixel((seen[0].width // 2, 0))
    # If cropped from element bbox first, the padded top row is black (0, 0, 0) instead of red.
    assert top_pixel[0] > 180 and top_pixel[1] < 60, f'expected page pixels in top padding, got {top_pixel}'


def test_ocr_phase_marks_zero_line_pages_done(conn, tmp_path):
    scan = tmp_path / 'blank.png'
    Image.new('RGB', (100, 100), (255, 255, 255)).save(scan)
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Blank', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'blank.png', ?, 'lines_done', 100, 100)", (str(scan),))
    conn.commit()

    ocr_phase.run(conn, 'j1', lambda c, ctx: ([], [], []), 'model:ocr', None, chunk_lines=16)

    status = conn.execute('SELECT status FROM pages WHERE id = 1').fetchone()['status']
    assert status == 'done'


def test_licenced_tei_round_trip_preserves_classes_and_checked(conn):
    conn.execute(
        "INSERT INTO jobs (id, name, owner, transcription_licence) VALUES ('j1', 'Chronik', 'eva', 'CC0-1.0')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 1000, 1000)")
    conn.execute(
        "INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
        "VALUES (1, 1, 0, 'Header', '[0.1,0.1,0.9,0.3]', 'content')")
    conn.execute(
        "INSERT INTO lines (id, element_id, order_idx, polygon, text, checked) "
        "VALUES (1, 1, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]]', 'Wien 1890', 1)")
    conn.commit()

    data = export.collect_job(conn, 'j1')
    xml_bytes = formats.tei(data).encode('utf-8')
    [parsed] = imports.parse_tei(xml_bytes)

    assert parsed['regions'][0]['class_name'] == 'Header'
    assert parsed['regions'][0]['lines'][0].get('checked') is True


def test_in_reading_order_tolerates_regions_without_order():
    regions = [{'class_name': 'A', 'order': 2}, {'class_name': 'B'}]
    ordered = imports._in_reading_order(regions)
    assert len(ordered) == 2


def test_expand_zip_enforces_actual_inflated_bytes_and_cleans_up(tmp_path, monkeypatch):
    uploads = tmp_path / 'uploads'
    uploads.mkdir()
    zip_path = uploads / '00000_bomb.zip'
    img1 = io.BytesIO()
    Image.new('RGB', (20, 20), (10, 20, 30)).save(img1, format='PNG')
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('001.png', img1.getvalue())
        zf.writestr('002.png', b'A' * 50_000)

    # Simulate a lying zip index where require_zip_within_limit saw small declared sizes,
    # while actual inflated extraction exceeds MAX_ZIP_EXTRACT_GB.
    monkeypatch.setattr(ingest, 'require_zip_within_limit', lambda archive: None)
    monkeypatch.setattr(config, 'MAX_ZIP_EXTRACT_GB', 0.00001)  # 10 KB limit
    with pytest.raises(ingest.UploadTooLarge):
        ingest._expand_zip('j1', zip_path, '00000', config.INGEST_EXTENSIONS)

    leftovers = [p for p in uploads.iterdir() if p != zip_path]
    assert leftovers == []


def test_export_and_import_preserve_duplicate_filenames(conn, tmp_path):
    scan1 = tmp_path / 's1.png'
    scan2 = tmp_path / 's2.png'
    Image.new('RGB', (40, 40), (255, 0, 0)).save(scan1)
    Image.new('RGB', (40, 40), (0, 0, 255)).save(scan2)

    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Dupes', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, '0001.png', ?, 'done', 40, 40)", (str(scan1),))
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (2, 'j1', 1, '0001.png', ?, 'done', 40, 40)", (str(scan2),))
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (3, 'j1', 2, 'pending.png', '/missing.png', 'queued', NULL, NULL)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (2, 2, 0, 'Paragraph', '[0,0,1,1]', 'content')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) "
                 "VALUES (1, 1, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'first')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) "
                 "VALUES (2, 2, 0, '[[0,0],[1,0],[1,1],[0,1]]', 'second')")
    conn.commit()

    data = export.collect_job(conn, 'j1')
    # Standard XML export must omit un-ingested pages with NULL dimensions.
    page_xmls = export.standard_files(data, 'page')
    assert len(page_xmls) == 2
    assert all('None' not in xml for xml in page_xmls.values())

    buf = io.BytesIO()
    export.write_archive(conn, data, export.deeplabel_files(data), buf)
    buf.seek(0)
    with zipfile.ZipFile(buf) as zf:
        img_entries = [n for n in zf.namelist() if n.startswith('images/')]
        assert len(img_entries) == 2
        assert zf.read(img_entries[0]) != zf.read(img_entries[1])


def test_preflight_layout_holdout_includes_valid_job_classes(conn, tmp_path):
    scan1 = tmp_path / 'a.png'
    scan2 = tmp_path / 'b.png'
    Image.new('RGB', (100, 100)).save(scan1)
    Image.new('RGB', (100, 100)).save(scan2)

    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('train_j', 'Train', 'eva')")
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('val_j', 'Val', 'eva')")
    conn.execute(
        "INSERT INTO job_layout_classes (job_id, class_id, name, color, role, position) "
        "VALUES ('train_j', 1, 'Paragraph', '#111111', 'content', 0)")
    conn.execute(
        "INSERT INTO job_layout_classes (job_id, class_id, name, color, role, position) "
        "VALUES ('val_j', 1, 'Paragraph', '#111111', 'content', 0), "
        "('val_j', 2, 'Marginalia', '#222222', 'content', 1)")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height, layout_checked, content_hash) "
        "VALUES (1, 'train_j', 0, 'a.png', ?, 'done', 100, 100, 1, 'ha')", (str(scan1),))
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height, layout_checked, content_hash) "
        "VALUES (2, 'val_j', 0, 'b.png', ?, 'done', 100, 100, 1, 'hb')", (str(scan2),))
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0.1,0.1,0.5,0.5]', 'content')")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (2, 2, 0, 'Marginalia', '[0.1,0.1,0.5,0.5]', 'content')")
    conn.commit()

    request = {'task': 'layout', 'dataset_job_ids': ['train_j'], 'valid_job_ids': ['val_j'],
               'split_strategy': 'holdout'}
    tally = preflight.Tally()
    classes, _findings = preflight._layout_classes(conn, request, tally)
    by_name = {c['name']: c for c in classes}
    assert by_name['Marginalia']['val'] == 1
    assert 'split_only' in by_name['Marginalia']['flags']


def test_preflight_settings_uses_effective_batch_for_manual_grad_accum(conn, monkeypatch):
    monkeypatch.setattr(preflight.trainer, 'run_scaling', lambda *a, **kw: {
        'batch_size': 8, 'grad_accum_steps': None, 'lr_scale': None, 'effective_batch': 32,
    })
    monkeypatch.setattr(preflight, '_declared', lambda *a, **kw: {'default_epochs': 10})
    settings = preflight._settings(conn, {'task': 'ocr', 'target': 'local', 'hyperparams': {'grad_accum': 4}}, 64)
    assert settings['steps_per_epoch'] == 2


def test_preflight_binned_bounds_memory_per_bin():
    binned = preflight.Binned({'height': [10, 50]})
    for i in range(200, 0, -1):
        binned.add({'line_id': i}, {'height': 25})
    dist = binned.distribution('height')
    middle = dist['bins'][1]
    assert middle['n'] == 200
    assert [e['line_id'] for e in middle['examples']] == list(range(1, preflight.LINES_PER_BIN + 1))
    assert len(binned.members['height'][1]) <= preflight.LINES_PER_BIN


def test_tunables_rejects_nan_and_infinity():
    knobs = (tunables.Tunable(key='lr', label='LR', group='opt', kind='float', help='lr', above=0.0),)
    with pytest.raises(tunables.TunableError):
        tunables.validate({'lr': float('nan')}, knobs)
    with pytest.raises(tunables.TunableError):
        tunables.validate({'lr': float('inf')}, knobs)


def test_corpus_scores_normalizes_unicode_to_nfc():
    cer, wer = scoring.corpus_scores(['cafe\u0301'], ['caf\u00e9'])
    assert cer == 0.0 and wer == 0.0


def test_pdf_guards_timeout_malformed_image_row_and_zero_page_size(tmp_path, monkeypatch):
    def fake_timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired(cmd=args[0], timeout=kwargs.get('timeout', 1))

    monkeypatch.setattr(pdf.subprocess, 'run', fake_timeout)
    with pytest.raises(pdf.PdfError, match='timed out'):
        pdf._run(['pdfinfo', tmp_path / 'x.pdf'])

    malformed = (
        'page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n'
        '--------------------------------------------------------------------------------------------\n'
        '   1     0 image    1000  1500  rgb     3   8  jpeg   no         7  0   bad   300 100K  10%\n'
    )
    monkeypatch.setattr(pdf, '_run', lambda argv: malformed)
    assert pdf._image_rows(tmp_path / 'x.pdf') == {}

    spec = pdf._classify(1, (0.0, 0.0, 0), [{'type': 'image', 'width': 100, 'height': 100,
                                              'enc': 'jpeg', 'x_ppi': 300.0, 'y_ppi': 300.0}])
    assert spec.mode == 'render'


def test_merge_lines_and_elements_reject_duplicate_ids(client):
    api, db = client
    conn = store.connect(db)
    conn.execute("INSERT INTO jobs (id, name, owner) VALUES ('j1', 'Book', 'eva')")
    conn.execute(
        "INSERT INTO pages (id, job_id, idx, filename, source_file, status, width, height) "
        "VALUES (1, 'j1', 0, 'p1.png', '/p1.png', 'done', 100, 100)")
    conn.execute("INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) "
                 "VALUES (1, 1, 0, 'Paragraph', '[0.1,0.1,0.9,0.5]', 'content')")
    conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text, checked) "
                 "VALUES (1, 1, 0, '[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]]', 'keep me', 1)")
    conn.commit()
    conn.close()

    r_line = api.post('/api/lines/merge', json={'ids': [1, 1]})
    assert r_line.status_code == 400
    r_el = api.post('/api/elements/merge', json={'ids': [1, 1]})
    assert r_el.status_code == 400

    conn = store.connect(db)
    line = conn.execute('SELECT text, checked FROM lines WHERE id = 1').fetchone()
    conn.close()
    assert (line['text'], line['checked']) == ('keep me', 1)


def test_model_usage_handles_map_segmentation_model(client):
    api, db = client
    conn = store.connect(db)
    mid = conn.execute(
        "INSERT INTO models (task, name, checkpoint, is_default) VALUES ('map_segmentation', 'MapModel', '/m.ckpt', 1)"
    ).lastrowid
    conn.commit()
    conn.close()

    resp = api.get(f'/api/models/{mid}/usage')
    assert resp.status_code == 200
    assert resp.json() == {'datasets': 0, 'pinned': 0, 'by_default': 0}


def test_recognize_async_place_handles_missing_row(conn):
    row = {'id': 'abc123', 'status': 'queued', 'files': 1, 'files_done': 0,
           'created_at': '2026-01-01 00:00:00', 'started_at': None, 'finished_at': None, 'error': None}
    state = recognize_async._public(conn, row)
    assert state['id'] == 'abc123'
    assert 'place' not in state


def test_backend_client_download_unlinks_part_on_error(tmp_path, monkeypatch):
    class FailingResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self, n):
            raise urllib.error.URLError('connection reset')

    monkeypatch.setattr(backend_client.urllib.request, 'urlopen', lambda *a, **kw: FailingResponse())
    backend = SimpleNamespace(url='http://example.invalid', secret='s', name='stub')
    training = backend_client.Training(backend_client.BackendClient(backend), 't1')
    target = tmp_path / 'model.ckpt'
    with pytest.raises(urllib.error.URLError):
        training.download('model.ckpt', target, '0' * 64)
    assert not (tmp_path / 'model.ckpt.part').exists()


def test_evaluator_reaps_subprocess_when_deleted_mid_spawn(conn, tmp_path, monkeypatch):
    conn.execute("INSERT INTO models (id, task, name, checkpoint, is_default) VALUES (1, 'ocr', 'M', '/m.ckpt', 1)")
    conn.execute("INSERT INTO evaluations (id, model_id, source, status) VALUES (1, 1, '{}', 'queued')")
    conn.commit()

    waited = []
    stopped = []

    class FakeProc:
        pid = 999999
        returncode = -15

        def wait(self, timeout=None):
            waited.append(True)
            return -15

    def fake_spawn(c, ev):
        # Simulate the evaluation row being deleted while the runner is spawning.
        c.execute('DELETE FROM evaluations WHERE id = 1')
        c.commit()
        return FakeProc()

    monkeypatch.setattr(evaluator, '_spawn', fake_spawn)
    monkeypatch.setattr(evaluator, '_stop', lambda pid: stopped.append(pid))
    monkeypatch.setattr(evaluator, 'memory_ceiling', lambda: None)

    evaluator.run_local(conn, 1)
    assert stopped == [999999]
    assert waited


def test_renditions_write_tiles_cleans_partial_on_error(tmp_path, monkeypatch):
    img = Image.new('RGB', (300, 300), (200, 200, 200))
    renditions.write_tiles(img, tmp_path, 1)
    final = renditions.tiles_dir(tmp_path, 1)
    assert (final / 'image.dzi').is_file()

    def boom(*args, **kwargs):
        raise OSError('disk full')

    monkeypatch.setattr(renditions, 'descriptor', boom)
    with pytest.raises(OSError):
        renditions.write_tiles(img, tmp_path, 1)

    assert not final.with_name(final.name + '.partial').exists()
    assert (final / 'image.dzi').is_file()
