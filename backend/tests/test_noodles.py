import math

import pytest
from PIL import Image, ImageDraw

from app import linecrop, noodles

HEIGHT = 40


def middle(x: float) -> float:
    """A line that rises and falls by its own height over 800 pixels."""
    return 200 + HEIGHT * math.sin(2 * math.pi * x / 800)


def ring(height: float = HEIGHT, start: int = 0, end: int = 800, step: int = 40) -> list:
    xs = range(start, end + 1, step)
    return ([[x, middle(x) - height / 2] for x in xs] + [[x, middle(x) + height / 2] for x in reversed(xs)])


def written() -> Image.Image:
    """A bent stroke along the middle of the line, with a block at its start."""
    page = Image.new('L', (800, 400), 255)
    draw = ImageDraw.Draw(page)
    draw.line([(x, middle(x)) for x in range(801)], fill=0, width=5)
    draw.rectangle((0, 190, 20, 212), fill=0)
    return page


def stroke_heights(crop: Image.Image) -> list[float]:
    """Where the stroke runs in the crop, as a fraction of its height, away from the block."""
    heights = []
    for x in range(60, crop.width - 10, 20):
        dark = [y for y in range(crop.height) if crop.getpixel((x, y)) < 128]
        heights.append(sum(dark) / len(dark) / crop.height)
    return heights


class TestTheCentreLine:
    def test_it_runs_through_the_middle_of_a_bent_outline(self):
        centre = noodles.centre(ring())

        assert centre.points[0][0] == pytest.approx(0, abs=2)
        assert centre.points[-1][0] == pytest.approx(800, abs=2)
        assert all(y == pytest.approx(middle(x), abs=2.5) for x, y in centre.points)
        assert centre.height == pytest.approx(HEIGHT, abs=2)

    def test_it_reads_left_to_right_whichever_way_the_outline_was_drawn(self):
        assert noodles.centre(ring()[::-1]).points[0][0] == pytest.approx(0, abs=2)

    def test_a_straight_line_has_none(self):
        assert noodles.centre([[0, 0], [400, 0], [400, 40], [0, 40]]) is None
        assert noodles.centre([[0, 0], [400, 60], [396, 100], [-4, 40]]) is None

    def test_a_straight_line_with_an_uneven_outline_has_none(self):
        assert noodles.centre([[0, 0], [100, 4], [200, -3], [300, 3], [400, 0],
                               [400, 40], [300, 37], [200, 43], [100, 38], [0, 40]]) is None

    def test_a_short_stump_has_none(self):
        assert noodles.centre([[0, 0], [30, 8], [60, 0], [60, 40], [30, 48], [0, 40]]) is None


class TestTheCut:
    def test_a_bent_line_comes_out_straight(self):
        bent = stroke_heights(linecrop.crop_line(written(), ring()))
        straight = stroke_heights(linecrop.crop_line(written(), ring(), noodle=True))

        assert max(bent) - min(bent) > 0.4
        assert max(straight) - min(straight) < 0.08
        assert sum(straight) / len(straight) == pytest.approx(0.5, abs=0.04)

    def test_it_is_as_long_as_the_line_and_as_high_as_the_outline_with_its_margin(self):
        length = sum(math.dist((x, middle(x)), (x + 1, middle(x + 1))) for x in range(800))
        crop = linecrop.crop_line(written(), ring(), noodle=True)

        assert crop.width == pytest.approx(length, rel=0.01)
        assert crop.height == pytest.approx(HEIGHT * (1 + 2 * linecrop.PAD_FRAC), abs=3)
        assert linecrop.crop_size(ring(), noodle=True) == crop.size

    @pytest.mark.parametrize('orientation', [0, 90, 180, 270])
    def test_a_rectangle_is_cut_as_ever(self, orientation):
        box = [[50, 150], [450, 150], [450, 200], [50, 200]]

        assert (linecrop.crop_line(written(), box, orientation, noodle=True).tobytes()
                == linecrop.crop_line(written(), box, orientation).tobytes())

    @pytest.mark.parametrize('orientation', [90, 180, 270])
    def test_a_turned_line_is_turned_the_way_a_box_is(self, orientation):
        def starts(crop):
            """The side of the crop the block at the line's start came out on."""
            w, h = crop.size
            sides = {'left': (0, 0, w // 8, h), 'right': (w - w // 8, 0, w, h),
                     'top': (0, 0, w, h // 8), 'bottom': (0, h - h // 8, w, h)}
            return min(sides, key=lambda s: sum(crop.crop(sides[s]).getdata()) / len(crop.crop(sides[s]).getdata()))

        turned = linecrop.crop_line(written(), ring(), orientation, noodle=True)

        assert starts(turned) == starts(linecrop.crop_line(written(), ring(), orientation))
        assert turned.size == linecrop.crop_size(ring(), orientation, noodle=True)


class TestALineStandingOnItsSide:
    def test_it_is_cut_from_top_to_bottom_and_comes_out_straight(self):
        page = written().transpose(Image.Transpose.ROTATE_270)
        down = [[page.width - y, x] for x, y in ring()]
        crop = linecrop.crop_line(page, down, noodle=True)
        heights = stroke_heights(crop)

        assert noodles.centre(down).points[0][1] == pytest.approx(0, abs=2)
        assert max(heights) - min(heights) < 0.08
        start, end = crop.crop((0, 0, 20, crop.height)), crop.crop((crop.width - 20, 0, crop.width, crop.height))
        assert sum(start.getdata()) < 0.75 * sum(end.getdata())


class TestPiecesOfOneRow:
    def test_neighbouring_bent_lines_stay_apart(self):
        below = [[x, y + 50] for x, y in ring()]

        assert noodles.joined([ring(), below]) == [ring(), below]

    def test_two_pieces_of_a_bent_line_become_one(self):
        left, right = ring(end=360), ring(start=440)
        [whole] = noodles.joined([right, left])

        centre = noodles.centre(whole)
        assert centre.points[0][0] == pytest.approx(0, abs=HEIGHT / 4)
        assert centre.points[-1][0] == pytest.approx(800, abs=HEIGHT / 4)
        assert all(y == pytest.approx(middle(x), abs=3) for x, y in centre.points)

    def test_two_straight_pieces_become_one_rectangle(self):
        def box(x0, x1):
            return [[x0, 10], [x1, 10], [x1, 50], [x0, 50]]

        assert noodles.joined([box(0, 200), box(230, 400)]) == [box(0, 400)]
