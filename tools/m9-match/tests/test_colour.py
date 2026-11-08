import numpy as np
import pytest
from PIL import Image

from m9_match import colour as c


# Sharma, Wu, Dalal (2005) test data
SHARMA = [
    ((50.0, 2.6772, -79.7751), (50.0, 0.0, -82.7485), 2.0425),
    ((50.0, 3.1571, -77.2803), (50.0, 0.0, -82.7485), 2.8615),
    ((50.0, 2.5, 0.0), (50.0, 0.0, -2.5), 4.3065),
    ((50.0, 2.5, 0.0), (73.0, 25.0, -18.0), 27.1492),
    ((50.0, 2.5, 0.0), (50.0, 3.1736, 0.5854), 1.0000),
    ((60.2574, -34.0099, 36.2677), (60.4626, -34.1751, 39.4387), 1.2644),
]


@pytest.mark.parametrize("a,b,expected", SHARMA)
def test_delta_e2000_matches_published_pairs(a, b, expected):
    assert c.delta_e2000(a, b) == pytest.approx(expected, abs=1e-3)
    assert c.delta_e2000(b, a) == pytest.approx(expected, abs=1e-3)


def test_delta_e_broadcasts():
    got = c.delta_e2000(np.array([SHARMA[0][0], SHARMA[1][0]]), np.array([SHARMA[0][1], SHARMA[1][1]]))
    assert got == pytest.approx([2.0425, 2.8615], abs=1e-3)


def test_lab_reference_values():
    white = c.hex_to_lab("#ffffff")
    assert white[0] == pytest.approx(100, abs=0.01) and abs(white[1]) < 0.01 and abs(white[2]) < 0.01
    red = c.hex_to_lab("#ff0000")
    assert red == pytest.approx([53.24, 80.09, 67.20], abs=0.05)
    assert c.hex_to_lab("#000")[0] == pytest.approx(0, abs=1e-6)


def test_lab_roundtrip():
    for h in ["#c8a165", "#3b5998", "#808080", "#f5f0e6"]:
        assert c.rgb_to_hex(c.lab_to_srgb(c.hex_to_lab(h))) == h


@pytest.mark.parametrize(
    "L,expected", [(5, "black"), (24.9, "black"), (25, "dark_grey"), (54, "dark_grey"), (60, "light_grey"), (81.9, "light_grey"), (82, "white"), (100, "white")]
)
def test_lightness_class(L, expected):
    assert c.lightness_class(L) == expected


def test_lightness_adjacency():
    assert c.lightness_compatible("white", "light_grey")
    assert not c.lightness_compatible("white", "dark_grey")
    assert c.lightness_compatible("black", "black")


def test_background_removed_before_dominant_colour():
    # red square on white background: white must not win the k-means
    im = Image.new("RGB", (200, 200), (255, 255, 255))
    im.paste(Image.new("RGB", (100, 100), (200, 30, 30)), (50, 50))
    dom = c.dominant_colour(im)
    assert dom.background_fraction == pytest.approx(0.75, abs=0.05)
    assert not dom.achromatic
    r, g, b = c.hex_to_rgb(dom.hex)
    assert r > 150 and g < 80 and b < 80


def test_alpha_channel_is_background():
    im = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    im.paste(Image.new("RGBA", (40, 40), (20, 60, 200, 255)), (30, 30))
    dom = c.dominant_colour(im)
    assert dom.background_fraction > 0.7
    assert c.hex_to_rgb(dom.hex)[2] > 150


def test_two_colour_object_picks_largest_cluster():
    im = Image.new("RGB", (160, 160), (255, 255, 255))
    im.paste(Image.new("RGB", (100, 100), (30, 120, 40)), (20, 20))  # green, large
    im.paste(Image.new("RGB", (30, 30), (200, 40, 40)), (125, 125))  # red, small
    dom = c.dominant_colour(im)
    r, g, b = c.hex_to_rgb(dom.hex)
    assert g > r
    assert dom.share > 0.6
    assert sum(cl[3] for cl in dom.clusters) == pytest.approx(1.0)


def test_white_product_on_white_falls_back_to_whole_image():
    dom = c.dominant_colour(Image.new("RGB", (80, 80), (250, 250, 250)))
    assert dom.achromatic and dom.lightness_class == "white"


def test_dominant_colour_is_deterministic():
    im = Image.new("RGB", (120, 120), (255, 255, 255))
    im.paste(Image.new("RGB", (80, 80), (120, 90, 60)), (20, 20))
    assert c.dominant_colour(im).hex == c.dominant_colour(im).hex


def test_white_sofa_passes_lightness_class():
    sofa = c.dominant_colour(Image.new("RGB", (60, 60), (238, 236, 232)))
    r = c.colour_compare("#f4f4f4", sofa)
    assert r["mode"] == "lightness_class" and not r["veto"]


def test_black_object_vs_white_product_vetoed():
    white = c.dominant_colour(Image.new("RGB", (60, 60), (240, 240, 240)))
    assert c.colour_compare("#151515", white)["veto"]


def test_red_against_beige_fails():
    beige = c.dominant_colour(_on_white((222, 200, 160)))
    r = c.colour_compare("#b02020", beige)
    assert r["mode"] == "dE2000" and r["veto"] and r["dE2000"] > 15


def test_similar_hues_pass():
    tan = c.dominant_colour(_on_white((200, 160, 110)))
    r = c.colour_compare("#c9a470", tan)
    assert r["mode"] == "dE2000" and not r["veto"]


def _on_white(rgb):
    im = Image.new("RGB", (120, 120), (255, 255, 255))
    im.paste(Image.new("RGB", (80, 80), rgb), (20, 20))
    return im


def test_off_white_background_is_removed():
    bg = (232, 228, 218)
    im = Image.new("RGB", (200, 200), bg)
    im.paste(Image.new("RGB", (100, 100), (30, 90, 160)), (50, 50))
    dom = c.dominant_colour(im)
    assert dom.background_fraction == pytest.approx(0.75, abs=0.05)
    assert not dom.low_confidence
    r, g, b = c.hex_to_rgb(dom.hex)
    assert b > 120 and r < 80
    assert dom.background_lab == pytest.approx(tuple(c.srgb_to_lab(np.array(bg))), abs=1.5)


def test_background_threshold_is_configurable():
    im = Image.new("RGB", (200, 200), (235, 235, 235))
    im.paste(Image.new("RGB", (100, 100), (215, 215, 215)), (50, 50))  # faint product, dE about 9
    tight = c.foreground_mask(im, bg_threshold=3)
    assert tight.background_fraction == pytest.approx(0.75, abs=0.05) and not tight.low_confidence
    loose = c.foreground_mask(im, bg_threshold=15)  # swallows the product: fall back and flag it
    assert loose.low_confidence and loose.background_fraction == 0.0


def test_coloured_product_touching_border_keeps_background_estimate():
    im = Image.new("RGB", (200, 200), (255, 255, 255))
    im.paste(Image.new("RGB", (90, 120), (180, 40, 40)), (0, 40))  # touches the left border
    dom = c.dominant_colour(im)
    assert not dom.low_confidence
    r, g, b = c.hex_to_rgb(dom.hex)
    assert r > 130 and g < 90


def test_white_product_touching_border_is_low_confidence():
    im = Image.new("RGB", (200, 200), (255, 255, 255))
    im.paste(Image.new("RGB", (120, 140), (248, 248, 246)), (0, 30))
    dom = c.dominant_colour(im)
    assert dom.low_confidence
    assert dom.achromatic and dom.lightness_class == "white"


def test_product_filling_the_frame_is_low_confidence():
    # border is the product itself: no trustworthy background
    rng = np.random.RandomState(0)
    arr = rng.randint(0, 255, (100, 100, 3), dtype=np.uint8)
    dom = c.dominant_colour(Image.fromarray(arr))
    assert dom.low_confidence and dom.background_fraction == 0.0


def test_foreground_within_de5_of_background_is_low_confidence():
    im = Image.new("RGB", (200, 200), (250, 250, 250))
    im.paste(Image.new("RGB", (100, 100), (236, 236, 236)), (50, 50))  # dE ~ 5-6 from bg; bg_threshold small so it stays foreground
    f = c.foreground_mask(im, bg_threshold=2)
    assert f.background_fraction == pytest.approx(0.75, abs=0.05)
    dom = c.dominant_colour(im, bg_threshold=2)
    assert dom.low_confidence


def test_low_confidence_reported_by_colour_compare():
    dom = c.dominant_colour(Image.new("RGB", (60, 60), (250, 250, 250)))
    assert c.colour_compare("#f0f0f0", dom)["product_low_confidence"] is True
