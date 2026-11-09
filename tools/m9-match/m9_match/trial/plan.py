"""`trial plan`: load the room, group duplicates (C), rank catalogue candidates per group (B), flag A-candidates, write
~/m9-match-data/trial/<room>/{plan.json,table.json,table.csv,compare.html}. No database or bucket write, no network except the
loopback bucket GET for crops that are not cached yet."""
from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import os
from pathlib import Path

import numpy as np

from .. import catalog, roomdata
from ..colour import dominant_colour, hex_to_lab, lab_to_srgb
from ..embed import EmbeddingStore, NEUTRAL_BG
from ..families import load_families
from ..gen.common import write_json, write_private
from ..material import MATERIALS, TEMPLATE, MaterialClassifier
from ..paths import data_root, ensure_private_dir
from ..run import colours_from_features
from . import crops as crops_mod
from . import group as group_mod
from . import objects as objects_mod
from . import products as products_mod
from . import score as score_mod
from .group import GItem

PLAN_VERSION = 1
DEFAULT_THRESHOLD = 0.60
SIZE_ONLY_EXTRA = 0.10  # a group with no photo must beat the threshold by this much
MODELS = ("siglip2", "dinov2")
TEXT_KEY = "__material_text__"


def trial_dir(room_id: str) -> Path:
    if not crops_mod.SAFE.match(room_id):
        raise ValueError("unsafe room id")
    return ensure_private_dir(data_root() / "trial" / room_id)


def _clean(c: dict) -> dict:
    return {k: v for k, v in c.items() if not k.startswith("_")}


def _safe_lab(hex_str):
    try:
        return hex_to_lab(hex_str)
    except (ValueError, TypeError):
        return None


def loaded_revision(backend) -> str | None:
    """Commit hash of the weights the model really loaded (transformers' config._commit_hash); None when the backend cannot tell."""
    cfg = getattr(getattr(backend, "_model", None), "config", None)
    return getattr(cfg, "_commit_hash", None)


def _mean_lab(labs: list) -> tuple | None:
    return tuple(float(x) for x in np.mean(np.stack(labs), axis=0)) if labs else None


RUN_MAX_GAP = 0.8  # m between the edges of two curtain boxes on one wall that are one window's two panels
RUN_MAX_OFFSET = 0.25  # m off the same wall line
RUN_MAX_YAW = 0.2  # rad


RUN_MAX_WIDTH = 2.8  # m: the widest curtain sold; a longer chain is more than one window (a pier between two), so it stays apart


def _yaw_diff(a: float, b: float) -> float:
    return abs(math.atan2(math.sin(a - b), math.cos(a - b)))


def _panels(a, b) -> bool:
    """Two boxes are panels of one window: same facing, same wall line, edges within RUN_MAX_GAP along the wall."""
    if _yaw_diff(a.rotation_y, b.rotation_y) > RUN_MAX_YAW:
        return False
    t = (math.cos(a.rotation_y), -math.sin(a.rotation_y))
    n = (math.sin(a.rotation_y), math.cos(a.rotation_y))
    if abs((b.x - a.x) * n[0] + (b.z - a.z) * n[1]) > RUN_MAX_OFFSET:
        return False
    along = (b.x - a.x) * t[0] + (b.z - a.z) * t[1]
    return abs(along) - (a.w + b.w) / 2 <= RUN_MAX_GAP


def curtain_runs(members: list) -> list[list]:
    """Curtain boxes on the same wall line whose edges are close are the panels of one window: merge them into runs
    (pairwise, order-independent clusters). A cluster wider than RUN_MAX_WIDTH is split back into single boxes. A box whose
    yaw is off by pi (RoomPlan's facing ambiguity) does not merge: a safe miss. Width axis = (cos r, -sin r) in x/z."""
    parent = list(range(len(members)))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(members)):
        for j in range(i + 1, len(members)):
            if _panels(members[i], members[j]):
                parent[root(j)] = root(i)
    clusters: dict[int, list] = {}
    for i, m in enumerate(members):
        clusters.setdefault(root(i), []).append(m)
    runs: list[list] = []
    for cl in clusters.values():
        ref = cl[0]
        t = (math.cos(ref.rotation_y), -math.sin(ref.rotation_y))
        cl.sort(key=lambda o: (o.x - ref.x) * t[0] + (o.z - ref.z) * t[1])
        lo, hi = run_span(cl, t, ref)
        if len(cl) > 1 and hi - lo > RUN_MAX_WIDTH:
            runs.extend([o] for o in cl)
        else:
            runs.append(cl)
    return runs


def run_span(run: list, t: tuple, ref) -> tuple[float, float]:
    along = [((o.x - ref.x) * t[0] + (o.z - ref.z) * t[1], o.w) for o in run]
    return min(a - w / 2 for a, w in along), max(a + w / 2 for a, w in along)


def run_place(run: list) -> dict:
    ref = run[0]
    t = (math.cos(ref.rotation_y), -math.sin(ref.rotation_y))
    lo, hi = run_span(run, t, ref)
    mid = (lo + hi) / 2
    return {"x": round(ref.x + t[0] * mid, 4), "z": round(ref.z + t[1] * mid, 4), "width": round(hi - lo, 4)}


def build_plan(room_id: str, objs: list, *, crops: dict, obj_vecs: dict, obj_material: dict, obj_crop_lab: dict, galleries: dict, products: list,
               children: dict, product_colours: dict, product_material: dict | None, slug_map: dict, threshold: float = DEFAULT_THRESHOLD,
               tau: float = group_mod.TAU, labels_doc: dict | None = None) -> dict:
    by_id = {o.id: o for o in objs}
    replaceable = [o for o in objs if o.replaceable]
    a_flags = objects_mod.a_candidates(replaceable)
    gitems = [GItem(o.id, o.category, o.dims, o.color_hex, obj_vecs.get(o.id, {})) for o in replaceable]
    groups = group_mod.group_items(gitems, tau=tau)
    pair_stats = group_mod.same_category_similarities(gitems)
    group_of = {m: g["id"] for g in groups for m in g["members"]}

    out_groups, rows = [], []
    cos_pct: dict[str, list] = {}
    # Curtains in one room are usually one kind: photographed curtain groups go first, and a curtain group without a photo takes the
    # family of the best photographed one (its nearest width). Without a photographed curtain the box stays.
    flex = score_mod.FLEX_WIDTH_CATEGORIES
    room_flex: dict[str, dict] = {}
    groups = sorted(groups, key=lambda g: not (g["category"] in flex and any(m in obj_vecs for m in g["members"])))
    for g in groups:
        members = [by_id[m] for m in g["members"]]
        cat = g["category"]
        compat = objects_mod.compat_for(cat, slug_map, children)
        vecs = [obj_vecs[m.id] for m in members if m.id in obj_vecs]
        labs = [lab for lab in (_safe_lab(m.color_hex) for m in members if m.color_hex) if lab is not None]
        colour_source = "RoomPlan colorHex" if labs else None
        if not labs:
            labs = [obj_crop_lab[m.id] for m in members if m.id in obj_crop_lab]
            colour_source = "masked crop" if labs else None
        mats = [obj_material[m.id] for m in members if m.id in obj_material]
        merged: dict[str, str] = {}
        places: dict[str, dict] = {}
        dims = [m.dims for m in members]
        if cat in flex and len(members) > 1:
            dims = []
            for run in curtain_runs(members):
                pl = run_place(run)
                dims.append((pl["width"], max(o.h for o in run), max(o.d for o in run)))
                if len(run) > 1:
                    places[run[0].id] = {**pl, "members": [o.short for o in run]}
                    merged.update({o.id: run[0].id for o in run[1:]})
        ctx = score_mod.GroupCtx(cat, dims, compat, members[0].wall_type, vecs, _mean_lab(labs), np.mean(np.stack(mats), axis=0) if mats else None)
        top, stats = score_mod.rank_group(ctx, products, galleries, product_colours=product_colours, product_material=product_material)
        for m, v in stats.get("cos_percentiles", {}).items():
            cos_pct.setdefault(m, []).append({"group": g["id"], "category": cat, "p5_p50_p95_max": v})
        has_photo = stats["weights"] == "photo"
        thr = threshold if has_photo else threshold + SIZE_ONLY_EXTRA
        best = top[0] if top else None
        inherited_from = None
        if cat in flex and not has_photo and cat in room_flex:
            src = room_flex[cat]
            fam = [p for p in products if p.family_id and p.family_id == src["family_id"]] or [p for p in products if p.product_id == src["product_id"]]
            top, stats = score_mod.rank_group(ctx, fam, galleries, product_colours=product_colours, product_material=product_material)
            best = top[0] if top else None
            inherited_from = src["group"]
        if inherited_from and best is not None:
            decision, reason = "benzer", f"curtain family taken from photographed group {inherited_from}"
        elif inherited_from:
            decision, reason = "keep-box", f"curtain family of {inherited_from} has no usable product"
        elif cat in flex and not has_photo:
            decision, reason = "keep-box", "no photo and no photographed curtain in this room to copy"
        elif best is None:
            decision, reason = "keep-box", "no compatible catalogue product with a GLB" + ("" if compat else " (category has no catalogue mapping)")
        elif best["score"] < thr:
            decision, reason = "keep-box", f"best score {best['score']:.2f} < threshold {thr:.2f}" + ("" if has_photo else " (size-only: no photo)")
        elif not best["components"]["fits_scaled"]:
            decision, reason = "keep-box", "size does not fit even with a +-15 % scale"
        else:
            decision, reason = "benzer", ""
        if cat in flex and has_photo and decision == "benzer" and best is not None:
            prev = room_flex.get(cat)
            if prev is None or best["score"] > prev["score"]:
                room_flex[cat] = {"group": g["id"], "family_id": best.get("family_id"), "product_id": best["product_id"], "score": best["score"]}
        gd = {"id": g["id"], "category": cat, "members": [m.short for m in members], "member_ids": g["members"], "basis": g["basis"], "inherited": [i[:8] for i in g["inherited"]],
              "min_sim": g["min_sim"], "has_photo": bool(vecs), "scored_with_photo": has_photo, "colour_source": colour_source, "b_decision": decision, "b_reason": reason, "threshold_used": round(thr, 3),
              "size_m": [round(float(np.median([m.dims[i] for m in members])), 3) for i in range(3)], "compat": compat, "stats": stats,
              "candidates": [_clean(c) for c in top]}
        out_groups.append(gd)
        for m in members:
            a = a_flags.get(m.id)
            forced = m.label.get("path")
            if a:
                path, why = "A-candidate", a["reason"] + (f"; {a['flag']}" if a.get("flag") else "")
            elif decision == "benzer" and forced != "keep-box":
                path, why = "B", ""
            else:
                path, why = "keep-box", reason or "owner label keep-box"
            cands = []
            for c in top:
                ms = score_mod.member_size(m.dims, c["_ev"])
                cands.append({**{k: c[k] for k in ("product_id", "name", "glb", "glb_url", "size_m", "image_id", "score", "score_raw", "score_scaled", "score_tinted")},
                              "components": c["components"], "member_size_raw": round(ms["raw_score"], 4), "member_size_scaled": round(ms["scaled_score"], 4)})
            ms_crops = crops.get(m.id, [])
            rows.append({
                "object": m.short, "object_id": m.id, "category": m.category, "scan_category": m.scan_category, "source": m.source,
                "owner_label": m.label.get("label"), "owner_path": m.label.get("path"),
                "size_m": [round(m.w, 3), round(m.h, 3), round(m.d, 3)], "color_hex": m.color_hex, "has_generated_model": m.has_generated,
                "crops": {"MATCH": sum(1 for c in ms_crops if c.kind == "MATCH"), "GEN": sum(1 for c in ms_crops if c.kind == "GEN")},
                "group": g["id"], "group_size": len(members), "path": path, "path_reason": why, "b_decision": decision,
                "label": "benzer" if decision == "benzer" else "", "basis": "photo" if m.id in obj_vecs else "size-only",
                "a_candidate": a, "top3": cands,
                **({"place": places[m.id]} if m.id in places else {}),
                **({"merged_into": merged[m.id]} if m.id in merged else {}),
            })
    for o in objs:
        if not o.replaceable:
            rows.append({"object": o.short, "object_id": o.id, "category": o.category, "scan_category": o.scan_category, "source": o.source, "owner_label": o.label.get("label"),
                         "owner_path": o.label.get("path"), "size_m": [round(o.w, 3), round(o.h, 3), round(o.d, 3)], "color_hex": o.color_hex, "has_generated_model": o.has_generated,
                         "crops": {"MATCH": 0, "GEN": 0}, "group": "-", "group_size": 0, "path": "keep-box", "path_reason": o.skip_reason, "b_decision": "keep-box", "label": "",
                         "basis": "-", "a_candidate": None, "top3": []})
    rows.sort(key=lambda r: (r["group"] == "-", r["group"], r["object_id"]))

    b_rows = [r for r in rows if r["path"] == "B"]
    b_groups = sorted((g for g in out_groups if g["b_decision"] == "benzer"), key=lambda g: g["candidates"][0]["score"])
    summary = {
        "objects": len(rows), "groups": len(out_groups), "threshold": threshold, "threshold_size_only": round(threshold + SIZE_ONLY_EXTRA, 3),
        "objects_with_b_candidate": sum(1 for r in rows if r["top3"]),
        "objects_b_at_or_above_threshold": len(b_rows), "groups_b_at_or_above_threshold": len(b_groups),
        "a_candidates": [{"object": r["object"], "category": r["category"], "size_m": r["size_m"], "reason": r["path_reason"], "owner_label": r["owner_label"]} for r in rows if r["path"] == "A-candidate"],
        "keep_box": [{"object": r["object"], "category": r["category"], "size_m": r["size_m"], "reason": r["path_reason"], "owner_label": r["owner_label"],
                      "best_score": r["top3"][0]["score"] if r["top3"] else None} for r in rows if r["path"] == "keep-box"],
        "weakest_b": [{"group": g["id"], "category": g["category"], "members": g["members"], "score": g["candidates"][0]["score"], "product": g["candidates"][0]["name"],
                       "product_id": g["candidates"][0]["product_id"], "components": g["candidates"][0]["components"]} for g in b_groups[:5]],
        "owner_expected_b_but_kept": [r["object"] for r in rows if r["owner_path"] == "B" and r["path"] != "B"],
        "by_path": {p: sum(1 for r in rows if r["path"] == p) for p in ("A-candidate", "B", "keep-box")},
    }
    return {
        "version": PLAN_VERSION, "room_id": room_id, "created_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "params": {"threshold": threshold, "size_only_extra": SIZE_ONLY_EXTRA, "group_tau": tau, "group_size_tol": group_mod.SIZE_TOL, "weights_photo": score_mod.WEIGHTS_PHOTO,
                   "weights_no_photo": score_mod.WEIGHTS_NO_PHOTO, "appearance_cos_range": score_mod.APP_RANGE, "scale_range": score_mod.SCALE_RANGE, "axis_weights_whd": score_mod.AXIS_W,
                   "fit_tol_whd": score_mod.FIT_TOL, "note": "A is only flagged here; nothing is built or placed. Scale and tint are later editor features: score_scaled/score_tinted assume them, score_raw does not."},
        "owner_labels": labels_doc or {}, "summary": summary, "groups": out_groups, "objects": rows,
        "diagnostics": {"pair_stats": pair_stats, "appearance_cos_percentiles": cos_pct},
    }


# ---------------------------------------------------------------- outputs


def _cell(v):
    """Spreadsheet formula injection guard: a text cell that starts with = + - @ (or a control char) gets a leading apostrophe."""
    return "'" + v if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


def table_csv(rows: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    head = ["object", "category", "w", "h", "d", "owner_label", "group", "group_size", "path", "reason", "basis"]
    for i in (1, 2, 3):
        head += [f"p{i}_id", f"p{i}_name", f"p{i}_w", f"p{i}_h", f"p{i}_d", f"p{i}_score", f"p{i}_score_raw", f"p{i}_score_tinted", f"p{i}_category", f"p{i}_appearance", f"p{i}_material",
                 f"p{i}_colour", f"p{i}_dE", f"p{i}_size_raw", f"p{i}_size_scaled", f"p{i}_scale", f"p{i}_fits_scaled"]
    w.writerow(head)
    for r in rows:
        line = [r["object"], r["category"], *r["size_m"], r["owner_label"] or "", r["group"], r["group_size"], r["path"], r["path_reason"], r["basis"]]
        for i in range(3):
            if i < len(r["top3"]):
                c = r["top3"][i]
                k = c["components"]
                line += [c["product_id"], c["name"], *c["size_m"], c["score"], c["score_raw"], c["score_tinted"], k["category"], k["appearance"], k["material"], k["colour"], k["colour_dE2000"],
                         c["member_size_raw"], c["member_size_scaled"], k["scale"], k["fits_scaled"]]
            else:
                line += [""] * 17
        w.writerow([_cell(v) for v in line])
    return buf.getvalue()


def write_outputs(plan: dict, out: Path, *, crops: dict, image_idx: dict, html_fn) -> dict[str, Path]:
    paths = {"plan": out / "plan.json", "table_json": out / "table.json", "table_csv": out / "table.csv", "compare": out / "compare.html"}
    write_json(paths["plan"], plan)
    write_json(paths["table_json"], plan["objects"])
    write_private(paths["table_csv"], table_csv(plan["objects"]))
    write_private(paths["compare"], html_fn(plan, crops, image_idx))
    return paths


# ---------------------------------------------------------------- loading the real inputs


def crop_lab_from_mask(items: list, gen_dir: Path) -> tuple | None:
    """Dominant colour (Lab) of the object pixels of its GEN crops, using the saved SAM mask. Numbers only; None when no mask exists."""
    from PIL import Image

    labs = []
    for c in items:
        if c.kind != "GEN":
            continue
        mp = gen_dir / c.object_id / "views" / f"mask-{c.index}.png"
        if not mp.is_file():
            continue
        try:
            im = Image.open(c.path).convert("RGB")
            mask = Image.open(mp).convert("L").resize(im.size)
            bg = Image.new("RGB", im.size, NEUTRAL_BG)
            bg.paste(im, mask=mask.point(lambda v: 255 if v > 127 else 0))
            dc = dominant_colour(bg)
            if not dc.low_confidence:
                labs.append(np.array(dc.lab))
        except Exception:
            continue
    return _mean_lab(labs)


def make_s3(warnings: list[str]):  # pragma: no cover - needs the real .env and MinIO
    from urllib.parse import urlsplit

    try:
        env = roomdata.read_env()
        ep = os.environ.get("M9_MATCH_S3_ENDPOINT")
        if not ep:
            parts = urlsplit(env["S3_ENDPOINT"])
            ep = f"{parts.scheme}://localhost:{parts.port or 9000}"
        return roomdata.S3Reader(ep, env["S3_PRIVATE_BUCKET"], env["S3_ACCESS_KEY_ID"], env["S3_SECRET_ACCESS_KEY"], env.get("S3_REGION") or "us-east-1")
    except Exception as ex:
        warnings.append(f"bucket not available ({type(ex).__name__}); only cached crops are used")
        return None


def run_plan(room_id: str, *, labels_path: Path | None = None, threshold: float = DEFAULT_THRESHOLD, tau: float = group_mod.TAU, no_embed: bool = False,
             device: str | None = None, backend_factory=None, room_conn=None, s3="auto", out=print) -> dict:
    from ..embed import make_backend
    from . import html as html_mod

    backend_factory = backend_factory or make_backend
    labels_doc = objects_mod.load_labels(labels_path)
    own_conn = room_conn is None
    room_conn = room_conn or roomdata.connect_room_readonly()
    warnings: list[str] = []
    try:
        room = roomdata.load_room(room_conn, room_id)
        fams = load_families()
        fam_map = fams["map"] if fams else {}
        products = products_mod.fetch_products(room_conn, fam_map)
        children = products_mod.fetch_children(room_conn)
    finally:
        if own_conn:
            room_conn.close()
    objs = objects_mod.objects_from_document(room.document, labels_doc)
    tdir = trial_dir(room_id)
    gen_dir = data_root() / "gen" / room_id
    if s3 == "auto":
        s3 = make_s3(warnings)
    crops, w = crops_mod.collect_crops(room, tdir, gen_dir=gen_dir, s3=s3)
    warnings += w
    pids = {p.product_id for p in products}
    obj_vecs: dict[str, dict] = {}
    galleries: dict[str, score_mod.Gallery] = {}
    models_info, caches, backends = {}, {}, {}
    os.environ.setdefault("HF_HUB_OFFLINE", "1")  # weights come from the local Hugging Face cache; never download from here
    for key in MODELS:
        store = EmbeddingStore(key)
        meta = store.meta()
        if not meta or not store.rows:
            warnings.append(f"no {key} embeddings; model skipped")
            continue
        version = f"{meta['model_id']}@{meta['revision']}"
        backend = backend_factory(key, revision=meta["revision"], device=device)
        cache = crops_mod.VectorCache(tdir, key, version)
        per_obj = crops_mod.embed_crops(crops, backend, cache, allow_compute=not no_embed)
        actual = loaded_revision(backend)  # only known once the weights were loaded in this run; a pure cache hit loads nothing
        if actual is not None and actual != meta["revision"]:
            raise RuntimeError(f"{key}: loaded revision {actual} differs from the store's {meta['revision']}")
        for oid, v in per_obj.items():
            obj_vecs.setdefault(oid, {})[key] = v
        rows, mat = store.load()
        keep = [i for i, r in enumerate(rows) if r.product_id in pids]
        galleries[key] = score_mod.Gallery.from_store([rows[i] for i in keep], mat[keep] if keep else mat)
        models_info[key] = {"model": version, "dim": meta["dim"], "gallery_images": len(keep), "gallery_products": len(galleries[key].pids)}
        caches[key], backends[key] = cache, backend
    obj_material, product_material = {}, None
    if "siglip2" in caches:
        cache = caches["siglip2"]
        text = cache.vecs.get(TEXT_KEY)
        if text is None and not no_embed:
            backends["siglip2"].load()
            text = backends["siglip2"].embed_texts([TEMPLATE.format(m=m) for m in MATERIALS])
            cache.vecs[TEXT_KEY] = np.asarray(text, dtype=np.float32)
            cache.save()
            text = cache.vecs[TEXT_KEY]
        if text is not None:
            class _Text:
                def embed_texts(self, texts):
                    return text

            clf = MaterialClassifier(_Text())
            for oid, mat in crops_mod.crop_vectors(crops, cache).items():
                obj_material[oid] = clf.probabilities(mat).mean(axis=0)
            g = galleries["siglip2"]
            if len(g.pids):
                product_material = g.product_means(clf.probabilities(g.matrix))
    obj_crop_lab = {}
    for oid, items in crops.items():
        lab = crop_lab_from_mask(items, gen_dir)
        if lab is not None:
            obj_crop_lab[oid] = lab
    plan = build_plan(room_id, objs, crops=crops, obj_vecs=obj_vecs, obj_material=obj_material, obj_crop_lab=obj_crop_lab, galleries=galleries, products=products, children=children,
                      product_colours=colours_from_features(), product_material=product_material, slug_map=catalog.capture_slug_map(), threshold=threshold, tau=tau, labels_doc=labels_doc)
    plan["models"] = models_info
    plan["warnings"] = warnings
    plan["crop_counts"] = {"objects_with_crops": len(crops), "crops": sum(len(v) for v in crops.values()), "objects_with_vectors": len(obj_vecs)}
    plan["products_considered"] = {"with_glb": len(products), "bounds_disagree": sum(1 for p in products if not p.bounds_ok)}
    paths = write_outputs(plan, tdir, crops=crops, image_idx=products_mod.image_index(), html_fn=html_mod.render)
    plan["_paths"] = {k: str(v) for k, v in paths.items()}
    return plan
