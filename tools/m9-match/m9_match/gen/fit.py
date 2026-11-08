"""`gen fit`: normalise a generated model to the captured box (trimesh, MIT; offline tool only, never shipped).

Order: load (GLB, or OBJ+MTL+texture) -> up axis to +Y -> drop floor/backdrop planes -> keep components covering >= 95 % of the
area -> decimate to <= 50k triangles -> rotate by phi = (azimuth_bin + 0.5) * 45 deg about +Y (three convention, no sign flip)
-> snap the oriented-box yaw to the nearest 90 deg -> uniform scale on the dominant axis -> bottom-centre -> fitted.glb.
"""
from __future__ import annotations

import math
import time
from pathlib import Path

import numpy as np

MAX_TRIS = 50_000
AREA_COVER = 0.95
FLAT_RATIO = 0.02  # thinnest side < 2 % of the largest side = a plane
BACKDROP_FACTOR = 1.5  # a plane this much larger than the object is a floor/backdrop
BOX_TOLERANCE = 0.15
UP_SWITCH_MARGIN = 0.35

WIDTH_DOMINANT_PREFIXES = ("storage.", "tables", "kitchen.", "electronics.", "seating.sofa", "seating.corner_sofa", "seating.bench", "textiles.", "decor.mirror", "decor.wall_art")


def dominant_axis(category: str) -> str:
    """Seating and appliances are sized by height; storage, tables, sofas (and other wide things) by width."""
    if category.startswith("appliances.") or category in ("seating.chair", "seating.armchair", "seating.stool"):
        return "height"
    return "width" if category.startswith(WIDTH_DOMINANT_PREFIXES) else "height"


def _rot(angle_deg: float, axis) -> np.ndarray:
    import trimesh

    return trimesh.transformations.rotation_matrix(math.radians(angle_deg), axis)


def up_matrix(up: str) -> np.ndarray:
    return {
        "+Y": np.eye(4), "-Y": _rot(180, [1, 0, 0]), "+Z": _rot(-90, [1, 0, 0]), "-Z": _rot(90, [1, 0, 0]), "+X": _rot(90, [0, 0, 1]), "-X": _rot(-90, [0, 0, 1]),
    }[up]


def guess_up(extents, box: dict) -> tuple[str, dict]:
    """extents: raw (x, y, z) extents. Returns (axis, finding). Prefers +Y (glTF) unless another up axis fits the captured box
    proportions clearly better. The sign (upside down) is not guessed; use --up OBJECT=-Z etc."""
    ex = np.asarray(extents, dtype=float)
    H, W, D = box["h"], box["w"], box["d"]
    hw = max(W, D)
    errs = {}
    for name, i in (("+Y", 1), ("+Z", 2), ("+X", 0)):
        h = ex[i]
        a, b = (ex[j] for j in range(3) if j != i)
        horiz_max, horiz_min = max(a, b), min(a, b)
        errs[name] = abs(math.log((h / horiz_max) / (H / hw))) + abs(math.log(max(horiz_min / horiz_max, 1e-3) / max(min(W, D) / hw, 1e-3)))
    best = min(errs, key=errs.get)
    chosen = best if best != "+Y" and errs["+Y"] - errs[best] > UP_SWITCH_MARGIN else "+Y"
    return chosen, {"raw_extents": [round(float(v), 4) for v in ex], "up_error": {k: round(v, 3) for k, v in errs.items()}, "chosen": chosen}


def load_geometries(path: Path) -> list:
    import trimesh

    scene = trimesh.load(str(path), force="scene")
    geoms = scene.dump() if hasattr(scene, "dump") else [scene]
    meshes = [g for g in geoms if isinstance(g, trimesh.Trimesh) and len(g.faces)]
    if not meshes:
        raise ValueError(f"{path.name}: no triangle mesh")
    return meshes


def texture_kind(meshes) -> str:
    kinds = set()
    for m in meshes:
        v = m.visual
        if getattr(v, "kind", None) == "texture":
            mat = getattr(v, "material", None)
            img = getattr(mat, "baseColorTexture", None) or getattr(mat, "image", None)
            kinds.add("baked texture" if img is not None else "material colour")
        elif getattr(v, "kind", None) == "vertex":
            kinds.add("vertex colour")
        else:
            kinds.add("none")
    return "+".join(sorted(kinds))


def _ext(mesh) -> np.ndarray:
    b = mesh.bounds
    return b[1] - b[0]


def drop_planes(comps: list) -> tuple[list, int]:
    """Remove floor/backdrop planes: flat components that are much larger than the rest of the object.
    Works on anything with `.bounds` (2x3) and `.area`; identity-based (never Trimesh __eq__, which hashes geometry)."""
    flat_ids = {id(c) for c in comps if _ext(c).min() < FLAT_RATIO * max(_ext(c).max(), 1e-9)}
    solid = [c for c in comps if id(c) not in flat_ids]
    if not flat_ids or not solid:
        return comps, 0
    lo = np.min([c.bounds[0] for c in solid], axis=0)
    hi = np.max([c.bounds[1] for c in solid], axis=0)
    core = hi - lo
    dropped = {id(c) for c in comps if id(c) in flat_ids and np.any(_ext(c) > BACKDROP_FACTOR * np.maximum(core, 1e-9))}
    return [c for c in comps if id(c) not in dropped], len(dropped)


class _Part:
    """One connected component of a mesh, as face labels only (no submesh is built until it is kept)."""

    __slots__ = ("mesh_index", "label", "area", "bounds")

    def __init__(self, mesh_index: int, label: int, area: float, bounds: np.ndarray):
        self.mesh_index, self.label, self.area, self.bounds = mesh_index, label, area, bounds


def _parts(meshes: list) -> tuple[list, list]:
    """Connected components by face adjacency on a position-merged copy (UV/normal seams do not split a part), so a
    500k-triangle GLB with unshared vertices costs one label array instead of hundreds of thousands of submeshes."""
    import trimesh

    parts, labels_per_mesh = [], []
    for mi, m in enumerate(meshes):
        if len(m.faces) == 0:
            labels_per_mesh.append(np.zeros(0, dtype=np.int64))
            continue
        merged = trimesh.Trimesh(vertices=m.vertices, faces=m.faces, process=False)
        merged.merge_vertices(merge_tex=True, merge_norm=True)
        labels = trimesh.graph.connected_component_labels(merged.face_adjacency, node_count=len(merged.faces)).astype(np.int64)
        labels_per_mesh.append(labels)
        n = int(labels.max()) + 1
        area = np.bincount(labels, weights=m.area_faces, minlength=n)
        tri = m.vertices[m.faces]  # (F, 3, 3)
        flo, fhi = tri.min(axis=1), tri.max(axis=1)
        lo = np.full((n, 3), np.inf)
        hi = np.full((n, 3), -np.inf)
        np.minimum.at(lo, labels, flo)
        np.maximum.at(hi, labels, fhi)
        parts += [_Part(mi, k, max(float(area[k]), 1e-12), np.stack([lo[k], hi[k]])) for k in range(n)]
    return parts, labels_per_mesh


def _keep_parts(meshes: list, kept: list, labels_per_mesh: list) -> list:
    out = []
    for mi, m in enumerate(meshes):
        want = np.array(sorted({p.label for p in kept if p.mesh_index == mi}), dtype=np.int64)
        if not len(want):
            continue
        mask = np.isin(labels_per_mesh[mi], want)
        if not mask.all():
            m = m.copy()
            m.update_faces(mask)
            m.remove_unreferenced_vertices()
        out.append(m)
    return out


def keep_by_area(comps: list, cover: float = AREA_COVER) -> tuple[list, int]:
    areas = np.array([max(float(c.area), 1e-12) for c in comps])
    if not len(areas):
        return [], 0
    order = np.argsort(-areas)
    total, run, keep = areas.sum(), 0.0, []
    for i in order:
        keep.append(comps[i])
        run += areas[i]
        if run >= cover * total:
            break
    return keep, len(comps) - len(keep)


def has_texture_image(m) -> bool:
    v = m.visual
    if getattr(v, "kind", None) != "texture":
        return False
    mat = getattr(v, "material", None)
    return (getattr(mat, "baseColorTexture", None) or getattr(mat, "image", None)) is not None


def decimate(meshes: list, max_tris: int = MAX_TRIS) -> tuple[list, bool, str | None]:
    """Quadric decimation (fast_simplification, MIT) of untextured (vertex/flat colour) meshes only.

    The simplifier drops UVs, so a mesh with a baked texture is never decimated in this trial: it keeps its texture and the
    triangle count is only reported (decimation_note). Vertex-coloured meshes keep their colours (nearest-vertex transfer)."""
    total = sum(len(m.faces) for m in meshes)
    if total <= max_tris:
        return meshes, False, None
    if any(has_texture_image(m) for m in meshes):
        return meshes, False, f"textured mesh kept as is ({total} triangles > {max_tris}); decimation would drop the UVs"
    import trimesh

    out = []
    for m in meshes:
        target = max(4, int(len(m.faces) * max_tris / total))
        colours = None
        try:
            colours = np.asarray(m.visual.vertex_colors)  # ColorVisuals only here (textured meshes returned above); no to_color() on it
        except Exception:
            colours = None
        try:
            s = m.simplify_quadric_decimation(face_count=target)
        except ImportError as ex:
            return meshes, False, f"decimation unavailable ({ex})"
        if colours is not None:
            from scipy.spatial import cKDTree

            _, idx = cKDTree(m.vertices).query(s.vertices)
            s = trimesh.Trimesh(s.vertices, s.faces, vertex_colors=colours[idx], process=False)
        out.append(s)
    return out, True, None


def _yaw_of_min_rect(points_xz: np.ndarray) -> float:
    """Yaw (deg, atan2(z, x) convention of the XZ plane) of the minimum-area enclosing rectangle's first axis."""
    from scipy.spatial import ConvexHull, QhullError

    try:
        hull = points_xz[ConvexHull(points_xz).vertices]
    except QhullError:
        return 0.0
    best_area, best_ang = None, 0.0
    for i in range(len(hull)):
        e = hull[(i + 1) % len(hull)] - hull[i]
        if np.linalg.norm(e) < 1e-12:
            continue
        a = math.atan2(e[1], e[0])
        c, s = math.cos(a), math.sin(a)
        u = hull @ np.array([c, s])
        v = hull @ np.array([-s, c])
        area = (u.max() - u.min()) * (v.max() - v.min())
        if best_area is None or area < best_area - 1e-12:
            best_area, best_ang = area, a
    return math.degrees(best_ang)


def snap_delta(yaw_deg: float) -> float:
    """Rotation about +Y (three convention) that brings an axis at angle `yaw_deg` (atan2(z, x)) onto the nearest 90 deg."""
    return yaw_deg - 90.0 * round(yaw_deg / 90.0)


def phi_deg(bin_: int) -> float:
    return (bin_ + 0.5) * 45.0


def fit_meshes(meshes: list, *, category: str, box: dict, azimuth_bin: int, up: str = "gltf", yaw_override_deg: float = 0.0) -> tuple[list, dict]:
    """Pure function over trimesh meshes (so tests can use synthetic ones)."""
    import trimesh

    rep: dict = {"category": category, "azimuth_bin": azimuth_bin}
    raw_tris = sum(len(m.faces) for m in meshes)
    rep["raw_tris"] = raw_tris
    rep["texture_kind_raw"] = texture_kind(meshes)
    allv = np.vstack([m.vertices for m in meshes])
    raw_ext = allv.max(axis=0) - allv.min(axis=0)
    guess, finding = guess_up(raw_ext, box)
    rep["axes_finding"] = {**finding, "proportion_guess": guess}
    if up == "auto":
        up = guess
    elif up == "gltf":  # default: glTF is Y-up; the proportion guess is kept only as a hint for the owner's check
        up = "+Y"
    else:
        rep["axes_finding"] = {"raw_extents": [round(float(v), 4) for v in raw_ext], "chosen": up, "forced": True}
    rep["up_axis"] = up
    R = up_matrix(up)
    meshes = [m.copy() for m in meshes]
    for m in meshes:
        m.apply_transform(R)

    parts, labels = _parts(meshes)
    kept, n_planes = drop_planes(parts)
    kept, n_small = keep_by_area(kept)
    rep["components"] = {"total": len(parts), "kept": len(kept), "planes_dropped": n_planes, "small_dropped": n_small}
    meshes, was_decimated, why = decimate(_keep_parts(meshes, kept, labels))
    rep["decimated"] = was_decimated
    if why:
        rep["decimation_note"] = why

    phi = phi_deg(azimuth_bin) + yaw_override_deg
    for m in meshes:
        m.apply_transform(_rot(phi, [0, 1, 0]))
    allv = np.vstack([m.vertices for m in meshes])
    snap = snap_delta(_yaw_of_min_rect(allv[:, [0, 2]]))
    for m in meshes:
        m.apply_transform(_rot(snap, [0, 1, 0]))
    # The bin is +-22.5 deg coarse and single-view depth is weak, so the snap can land a quarter turn off: keep the
    # quarter turn whose footprint proportion (w:d) is closer to the captured box's. Front/back stays as phi put it.
    allv = np.vstack([m.vertices for m in meshes])
    ex = allv.max(axis=0) - allv.min(axis=0)
    want = np.log(max(box["w"], 1e-6) / max(box["d"], 1e-6))
    as_is = abs(np.log(max(ex[0], 1e-6) / max(ex[2], 1e-6)) - want)
    turned = abs(np.log(max(ex[2], 1e-6) / max(ex[0], 1e-6)) - want)
    quarter = bool(turned + 1e-9 < as_is) and not yaw_override_deg  # an owner's yaw choice is final
    if quarter:
        for m in meshes:
            m.apply_transform(_rot(90.0, [0, 1, 0]))
    rep.update({"phi_deg": phi_deg(azimuth_bin), "yaw_override_deg": yaw_override_deg, "snap_deg": round(snap, 3), "quarter_turn": quarter})

    allv = np.vstack([m.vertices for m in meshes])
    lo, hi = allv.min(axis=0), allv.max(axis=0)
    ext = hi - lo
    dom = dominant_axis(category)
    # Owner rule (2026-11-08): the scanned proxy box is the boundary; a generated model never leaves it. Scale uniformly
    # by the tightest axis so every axis fits, then the editor stretches it to the exact box (fit BOX). The per-axis
    # error below is how much that stretch distorts the generated proportions.
    s = float(min(box[k] / max(ext[i], 1e-9) for i, k in ((0, "w"), (1, "h"), (2, "d"))))
    shift = np.array([-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2])
    for m in meshes:
        m.apply_translation(shift)
        m.apply_scale(s)
    fext = ext * s
    err = {"w": fext[0] / box["w"] - 1, "h": fext[1] / box["h"] - 1, "d": fext[2] / box["d"] - 1}
    rep.update({"dominant_axis": dom, "scale": round(float(s), 6), "aspect_error": {k: round(float(v), 4) for k, v in err.items()},
                "fit": "BOX", "distortion_over_tolerance": any(abs(v) > BOX_TOLERANCE for v in err.values()),
                "fitted_extents_m": [round(float(v), 4) for v in fext], "fitted_tris": sum(len(m.faces) for m in meshes), "texture_kind": texture_kind(meshes)})
    return meshes, rep


# Generated furniture is dielectric. The fal GLBs leave metallicFactor unset (glTF default 1.0 = fully metal) or set it
# to 1.0, which renders near-black without an environment map (owner, 2026-11-08: "çok karanlık").
METALLIC = 0.0
ROUGHNESS = 0.85


def export_glb(meshes: list) -> bytes:
    import trimesh

    data = trimesh.Scene(geometry=meshes).export(file_type="glb")
    return set_dielectric(data)


def set_dielectric(glb: bytes, metallic: float = METALLIC, roughness: float = ROUGHNESS) -> bytes:
    """Rewrite every material's metallic/roughness factors in the GLB JSON chunk (textures untouched)."""
    import json
    import struct

    magic, version, _ = struct.unpack_from("<III", glb, 0)
    clen, ctype = struct.unpack_from("<II", glb, 12)
    if magic != 0x46546C67 or ctype != 0x4E4F534A:
        raise ValueError("not a GLB")
    doc = json.loads(glb[20:20 + clen])
    for m in doc.get("materials", []):
        pbr = m.setdefault("pbrMetallicRoughness", {})
        pbr.pop("metallicRoughnessTexture", None)
        pbr["metallicFactor"], pbr["roughnessFactor"] = metallic, roughness
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    rest = glb[20 + clen:]
    body = struct.pack("<II", len(js), 0x4E4F534A) + js + rest
    return struct.pack("<III", magic, version, 12 + len(body)) + body


def find_model(d: Path) -> Path | None:
    for name in ("model.glb", "model.obj"):
        if (d / name).is_file():
            return d / name
    return None


def fit_dir(d: Path, *, category: str, box: dict, azimuth_bin: int, up: str = "gltf", yaw_override_deg: float = 0.0, now=time.time, texture_v2: bool = True) -> dict:
    """Fit the raw output in `d` and write fitted.glb + fit.json next to it."""
    from .common import read_json, write_json, write_private

    src = find_model(d)
    if src is None:
        raise ValueError(f"no model in {d}")
    t0 = now()
    meshes = load_geometries(src)
    out, rep = fit_meshes(meshes, category=category, box=box, azimuth_bin=azimuth_bin, up=up, yaw_override_deg=yaw_override_deg)
    glb = export_glb(out)
    write_private(d / "fitted.glb", glb)
    write_private(d / "fitted_v1.glb", glb)  # the plain fit; texture v2 (below) rewrites fitted.glb from it
    rep["raw_bytes"] = sum(p.stat().st_size for p in d.iterdir() if p.is_file() and p.name not in ("fitted.glb", "fitted_v1.glb", "fit.json", "call.json", "result.json"))
    rep["fitted_bytes"] = len(glb)
    rep["source_file"] = src.name
    rep["fit_s"] = round(now() - t0, 3)
    rep["fitted_at"] = now()
    write_json(d / "fit.json", rep)
    if texture_v2:
        from .texture import apply_dir

        try:
            apply_dir(d)
        except FileNotFoundError:  # no crop next to the model (synthetic tests): the plain fit stays
            pass
        rep = read_json(d / "fit.json")
    return rep
