"""Objaverse trial: licence filter, category map and compat, metadata prefilter, URL allow-list, GLB quality and fit helpers. No network."""
import json
from pathlib import Path

import numpy as np
import pytest

from m9_match import catalog
from m9_match.objaverse import categories, fetch, glb, licence, meta, rank

UID = "a" * 32
THUMB = f"https://media.sketchfab.com/models/{UID}/thumbnails/{'b' * 32}/{'c' * 32}.jpeg"


# ---------------------------------------------------------------- licence


@pytest.mark.parametrize("value", ["by", "cc0", "BY", " cc0 ", {"slug": "by"}, {"label": "CC Attribution"}, "CC Attribution", "CC0 Public Domain"])
def test_allowed_licences(value):
    assert licence.is_allowed(value)


@pytest.mark.parametrize("value", ["by-nc", "by-sa", "by-nd", "by-nc-sa", "by-nc-nd", "st", "ed", "", None, 5, {}, {"slug": "by-nc"}, "unknown", "cc-by-nc-4.0", "by "[:1]])
def test_excluded_licences(value):
    assert not licence.is_allowed(value)


def test_spdx_only_for_allowed():
    assert licence.spdx("by") == "CC-BY-4.0" and licence.spdx("cc0") == "CC0-1.0"
    assert licence.spdx("by-sa") is None and licence.spdx(None) is None


# ---------------------------------------------------------------- categories


def test_map_covers_the_owner_listed_keys():
    keys = set(categories.LVIS_TO_CAPTURE.values())
    for k in ("seating.sofa", "seating.chair", "seating.armchair", "tables", "tables.coffee", "lighting.table_lamp", "lighting.chandelier", "decor.plant", "decor.mirror",
              "storage.cabinet", "textiles.curtain", "decor.vase", "decor.clock", "decor.wall_art"):
        assert k in keys


def test_map_drops_non_household_classes():
    for name in ("seashell", "snowman", "sword", "race_car", "banana", "teddy_bear", "shield", "gravestone"):
        assert categories.capture_key_for(name) is None


def test_every_mapped_key_resolves_to_a_catalogue_slug_or_is_a_known_unmapped_key():
    mapping = catalog.capture_slug_map()
    no_slug_ok = {"decor.vase", "decor.clock", "kids.crib", "bathroom.basin", "climate.radiator", "tables", "utilities.water_dispenser", "textiles.cushion", "climate.heater"}
    for key in set(categories.LVIS_TO_CAPTURE.values()):
        slug = catalog.slug_for_capture_key(key, mapping)
        assert slug or key in no_slug_ok, key


def test_split_by_category_keeps_one_row_per_uid_and_all_names():
    lvis = {"chair": ["u1", "u2"], "armchair": ["u2", "u3"], "banana": ["u4"], "sofa": ["u5"]}
    out = categories.split_by_category(lvis)
    assert set(out) == {"u1", "u2", "u3", "u5"}
    assert out["u2"] == {"lvis": ["armchair", "chair"], "capture": "seating.armchair"}  # alphabetical: armchair first
    assert out["u1"]["capture"] == "seating.chair"


def _compat(obj_cat, cand_key):
    mapping = catalog.capture_slug_map()
    from m9_match.trial import objects

    return categories.compat(obj_cat, cand_key, objects.compat_for(obj_cat, mapping, {}), lambda k: catalog.slug_for_capture_key(k, mapping))


def test_compat_exact_and_cross_category():
    assert _compat("seating.chair", "seating.chair") == 1.0
    assert _compat("seating.chair", "seating.sofa") == 0.0
    assert _compat("seating.sofa", "seating.sofa_bed") == 1.0  # both resolve to the 'kanepe' slug
    assert _compat("tables.coffee", "tables.coffee") == 1.0
    assert 0 < _compat("tables.coffee", "tables") <= 0.9
    assert _compat("decor.plant", "decor.plant") == 1.0 and _compat("decor.plant", "decor.mirror") == 0.0
    assert _compat("storage.tv_unit", "storage.cabinet") > 0  # no LVIS TV-stand class: cabinets stand in
    assert _compat("lighting.floor_lamp", "lighting.table_lamp") == 0.8
    assert _compat("textiles.curtain", "textiles.curtain") == 1.0 and _compat("textiles.curtain", "textiles.rug") == 0.0


# ---------------------------------------------------------------- metadata


def _meta(**kw):
    m = {"name": "Chair", "license": "by", "user": {"displayName": "Ann", "profileUrl": "https://sketchfab.com/ann"}, "faceCount": 5000, "vertexCount": 3000, "animationCount": 0,
         "isAgeRestricted": False, "tags": [{"name": "chair"}], "thumbnails": {"images": [{"width": 1920, "url": "https://x"}, {"width": 720, "url": THUMB}, {"width": 64, "url": "https://y"}]}}
    m.update(kw)
    return m


def test_record_keeps_provenance_fields_and_picks_the_720_thumbnail():
    r = meta.record_from_meta(UID, _meta(), {"lvis": ["chair"], "capture": "seating.chair"}, f"glbs/000-001/{UID}.glb")
    assert (r["uid"], r["licence"], r["spdx"], r["author"], r["source_url"]) == (UID, "by", "CC-BY-4.0", "Ann", f"https://sketchfab.com/3d-models/{UID}")
    assert r["thumb_url"] == THUMB and r["name"] == "Chair"


def test_thumbnail_url_outside_the_cdn_pattern_is_dropped():
    bad = _meta(thumbnails={"images": [{"width": 720, "url": "https://evil.example/x.jpeg"}]})
    r = meta.record_from_meta(UID, bad, {"lvis": ["chair"], "capture": "seating.chair"}, "glbs/000-001/x.glb")
    assert r["thumb_url"] == "" and meta.meta_ok(r) == (False, "no_thumbnail")


def test_older_thumbnail_url_form_is_accepted():
    old = f"https://media.sketchfab.com/models/{UID}/thumbnails/{'b' * 32}/720x405.jpeg"
    m = _meta(thumbnails={"images": [{"width": 720, "url": old}]})
    assert meta.record_from_meta(UID, m, {"lvis": ["chair"], "capture": "seating.chair"}, "p")["thumb_url"] == old


def test_meta_prefilter():
    base = lambda **kw: meta.record_from_meta(UID, _meta(**kw), {"lvis": ["chair"], "capture": "seating.chair"}, "p")  # noqa: E731
    assert meta.meta_ok(base()) == (True, "")
    assert meta.meta_ok(base(faceCount=100)) == (False, "faces_out_of_range")
    assert meta.meta_ok(base(faceCount=900_000)) == (False, "faces_out_of_range")
    assert meta.meta_ok(base(animationCount=2)) == (False, "animated")
    assert meta.meta_ok(base(isAgeRestricted=True)) == (False, "age_restricted")


def test_shard_of():
    assert meta.shard_of("glbs/000-023/abc.glb") == "000-023"
    assert meta.shard_of("../etc/passwd") is None and meta.shard_of("glbs/x/abc.glb") is None


def test_select_applies_category_licence_and_prefilter(tmp_path, monkeypatch):
    import gzip

    root = tmp_path / "ov"
    (root / "raw" / "metadata").mkdir(parents=True)
    uids = {n: (c * 32) for n, c in (("a", "a"), ("b", "b"), ("c", "c"), ("d", "d"))}
    lvis = {"chair": [uids["a"], uids["b"], uids["c"]], "banana": [uids["d"]]}
    paths = {u: f"glbs/000-000/{u}.glb" for u in uids.values()}
    md = {uids["a"]: _meta(license="by"), uids["b"]: _meta(license="by-nc"), uids["c"]: _meta(license="cc0", faceCount=10), uids["d"]: _meta()}
    for name, doc in (("lvis-annotations.json.gz", lvis), ("object-paths.json.gz", paths), ("metadata/000-000.json.gz", md)):
        with gzip.open(root / "raw" / name, "wb") as f:
            f.write(json.dumps(doc).encode())
    monkeypatch.setattr("m9_match.objaverse.meta.write_private", lambda p, d: Path(p).write_text(d))
    monkeypatch.setattr("m9_match.objaverse.meta.write_json", lambda p, d: Path(p).write_text(json.dumps(d)))
    rep = meta.select(root)
    assert rep["lvis_total_objects"] == 4 and rep["kept_after_category"] == 3 and rep["kept_after_licence"] == 2 and rep["kept_after_meta_quality"] == 1
    assert rep["licence_counts_after_category"] == {"by": 1, "by-nc": 1, "cc0": 1}
    rows = [json.loads(l) for l in (root / "candidates.jsonl").read_text().splitlines()]
    assert [r["uid"] for r in rows] == [uids["a"]]


# ---------------------------------------------------------------- fetch


def test_host_allowlist():
    ok = ["https://huggingface.co/datasets/x", "https://media.sketchfab.com/a.jpeg", "https://us.aws.cdn.hf.co/xet/abc", "https://cas-bridge.xethub.hf.co/x"]
    bad = ["http://huggingface.co/x", "https://evil.example/hf.co", "https://huggingface.co.evil.example/x", "https://user@huggingface.co/x", "https://huggingface.co:8443/x",
           "https://media.sketchfab.com.evil.example/x", "file:///etc/passwd", "https://nothf.co/x"]
    assert all(fetch.host_allowed(u) for u in ok)
    assert not any(fetch.host_allowed(u) for u in bad)


def test_disk_guard_stops_before_the_cap(tmp_path):
    (tmp_path / "f").write_bytes(b"x" * 100)
    g = fetch.DiskGuard(tmp_path, stop=150)
    g.check(40)
    with pytest.raises(RuntimeError, match="disk cap"):
        g.check(60)
    assert fetch.DISK_STOP_BYTES < fetch.DISK_CAP_BYTES == 20 * 10**9


def test_glb_url_refuses_odd_paths():
    assert glb.glb_url(f"glbs/000-023/{UID}.glb").endswith(f"/glbs/000-023/{UID}.glb")
    for bad in ("../x.glb", f"glbs/000-023/{UID}.glb/../x", "glbs/abc/x.glb", f"other/000-023/{UID}.glb", "glbs/000-023/short.glb"):
        with pytest.raises(ValueError):
            glb.glb_url(bad)


# ---------------------------------------------------------------- GLB quality


def _info(**kw):
    d = {"ok": True, "tris": 20000, "has_texture": True, "clusters": 1, "largest_cluster_face_share": 1.0, "ground_plane": False, "extents": [1, 1, 1]}
    d.update(kw)
    return d


def test_quality_filters():
    assert glb.quality(_info()) == []
    assert any("triangles" in w for w in glb.quality(_info(tris=100)))
    assert any("triangles" in w for w in glb.quality(_info(tris=900_000)))
    assert any("no texture" in w for w in glb.quality(_info(has_texture=False)))
    assert any("single object" in w for w in glb.quality(_info(clusters=3, largest_cluster_face_share=0.5)))
    assert glb.quality(_info(clusters=2, largest_cluster_face_share=0.95)) == []  # a stray small body does not make it a set
    assert any("ground plane" in w for w in glb.quality(_info(ground_plane=True)))
    assert any("unreadable" in w for w in glb.quality({"ok": False, "error": "boom"}))


def test_glbinfo_reads_a_generated_glb_without_importing_from_its_directory(tmp_path):
    trimesh = pytest.importorskip("trimesh")
    box = trimesh.creation.box(extents=(1.0, 2.0, 0.5))
    f = tmp_path / "t.glb"
    f.write_bytes(trimesh.Scene(box).export(file_type="glb"))
    (tmp_path / "json.py").write_text("raise SystemExit('planted module was imported')")  # would run on `import json` without -I
    info = glb.inspect_file(f)
    assert info["ok"] and info["tris"] == 12 and sorted(round(x, 3) for x in info["extents"]) == [0.5, 1.0, 2.0] and not info["has_texture"]
    assert glb.quality(info)  # 12 triangles and no texture


def test_glbinfo_reports_a_corrupt_file_instead_of_crashing(tmp_path):
    f = tmp_path / "bad.glb"
    f.write_bytes(b"glTF\x02\x00\x00\x00" + b"\x00" * 40)
    info = glb.inspect_file(f)
    assert info["ok"] is False and info["error"]


# ---------------------------------------------------------------- ranking helpers


def test_fit_dims_prefers_y_up_and_finds_the_scale():
    chair = [(0.5, 1.0, 0.5)]
    f = rank.fit_dims(chair, (5.0, 10.0, 5.0))  # Y-up model in unknown units (x10 too big)
    assert f["upright"] == "y-up" and f["scale"] == pytest.approx(0.1, rel=0.02) and f["err"] < 0.03
    z = rank.fit_dims(chair, (5.0, 5.0, 10.0))  # same chair exported Z-up
    assert z["upright"] == "z-up" and z["scale"] == pytest.approx(0.1, rel=0.02)
    tie = rank.fit_dims([(1.0, 1.0, 1.0)], (2.0, 2.0, 2.0))
    assert tie["upright"] == "y-up"


def test_fit_dims_swaps_width_and_depth():
    f = rank.fit_dims([(2.0, 0.8, 0.9)], (0.9, 0.8, 2.0))
    assert f["dims"][0] == pytest.approx(2.0, rel=0.03) and f["err"] < 0.05


def test_prelim_score_renormalises():
    assert rank.prelim_score(1.0, None, None) == 1.0
    assert rank.prelim_score(1.0, 0.0, 1.0) == pytest.approx((0.10 + 0.10) / 0.60)
    assert rank.prelim_score(0.5, None, 1.0) == pytest.approx((0.15 * 0.5 + 0.25) / 0.40)


def test_object_vectors_are_the_normalised_mean_per_object():
    a, b = np.array([1, 0, 0], dtype=np.float32), np.array([0, 1, 0], dtype=np.float32)
    out = rank.object_vectors({"siglip2": {"o1|MATCH-0.jpg|s|b": a, "o1|GEN-0.jpg|s|b": b, "o2|MATCH-0.jpg|s|b": a, "__material_text__": np.ones((4, 3), dtype=np.float32)}})
    assert set(out) == {"o1", "o2"}
    np.testing.assert_allclose(out["o1"]["siglip2"], np.array([1, 1, 0]) / np.sqrt(2), rtol=1e-6)


def test_pass_threshold_is_inclusive():
    assert rank.passes(0.90, 0.90) and not rank.passes(0.8999, 0.90)
