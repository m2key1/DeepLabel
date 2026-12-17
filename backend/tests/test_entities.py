"""Entities mode (#38): templates, dataset classes, cross-line spans, offset realignment
on text edits, LLM pre-tagging, and TEI / JSON / BIO exports."""
import json
import xml.etree.ElementTree as ET

import pytest
from fastapi.testclient import TestClient

from app import llm_client, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}
VIEWER = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'vic', 'X-Auth-Role': 'viewer'}


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
    monkeypatch.setattr('app.config.LLM_SECRET_KEY', 'test-key')
    conn = store.connect(tmp_path / 'app.db')
    conn.executescript("""
        INSERT INTO jobs (id, name, owner, status) VALUES ('j1', 'Letters 1848', 'alice', 'done');
        INSERT INTO pages (id, job_id, idx, filename, source_file, status)
            VALUES (1, 'j1', 0, 'p01.png', '/tmp/p01.png', 'done');
        INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind)
            VALUES (1, 1, 0, 'Paragraph', '[0,0,100,100]', 'content');
        INSERT INTO lines (id, element_id, order_idx, polygon, text, corrected_text, checked) VALUES
            (1, 1, 0, '[[0,0],[10,0],[10,10],[0,10]]', 'Herr Franz von Grill-', 'Herr Franz von Grill-', 1),
            (2, 1, 1, '[[0,10],[10,10],[10,20],[0,20]]', 'parzer schrieb am 12. Mai in Wien.', 'parzer schrieb am 12. Mai in Wien.', 1);
        INSERT INTO llm_connections (id, owner, name, base_url, shared, self_hosted)
            VALUES (1, 'alice', 'Local', 'http://llm/v1', 1, 1);
        INSERT INTO llm_models (id, connection_id, model, label, enabled)
            VALUES (1, 1, 'm1', 'Tagger', 1);
    """)
    conn.commit()
    app.dependency_overrides[get_db] = lambda: conn
    yield TestClient(app), conn
    app.dependency_overrides.clear()
    conn.close()


class TestEntityClassesAndTemplates:
    def test_builtin_tei_template_seeds_dataset_classes_and_supports_editing(self, env):
        client, _ = env
        tpl = client.get('/api/entity-templates', headers=ALICE)
        assert tpl.status_code == 200, tpl.text
        assert len(tpl.json()['templates']) >= 1

        classes = client.get('/api/jobs/j1/entities/classes', headers=ALICE)
        assert classes.status_code == 200, classes.text
        names = [c['name'] for c in classes.json()['classes']]
        assert names == ['persName', 'placeName', 'orgName', 'roleName', 'date', 'term']
        bio = {c['name']: c['bio_label'] for c in classes.json()['classes']}
        assert bio['persName'] == 'PER' and bio['placeName'] == 'LOC' and bio['orgName'] == 'ORG'

        added = client.post('/api/jobs/j1/entities/classes', headers=ALICE, json={
            'name': 'currency', 'tei_tag': 'measure', 'bio_label': 'MONEY', 'color': '#4f46e5', 'shortcut': '7',
        })
        assert added.status_code == 201, added.text
        assert added.json()['bio_label'] == 'MONEY'

        # Viewers cannot mutate classes.
        assert client.post('/api/jobs/j1/entities/classes', headers=VIEWER, json={
            'name': 'nope', 'tei_tag': 'term', 'bio_label': 'NOPE', 'color': '#000000',
        }).status_code == 403


class TestSpansAndRealignment:
    def test_cross_line_span_created_and_survives_unambiguous_and_ambiguous_line_edits(self, env):
        client, _ = env
        classes = {c['name']: c['id'] for c in client.get('/api/jobs/j1/entities/classes', headers=ALICE).json()['classes']}

        # Cross-line span: "Franz von Grill-\nparzer" -> line 1 [5..21], line 2 [0..6]
        created = client.post('/api/pages/1/entities', headers=ALICE, json={
            'class_id': classes['persName'],
            'start_line_id': 1, 'start_offset': 5,
            'end_line_id': 2, 'end_offset': 6,
        })
        assert created.status_code == 201, created.text
        span = created.json()
        assert span['text'] == 'Franz von Grill-\nparzer'
        assert span['needs_review'] is False

        # Single-line span on line 2: "Wien" -> [29..33]
        wien = client.post('/api/pages/1/entities', headers=ALICE, json={
            'class_id': classes['placeName'],
            'start_line_id': 2, 'start_offset': 29,
            'end_line_id': 2, 'end_offset': 33,
        }).json()
        assert wien['text'] == 'Wien'

        # Unambiguous edit BEFORE "Wien" on line 2 ("12. Mai" -> "12. Mai 1848") shifts Wien by +5 without flagging.
        res = client.patch('/api/lines/2', headers=ALICE, json={
            'corrected_text': 'parzer schrieb am 12. Mai 1848 in Wien.',
        })
        assert res.status_code == 200, res.text
        listed = {e['id']: e for e in client.get('/api/jobs/j1/entities', headers=ALICE).json()['entities']}
        assert listed[wien['id']]['start_offset'] == 34
        assert listed[wien['id']]['end_offset'] == 38
        assert listed[wien['id']]['text'] == 'Wien'
        assert listed[wien['id']]['needs_review'] is False
        # Cross-line span end [0..6) on line 2 was also untouched!
        assert listed[span['id']]['end_offset'] == 6
        assert listed[span['id']]['needs_review'] is False

        # Ambiguous edit INSIDE "Wien" -> "Vienna" flags needs_review instead of dropping it!
        client.patch('/api/lines/2', headers=ALICE, json={
            'corrected_text': 'parzer schrieb am 12. Mai 1848 in Vienna.',
        })
        listed2 = {e['id']: e for e in client.get('/api/jobs/j1/entities', headers=ALICE).json()['entities']}
        assert wien['id'] in listed2
        assert listed2[wien['id']]['needs_review'] is True

        # Confirming clears needs_review.
        confirmed = client.patch(f"/api/entities/{wien['id']}", headers=ALICE,
                                 json={'checked': True, 'needs_review': False}).json()
        assert confirmed['needs_review'] is False and confirmed['checked'] is True


class TestPretagAndExports:
    def test_llm_pretag_proposes_confirmable_spans_and_exports_tei_json_bio(self, env, monkeypatch):
        client, _ = env
        answer = json.dumps([
            {'class': 'persName', 'start_line': 0, 'end_line': 1, 'text': 'Franz von Grill-\nparzer'},
            {'class': 'date', 'start_line': 1, 'end_line': 1, 'text': '12. Mai'},
            {'class': 'placeName', 'start_line': 1, 'end_line': 1, 'text': 'Wien'},
        ])
        monkeypatch.setattr(
            llm_client, 'complete_text',
            lambda *a, **k: {'text': answer, 'prompt_tokens': 10, 'completion_tokens': 10})

        pre = client.post('/api/pages/1/entities/pretag', headers=ALICE, json={'model_id': 1})
        assert pre.status_code == 200, pre.text
        created = pre.json()['entities']
        assert len(created) == 3
        assert all(e['source'] == 'llm' and e['checked'] is False for e in created)

        # Confirm one LLM tag.
        first_id = created[0]['id']
        conf = client.patch(f'/api/entities/{first_id}', headers=ALICE, json={'checked': True})
        assert conf.status_code == 200 and conf.json()['checked'] is True

        # TEI XML export is well-formed and contains inline TEI tags.
        tei = client.get('/api/jobs/j1/entities/export?format=tei', headers=ALICE)
        assert tei.status_code == 200, tei.text
        root = ET.fromstring(tei.text)
        xml_str = tei.text
        assert '<persName' in xml_str and '<placeName' in xml_str and '<date' in xml_str
        assert root.tag.endswith('TEI')

        # JSON export carries line IDs and character offsets.
        js = client.get('/api/jobs/j1/entities/export?format=json', headers=ALICE)
        assert js.status_code == 200, js.text
        payload = js.json()
        assert len(payload['pages'][0]['entities']) == 3
        assert payload['pages'][0]['entities'][0]['start_line_id'] == 1

        # BIO export produces B-/I-/O tags, continuing B-PER -> I-PER across the line break.
        bio = client.get('/api/jobs/j1/entities/export?format=bio', headers=ALICE)
        assert bio.status_code == 200, bio.text
        lines = [ln for ln in bio.text.splitlines() if ln and not ln.startswith('#')]
        pairs = [tuple(ln.split('\t')) for ln in lines]
        assert ('Franz', 'B-PER') in pairs
        assert ('parzer', 'I-PER') in pairs
        assert ('Wien', 'B-LOC') in pairs or ('Wien.', 'B-LOC') in pairs
