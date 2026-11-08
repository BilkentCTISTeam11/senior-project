import pytest

from m9_match.gen import select as S
from m9_match.roomdata import CropRef, RoomData


def room(objs, crops):
    doc = {"capturedObjects": [{"id": i, "category": c, "width": w, "height": h, "depth": d, "visible": True} for i, c, w, h, d in objs]}
    refs = [CropRef(o, idx, b, f"k/{o}/{idx}", "sha", 10, 10, {"score": sc, "sharpness": sh, "visibility": vis, "boxInCrop": [0, 0, 1, 1]}) for o, idx, b, sc, sh, vis in crops]
    return RoomData("r1", doc, refs)


def test_best_crop_and_rank_value_and_skips():
    r = room([("a", "seating.chair", .5, 1, .5), ("b", "structure.stairs", 1, 1, 1), ("c", "decor.mirror", 2, 1, .05), ("d", "storage.cabinet", 1, 1, .5), ("e", "decor.plant", .4, .8, .4)],
             [("a", 0, 1, 5, 10, 1), ("a", 1, 3, 5, 20, 1), ("b", 0, 0, 9, 9, 1), ("c", 0, 0, 9, 9, 1), ("d", 0, 0, 2, 2, 1)])
    ranked, skipped = S.rank_objects(r, {("a", 1): "2026-11-08T14:38:06+00:00"})
    assert [p.object_id for p in ranked] == ["a", "d"] and ranked[0].crop_index == 1 and ranked[0].azimuth_bin == 3
    assert ranked[0].crop_created_at.startswith("2026-11-08")
    why = {s["object_id"]: s["reason"] for s in skipped}
    assert why == {"b": "structure", "c": "thin (flat) object", "e": "no crops"}


def test_category_cap_and_subset_roles():
    objs = [(f"c{i}", "seating.chair", .5, 1, .5) for i in range(5)] + [("sofa", "seating.sofa", 2, .7, 1), ("cab", "storage.cabinet", 1, 1, .5), ("tbl", "tables", 1, .7, 1)]
    crops = [(f"c{i}", 0, 0, 10 - i, 1, 1) for i in range(5)] + [("sofa", 0, 0, 1, 1, 1), ("cab", 0, 0, 1, 1, 1), ("tbl", 0, 0, 1, 1, 1)]
    ranked, _ = S.rank_objects(room(objs, crops))
    chosen = S.choose(ranked)
    assert sum(p.category == "seating.chair" for p in chosen) == 3 and len(chosen) == 6
    sub = S.choose_subset(chosen, ranked)
    assert [p.object_id for p in sub] == ["c0", "sofa", "cab"]


def test_subset_override_by_object_id_and_unknown_rejected():
    objs = [("a", "seating.chair", .5, 1, .5), ("b", "tables", 1, .7, 1)]
    ranked, _ = S.rank_objects(room(objs, [("a", 0, 0, 1, 1, 1), ("b", 0, 0, 1, 1, 1)]))
    sub = S.choose_subset(S.choose(ranked), ranked, ["b"])
    assert [p.object_id for p in sub] == ["b"]
    with pytest.raises(ValueError):
        S.choose_subset([], ranked, ["zzz"])


def test_plan_total_is_exact_and_within_budget():
    objs = [(f"o{i}", cat, .6, 1, .6) for i, cat in enumerate(["seating.chair", "seating.armchair", "storage.cabinet", "tables", "tables.coffee", "decor.plant", "appliances.oven", "lighting.chandelier", "seating.sofa", "kitchen.wall_cabinet", "decor.plant"])]
    crops = [(f"o{i}", 0, 0, 5 - i * 0.1, 10, 1) for i in range(11)]
    plan = S.build_plan(room(objs, crops))
    assert len(plan["objects"]) == 10 and len(plan["subset"]) == 3
    assert plan["total_usd"] == 1.625 and len(plan["calls"]) == 16
    text = S.render_plan(plan)
    assert "TOTAL 16 calls = $1.625" in text
