"""Entities mode (#38): templates, dataset classes, cross-line spans, offset realignment
on text edits, LLM pre-tagging, and TEI / JSON / BIO exports."""
import json
import xml.etree.ElementTree as ET

import pytest
from fastapi.testclient import TestClient

from app import entities, llm_client, store
from app.deps import get_db
from app.main import app

SECRET = 'test-secret'
ALICE = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'alice', 'X-Auth-Role': 'member'}
VIEWER = {'X-Frontend-Secret': SECRET, 'X-Auth-User': 'vic', 'X-Auth-Role': 'viewer'}


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr('app.config.FRONTEND_SECRET', SECRET)
    monkeypatch.setattr('app.config.ENABLE_LLM_OCR', True)
    monkeypatch.setattr('app.config.LLM_SECRET_KEY', 'passphrase-for-tests-of-32-characters')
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
    def test_a_key_tags_one_class_of_the_dataset(self, env):
        client, conn = env
        url = '/api/jobs/j1/entities/classes'
        client.get(url, headers=ALICE)

        taken = client.post(url, json={'name': 'ship', 'bio_label': 'SHIP', 'shortcut': '2'}, headers=ALICE)
        assert (taken.status_code, taken.json()['detail']) == (409, 'the key "2" already tags placeName')
        made = client.post(url, json={'name': 'ship', 'bio_label': 'SHIP', 'shortcut': 's'}, headers=ALICE).json()
        assert made['shortcut'] == 's'
        assert client.post(url, json={'name': 'saint', 'bio_label': 'SAINT', 'shortcut': 'S'},
                           headers=ALICE).status_code == 409

        mine = f"{url}/{made['id']}"
        assert client.patch(mine, json={'shortcut': '1'}, headers=ALICE).status_code == 409
        assert client.patch(mine, json={'shortcut': 'S'}, headers=ALICE).json()['shortcut'] == 'S'
        # Two without a key do not meet, and a pair from before the rule can still be renamed.
        assert client.post(url, json={'name': 'saint', 'bio_label': 'SAINT'}, headers=ALICE).status_code == 201
        assert client.post(url, json={'name': 'coin', 'bio_label': 'COIN'}, headers=ALICE).status_code == 201
        conn.execute("UPDATE job_entity_classes SET shortcut = '1' WHERE name = 'ship'")
        conn.commit()
        assert client.patch(mine, json={'name': 'vessel'}, headers=ALICE).json()['name'] == 'vessel'

    def test_a_template_leaves_the_keys_already_in_use(self, env):
        client, conn = env
        conn.execute("INSERT INTO job_entity_classes (job_id, name, tei_tag, bio_label, color, shortcut, order_idx) "
                     "VALUES ('j1', 'ship', 'ship', 'SHIP', '#2563eb', '2', 0)")
        entities.copy_template_into_job(conn, 'j1', entities.seed_builtin_template(conn))

        assert {r['name']: r['shortcut'] for r in conn.execute('SELECT name, shortcut FROM job_entity_classes')} == {
            'ship': '2', 'persName': '1', 'placeName': '', 'orgName': '3', 'roleName': '4', 'date': '5', 'term': '6'}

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

        # The exports hold confirmed tags only.
        for entity in created[1:]:
            client.patch(f"/api/entities/{entity['id']}", headers=ALICE, json={'checked': True})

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


def _classes(client):
    return {c['name']: c['id'] for c in client.get('/api/jobs/j1/entities/classes', headers=ALICE).json()['classes']}


def _tag(client, class_name, start, end, line=2, end_line=None, **extra):
    return client.post('/api/pages/1/entities', headers=ALICE, json={
        'class_id': _classes(client)[class_name], 'start_line_id': line, 'start_offset': start,
        'end_line_id': end_line or line, 'end_offset': end, **extra})


def _listed(client):
    return client.get('/api/jobs/j1/entities?page_id=1', headers=ALICE).json()['entities']


def _export(client, fmt):
    res = client.get(f'/api/jobs/j1/entities/export?format={fmt}', headers=ALICE)
    assert res.status_code == 200, res.text
    return res.text


def _write(conn, line_id, text, column='corrected_text'):
    """A line's text changed as the runners do it: in the table, past the line route."""
    conn.execute(f'UPDATE lines SET {column} = ? WHERE id = ?', (text, line_id))
    conn.commit()


def _place(entity):
    return entity['start_line_id'], entity['start_offset'], entity['end_line_id'], entity['end_offset']


class TestTagsFollowTheirText:
    def test_a_new_reading_moves_the_tag_with_its_word(self, env):
        client, conn = env
        assert _tag(client, 'placeName', 29, 33).json()['text'] == 'Wien'
        _write(conn, 2, 'Der parzer schrieb am 12. Mai in Wien.')
        [tag] = _listed(client)
        assert (_place(tag), tag['text'], tag['needs_review'], tag['placed']) == ((2, 33, 2, 37), 'Wien', False, True)
        assert '<placeName>Wien</placeName>' in _export(client, 'tei')

    def test_a_new_reading_without_the_word_flags_the_tag_until_it_is_confirmed(self, env):
        client, conn = env
        tag_id = _tag(client, 'placeName', 29, 33).json()['id']
        _write(conn, 2, 'parzer schrieb am 12. Mai in Wicn.')
        [tag] = _listed(client)
        assert (tag['text'], tag['text_snapshot'], tag['needs_review']) == ('Wicn', 'Wien', True)
        assert '<placeName>' not in _export(client, 'tei')
        confirmed = client.patch(f'/api/entities/{tag_id}', headers=ALICE, json={'checked': True, 'needs_review': False})
        assert confirmed.status_code == 200, confirmed.text
        [tag] = _listed(client)
        assert (tag['text'], tag['text_snapshot'], tag['needs_review']) == ('Wicn', 'Wicn', False)
        assert '<placeName>Wicn</placeName>' in _export(client, 'tei')

    def test_a_word_read_wrong_does_not_send_its_tag_to_the_same_word_tagged_elsewhere(self, env):
        client, conn = env
        _write(conn, 2, 'von Wien nach Wien.')
        _tag(client, 'placeName', 4, 8)
        _tag(client, 'placeName', 14, 18)
        _write(conn, 2, 'von Wicn nach Wien.')
        assert [(e['start_offset'], e['needs_review']) for e in _listed(client)] == [(4, True), (14, False)]

    def test_a_tag_is_not_moved_into_a_longer_word(self, env):
        client, conn = env
        _tag(client, 'placeName', 29, 33)
        _write(conn, 2, 'Der Wiener schrieb am 12. Mai in Graz.')
        [tag] = _listed(client)
        assert (tag['start_offset'], tag['needs_review']) == (29, True)

    def test_a_tag_whose_line_is_replaced_moves_to_the_only_place_its_word_stands_and_asks(self, env):
        client, conn = env
        _tag(client, 'placeName', 29, 33)
        conn.execute("INSERT INTO lines (id, element_id, order_idx, polygon, text) VALUES (3, 1, 2, '[]', 'in Wien.')")
        conn.execute('UPDATE lines SET deleted = 1 WHERE id = 2')
        conn.commit()
        [tag] = _listed(client)
        assert (_place(tag), tag['placed'], tag['needs_review']) == ((3, 3, 3, 7), True, True)

    def test_a_tag_whose_word_is_gone_stays_listed_and_cannot_be_confirmed(self, env):
        client, _ = env
        tag_id = _tag(client, 'placeName', 29, 33).json()['id']
        assert client.delete('/api/lines/2', headers=ALICE).status_code == 200
        [tag] = _listed(client)
        assert (tag['text'], tag['placed'], tag['needs_review']) == ('Wien', False, True)
        refused = client.patch(f'/api/entities/{tag_id}', headers=ALICE, json={'checked': True, 'needs_review': False})
        assert refused.status_code == 409
        assert refused.json()['detail'] == 'its text is no longer on the page - tag it again or delete it'

    def test_a_merge_keeps_the_tag_and_the_next_reading_finds_it(self, env):
        client, conn = env
        _tag(client, 'placeName', 29, 33)
        assert client.post('/api/lines/merge', headers=ALICE, json={'ids': [1, 2]}).status_code == 200
        [tag] = _listed(client)
        assert (tag['placed'], tag['needs_review']) == (False, True)
        _write(conn, 1, 'Herr Franz schrieb in Wien.', 'text')
        [tag] = _listed(client)
        assert (_place(tag), tag['placed'], tag['needs_review']) == ((1, 22, 1, 26), True, True)

    def test_typing_after_a_new_reading_still_moves_the_tag(self, env):
        client, conn = env
        _tag(client, 'placeName', 29, 33)
        _write(conn, 2, 'Der parzer schrieb am 12. Mai in Wien.')
        client.patch('/api/lines/2', headers=ALICE, json={'corrected_text': 'Der parzer schrieb am 12. Mai 1848 in Wien.'})
        [tag] = _listed(client)
        assert (_place(tag), tag['needs_review']) == ((2, 38, 2, 42), False)


class TestTagging:
    def test_a_tag_on_text_that_changed_meanwhile_is_refused(self, env):
        client, conn = env
        _write(conn, 2, 'Der parzer schrieb am 12. Mai in Wien.')
        stale = _tag(client, 'placeName', 29, 33, text='Wien')
        assert stale.status_code == 409
        assert stale.json()['detail'] == 'the text of this page has changed - select it again'
        assert _listed(client) == []
        assert _tag(client, 'placeName', 33, 37, text='Wien').status_code == 201

    def test_blanks_at_the_ends_are_left_out(self, env):
        client, _ = env
        tag = _tag(client, 'date', 17, 26, text=' 12. Mai ').json()
        assert (tag['text'], _place(tag)) == ('12. Mai', (2, 18, 2, 25))
        assert _tag(client, 'date', 17, 18).status_code == 400

    def test_the_same_tag_twice_is_refused(self, env):
        client, _ = env
        assert _tag(client, 'placeName', 29, 33).status_code == 201
        assert _tag(client, 'placeName', 29, 33).status_code == 409
        assert _tag(client, 'term', 29, 33).status_code == 201


class TestExportsHoldWhatWasConfirmed:
    def test_unconfirmed_proposals_stay_out_of_tei_and_bio_and_are_marked_in_json(self, env, monkeypatch):
        client, _ = env
        monkeypatch.setattr(llm_client, 'complete_text', lambda *a, **k: {'text': json.dumps([
            {'class': 'placeName', 'start_line': 1, 'end_line': 1, 'text': 'Wien'}])})
        [proposal] = client.post('/api/pages/1/entities/pretag', headers=ALICE, json={'model_id': 1}).json()['entities']
        assert '<placeName>' not in _export(client, 'tei')
        assert 'Wien\tO' in _export(client, 'bio')
        [in_json] = json.loads(_export(client, 'json'))['pages'][0]['entities']
        assert (in_json['text'], in_json['checked']) == ('Wien', False)
        client.patch(f"/api/entities/{proposal['id']}", headers=ALICE, json={'checked': True})
        assert '<placeName>Wien</placeName>' in _export(client, 'tei')
        assert 'Wien\tB-LOC' in _export(client, 'bio')

    def test_a_tag_inside_another_is_nested_and_a_crossing_one_named(self, env):
        client, conn = env
        _write(conn, 2, 'Friedrich von Österreich reiste')
        _tag(client, 'persName', 0, 24)
        _tag(client, 'placeName', 14, 24)
        _tag(client, 'term', 14, 31)
        tei = _export(client, 'tei')
        ET.fromstring(tei)
        assert '<persName>Friedrich von <placeName>Österreich</placeName></persName> reiste' in tei
        assert '<!-- left out, as it crosses another tag: term "Österreich reiste" -->' in tei
        assert [ln for ln in _export(client, 'bio').splitlines() if ln.startswith('Österreich')] == ['Österreich\tI-PER']

    def test_the_tei_is_valid_whatever_the_file_name_and_the_text(self, env):
        client, conn = env
        conn.execute("UPDATE pages SET filename = 'a\"b & c.png' WHERE id = 1")
        _write(conn, 2, 'a\x0bb -- <Wien>')
        _tag(client, 'placeName', 8, 12)
        root = ET.fromstring(_export(client, 'tei'))
        ns = '{http://www.tei-c.org/ns/1.0}'
        assert root.find(f'.//{ns}pb').get('facs') == 'a"b & c.png'
        assert root.find(f'.//{ns}placeName').text == 'Wien'
        assert 'ab -- <' in ''.join(root.find(f'.//{ns}body/{ns}p').itertext())

    def test_a_word_with_marks_above_its_letters_is_one_token(self, env):
        client, conn = env
        _write(conn, 2, 'der gu\u0364te mu\u0364ller, \ue4bfnd')
        _tag(client, 'persName', 10, 17)
        tokens = _export(client, 'bio').splitlines()
        assert tokens[-5:] == ['der\tO', 'gu\u0364te\tO', 'mu\u0364ller\tB-PER', ',\tO', '\ue4bfnd\tO']


def test_pretagging_tags_each_repeat_of_a_word_once_and_not_inside_another(env, monkeypatch):
    client, conn = env
    _write(conn, 2, 'Wiener von Wien nach Wien.')
    monkeypatch.setattr(llm_client, 'complete_text', lambda *a, **k: {'text': json.dumps(
        [{'class': 'placeName', 'start_line': 1, 'end_line': 1, 'text': 'Wien'}] * 3)})
    first = client.post('/api/pages/1/entities/pretag', headers=ALICE, json={'model_id': 1}).json()['entities']
    assert [e['start_offset'] for e in first] == [11, 21]
    again = client.post('/api/pages/1/entities/pretag', headers=ALICE, json={'model_id': 1}).json()['entities']
    assert again == []
    assert len(_listed(client)) == 2


class TestTaggingEveryPlace:
    """Every other place in the dataset that says what a tag says, as suggestions to confirm."""

    @pytest.fixture
    def places(self, env):
        client, conn = env
        conn.executescript("""
            INSERT INTO pages (id, job_id, idx, filename, source_file, status, deleted) VALUES
                (2, 'j1', 1, 'p02.png', '/tmp/p02.png', 'done', 0),
                (3, 'j1', 2, 'p03.png', '/tmp/p03.png', 'done', 1),
                (4, 'j1', 3, 'p04.png', '/tmp/p04.png', 'done', 0);
            INSERT INTO elements (id, page_id, order_idx, class_name, bbox, kind) VALUES
                (2, 2, 0, 'Paragraph', '[0,0,100,100]', 'content'),
                (3, 3, 0, 'Paragraph', '[0,0,100,100]', 'content'),
                (4, 4, 0, 'Paragraph', '[0,0,100,100]', 'content');
            INSERT INTO lines (id, element_id, order_idx, polygon, text) VALUES
                (21, 2, 0, '[]', 'Wien, Wiener, wien und Wien'),
                (31, 3, 0, '[]', 'Wien'),
                (41, 4, 0, '[]', 'Franz'),
                (42, 4, 1, '[]', 'Schubert kam nach Wien');
        """)
        conn.commit()
        self.classes = {c['name']: c['id']
                        for c in client.get('/api/jobs/j1/entities/classes', headers=ALICE).json()['classes']}
        return client, conn

    def tag(self, client, page_id, class_name, start, end):
        made = client.post(f'/api/pages/{page_id}/entities', headers=ALICE, json={
            'class_id': self.classes[class_name], 'start_line_id': start[0], 'start_offset': start[1],
            'end_line_id': end[0], 'end_offset': end[1]})
        assert made.status_code == 201, made.text
        return made.json()['id']

    @staticmethod
    def listed(client):
        return [(e['page_id'], e['start_line_id'], e['start_offset'], e['text'], e['class_name'], e['source'], e['checked'])
                for e in client.get('/api/jobs/j1/entities', headers=ALICE).json()['entities']]

    def test_whole_words_on_every_live_page_become_suggestions(self, places):
        client, _ = places
        wien = self.tag(client, 1, 'placeName', (2, 29), (2, 33))
        own = (1, 2, 29, 'Wien', 'placeName', 'human', True)
        assert self.listed(client) == [own]
        assert client.get(f'/api/entities/{wien}/matches', headers=ALICE).json() == {'count': 3, 'pages': 2}
        assert self.listed(client) == [own]

        made = client.post(f'/api/entities/{wien}/matches', headers=ALICE)
        assert (made.status_code, made.json()) == (201, {'count': 3, 'pages': 2})
        assert self.listed(client) == [
            own,
            (2, 21, 0, 'Wien', 'placeName', 'match', False),
            (2, 21, 23, 'Wien', 'placeName', 'match', False),
            (4, 42, 18, 'Wien', 'placeName', 'match', False)]
        assert client.post(f'/api/entities/{wien}/matches', headers=ALICE).json() == {'count': 0, 'pages': 0}
        assert client.get('/api/jobs/j1/entities/export?format=bio', headers=ALICE).text.count('B-LOC') == 1

    def test_a_name_is_found_across_a_line_break(self, places):
        client, conn = places
        conn.execute("UPDATE lines SET corrected_text = 'Franz Schubert' WHERE id = 1")
        conn.commit()
        name = self.tag(client, 1, 'persName', (1, 0), (1, 14))
        assert client.post(f'/api/entities/{name}/matches', headers=ALICE).json() == {'count': 1, 'pages': 1}
        assert self.listed(client)[1] == (4, 41, 0, 'Franz\nSchubert', 'persName', 'match', False)

    def test_places_already_decided_are_left_alone(self, places):
        client, _ = places
        wien = self.tag(client, 1, 'placeName', (2, 29), (2, 33))
        self.tag(client, 2, 'orgName', (21, 0), (21, 4))
        self.tag(client, 4, 'placeName', (42, 13), (42, 22))
        assert client.post(f'/api/entities/{wien}/matches', headers=ALICE).json() == {'count': 1, 'pages': 1}
        assert [e for e in self.listed(client) if e[5] == 'match'] == [
            (2, 21, 23, 'Wien', 'placeName', 'match', False)]

    def test_taking_them_back_keeps_what_was_confirmed(self, places):
        client, _ = places
        wien = self.tag(client, 1, 'placeName', (2, 29), (2, 33))
        client.post(f'/api/entities/{wien}/matches', headers=ALICE)
        kept = next(e for e in client.get('/api/jobs/j1/entities?page_id=4', headers=ALICE).json()['entities'])
        client.patch(f"/api/entities/{kept['id']}", headers=ALICE, json={'checked': True})
        assert client.delete(f'/api/entities/{wien}/matches', headers=ALICE).json() == {'count': 2, 'pages': 1}
        assert [e[:3] for e in self.listed(client)] == [(1, 2, 29), (4, 42, 18)]

    def test_only_a_confirmed_tag_spreads_and_only_an_editor_spreads_it(self, places):
        client, conn = places
        wien = self.tag(client, 1, 'placeName', (2, 29), (2, 33))
        assert client.post(f'/api/entities/{wien}/matches', headers=VIEWER).status_code == 403
        assert client.delete(f'/api/entities/{wien}/matches', headers=VIEWER).status_code == 403
        client.patch(f'/api/entities/{wien}', headers=ALICE, json={'checked': False})
        refused = client.post(f'/api/entities/{wien}/matches', headers=ALICE)
        assert (refused.status_code, refused.json()['detail']) == (409, 'confirm this tag first')
        assert client.get('/api/entities/999/matches', headers=ALICE).status_code == 404

    def test_a_page_the_person_keys_is_neither_counted_nor_tagged(self, places):
        client, conn = places
        conn.execute("UPDATE jobs SET double_keying = 1 WHERE id = 'j1'")
        conn.execute("INSERT INTO page_assignees (page_id, username) VALUES (2, 'alice')")
        conn.commit()
        wien = self.tag(client, 1, 'placeName', (2, 29), (2, 33))
        assert client.get(f'/api/entities/{wien}/matches', headers=ALICE).json() == {'count': 1, 'pages': 1}
        client.post(f'/api/entities/{wien}/matches', headers=ALICE)
        assert [r[0] for r in conn.execute("SELECT page_id FROM entities WHERE source = 'match'")] == [4]

    def test_the_next_page_to_confirm_goes_round_and_ends_on_the_current_one(self, places):
        client, conn = places

        def next_after(page_id):
            return client.get(f'/api/jobs/j1/entities/next-open?after={page_id}', headers=ALICE).json()['page_id']

        wien = self.tag(client, 1, 'placeName', (2, 29), (2, 33))
        assert next_after(1) is None
        client.post(f'/api/entities/{wien}/matches', headers=ALICE)
        assert [next_after(p) for p in (1, 2, 4)] == [2, 4, 2]
        conn.execute("UPDATE entities SET checked = 1 WHERE page_id = 2")
        conn.commit()
        assert [next_after(p) for p in (1, 4)] == [4, 4]
        conn.execute("UPDATE entities SET checked = 1")
        conn.execute("UPDATE lines SET corrected_text = 'Prag' WHERE id = 2")
        conn.commit()
        assert next_after(4) == 1
