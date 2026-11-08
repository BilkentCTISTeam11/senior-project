"""Multi-view texture bake (M9-1c2-b): project several photos of one object onto its fitted mesh.

Conventions (binding contract of the phone, see docs/tasks/mobile/M9-1c2-full-room-spec.md rev 2):
- `meta.frame = {rotation, minX, minZ, floorY}` maps an ARKit world point into room coordinates exactly like normalizeCapture:
  x' = x cos(r) + z sin(r), z' = -x sin(r) + z cos(r), then x' - minX, y - floorY, z' - minZ. `rotation` is in radians.
- `cameraToWorld` / `boxToWorld` are 16 floats in column-major order (simd_float4x4), "upright camera" = OpenGL axes
  (x right, y up, the camera looks down -z) after the crop was rotated upright. Intrinsics are in the final crop pixels.
- The fitted mesh is bottom-centred (the fit step) and the editor stretches it to the captured box, so the object matrix
  is T(position) . Ry(rotationY) . S(box / mesh extents), three.js Ry convention.

Per texel (found by rasterising the mesh in UV space) the views are weighted by cos(view angle) x visibility (z-buffer
with a depth bias) x a Gaussian feather towards the image border x the SAM 2.1 mask; the strongest views win by a
power-4 weighted mean, so borders blend instead of showing seams. Texels no view sees keep the SAM 3D colour. Views are
brought to the same exposure first (median object luma, linear light) and a view whose silhouette does not match its SAM
mask (IoU < 0.5, ARKit drift) is not used. moderngl (MIT) renders off-screen; without it (or without a GL context) a
numpy rasteriser gives the same result, slower.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

IOU_MIN = 0.5
WEIGHT_POWER = 4.0
NEAR, FAR = 0.02, 60.0
MIN_COS = 0.1
GAIN_RANGE = (0.6, 1.6)
FULL_WEIGHT = 0.2  # strongest-view weight at which the photo fully replaces the SAM 3D texel
DILATE_PX = 4
FEATHER_SIGMA = 0.1  # of the shorter image side
GAMMA = 2.2


@dataclass
class View:
    image: np.ndarray  # (H, W, 3) uint8
    cam_to_room: np.ndarray  # (4, 4), OpenGL camera axes
    fx: float
    fy: float
    cx: float
    cy: float
    mask: np.ndarray | None = None  # (H, W) bool, the object (SAM 2.1)
    name: str = ""


@dataclass
class Result:
    textures: list
    report: dict = field(default_factory=dict)


# -- poses ---------------------------------------------------------------------------------------------------------------
def rot_y(theta: float) -> np.ndarray:
    c, s = math.cos(theta), math.sin(theta)
    m = np.eye(4)
    m[:3, :3] = [[c, 0, s], [0, 1, 0], [-s, 0, c]]
    return m


def frame_matrix(frame: dict) -> np.ndarray:
    """ARKit world -> room (meta.frame)."""
    m = rot_y(float(frame.get("rotation") or 0.0))
    m[:3, 3] = [-float(frame.get("minX") or 0.0), -float(frame.get("floorY") or 0.0), -float(frame.get("minZ") or 0.0)]
    return m


def mat16(values) -> np.ndarray:
    """16 floats, column-major (simd) -> 4x4."""
    a = np.asarray(values, dtype=np.float64).reshape(-1)
    if a.size != 16 or not np.isfinite(a).all():
        raise ValueError("expected 16 finite floats")
    return a.reshape(4, 4).T.copy()


def object_matrix(pose: dict, box: dict, bounds: np.ndarray) -> np.ndarray:
    """Model (bottom-centre) -> room, as the editor draws it: position . Ry(rotationY) . scale(box / extents), with the model
    centred on x/z and standing on its own minimum y first. `pose` = {x, y, z, rotationY}; `box` = {w, h, d}."""
    lo, hi = bounds
    ext = np.maximum(hi - lo, 1e-9)
    scale = np.array([box["w"] / ext[0], box["h"] / ext[1], box["d"] / ext[2]])
    centre = np.array([(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2])
    pre = np.eye(4)
    pre[:3, :3] = np.diag(scale)
    pre[:3, 3] = -centre * scale
    post = rot_y(float(pose.get("rotationY") or 0.0))
    post[:3, 3] = [float(pose.get("x") or 0), float(pose.get("y") or 0), float(pose.get("z") or 0)]
    return post @ pre


def view_from_meta(meta: dict, image: np.ndarray, frame: dict | None = None, mask: np.ndarray | None = None, name: str = "") -> View:
    k = meta["intrinsics"]
    H, W = image.shape[:2]
    sx = W / float(k.get("width") or W)
    sy = H / float(k.get("height") or H)
    f = frame or meta.get("frame") or {}
    return View(image, frame_matrix(f) @ mat16(meta["cameraToWorld"]), float(k["fx"]) * sx, float(k["fy"]) * sy, float(k["cx"]) * sx, float(k["cy"]) * sy, mask, name)


# -- rasterisation ----------------------------------------------------------------------------------------------------
_CTX: dict = {}


def get_context():
    """A standalone moderngl context, or None (module missing or no GL): callers then use the numpy rasteriser."""
    if "ctx" not in _CTX:
        try:
            import moderngl

            _CTX["ctx"] = moderngl.create_standalone_context()
        except Exception as ex:  # pragma: no cover - environment dependent
            _CTX["ctx"] = None
            _CTX["error"] = f"{type(ex).__name__}: {ex}"[:200]
    return _CTX["ctx"]


def renderer_name(ctx) -> str:
    return "moderngl" if ctx is not None else "numpy"


_VIEW_VS = """#version 330
uniform vec4 K; uniform vec2 size; uniform vec2 nf;
in vec3 in_pos; in vec2 in_uv; in float in_id;
out vec3 v_attr; out float v_depth;
void main(){
  float d = -in_pos.z;
  float x = K.x * in_pos.x / d + K.z;
  float y = K.w - K.y * in_pos.y / d;
  float zn = (d - nf.x) / (nf.y - nf.x) * 2.0 - 1.0;
  gl_Position = vec4((2.0 * x / size.x - 1.0) * d, (1.0 - 2.0 * y / size.y) * d, zn * d, d);
  v_attr = vec3(in_uv, in_id);
  v_depth = d;
}"""
_VIEW_FS = """#version 330
in vec3 v_attr; in float v_depth;
out vec4 o;
void main(){ o = vec4(v_attr.xy, v_depth, v_attr.z + 1.0); }"""
_UV_VS = """#version 330
in vec2 in_uv; in vec3 in_pos; in vec3 in_nrm;
out vec3 v_pos; out vec3 v_nrm;
void main(){ v_pos = in_pos; v_nrm = in_nrm; gl_Position = vec4(in_uv * 2.0 - 1.0, 0.0, 1.0); }"""
_UV_FS = """#version 330
in vec3 v_pos; in vec3 v_nrm;
layout(location = 0) out vec4 o_pos; layout(location = 1) out vec4 o_nrm;
void main(){ o_pos = vec4(v_pos, 1.0); o_nrm = vec4(v_nrm, 1.0); }"""


def render_view(ctx, pos_cam: np.ndarray, uv: np.ndarray, ids: np.ndarray, faces: np.ndarray, v: View) -> np.ndarray:
    """(H, W, 4) float32 per pixel: u, v, camera depth (m; 0 = empty), id + 1 (0 = empty). Row 0 is the top of the image."""
    H, W = v.image.shape[:2]
    if ctx is None:
        return _soft_view(pos_cam, uv, ids, faces, v, W, H)
    prog = ctx.program(vertex_shader=_VIEW_VS, fragment_shader=_VIEW_FS)
    data = np.hstack([pos_cam, uv, ids[:, None]]).astype("f4")
    vbo, ibo = ctx.buffer(data.tobytes()), ctx.buffer(faces.astype("i4").tobytes())
    vao = ctx.vertex_array(prog, [(vbo, "3f 2f 1f", "in_pos", "in_uv", "in_id")], ibo)
    prog["K"].value = (v.fx, v.fy, v.cx, v.cy)
    prog["size"].value = (float(W), float(H))
    prog["nf"].value = (NEAR, FAR)
    tex = ctx.texture((W, H), 4, dtype="f4")
    depth = ctx.depth_renderbuffer((W, H))  # framebuffer.release() does not release its attachments: keep a handle (long-running watch)
    fbo = None
    try:
        fbo = ctx.framebuffer(color_attachments=[tex], depth_attachment=depth)
        fbo.use()
        ctx.disable(ctx.CULL_FACE)
        ctx.enable(ctx.DEPTH_TEST)
        fbo.clear(0.0, 0.0, 0.0, 0.0, depth=1.0)
        vao.render()
        out = np.frombuffer(tex.read(), dtype="f4").reshape(H, W, 4)[::-1].copy()
    finally:
        for o in (vao, vbo, ibo, prog, tex, depth, fbo):
            if o is not None:
                o.release()
    return out


def bake_uv(ctx, uv: np.ndarray, pos: np.ndarray, nrm: np.ndarray, faces: np.ndarray, size: tuple[int, int]):
    """Rasterise the mesh in UV space. Returns (P (H, W, 3), N (H, W, 3), covered (H, W) bool); row 0 = v 1 (image order)."""
    W, H = size
    if ctx is None:
        xy = np.stack([uv[:, 0] * W, (1.0 - uv[:, 1]) * H], axis=1)
        buf = _soft_raster(xy, np.ones(len(uv)), np.hstack([pos, nrm]), faces, W, H, first_wins=True)
        return buf[..., 0:3], buf[..., 3:6], buf[..., 6] > 0
    prog = ctx.program(vertex_shader=_UV_VS, fragment_shader=_UV_FS)
    data = np.hstack([uv, pos, nrm]).astype("f4")
    vbo, ibo = ctx.buffer(data.tobytes()), ctx.buffer(faces.astype("i4").tobytes())
    vao = ctx.vertex_array(prog, [(vbo, "2f 3f 3f", "in_uv", "in_pos", "in_nrm")], ibo)
    t1, t2 = ctx.texture((W, H), 4, dtype="f4"), ctx.texture((W, H), 4, dtype="f4")
    fbo = None
    try:
        fbo = ctx.framebuffer(color_attachments=[t1, t2])
        fbo.use()
        ctx.disable(ctx.CULL_FACE | ctx.DEPTH_TEST)
        fbo.clear(0.0, 0.0, 0.0, 0.0)
        vao.render()
        a = np.frombuffer(t1.read(), dtype="f4").reshape(H, W, 4)[::-1]
        b = np.frombuffer(t2.read(), dtype="f4").reshape(H, W, 4)[::-1]
        return a[..., :3].astype(np.float64), b[..., :3].astype(np.float64), a[..., 3] > 0.5
    finally:
        for o in (vao, vbo, ibo, prog, t1, t2, fbo):
            if o is not None:
                o.release()


def _soft_raster(xy, z, attrs, faces, W, H, first_wins=False):
    """numpy triangle rasteriser. xy: pixel coords (row down), z: positive depth, attrs: (N, k). Returns (H, W, k + 2): the
    perspective-correct attributes, then the depth, then a coverage flag. A smaller depth wins unless first_wins."""
    k = attrs.shape[1]
    out = np.zeros((H, W, k + 2))
    zbuf = np.full((H, W), np.inf)
    for f in faces:
        p, zz = xy[f], z[f]
        if np.any(zz <= NEAR * 0.5):
            continue
        x0, x1 = max(int(math.floor(p[:, 0].min() - 0.5)), 0), min(int(math.ceil(p[:, 0].max() - 0.5)) + 1, W)
        y0, y1 = max(int(math.floor(p[:, 1].min() - 0.5)), 0), min(int(math.ceil(p[:, 1].max() - 0.5)) + 1, H)
        if x1 <= x0 or y1 <= y0:
            continue
        den = (p[1, 1] - p[2, 1]) * (p[0, 0] - p[2, 0]) + (p[2, 0] - p[1, 0]) * (p[0, 1] - p[2, 1])
        if abs(den) < 1e-12:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        l0 = ((p[1, 1] - p[2, 1]) * (gx - p[2, 0]) + (p[2, 0] - p[1, 0]) * (gy - p[2, 1])) / den
        l1 = ((p[2, 1] - p[0, 1]) * (gx - p[2, 0]) + (p[0, 0] - p[2, 0]) * (gy - p[2, 1])) / den
        l2 = 1.0 - l0 - l1
        inside = (l0 >= -1e-9) & (l1 >= -1e-9) & (l2 >= -1e-9)
        if not inside.any():
            continue
        iz = l0 / zz[0] + l1 / zz[1] + l2 / zz[2]  # 1 / depth, screen-linear
        depth = 1.0 / np.maximum(iz, 1e-12)
        b = np.stack([l0 / zz[0], l1 / zz[1], l2 / zz[2]], axis=-1) * depth[..., None]
        a = b @ attrs[f]
        sl = (slice(y0, y1), slice(x0, x1))
        zb = zbuf[sl]
        win = inside & ((zb == np.inf) if first_wins else (depth < zb))
        if not win.any():
            continue
        zb[win] = depth[win]
        o = out[sl]
        o[win, :k] = a[win]
        o[win, k] = depth[win]
        o[win, k + 1] = 1.0
    return out


def _soft_view(pos_cam, uv, ids, faces, v: View, W, H):
    d = np.maximum(-pos_cam[:, 2], 1e-9)
    xy = np.stack([v.fx * pos_cam[:, 0] / d + v.cx, v.cy - v.fy * pos_cam[:, 1] / d], axis=1)
    buf = _soft_raster(xy, -pos_cam[:, 2], np.hstack([uv, ids[:, None]]), faces, W, H)
    out = np.zeros((H, W, 4), dtype="f4")
    hit = buf[..., 4] > 0
    out[..., 0:2] = buf[..., 0:2]
    out[..., 2] = np.where(hit, buf[..., 3], 0.0)
    out[..., 3] = np.where(hit, np.rint(buf[..., 2]) + 1.0, 0.0)
    return out


# -- image helpers -------------------------------------------------------------------------------------------------------
def luma(rgb: np.ndarray) -> np.ndarray:
    f = rgb.astype(np.float64)
    return 0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2]


def sample_bilinear(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """img (H, W, C) float; x, y continuous pixel-index coordinates (pixel centres at integers). Edge-clamped."""
    H, W = img.shape[:2]
    x = np.clip(x, 0, W - 1)
    y = np.clip(y, 0, H - 1)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    x1, y1 = np.minimum(x0 + 1, W - 1), np.minimum(y0 + 1, H - 1)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    return (img[y0, x0] * (1 - fx) + img[y0, x1] * fx) * (1 - fy) + (img[y1, x0] * (1 - fx) + img[y1, x1] * fx) * fy


def texture_sample(tex: np.ndarray, uv: np.ndarray) -> np.ndarray:
    """uv (..., 2) in glTF image space (v up) -> colours from tex (H, W, 3)."""
    H, W = tex.shape[:2]
    return sample_bilinear(tex.astype(np.float64), uv[..., 0] * W - 0.5, (1.0 - uv[..., 1]) * H - 0.5)


def mask_iou(a: np.ndarray, b: np.ndarray) -> float:
    u = np.logical_or(a, b).sum()
    return float(np.logical_and(a, b).sum() / u) if u else 0.0


def _to_linear(rgb):
    return np.power(np.clip(rgb, 0, 255) / 255.0, GAMMA)


def _from_linear(lin):
    return np.power(np.clip(lin, 0, 1), 1.0 / GAMMA) * 255.0


# -- the bake --------------------------------------------------------------------------------------------------------------
def world_geometry(meshes, M: np.ndarray):
    """Concatenated room-space vertices / normals / uv / mesh ids / faces of all meshes (for the depth pass)."""
    P, N, UV, IDS, F, off = [], [], [], [], [], 0
    R = np.linalg.inv(M[:3, :3]).T
    for i, m in enumerate(meshes):
        v = np.asarray(m.vertices, dtype=np.float64)
        P.append(v @ M[:3, :3].T + M[:3, 3])
        n = np.asarray(m.vertex_normals, dtype=np.float64) @ R.T
        N.append(n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12))
        uv = np.asarray(m.visual.uv, dtype=np.float64) if getattr(m.visual, "uv", None) is not None else np.zeros((len(v), 2))
        UV.append(uv)
        IDS.append(np.full(len(v), float(i)))
        F.append(np.asarray(m.faces, dtype=np.int64) + off)
        off += len(v)
    return np.vstack(P), np.vstack(N), np.vstack(UV), np.concatenate(IDS), np.vstack(F)


def _cam_space(P: np.ndarray, cam_to_room: np.ndarray) -> np.ndarray:
    inv = np.linalg.inv(cam_to_room)
    return P @ inv[:3, :3].T + inv[:3, 3]


def prepare_views(views: list[View], P, UV, IDS, F, ctx, iou_min: float = IOU_MIN) -> list[dict]:
    """Depth map, silhouette IoU against the SAM mask, exposure statistics per view; marks rejected ones."""
    info = []
    for v in views:
        pc = _cam_space(P, v.cam_to_room)
        r = render_view(ctx, pc, UV, IDS, F, v)
        sil = r[..., 3] > 0
        rec = {"name": v.name, "silhouette_px": int(sil.sum()), "iou": None, "rejected": None, "median_luma": None}
        if sil.sum() < 16:
            rec["rejected"] = "model not visible in this view"
        elif v.mask is not None:
            rec["iou"] = round(mask_iou(sil, v.mask), 4)
            if rec["iou"] < iou_min:
                rec["rejected"] = f"silhouette IoU {rec['iou']:.2f} < {iou_min} (pose drift or wrong mask)"
        region = v.mask if v.mask is not None and v.mask.any() else sil
        rec["median_luma"] = round(float(np.median(luma(v.image)[region])), 2) if region.any() else None
        rec["_depth"] = r[..., 2]
        info.append(rec)
    return info


def bake(meshes, textures: list[np.ndarray], M: np.ndarray, views: list[View], *, ctx="auto", iou_min: float = IOU_MIN) -> Result:
    """meshes: trimesh meshes with UVs (model space); textures: (H, W, 3) uint8 per mesh (the SAM 3D colours); M model -> room."""
    if ctx == "auto":
        ctx = get_context()
    P, N, UV, IDS, F = world_geometry(meshes, M)
    info = prepare_views(views, P, UV, IDS, F, ctx, iou_min)
    used = [i for i, r in enumerate(info) if not r["rejected"] and r["median_luma"]]
    lin = {i: _to_linear(views[i].image.astype(np.float64)) for i in used}
    # pass 1: per mesh, every texel's weight and (not yet exposure-corrected) colour in every view that sees it
    store = []
    for mi, (m, tex) in enumerate(zip(meshes, textures)):
        if getattr(m.visual, "uv", None) is None:
            store.append(None)
            continue
        H, W = tex.shape[:2]
        verts = np.asarray(m.vertices, dtype=np.float64) @ M[:3, :3].T + M[:3, 3]
        nrm = np.asarray(m.vertex_normals, dtype=np.float64) @ np.linalg.inv(M[:3, :3]).T
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
        TP, TN, cov = bake_uv(ctx, np.asarray(m.visual.uv, dtype=np.float64), verts, nrm, np.asarray(m.faces, dtype=np.int64), (W, H))
        idx = np.nonzero(cov)
        pts, nrms = TP[idx], TN[idx]
        samples = {}
        for i in used:
            v = views[i]
            w = _view_weights(pts, nrms, v, info[i]["_depth"])
            if not (w > 0).any():
                continue
            pc = _cam_space(pts, v.cam_to_room)
            d = np.maximum(-pc[:, 2], 1e-9)
            col = sample_bilinear(lin[i], v.fx * pc[:, 0] / d + v.cx - 0.5, v.cy - v.fy * pc[:, 1] / d - 0.5)
            samples[i] = (w, col)
        store.append((cov, idx, samples))
    gains, method = exposure_gains(used, info, store)
    for i in used:
        info[i]["exposure_gain"] = round(float(gains[i]), 3)
    # pass 2: exposure-corrected blend into the textures
    out_tex, covered_total, seen_total, per_view_px = [], 0, 0, {i: 0 for i in used}
    for mi, (m, tex) in enumerate(zip(meshes, textures)):
        if store[mi] is None:
            out_tex.append(tex)
            continue
        cov, idx, samples = store[mi]
        H, W = tex.shape[:2]
        num, den, wmax = np.zeros((len(idx[0]), 3)), np.zeros(len(idx[0])), np.zeros(len(idx[0]))
        for i, (w, col) in samples.items():
            wk = w ** WEIGHT_POWER
            num += col * gains[i] * wk[:, None]
            den += wk
            wmax = np.maximum(wmax, w)
            per_view_px[i] += int((w > 0.05).sum())
        seen = den > 1e-12
        alpha = np.clip(wmax / FULL_WEIGHT, 0, 1)
        new = tex.astype(np.float64).copy()
        photo = _from_linear(num[seen] / den[seen][:, None])
        a = alpha[seen][:, None]
        sel = (idx[0][seen], idx[1][seen])
        new[sel] = a * photo + (1 - a) * new[sel]
        new = _dilate_into(new, cov)
        out_tex.append(np.clip(new + 0.5, 0, 255).astype(np.uint8))
        covered_total += int(cov.sum())
        seen_total += int(seen.sum())
    for r in info:
        r.pop("_depth", None)
    for i in used:
        info[i]["texels_used"] = per_view_px[i]
    rep = {"renderer": renderer_name(ctx), "coverage": round(seen_total / covered_total, 4) if covered_total else 0.0, "covered_texels": covered_total,
           "seen_texels": seen_total, "views_total": len(views), "views_used": len(used), "views": info, "exposure_method": method}
    return Result(out_tex, rep)


def exposure_gains(used: list[int], info: list[dict], store: list) -> tuple[dict, str]:
    """One multiplicative gain per view (linear light). Primary: the median luma ratio over texels two views both see well
    (least squares over all pairs, mean log gain 0), which is immune to views showing different faces. Views without enough
    overlap fall back to the spec's median object luma (object region of the photo) against the median of all views."""
    gains = {i: 1.0 for i in used}
    if len(used) < 2:
        return gains, "single view"
    pairs = {}
    for entry in store:
        if entry is None:
            continue
        samples = entry[2]
        ids = sorted(samples)
        for a_i, a in enumerate(ids):
            for b in ids[a_i + 1:]:
                wa, ca = samples[a]
                wb, cb = samples[b]
                both = (wa > 0.15) & (wb > 0.15)
                if both.any():
                    la, lb = luma(ca[both] * 255), luma(cb[both] * 255)
                    ok = (la > 2) & (lb > 2)
                    pairs.setdefault((a, b), []).append(np.log(la[ok] / lb[ok]))
    rows, rhs, linked = [], [], set()
    for (a, b), parts in pairs.items():
        r = np.concatenate(parts)
        if len(r) >= 200:
            row = np.zeros(len(used))
            row[used.index(a)], row[used.index(b)] = 1.0, -1.0  # log g_a - log g_b = -median(log(la / lb)) after exposure
            rows.append(row)
            rhs.append(-float(np.median(r)))
            linked.update((a, b))
    method = "texel overlap"
    if rows:
        rows.append(np.ones(len(used)))
        rhs.append(0.0)
        sol = np.linalg.lstsq(np.array(rows), np.array(rhs), rcond=None)[0]
        for k, i in enumerate(used):
            if i in linked:
                gains[i] = float(np.clip(math.exp(sol[k]), *GAIN_RANGE))
    lonely = [i for i in used if i not in linked]
    if lonely:
        target = float(np.median([info[i]["median_luma"] for i in used]))
        for i in lonely:
            gains[i] = float(np.clip((target / max(info[i]["median_luma"], 1e-3)) ** GAMMA, *GAIN_RANGE))
        method = "median object luma" if not rows else "texel overlap + median object luma for " + str(len(lonely))
    return gains, method


def _view_weights(pts, nrms, v: View, depth_map: np.ndarray) -> np.ndarray:
    """cos(view angle) x visibility x feather x mask for every texel point; 0 where the view does not see it."""
    H, W = depth_map.shape
    pc = _cam_space(pts, v.cam_to_room)
    d = -pc[:, 2]
    ok = d > NEAR
    dd = np.maximum(d, 1e-9)
    u = v.fx * pc[:, 0] / dd + v.cx
    vv = v.cy - v.fy * pc[:, 1] / dd
    ok &= (u >= 0.5) & (u <= W - 0.5) & (vv >= 0.5) & (vv <= H - 0.5)
    cam = v.cam_to_room[:3, 3]
    to_cam = cam - pts
    to_cam /= np.maximum(np.linalg.norm(to_cam, axis=1, keepdims=True), 1e-12)
    cos = np.einsum("ij,ij->i", nrms, to_cam)
    ok &= cos > MIN_COS
    w = np.zeros(len(pts))
    if not ok.any():
        return w
    xi = np.clip(np.floor(u[ok]).astype(int), 0, W - 1)
    yi = np.clip(np.floor(vv[ok]).astype(int), 0, H - 1)
    dm = depth_map[yi, xi]
    bias = 0.005 + 1.5 * (d[ok] / v.fx) / np.maximum(cos[ok], 0.2)
    vis = (dm > 0) & (np.abs(dm - d[ok]) <= bias)
    edge = np.minimum.reduce([u[ok], W - u[ok], vv[ok], H - vv[ok]])
    sigma = FEATHER_SIGMA * min(H, W)
    feather = 1.0 - np.exp(-0.5 * (edge / sigma) ** 2)
    gate = np.ones(ok.sum())
    if v.mask is not None:
        gate = np.where(v.mask[yi, xi], 1.0, 0.1)
    w[ok] = np.where(vis, cos[ok] * feather * gate, 0.0)
    return w


def _dilate_into(tex: np.ndarray, covered: np.ndarray) -> np.ndarray:
    """Texels outside the UV islands (seam padding) copy the nearest covered texel within DILATE_PX, so bilinear sampling at
    island borders does not pull in stale colours."""
    from scipy import ndimage as ndi

    dist, (iy, ix) = ndi.distance_transform_edt(~covered, return_indices=True)
    pad = (~covered) & (dist <= DILATE_PX)
    out = tex.copy()
    out[pad] = tex[iy[pad], ix[pad]]
    return out


# -- overlay (model rendered from a view's camera over its photo) -------------------------------------------------------------
def overlay(meshes, textures, M, v: View, *, ctx="auto", alpha: float = 0.6) -> np.ndarray:
    if ctx == "auto":
        ctx = get_context()
    P, _, UV, IDS, F = world_geometry(meshes, M)
    r = render_view(ctx, _cam_space(P, v.cam_to_room), UV, IDS, F, v)
    img = v.image.astype(np.float64).copy()
    hit = r[..., 3] > 0
    mid = np.rint(r[..., 3] - 1).astype(int)
    for i, tex in enumerate(textures):
        sel = hit & (mid == i)
        if sel.any():
            col = texture_sample(tex, r[sel][:, 0:2].astype(np.float64))
            img[sel] = alpha * col + (1 - alpha) * img[sel]
    return np.clip(img + 0.5, 0, 255).astype(np.uint8)


# -- flat proxy ------------------------------------------------------------------------------------------------------------
def proxy_box(w: float, h: float, d: float):
    """A bottom-centred box with an atlas UV layout (3 x 2 tiles, 24 vertices, outward normals) for rugs, curtains, wall art
    and mirrors, which are not worth an image-to-3D call."""
    import trimesh

    hx, hz = w / 2, d / 2
    faces_def = [  # (normal, four corners ccw seen from outside, tile col, row)
        ((0, 0, 1), [(-hx, 0, hz), (hx, 0, hz), (hx, h, hz), (-hx, h, hz)], 0, 0),
        ((0, 0, -1), [(hx, 0, -hz), (-hx, 0, -hz), (-hx, h, -hz), (hx, h, -hz)], 1, 0),
        ((1, 0, 0), [(hx, 0, hz), (hx, 0, -hz), (hx, h, -hz), (hx, h, hz)], 2, 0),
        ((-1, 0, 0), [(-hx, 0, -hz), (-hx, 0, hz), (-hx, h, hz), (-hx, h, -hz)], 0, 1),
        ((0, 1, 0), [(-hx, h, hz), (hx, h, hz), (hx, h, -hz), (-hx, h, -hz)], 1, 1),
        ((0, -1, 0), [(-hx, 0, -hz), (hx, 0, -hz), (hx, 0, hz), (-hx, 0, hz)], 2, 1),
    ]
    verts, norms, uvs, tris = [], [], [], []
    pad = 0.004
    for n, quad, col, row in faces_def:
        base = len(verts)
        u0, u1 = col / 3 + pad, (col + 1) / 3 - pad
        v0, v1 = 1 - (row + 1) / 2 + pad, 1 - row / 2 - pad  # row 0 = top half of the image
        for q, (u, v) in zip(quad, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
            verts.append(q)
            norms.append(n)
            uvs.append((u, v))
        tris += [(base, base + 1, base + 2), (base, base + 2, base + 3)]
    m = trimesh.Trimesh(vertices=np.array(verts, float), faces=np.array(tris), vertex_normals=np.array(norms, float), process=False)
    m.visual = trimesh.visual.TextureVisuals(uv=np.array(uvs, float))
    return m


def solid_texture(rgb, size: int = 512) -> np.ndarray:
    return np.tile(np.asarray(rgb, dtype=np.uint8).reshape(1, 1, 3), (size, size, 1))
