"""M9-1e trial plan: grouping (C), nearest-look scoring (B), A-candidate flags, crop keying, outputs. Synthetic data only."""
import hashlib
import json

import numpy as np
import pytest

from m9_match import cli, roomdata
from m9_match.embed import EmbeddingStore
from m9_match.trial import crops as crops_mod
from m9_match.trial import group as G
from m9_match.trial import html as html_mod
from m9_match.trial import objects as O
from m9_match.trial import plan as plan_mod
from m9_match.trial import score as S
from m9_match.trial.products import Product

from conftest import StubBackend, solid_jpeg


def unit(*v):
    v = np.array(v, dtype=np.float32)
    return v / np.linalg.norm(v)


def gi(i, cat="seating.chair", dims=(0.53, 1.29, 0.64), hexc=None, vec=None):
    return G.GItem(i, cat, dims, hexc, {} if vec is None else {"siglip2": vec})


# ---------------------------------------------------------------- C: grouping


def test_identical_chairs_without_photos_form_one_group_by_size():
    g = G.group_items([gi(f"c{i}") for i in range(6)])
    assert len(g) == 1 and len(g[0]["members"]) == 6 and g[0]["basis"] == "size-only" and g[0]["id"] == "G01"


def test_photos_split_dissimilar_objects_and_photoless_members_inherit_by_size():
    a, b = unit(1, 0, 0), unit(0.95, 0.1, 0)
    far = unit(0, 1, 0)
    items = [gi("c1", vec=a), gi("c2", vec=b), gi("c3", vec=far), gi("c4")]
    groups = G.group_items(items, tau=0.8)
    by = {m: g for g in groups for m in g["members"]}
    assert by["c1"] is by["c2"] and by["c3"] is not by["c1"]
    # c4 has no photo and is size-compatible with everyone: it joins the first group (complete linkage holds by size only) and is flagged
    assert "c4" in by["c1"]["members"] or "c4" in by["c3"]["members"]
    host = by["c4"]
    assert "c4" in host["inherited"] and host["basis"] in ("mixed", "size+embedding")


def test_size_category_and_colour_keep_objects_apart():
    items = [gi("a"), gi("b", dims=(0.53, 1.29, 0.9)), gi("c", cat="seating.armchair"), gi("d", hexc="#ff0000"), gi("e", hexc="#0000ff")]
    groups = G.group_items(items)
    sets = [set(g["members"]) for g in groups]
    assert {"a", "d"} in sets or {"a"} in sets  # a (no colour) may join d, never b, c, e together with d
    assert not any({"d", "e"} <= s for s in sets) and not any({"a", "b"} <= s for s in sets) and not any({"a", "c"} <= s for s in sets)


def test_swapped_width_depth_counts_as_the_same_size():
    assert G.size_similar((0.5, 0.9, 0.6), (0.6, 0.9, 0.5)) and not G.size_similar((0.5, 0.9, 0.6), (0.8, 0.9, 0.5))


def test_complete_linkage_blocks_chains():
    # a~b and b~c by size (within 10 %) but a !~ c
    items = [gi("a", dims=(1.00, 0.8, 0.5)), gi("b", dims=(1.09, 0.8, 0.5)), gi("c", dims=(1.19, 0.8, 0.5))]
    groups = G.group_items(items)
    assert max(len(g["members"]) for g in groups) == 2


def test_grouping_is_deterministic_and_ids_are_sequential():
    items = [gi("z", cat="decor.plant", dims=(0.3, 0.9, 0.3)), gi("a"), gi("b")]
    one, two = G.group_items(items), G.group_items(list(reversed(items)))
    assert one == two and [g["id"] for g in one] == ["G01", "G02"]


def test_pair_stats_report_cosines():
    rows = G.same_category_similarities([gi("c1", vec=unit(1, 0, 0)), gi("c2", vec=unit(1, 1, 0)), gi("x", cat="decor.plant")])
    assert len(rows) == 1 and rows[0]["size_similar"] and rows[0]["sim"] == pytest.approx(0.7071, abs=1e-3)


# ---------------------------------------------------------------- B: scoring


def test_scale_raises_the_score_within_fifteen_percent_only():
    members = [(1.0, 0.8, 0.5)]
    ev = S.size_eval(members, (0.9, 0.72, 0.45))  # product 10 % smaller on every axis
    assert ev["scale"] == pytest.approx(1.1, abs=0.01) and ev["scaled_score"] > ev["raw_score"] and ev["scaled_score"] > 0.95
    ev2 = S.size_eval(members, (0.6, 0.48, 0.3))  # 40 % smaller: scale caps at 1.15
    assert ev2["scale"] == pytest.approx(1.15) and not ev2["fits_scaled"] and ev2["scaled_score"] < 0.6


def test_swap_allowed_only_when_requested():
    ev = S.size_eval([(0.5, 0.9, 0.9)], (0.9, 0.9, 0.5), allow_swap=True)
    ev_wall = S.size_eval([(0.5, 0.9, 0.9)], (0.9, 0.9, 0.5), allow_swap=False)
    assert ev["swapped_raw"] and ev["raw_score"] > 0.95 and not ev_wall["swapped_raw"] and ev_wall["raw_score"] < ev["raw_score"]


def test_group_size_uses_all_members():
    ev = S.size_eval([(0.5, 0.9, 0.5), (0.6, 0.9, 0.5)], (0.55, 0.9, 0.5))
    assert ev["fits_raw"] and ev["raw_score"] > 0.9
    assert not S.size_eval([(0.5, 0.9, 0.5), (1.2, 0.9, 0.5)], (0.55, 0.9, 0.5))["fits_scaled"]


def P(pid, slug="sandalye", dims=(0.5, 0.9, 0.55), fam=None, ok=True):
    return Product(pid, f"Prod {pid}", *dims, slug, "FLOOR", (), f"https://x/{pid}.glb", f"products/{pid}/{pid}.glb", ok, fam)


class Row:
    def __init__(self, pid, iid, so=0):
        self.product_id, self.image_id, self.sort_order = pid, iid, so


def gallery(vecs: dict):
    rows = [Row(p, f"img-{p}") for p in vecs]
    return S.Gallery.from_store(rows, np.stack(list(vecs.values())))


def test_appearance_decides_between_equal_sizes_and_incompatible_categories_are_excluded():
    prods = [P("near"), P("far"), P("sofa", slug="kanepe"), P("badbounds", ok=False)]
    gal = gallery({"near": unit(1, 0.05, 0), "far": unit(0, 1, 0), "sofa": unit(1, 0, 0), "badbounds": unit(1, 0, 0)})
    ctx = S.GroupCtx("seating.chair", [(0.5, 0.9, 0.55)], {"sandalye": 1.0}, False, [{"siglip2": unit(1, 0, 0)}], None, None)
    top, stats = S.rank_group(ctx, prods, {"siglip2": gal}, product_colours={}, product_material=None)
    assert [c["product_id"] for c in top] == ["near", "far"] and stats["excluded"] == {"no_compat": 1, "bounds": 1, "bad_dims": 0}
    assert top[0]["components"]["appearance"] > 0.9 and top[1]["components"]["appearance"] == 0.0
    assert top[0]["score_raw"] <= top[0]["score_scaled"] + 1e-9 and top[0]["score_tinted"] >= top[0]["score_scaled"] - 1e-9


def test_no_photo_group_uses_size_weights_and_family_duplicates_are_folded():
    prods = [P("a", fam="f1"), P("b", fam="f1", dims=(0.5, 0.9, 0.56)), P("c", dims=(0.8, 0.9, 0.8))]
    ctx = S.GroupCtx("seating.chair", [(0.5, 0.9, 0.55)], {"sandalye": 1.0}, False, [], None, None)
    top, stats = S.rank_group(ctx, prods, {}, product_colours={}, product_material=None)
    assert stats["weights"] == "no-photo" and top[0]["product_id"] == "a" and len(top) == 2 and top[0]["family_members"][0]["product_id"] == "b"
    assert top[0]["components"]["appearance"] is None


def test_material_and_colour_enter_the_score():
    from m9_match.colour import DominantColour, hex_to_lab

    lab = tuple(hex_to_lab("#808080"))
    dc = lambda hx: DominantColour(lab=tuple(hex_to_lab(hx)), hex=hx, chroma=0, achromatic=True, lightness_class="x", share=1, background_fraction=0.5, clusters=[])
    prods = [P("grey"), P("red")]
    gal = gallery({"grey": unit(1, 0, 0), "red": unit(1, 0, 0)})
    ctx = S.GroupCtx("seating.chair", [(0.5, 0.9, 0.55)], {"sandalye": 1.0}, False, [{"siglip2": unit(1, 0, 0)}], lab, np.array([0.9, 0.1]))
    top, _ = S.rank_group(ctx, prods, {"siglip2": gal}, product_colours={"grey": dc("#808080"), "red": dc("#c01818")},
                          product_material={"grey": np.array([0.9, 0.1]), "red": np.array([0.1, 0.9])})
    assert top[0]["product_id"] == "grey" and top[0]["components"]["material"] > top[1]["components"]["material"] and top[0]["components"]["colour"] > top[1]["components"]["colour"]


# ---------------------------------------------------------------- objects, labels, A-candidates


def doc(*objs):
    return {"capturedObjects": list(objs)}


def ob(i, cat, w, h, d, x=0.0, z=0.0, rot=0.0, **kw):
    return {"id": i, "category": cat, "width": w, "height": h, "depth": d, "position": {"x": x, "y": 0, "z": z}, "rotationY": rot, "source": "ROOMPLAN", **kw}


def test_labels_override_category_and_force_the_path():
    labels = {"abcdef12": {"label": "TV unit", "category": "storage.tv_unit", "path": "B"}, "_notes": {"x": 1}}
    objs = O.objects_from_document(doc(ob("abcdef12-0000", "storage.cabinet", 1.9, 0.7, 0.6), ob("zzzzzz00-0000", "structure.stairs", 1, 1, 1)), labels)
    tv = next(o for o in objs if o.id.startswith("abcdef12"))
    assert tv.category == "storage.tv_unit" and tv.scan_category == "storage.cabinet" and tv.label["label"] == "TV unit"
    assert not next(o for o in objs if o.category == "structure.stairs").replaceable
    with pytest.raises(ValueError):
        O.label_for("abcdef12-0000", {"abcdef12": {}, "abcdef12-00": {}, "abcdef1": {}})
    assert O.compat_for("storage.tv_unit")["tv-unitesi"] == 1.0 and O.compat_for("tables.console")["konsol-dresuar"] == 1.0


def test_labels_file_validation(tmp_path):
    p = tmp_path / "l.json"
    p.write_text(json.dumps({"abcdef12": {"path": "D"}}))
    with pytest.raises(ValueError):
        O.load_labels(p)
    p.write_text(json.dumps({"abcdef12": {"path": "A-candidate"}, "_notes": "free"}))
    assert O.load_labels(p)["abcdef12"]["path"] == "A-candidate" and O.load_labels(None) == {}


def test_a_candidates_kitchen_cabinets_and_storage_next_to_appliances():
    objs = O.objects_from_document(doc(
        ob("fridge0000", "appliances.refrigerator", 0.8, 2.1, 0.7, x=0.0, z=0.0),
        ob("box-near00", "storage.cabinet", 0.6, 0.9, 0.6, x=0.75, z=0.0),             # 0.05 m from the fridge
        ob("box-far000", "storage.cabinet", 0.6, 0.9, 0.6, x=3.0, z=0.0),
        ob("box-rot000", "storage.cabinet", 0.6, 0.9, 0.6, x=0.0, z=0.7, rot=1.5707963),  # rotated, touching in z
        ob("wallcab000", "kitchen.wall_cabinet", 2.4, 0.9, 0.4, x=5, z=5),
        ob("sofa000000", "seating.sofa", 2.0, 0.8, 0.9, x=0.4, z=0.0),
    ))
    a = O.a_candidates(objs)
    assert set(a) == {"box-near00", "box-rot000", "wallcab000"} and a["box-near00"]["adjacent_to"] == ["fridge00"]
    assert O.footprint_gap(next(o for o in objs if o.id == "box-far000"), next(o for o in objs if o.id == "fridge0000")) == pytest.approx(2.3, abs=0.01)


def test_owner_label_can_remove_a_storage_box_from_the_a_candidates():
    objs = O.objects_from_document(doc(ob("fridge0000", "appliances.refrigerator", 0.8, 2.1, 0.7), ob("console000", "storage.cabinet", 0.6, 0.9, 0.6, x=0.75)),
                                   {"console0": {"category": "tables.console", "path": "B"}})
    assert O.a_candidates(objs) == {}


# ---------------------------------------------------------------- crops keyed by kind and index


def crop_row(obj, kind, idx, body, key=None, meta=None):
    return roomdata.CropRef(obj, idx, 0, key or f"u/crops/{obj}/{kind.lower()}-{idx}.jpg", hashlib.sha256(body).hexdigest(), 64, 64, meta or {}, kind)


class Src:
    def __init__(self, files):
        self.files, self.log = files, []

    def get(self, k):
        self.log.append(k)
        return self.files[k]


def test_match_and_gen_crops_with_the_same_index_do_not_overwrite_each_other(data_home, tmp_path):
    m, g = solid_jpeg((200, 30, 30)), solid_jpeg((30, 30, 200))
    rows = [crop_row("o1", "MATCH", 0, m, "k/m0"), crop_row("o1", "GEN", 0, g, "k/g0")]
    room = roomdata.RoomData("R", {}, rows)
    gen_dir = tmp_path / "gen" / "o1" / "views"
    gen_dir.mkdir(parents=True)
    (gen_dir / "gen-0.jpg").write_bytes(g)
    src = Src({"k/m0": m})
    tdir = tmp_path / "trial"
    crops, warnings = crops_mod.collect_crops(room, tdir, gen_dir=tmp_path / "gen", s3=src)
    names = sorted(c.path.name for c in crops["o1"])
    assert names == ["GEN-0.jpg", "MATCH-0.jpg"] and warnings == [] and src.log == ["k/m0"]  # the GEN crop came from the local cache, MATCH from the bucket
    assert (tdir / "crops/o1/MATCH-0.jpg").read_bytes() == m and (tdir / "crops/o1/GEN-0.jpg").read_bytes() == g
    again, _ = crops_mod.collect_crops(room, tdir, gen_dir=tmp_path / "gen", s3=src)
    assert src.log == ["k/m0"] and {c.origin for c in again["o1"]} == {"trial-cache"}


def test_crop_with_wrong_hash_or_no_source_is_skipped_with_a_warning(data_home, tmp_path):
    body = solid_jpeg()
    bad = roomdata.CropRef("o2", 0, 0, "k/x", "0" * 64, 64, 64, {}, "MATCH")
    room = roomdata.RoomData("R", {}, [bad, crop_row("o2", "GEN", 1, body)])
    crops, warnings = crops_mod.collect_crops(room, tmp_path / "t", gen_dir=tmp_path / "none", s3=Src({"k/x": body}))
    assert crops == {} and len(warnings) == 2
    assert crops_mod.crop_name("GEN", 3) == "GEN-3.jpg"
    with pytest.raises(ValueError):
        crops_mod.crop_name("../x", 1)


def test_run_room_keeps_gen_and_match_crops_apart(data_home):
    from m9_match import catalog
    from m9_match.run import run_room

    m, g = solid_jpeg((10, 10, 10)), solid_jpeg((240, 200, 20))
    meta = {"boxInCrop": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}}
    room = roomdata.RoomData("R", {"capturedObjects": [ob("11111111-1111-1111-1111-111111111111", "seating.sofa", 2, 0.9, 0.9)]},
                             [crop_row("11111111-1111-1111-1111-111111111111", "MATCH", 0, m, "k/m", meta), crop_row("11111111-1111-1111-1111-111111111111", "GEN", 0, g, "k/g", meta)])

    class Conn:
        def run(self, sql, **p):
            return []

    class SrcX:
        def get(self, k):
            return {"k/m": m, "k/g": g}[k]

    store = EmbeddingStore("stub")
    be = StubBackend()
    store.write_meta(be)
    rep = run_room(room, catalog_conn=Conn(), crop_source=SrcX(), backend=be, store=store, colours={}, slug_map=catalog.capture_slug_map())
    d = data_home / "runs" / "R" / "crops" / "11111111-1111-1111-1111-111111111111"
    assert (d / "0.jpg").read_bytes() == m and (d / "gen-0.jpg").read_bytes() == g
    assert [c["key"] for c in rep["objects"][0]["crops"]] == ["0", "gen-0"]


# ---------------------------------------------------------------- plan, outputs, CLI


def synthetic_plan(threshold=0.6):
    objs = O.objects_from_document(doc(
        ob("chair000-1", "seating.chair", 0.53, 1.29, 0.64), ob("chair000-2", "seating.chair", 0.53, 1.29, 0.64),
        ob("tvunit0000", "storage.cabinet", 1.95, 0.72, 0.67), ob("island0000", "storage.cabinet", 1.58, 1.2, 0.58),
        ob("stairs0000", "structure.stairs", 1, 1.5, 1.5), ob("tv0000<b>", "electronics.television", 1.67, 1.02, 0.1),
    ), {"tvunit00": {"label": "TV unit", "category": "storage.tv_unit", "path": "B"}, "island00": {"label": "island", "category": "kitchen.base_cabinet", "path": "A-candidate", "flag": "island not in CV3 v1"}})
    prods = [P("chairA", dims=(0.55, 0.88, 0.6)), P("chairB", dims=(0.5, 0.9, 0.55)), P("tvu1", slug="tv-unitesi", dims=(1.9, 0.6, 0.45)),
             P("kb", slug="mutfak-dolabi", dims=(0.6, 0.86, 0.6)), P("tvx", slug="televizyon", dims=(0.91, 0.55, 0.3))]
    return plan_mod.build_plan("R", objs, crops={}, obj_vecs={}, obj_material={}, obj_crop_lab={}, galleries={}, products=prods, children={}, product_colours={}, product_material=None,
                               slug_map={"electronics.television": "televizyon"}, threshold=threshold, labels_doc={"_notes": {"n": 1}})


def test_build_plan_paths_labels_and_summary():
    p = synthetic_plan()
    rows = {r["object"]: r for r in p["objects"]}
    assert rows["island00"]["path"] == "A-candidate" and "island not in CV3 v1" in rows["island00"]["path_reason"] and rows["island00"]["top3"]
    assert rows["tvunit00"]["category"] == "storage.tv_unit" and rows["tvunit00"]["top3"][0]["product_id"] == "tvu1" and rows["tvunit00"]["owner_path"] == "B"
    assert rows["stairs00"]["path"] == "keep-box" and rows["stairs00"]["group"] == "-" and rows["stairs00"]["top3"] == []
    assert len({r["group"] for r in p["objects"] if r["category"] == "seating.chair"}) == 1
    s = p["summary"]
    assert s["by_path"]["A-candidate"] == 1 and s["objects"] == 6 and s["groups"] == 4 and p["owner_labels"]["_notes"] == {"n": 1}
    tv = rows["tv0000<b"]
    assert tv["path"] == "keep-box" and tv["b_decision"] == "keep-box"  # a 75" TV cannot be a 0.91 m product even scaled
    assert json.dumps(p)  # fully serialisable (no numpy, no private keys)
    assert all("_ev" not in c for g in p["groups"] for c in g["candidates"])


def test_threshold_moves_objects_between_b_and_keep_box():
    low, high = synthetic_plan(0.1), synthetic_plan(0.99)
    assert low["summary"]["objects_b_at_or_above_threshold"] > high["summary"]["objects_b_at_or_above_threshold"] == 0
    assert all(w["score"] >= 0.1 for w in low["summary"]["weakest_b"]) and low["summary"]["weakest_b"] == sorted(low["summary"]["weakest_b"], key=lambda w: w["score"])


def test_table_csv_and_html_are_written_and_escaped(tmp_path, data_home):
    p = synthetic_plan(0.1)
    csv_text = plan_mod.table_csv(p["objects"])
    lines = csv_text.strip().splitlines()
    assert lines[0].startswith("object,category,w,h,d") and len(lines) == 1 + len(p["objects"])
    ci = crops_mod.CropItem("chair000-1", "MATCH", 0, tmp_path / "a b.jpg", "0" * 64, None, 0, "x")
    page = html_mod.render(p, {"chair000-1": [ci]}, {})
    assert "<script" not in page and "file://" in page and "a%20b.jpg" in page
    assert "tv0000<b" not in page and "tv0000&lt;b" in page
    paths = plan_mod.write_outputs(p, tmp_path, crops={}, image_idx={}, html_fn=html_mod.render)
    assert set(json.loads(paths["plan"].read_text())) >= {"summary", "groups", "objects", "params", "diagnostics"} and paths["compare"].read_text().startswith("<!doctype html>")


def make_world(data_home, tmp_path):
    """Room with one chair pair (GEN crops in the gen cache), products with GLBs, stub stores for both models."""
    body = solid_jpeg((120, 80, 40))
    objs = [ob("c1111111-0000-0000-0000-000000000001", "seating.chair", 0.5, 0.9, 0.55), ob("c2222222-0000-0000-0000-000000000002", "seating.chair", 0.5, 0.9, 0.55),
            ob("s3333333-0000-0000-0000-000000000003", "structure.stairs", 1, 1, 1)]
    rows = [(objs[0]["id"], 0, 0, "k/g0", hashlib.sha256(body).hexdigest(), 64, 64, {"objectRectInCrop": [0.1, 0.1, 0.8, 0.8]}, "GEN")]
    gen = data_home / "gen" / "R" / objs[0]["id"] / "views"
    gen.mkdir(parents=True)
    (gen / "gen-0.jpg").write_bytes(body)
    prod_rows = [("pA", "Chair A", 0.5, 0.9, 0.55, "sandalye", "FLOOR", ["wood"], [], "https://x/a.glb", "products/pA/a.glb", 0.5, 0.9, 0.55),
                 ("pB", "Chair B", 0.9, 0.9, 0.9, "sandalye", "FLOOR", [], [], "https://x/b.glb", "products/pB/b.glb", None, None, None)]

    class Conn:
        def __init__(self):
            self.sql = []

        def run(self, sql, **p):
            self.sql.append(sql)
            if "FROM rooms" in sql:
                return [[{"capturedObjects": objs}]]
            if "information_schema" in sql:
                return [[1]]
            if "FROM room_object_crops" in sql:
                return rows
            if "FROM products p" in sql:
                return prod_rows
            if "FROM categories c JOIN categories p" in sql:
                return [("oturma-grubu", "koltuk")]
            if "FROM product_family_members" in sql:
                return []
            raise AssertionError(sql)

        def close(self):
            pass

    be = StubBackend()
    for key in ("siglip2", "dinov2"):
        st = EmbeddingStore(key)
        st.write_meta(be)
        st.add([{"image_id": f"i{p}", "product_id": p, "category_slug": "sandalye", "sort_order": 0, "sha256": "0" * 64} for p in ("pA", "pB")],
               be.embed_images([__import__("PIL.Image", fromlist=["x"]).open(__import__("io").BytesIO(body))] * 2), be.version())
    return Conn(), be


def test_run_plan_end_to_end_with_stub_models_writes_only_under_the_trial_dir(data_home, tmp_path):
    conn, be = make_world(data_home, tmp_path)
    labels = tmp_path / "labels.json"
    labels.write_text(json.dumps({"c1111111": {"label": "dining chair"}}))
    plan = plan_mod.run_plan("R", labels_path=labels, room_conn=conn, backend_factory=lambda key, revision=None, device=None: be, s3=None)
    out = data_home / "trial" / "R"
    assert (out / "plan.json").is_file() and (out / "compare.html").is_file() and (out / "table.csv").is_file()
    assert (out / "crops" / plan["objects"][0]["object_id"] / "GEN-0.jpg").is_file()
    s = plan["summary"]
    assert s["groups"] == 1 and s["objects"] == 3 and plan["crop_counts"]["objects_with_vectors"] == 1
    chair = next(r for r in plan["objects"] if r["object"] == "c1111111")
    assert chair["owner_label"] == "dining chair" and chair["top3"][0]["product_id"] == "pA" and chair["basis"] == "photo"
    assert next(r for r in plan["objects"] if r["object"] == "c2222222")["basis"] == "size-only"
    assert conn.sql and all(q.lstrip().upper().startswith(("SELECT", "WITH")) for q in conn.sql)
    # a second run with --no-embed reuses the cached vectors and does not call the model
    calls = be.calls
    plan_mod.run_plan("R", room_conn=conn, backend_factory=lambda key, revision=None, device=None: be, s3=None, no_embed=True)
    assert be.calls == calls


def test_cli_parses_trial_plan(monkeypatch, tmp_path, data_home):
    seen = {}

    def fake(room, **kw):
        seen.update(room=room, **kw)
        return {"summary": {"objects": 1, "groups": 1, "objects_b_at_or_above_threshold": 0, "groups_b_at_or_above_threshold": 0, "by_path": {"A-candidate": 0, "keep-box": 1, "B": 0}}, "_paths": {"plan": "p"}, "warnings": ["w"]}

    monkeypatch.setattr(plan_mod, "run_plan", fake)
    lines = []
    assert cli.main(["trial", "plan", "--room", "R", "--labels", str(tmp_path / "l.json"), "--threshold", "0.7", "--no-embed"], out=lines.append) == 0
    assert seen["room"] == "R" and seen["threshold"] == 0.7 and seen["no_embed"] and seen["labels_path"].name == "l.json" and any("warning: w" in l for l in lines)


# ---------------------------------------------------------------- review fixes


def test_dinov2_only_pairs_skip_the_embedding_gate_and_best_fit_group_wins():
    far = np.stack([unit(1, 0, 0), unit(0, 1, 0)])
    a = G.GItem("a", "seating.chair", (0.5, 0.9, 0.5), None, {"dinov2": far[0]})
    b = G.GItem("b", "seating.chair", (0.5, 0.9, 0.5), None, {"dinov2": far[1]})  # orthogonal DINOv2 vectors would fail any SigLIP-style tau
    assert G.embedding_similarity(a, b) is None and G.link(a, b)["ok"] and len(G.group_items([a, b])) == 1
    # best fit: x (no photo) fits both groups by size rules, but is nearer in size to the second group
    g1 = [gi("p1", dims=(1.00, 0.85, 0.55), vec=unit(1, 0, 0)), gi("p2", dims=(1.00, 0.85, 0.55), vec=unit(0, 1, 0))]
    g2 = [gi("q1", dims=(1.12, 0.8, 0.5), vec=unit(0, 0, 1)), gi("q2", dims=(1.12, 0.8, 0.5), vec=unit(0.0, 0.1, 1))]
    x = gi("x", dims=(1.10, 0.8, 0.5))
    assert all(G.link(x, m)["ok"] for m in g1 + g2)  # first-fit would pick the p group (earlier, larger); best fit must pick q
    groups = G.group_items(g1 + g2 + [x], tau=0.8)
    host = next(g for g in groups if "x" in g["members"])
    assert set(host["members"]) >= {"x"} and "q1" in host["members"] and "p1" not in host["members"]


def test_photos_without_any_gallery_use_the_no_photo_weights():
    ctx = S.GroupCtx("seating.chair", [(0.5, 0.9, 0.55)], {"sandalye": 1.0}, False, [{"siglip2": unit(1, 0, 0)}], None, None)
    top, stats = S.rank_group(ctx, [P("a")], {}, product_colours={}, product_material=None)
    assert stats["weights"] == "no-photo" and top[0]["components"]["appearance"] is None and top[0]["score"] > 0.8


def test_malformed_colour_hex_does_not_break_grouping_or_planning():
    assert not G.link(gi("a", hexc="zzz"), gi("b", hexc="#123"))["why"] == "colour"
    objs = O.objects_from_document(doc(ob("chair000-1", "seating.chair", 0.5, 0.9, 0.55, colorHex="not-a-colour"), ob("chair000-2", "seating.chair", 0.5, 0.9, 0.55, colorHex="#12")))
    p = plan_mod.build_plan("R", objs, crops={}, obj_vecs={}, obj_material={}, obj_crop_lab={}, galleries={}, products=[P("a")], children={}, product_colours={}, product_material=None, slug_map={})
    assert p["groups"][0]["colour_source"] is None and p["objects"][0]["top3"]


def test_csv_cells_that_look_like_formulas_are_neutralised():
    p = synthetic_plan(0.1)
    p["objects"][0]["owner_label"] = '=HYPERLINK("http://x")'
    p["objects"][0]["top3"][0]["name"] = "@SUM(A1)"
    p["objects"][1]["top3"][0]["name"] = "-cmd|' /C calc'!A0"
    import csv as csvmod
    import io as iomod
    rows = list(csvmod.reader(iomod.StringIO(plan_mod.table_csv(p["objects"]))))
    flat = [c for r in rows[1:] for c in r]
    assert "'=HYPERLINK(\"http://x\")" in flat and "'@SUM(A1)" in flat and "'-cmd|' /C calc'!A0" in flat
    assert not any(c[:1] in "=+@" for c in flat if c) and not any(c.startswith("-") and not c.replace("-", "").replace(".", "").isdigit() for c in flat)


def test_html_escapes_names_and_urls_and_limits_remote_images(tmp_path):
    p = synthetic_plan(0.1)
    evil = '"><img src=x onerror=alert(1)>'
    c = p["groups"][0]["candidates"][0] if p["groups"][0]["candidates"] else next(g for g in p["groups"] if g["candidates"])["candidates"][0]
    c["name"], c["glb"], c["image_id"] = evil, evil + ".glb", "i1"
    page = html_mod.render(p, {}, {"i1": {"file": None, "url": "http://evil.example/a.jpg"}})
    assert "onerror=alert(1)>" not in page and "&lt;img src=x onerror" in page and "evil.example" not in page
    assert "http-equiv=\"Content-Security-Policy\"" in page and "script-src &#x27;none&#x27;" in page
    ok = html_mod.render(p, {}, {"i1": {"file": None, "url": "https://assets.renoda.app/products/p/images/i.jpg"}})
    assert "https://assets.renoda.app/products/p/images/i.jpg" in ok
    for bad in ("https://assets.renoda.app.evil.example/a.jpg", "https://user@assets.renoda.app/a.jpg", "https://assets.renoda.app:8443/a.jpg", "javascript:alert(1)", None):
        assert html_mod.safe_remote(bad) is None


def test_damaged_vector_cache_is_a_cold_cache_and_the_key_includes_the_box(tmp_path, data_home):
    d = tmp_path / "t"
    cache = crops_mod.VectorCache(d, "siglip2", "v1")
    cache.path.write_bytes(b"not an npz")
    assert crops_mod.VectorCache(d, "siglip2", "v1").vecs == {}
    a = crops_mod.CropItem("o", "GEN", 0, tmp_path / "x.jpg", "a" * 64, [0.1, 0.1, 0.8, 0.8], 0, "x")
    b = crops_mod.CropItem("o", "GEN", 0, tmp_path / "x.jpg", "a" * 64, [0.2, 0.1, 0.8, 0.8], 0, "x")
    assert a.key != b.key and a.key == crops_mod.CropItem("o", "GEN", 0, tmp_path / "y.jpg", "a" * 64, [0.1, 0.1, 0.8, 0.8], 0, "x").key


def test_loaded_revision_mismatch_is_refused(data_home, tmp_path):
    from types import SimpleNamespace

    conn, be = make_world(data_home, tmp_path)
    be._model = SimpleNamespace(config=SimpleNamespace(_commit_hash="someotherhash"))
    with pytest.raises(RuntimeError, match="differs from the store"):
        plan_mod.run_plan("R", room_conn=conn, backend_factory=lambda key, revision=None, device=None: be, s3=None)
    assert plan_mod.loaded_revision(StubBackend()) is None


def strip_created(p):
    return {k: v for k, v in p.items() if k != "created_at"}


def test_two_runs_give_identical_plans_apart_from_created_at():
    assert strip_created(synthetic_plan()) == strip_created(synthetic_plan())


def test_review_page_serves_gen_crops_and_old_reports_without_key(data_home):
    import threading
    import urllib.request

    from m9_match import catalog, review
    from m9_match.run import run_room

    oid = "11111111-1111-1111-1111-111111111111"
    m, g = solid_jpeg((10, 10, 10)), solid_jpeg((240, 200, 20))
    room = roomdata.RoomData("R", {"capturedObjects": [ob(oid, "seating.sofa", 2, 0.9, 0.9)]}, [crop_row(oid, "MATCH", 0, m, "k/m"), crop_row(oid, "GEN", 0, g, "k/g")])

    class Conn:
        def run(self, sql, **p):
            return []

    class SrcX:
        def get(self, k):
            return {"k/m": m, "k/g": g}[k]

    store = EmbeddingStore("stub")
    be = StubBackend()
    store.write_meta(be)
    rep = run_room(room, catalog_conn=Conn(), crop_source=SrcX(), backend=be, store=store, colours={}, slug_map=catalog.capture_slug_map())
    old = json.loads(json.dumps(rep))
    for c in old["objects"][0]["crops"]:
        c.pop("key"), c.pop("kind")
    page_old = review.render_room(old, [])
    assert f"/crop/R/{oid}/0\"" in page_old and "gen-" not in page_old  # an old report still links by index
    assert f"/crop/R/{oid}/gen-0\"" in review.render_room(rep, [])
    srv = review.make_server("127.0.0.1", 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        port = srv.server_address[1]
        for name, body in (("0", m), ("gen-0", g)):
            r = urllib.request.urlopen(f"http://127.0.0.1:{port}/crop/R/{oid}/{name}")
            assert r.headers["Content-Type"] == "image/jpeg" and r.read() == body
    finally:
        srv.shutdown()
        srv.server_close()


def test_curtain_width_eval_ignores_height_and_never_vetoes():
    from m9_match.trial import score as s
    ev140 = s.width_eval([(1.117, 2.41, 0.15)], (1.41, 2.5, 0.11))
    ev280 = s.width_eval([(1.117, 2.41, 0.15)], (2.81, 2.5, 0.11))
    assert ev140["fits_scaled"] and ev280["fits_scaled"] and ev140["scale"] == 1.0
    assert ev140["scaled_score"] > ev280["scaled_score"]
    short = s.width_eval([(1.41, 1.0, 0.15)], (1.41, 2.5, 0.11))
    assert short["scaled_score"] == 1.0  # a half-seen (short) box does not count against the drop
    assert s.member_size((1.41, 0.9, 0.1), short)["scaled_score"] == 1.0


def test_flex_width_category_is_curtain_only():
    from m9_match.trial import score as s
    assert s.FLEX_WIDTH_CATEGORIES == frozenset({"textiles.curtain"})


def test_curtain_runs_merge_two_panels_of_one_window_only():
    from m9_match.trial.objects import TrialObject
    from m9_match.trial.plan import curtain_runs, run_place
    mk = lambda i, x, z, w, r=-3.14159: TrialObject(i * 8, "textiles.curtain", "textiles.curtain", "DETECTOR", w, 1.0, 0.15, None, x, 1.0, z, r)
    a, b, far = mk("a", 5.73, 5.60, 0.47), mk("b", 4.91, 5.60, 0.46), mk("c", 1.0, 5.60, 0.5)
    other_wall = mk("d", 5.3, 3.0, 0.5, 1.5708)
    runs = curtain_runs([a, b, far, other_wall])
    sizes = sorted(len(r) for r in runs)
    assert sizes == [1, 1, 2]
    pair = next(r for r in runs if len(r) == 2)
    pl = run_place(pair)
    assert abs(pl["width"] - 1.285) < 0.01 and abs(pl["z"] - 5.60) < 1e-6 and 5.2 < pl["x"] < 5.4


def test_curtain_runs_are_order_independent_and_split_at_a_pier():
    from m9_match.trial.objects import TrialObject
    from m9_match.trial.plan import curtain_runs
    mk = lambda i, x, w=0.5, r=1.54: TrialObject(i * 8, "textiles.curtain", "textiles.curtain", "DETECTOR", w, 1.0, 0.15, None, 1.0, 1.0, x, r)
    # A(0) C(2.0) B(1.0) with yaws on both sides of a rounding bucket: still one run (2.5 m <= 2.8)
    a, c, b = mk("a", 0.0), mk("c", 2.0, r=1.56), mk("b", 1.0)
    runs = curtain_runs([a, c, b])
    assert [len(r) for r in runs] == [3]
    # two windows with a pier: the chain is wider than any curtain, so every box stays alone
    far = [mk(str(k), k * 1.1, w=0.6) for k in range(4)]
    assert sorted(len(r) for r in curtain_runs(far)) == [1, 1, 1, 1]


def test_catalogue_families_only_fill_gaps_and_keep_the_first():
    from m9_match.trial import products as pm

    class C:
        def run(self, sql, **p):
            if "product_family_members" in sql:
                return [("p1", "famA"), ("p1", "famB"), ("p2", "famC")]
            return []

    pm.fetch_products(C(), {"p2": "derived"})  # no products rows: only checks the query path runs
    assert "c.slug = 'perde'" in pm.FAMILY_SQL
