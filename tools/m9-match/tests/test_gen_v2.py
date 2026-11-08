"""Input v2 / texture v2 / variant ledger (spec rev 3). No network, no fal."""
import numpy as np
import pytest

from m9_match.gen import enhance, texture
from m9_match.gen.common import endpoint_slug, split_pick
from m9_match.gen.ledger import Ledger, LedgerRefused
from m9_match.gen.runner import build_payload

SAM = "fal-ai/sam-3/3d-objects"


def test_variant_is_a_new_paid_call_without_retry(tmp_path):
    led = Ledger(tmp_path / "l.jsonl")
    v1 = build_payload(SAM, "u", {"x_min": 0, "y_min": 0, "x_max": 5, "y_max": 5})
    a, c = led.begin("o1", SAM, v1)
    led.submitted(c.id, "r1", {})
    led.finish(c.id, False, {"error": "422"})
    with pytest.raises(LedgerRefused):
        led.begin("o1", SAM, v1)  # v1 already paid once
    v2 = build_payload(SAM, "u", {}, "m")
    assert "box_prompts" not in v2 and v2["mask_urls"] == ["m"]
    a, c2 = led.begin("o1", SAM, v2, variant="v2")
    assert a == "submit" and c2.variant == "v2"
    assert led.calls()[c2.id].variant == "v2"
    with pytest.raises(LedgerRefused):
        led.begin("o1", SAM, v2, variant="v2")  # v2 paid once as well
    assert led.committed() == pytest.approx(0.04)


def test_variant_rules(tmp_path):
    led = Ledger(tmp_path / "l.jsonl")
    with pytest.raises(LedgerRefused):
        led.begin("o", "fal-ai/trellis-2", {"image_url": "u", "resolution": 512, "seed": 1}, variant="v2")
    with pytest.raises(LedgerRefused):
        led.begin("o", SAM, {"image_url": "u", "box_prompts": [{}], "mask_urls": ["m"], "export_textured_glb": True}, variant="v2")  # both
    with pytest.raises(LedgerRefused):
        led.begin("o", SAM, {"image_url": "u", "export_textured_glb": True}, variant="v2")  # neither
    assert endpoint_slug(SAM, "v2") == "fal-ai__sam-3__3d-objects@v2" and split_pick(SAM + "@v2") == (SAM, "v2")


def test_light_correction_clamps_and_records():
    dark = np.full((64, 64, 3), 20, np.uint8)
    out, rec = enhance.correct_light(dark)
    assert rec["exposure_gain"] == enhance.GAIN_MAX and out.mean() > dark.mean()
    bright = np.full((64, 64, 3), 250, np.uint8)
    _, rec = enhance.correct_light(bright)
    assert rec["exposure_gain"] == enhance.GAIN_MIN
    tint = np.zeros((64, 64, 3), np.uint8)
    tint[..., 0], tint[..., 1], tint[..., 2] = 200, 120, 40
    _, rec = enhance.correct_light(tint)
    assert all(0.85 - 1e-3 <= g <= 1.15 + 1e-3 for g in rec["wb_gains"])


def test_mask_fallback_on_coverage():
    rgb = np.zeros((40, 40, 3), np.uint8)
    _, rec = enhance.make_mask(rgb, mask_fn=lambda *a: np.zeros((40, 40), bool) | np.eye(40, dtype=bool))
    assert rec["mask_used"] is False and "box_prompts" in rec["mask_fallback_reason"]
    full = np.ones((40, 40), bool)
    m, rec = enhance.make_mask(rgb, mask_fn=lambda *a: full)
    assert rec["mask_used"] is False and rec["mask_coverage"] == 1.0
    sq = np.zeros((40, 40), bool)
    sq[10:30, 10:30] = True
    sq[15:18, 15:18] = False  # hole is filled
    m, rec = enhance.make_mask(rgb, mask_fn=lambda *a: sq)
    assert rec["mask_used"] is True and m[16, 16]


def test_texture_transfer_brightens_dark_seen_and_fills_unseen():
    rng = np.random.default_rng(0)
    tex = np.full((32, 32, 3), 40, np.uint8)
    tex[16:] = 8  # the unseen half is much darker
    labels = np.zeros((32, 32), np.uint8)
    labels[:16], labels[16:] = 1, 2
    crop = np.clip(rng.normal(120, 10, (500, 3)), 0, 255).astype(np.uint8)
    out, rec = texture.transfer(tex, labels, crop)
    assert rec["applied"] and rec["luma_median_after"] > rec["luma_median_before"]
    assert rec["unseen_filled_fraction"] > 0.4
    assert rec["l_gain"] <= texture.L_GAIN[1]
    _, rec = texture.transfer(tex, np.zeros((32, 32), np.uint8), crop)
    assert rec["applied"] is False


def test_lab_roundtrip():
    rgb = np.random.default_rng(1).integers(0, 256, (8, 8, 3)).astype(np.uint8)
    assert np.abs(texture.lab_to_rgb(texture.rgb_to_lab(rgb)).astype(int) - rgb).max() <= 1


def test_camera_dir_follows_the_fit_rotations():
    d = texture.camera_dir({"phi_deg": 90, "up_axis": "+Y"})
    assert np.allclose(d, [1, 0, 0], atol=1e-6)
    d = texture.camera_dir({"phi_deg": 45, "snap_deg": 45, "up_axis": "+Y"})
    assert np.allclose(d, [1, 0, 0], atol=1e-6)
