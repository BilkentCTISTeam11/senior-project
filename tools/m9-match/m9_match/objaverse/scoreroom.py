"""`objaverse score --room <id>`: for every keep-box and B group of the trial plan, rank Objaverse candidates, fetch the GLBs of the best ones
(up to MAX_TRIES, stop at three that pass the quality filters), re-rank those with size, write objaverse/scores-<room>.json."""
from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from .. import catalog
from ..colour import dominant_colour, hex_to_lab
from ..gen.common import write_json
from ..paths import data_root
from ..trial import objects as objects_mod
from ..trial import score as score_mod
from . import categories, fetch, glb as glb_mod, rank as rank_mod, thumbs as thumbs_mod

WANTED_PATHS = ("keep-box", "B")


def trial_dir(room_id: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", room_id):
        raise ValueError("unsafe room id")
    return data_root() / "trial" / room_id


def group_colour(rows: list[dict], tdir: Path, room_id: str) -> tuple[tuple | None, str | None]:
    """Mean Lab of the members' RoomPlan colorHex, else of the masked GEN crops (as the trial), else the dominant colour of a MATCH crop."""
    labs = []
    for r in rows:
        if r.get("color_hex"):
            try:
                labs.append(np.asarray(hex_to_lab(r["color_hex"]), dtype=float))
            except (ValueError, TypeError):
                pass
    if labs:
        return tuple(float(x) for x in np.mean(np.stack(labs), axis=0)), "RoomPlan colorHex"
    from ..trial import plan as plan_mod

    gen_dir = data_root() / "gen" / room_id
    for r in rows:
        items = []
        for p in sorted((tdir / "crops" / r["object_id"]).glob("GEN-*.jpg")):
            items.append(SimpleNamespace(kind="GEN", object_id=r["object_id"], index=int(p.stem.split("-")[1]), path=p))
        lab = plan_mod.crop_lab_from_mask(items, gen_dir) if items else None
        if lab is not None:
            labs.append(np.asarray(lab, dtype=float))
    if labs:
        return tuple(float(x) for x in np.mean(np.stack(labs), axis=0)), "masked crop"
    return None, None


def run_score(room_id: str, *, root: Path | None = None, threshold_note=(0.90, 0.95), out=print, max_groups: int | None = None) -> dict:
    root = root or fetch.objaverse_root()
    tdir = trial_dir(room_id)
    plan = json.loads((tdir / "plan.json").read_text(encoding="utf-8"))
    recs = thumbs_mod.load_candidates(root)
    pool = rank_mod.Pool(root, recs)
    out(f"pool: {len(pool.recs)} embedded candidates, {len(pool.colours)} with a usable colour")
    vec_cache = {m: rank_mod.load_vector_cache(tdir / "vectors" / f"{m}.npz") for m in rank_mod.MODELS}
    obj_vecs = rank_mod.object_vectors(vec_cache)
    slug_map = catalog.capture_slug_map()
    children: dict[str, list[str]] = {}  # catalogue child slugs are not needed: compat_for falls back to the explicit COMPAT table
    slug_for = lambda key: catalog.slug_for_capture_key(key, slug_map)  # noqa: E731
    rows_by_id = {r["object_id"]: r for r in plan["objects"]}
    guard = fetch.DiskGuard(root)
    results, tried_total, glb_total = [], 0, 0
    wanted = [g for g in plan["groups"] if any(rows_by_id[m]["path"] in WANTED_PATHS for m in g["member_ids"])]
    if max_groups:
        wanted = wanted[:max_groups]
    for g in wanted:
        members = [rows_by_id[m] for m in g["member_ids"]]
        cat = g["category"]
        cat_compat = objects_mod.compat_for(cat, slug_map, children)
        compat_fn = lambda oc, ck, cc=cat_compat: categories.compat(oc, ck, cc, slug_for)  # noqa: E731
        vecs = [obj_vecs[m["object_id"]] for m in members if m["object_id"] in obj_vecs]
        lab, lab_src = group_colour(members, tdir, room_id)
        dims = [tuple(m["size_m"]) for m in members]
        wall = cat.startswith(objects_mod.WALL_PREFIXES)
        ranked = rank_mod.stage1(pool, cat, vecs, lab, compat_fn)
        tried, passed = [], []
        for cand in ranked:
            if len(passed) >= rank_mod.TOP_N or len(tried) >= rank_mod.MAX_TRIES:
                break
            rec = pool.recs[cand["uid"]]
            res = glb_mod.fetch_and_inspect(root, rec["uid"], rec["glb_path"], guard)
            glb_total += res["status"] == "ok"
            why = [f"glb {res['status']}"] if res["status"] != "ok" else glb_mod.quality(res["info"])
            entry = {**cand, "name": rec["name"], "failed": why, "glb_bytes": res["bytes"]}
            tried.append(entry)
            if not why:
                fit = rank_mod.fit_dims(dims, tuple(res["info"]["extents"]), wall_type=wall)
                passed.append((cand, rec, res["info"], fit))
        tried_total += len(tried)
        final = []
        if passed:
            cands = [rank_mod.Cand(rec["uid"], rec["name"], rec["capture"], None, f"{rec['uid']}.glb", "", fit["dims"], "", True) for _c, rec, _i, fit in passed]
            gal = {m: pool.galleries[m] for m in rank_mod.MODELS}
            ctx = score_mod.GroupCtx(cat, dims, {c.slug: compat_fn(cat, c.slug) for c in cands}, wall, vecs, lab, None)
            top, stats = score_mod.rank_group(ctx, cands, gal, product_colours=pool.colours, product_material=None, top=rank_mod.TOP_N)
            info = {rec["uid"]: (rec, i, fit) for _c, rec, i, fit in passed}
            for t in top:
                rec, i, fit = info[t["product_id"]]
                final.append({
                    "uid": rec["uid"], "name": rec["name"], "score": t["score"], "score_raw": t["score_raw"], "score_scaled": t["score_scaled"], "score_tinted": t["score_tinted"],
                    "components": t["components"], "licence": rec["licence"], "spdx": rec["spdx"], "author": rec["author"], "author_url": rec["author_url"],
                    "source_url": rec["source_url"], "lvis": rec["lvis"], "capture": rec["capture"], "tags": rec["tags"],
                    "glb": {"bytes": next(e["glb_bytes"] for e in tried if e["uid"] == rec["uid"]), "extents_native": [round(x, 4) for x in i["extents"]], "tris": i["tris"],
                            "geometries": i["geometries"], "textured_face_share": round(i["textured_face_share"], 3), "clusters": i["clusters"]},
                    "fit": {"upright": fit["upright"], "native_ratio": round(fit["native_ratio"], 4), "size_m_after_fit": [round(x, 3) for x in fit["dims"]],
                            "native_scale_plausible": 0.5 <= fit["native_ratio"] <= 2.0},
                    "prelim": next(c["prelim"] for c, r2, _i, _f in passed if r2["uid"] == rec["uid"]),
                })
        results.append({"group": g["id"], "category": cat, "member_ids": g["member_ids"], "members": g["members"], "basis": "photo" if vecs else "size-only", "colour_source": lab_src,
                        "has_photo_vectors": bool(vecs), "size_m": g["size_m"], "pool_after_category": len(ranked), "tried": tried, "top": final,
                        "catalogue_best": g["candidates"][0] if g["candidates"] else None})
        out(f"{g['id']} {cat}: {len(ranked)} ranked, {len(tried)} GLBs tried, {len(final)} pass; best {final[0]['score'] if final else '-'} vs catalogue {g['candidates'][0]['score'] if g['candidates'] else '-'}")
    obj_rows = []
    for gr in results:
        best = gr["top"][0]["score"] if gr["top"] else None
        for mid in gr["member_ids"]:
            r = rows_by_id[mid]
            if r["path"] not in WANTED_PATHS:
                continue
            ms = score_mod.member_size
            cat_best = r["top3"][0]["score"] if r["top3"] else None
            obj_rows.append({"object_id": mid, "object": r["object"], "category": r["category"], "path": r["path"], "group": gr["group"], "basis": gr["basis"],
                             "objaverse_best": best, "catalogue_best": cat_best, "objaverse_best_uid": gr["top"][0]["uid"] if gr["top"] else None})
    doc = {"version": 1, "room_id": room_id, "created_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
           "params": {"weights_photo": score_mod.WEIGHTS_PHOTO, "weights_no_photo": score_mod.WEIGHTS_NO_PHOTO, "appearance_cos_range": score_mod.APP_RANGE, "top_n": rank_mod.TOP_N,
                      "max_glb_tries_per_group": rank_mod.MAX_TRIES, "tris_range": [glb_mod.TRIS_MIN, glb_mod.TRIS_MAX], "z_up_penalty": rank_mod.Z_UP_PENALTY,
                      "thresholds": list(threshold_note), "note": "material is not scored; size = box shape after a best uniform rescale (+-15 % window as the catalogue)"},
           "counts": {"groups": len(results), "objects": len(obj_rows), "glb_tried": tried_total, "glb_ok": glb_total, "disk_bytes": fetch.dir_bytes(root)},
           "groups": results, "objects": obj_rows}
    write_json(root / f"scores-{room_id}.json", doc)
    return doc
