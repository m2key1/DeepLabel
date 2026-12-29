from types import SimpleNamespace

import pytest

from app import layout_templates, store
from app.remote_models import RemoteLayout

REGION = [0.1, 0.1, 0.5, 0.3]
# The same region with its edges a little off, and one that only shares half of it.
NEARLY = [0.1, 0.105, 0.5, 0.31]
HALF_OFF = [0.1, 0.2, 0.5, 0.4]
INSIDE = [0.15, 0.15, 0.3, 0.2]


@pytest.fixture
def vocabulary(tmp_path):
    """Paragraph and Header hold text, Column is a container; PageHead is stored as a Column
    and Stamp has no class here."""
    def cls(name, role):
        return {'name': name, 'role': role}
    return layout_templates.Vocabulary(
        [cls('Paragraph', 'content'), cls('Header', 'content'), cls('Column', 'container')], 'general',
        {'PageHead': 'Column'})


def detect(vocabulary, *found) -> list:
    """What RemoteLayout makes of the boxes a model returns for one page: (label, box)."""
    layout = RemoteLayout.__new__(RemoteLayout)
    layout.vocabulary, layout.weights = vocabulary, None
    detections = [{'label': label, 'bbox': bbox, 'confidence': confidence} for label, bbox, confidence in found]
    layout.client = SimpleNamespace(predict_all=lambda *a: {'results': [{'detections': detections}]})
    [page] = layout.detect_sent([None])
    return [(d.raw_class_name, d.bbox, d.confidence) for d in [*page.content, *page.containers]]


class TestARegionTheModelReturnsTwice:
    """#243: both boxes were stored, and line detection per box found every line in each."""

    @pytest.mark.parametrize('again', [REGION, NEARLY], ids=['same coordinates', 'nearly the same'])
    def test_the_more_confident_box_stays(self, vocabulary, again):
        assert detect(vocabulary, ('Paragraph', REGION, 0.8), ('Paragraph', again, 0.9)) == [('Paragraph', again, 0.9)]
        assert detect(vocabulary, ('Paragraph', REGION, 0.9), ('Paragraph', again, 0.8)) == [('Paragraph', REGION, 0.9)]

    def test_of_two_equal_boxes_one_stays(self, vocabulary):
        assert detect(vocabulary, ('Paragraph', REGION, 0.9), ('Paragraph', REGION, 0.9)) == [('Paragraph', REGION, 0.9)]

    def test_under_two_text_classes_it_is_the_surer_one_s(self, vocabulary):
        assert detect(vocabulary, ('Paragraph', REGION, 0.6), ('Header', REGION, 0.7)) == [('Header', REGION, 0.7)]


class TestBoxesThatStay:
    @pytest.mark.parametrize('other', [HALF_OFF, INSIDE], ids=['overlapping in part', 'inside another'])
    def test_boxes_of_different_regions(self, vocabulary, other):
        both = [('Paragraph', REGION, 0.9), ('Paragraph', other, 0.5)]
        assert detect(vocabulary, *both) == both

    @pytest.mark.parametrize('label', ['Column', 'PageHead'])
    def test_a_container_around_exactly_one_text_box(self, vocabulary, label):
        found = detect(vocabulary, ('Paragraph', REGION, 0.6), (label, REGION, 0.9))
        assert sorted(found) == sorted([('Paragraph', REGION, 0.6), (label, REGION, 0.9)])

    def test_a_box_whose_label_has_no_class_here_does_not_displace_one_that_has(self, vocabulary):
        both = [('Paragraph', REGION, 0.6), ('Stamp', REGION, 0.9)]
        assert detect(vocabulary, *both) == both
