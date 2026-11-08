import math

import numpy as np
import pytest
import trimesh

from m9_match.gen import multiview as MV

W = H = 320
POSE = {"x": 2.0, "y": 0.0, "z": 3.0, "rotationY": 0.7}
BOX = {"w": 0.6, "h": 0.8, "d": 0.5}


def true_texture(size=384):
    y, x = np.mgrid[0:size, 0:size].astype(np.float64)
    r = 128 + 100 * np.sin(x / 41.0 + y / 97.0)
    g = 128 + 100 * np.cos(y / 53.0 - x / 131.0)
    b = 40 + 180 * (x / size) * (1 - y / size)
    return np.clip(np.stack([r, g, b], -1), 0, 255).astype(np.uint8)


def look_at(eye, target, up=(0, 1, 0)):
    eye, target, up = (np.asarray(v, float) for v in (eye, target, up))
    z = eye - target
    z /= np.linalg.norm(z)
    x = np.cross(up, z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = x, y, z, eye
    return m


def camera(az_deg, elev_deg=20, dist=2.2, pose=POSE, height=0.8):
    c = np.array([pose["x"], height / 2, pose["z"]])
    a, e = math.radians(az_deg), math.radians(elev_deg)
    eye = c + dist * np.array([math.sin(a) * math.cos(e), math.sin(e), math.cos(a) * math.cos(e)])
    return look_at(eye, c)


def scene(ctx, azimuths=(0, 90, 180, 270, 0), elevs=(20, 20, 20, 20, 80), tex_true=None, gain=None, box=BOX, pose=POSE, dist=2.2):
    mesh = MV.proxy_box(**box)
    tex_true = true_texture() if tex_true is None else tex_true
    M = MV.object_matrix(pose, box, mesh.bounds)
    P, _, UV, IDS, F = MV.world_geometry([mesh], M)
    views = []
    for k, (az, el) in enumerate(zip(azimuths, elevs)):
        v = MV.View(np.zeros((H, W, 3), np.uint8), camera(az, el, dist, pose, box["h"]), 400.0, 400.0, W / 2, H / 2)
        r = MV.render_view(ctx, MV._cam_space(P, v.cam_to_room), UV, IDS, F, v)
        hit = r[..., 3] > 0
        img = np.full((H, W, 3), 90.0)
        img[hit] = MV.texture_sample(tex_true, r[hit][:, 0:2].astype(np.float64))
        if gain and k in gain:
            img = img * gain[k]
        v.image = np.clip(img, 0, 255).astype(np.uint8)
        v.mask = hit
        v.name = f"v{k}"
        views.append(v)
    return mesh, M, views, tex_true


@pytest.fixture(params=["gl", "numpy"])
def ctx(request):
    if request.param == "numpy":
        return None
    c = MV.get_context()
    if c is None:
        pytest.skip("no GL context")
    return c


def covered_error(res, mesh, M, tex_true, ctx):
    P, N, UV, IDS, F = MV.world_geometry([mesh], M)
    h, w = tex_true.shape[:2]
    _, _, cov = MV.bake_uv(ctx, np.asarray(mesh.visual.uv), np.asarray(mesh.vertices) @ M[:3, :3].T + M[:3, 3], N, np.asarray(mesh.faces), (w, h))
    got = res.textures[0].astype(float)
    # compare away from the island borders (seam padding) where views disagree by sub-texel offsets
    from scipy import ndimage as ndi

    core = ndi.binary_erosion(cov, iterations=4)
    return np.abs(got - tex_true.astype(float))[core], core


def test_round_trip_recovers_the_known_texture(ctx):
    mesh, M, views, tex_true = scene(ctx)
    res = MV.bake([mesh], [MV.solid_texture((128, 128, 128), 384)], M, views, ctx=ctx)
    err, core = covered_error(res, mesh, M, tex_true, ctx)
    rep = res.report
    assert rep["views_used"] == 5 and all(v["rejected"] is None for v in rep["views"])
    assert rep["coverage"] > 0.75  # the box underside is never seen
    seen = err.mean(axis=-1)
    # texels that were seen are close to the truth; the unseen underside still holds the SAM 3D grey
    assert np.median(seen) < 2
    assert np.percentile(seen, 75) < 6


def test_texels_no_view_sees_keep_the_sam3d_colour(ctx):
    mesh, M, views, tex_true = scene(ctx, azimuths=(0, 90), elevs=(20, 20))
    base = MV.solid_texture((10, 200, 30), 384)
    res = MV.bake([mesh], [base], M, views, ctx=ctx)
    assert res.report["views_used"] == 2 and 0.2 < res.report["coverage"] < 0.8
    unchanged = (res.textures[0] == base).all(axis=-1).mean()
    assert unchanged > 0.15


def test_iou_rejects_a_drifted_view(ctx):
    mesh, M, views, tex_true = scene(ctx)
    views[1].mask = np.roll(views[1].mask, 150, axis=1)  # the SAM mask does not sit on the projected model
    res = MV.bake([mesh], [MV.solid_texture((128, 128, 128), 384)], M, views, ctx=ctx)
    v = res.report["views"]
    assert v[1]["rejected"] and "IoU" in v[1]["rejected"] and v[1]["iou"] < 0.5
    assert res.report["views_used"] == 4 and all(not r["rejected"] for i, r in enumerate(v) if i != 1)


def test_a_bad_pose_is_rejected_not_blended(ctx):
    mesh, M, views, tex_true = scene(ctx)
    good = MV.bake([mesh], [MV.solid_texture((128, 128, 128), 384)], M, views, ctx=ctx)
    drift = np.eye(4)
    drift[:3, 3] = [0.4, 0, 0.3]  # ARKit drift: the camera pose is 0.5 m off
    views[2].cam_to_room = drift @ views[2].cam_to_room
    res = MV.bake([mesh], [MV.solid_texture((128, 128, 128), 384)], M, views, ctx=ctx)
    assert res.report["views"][2]["rejected"]
    e_good, _ = covered_error(good, mesh, M, tex_true, ctx)
    e_bad, _ = covered_error(res, mesh, M, tex_true, ctx)
    assert np.median(e_bad.mean(-1)) < 10 and np.median(e_good.mean(-1)) < 10


def test_exposure_is_normalised_between_views(ctx):
    mesh, M, views, tex_true = scene(ctx, gain={1: 0.6, 3: 1.25})
    res = MV.bake([mesh], [MV.solid_texture((128, 128, 128), 384)], M, views, ctx=ctx)
    gains = [v.get("exposure_gain") for v in res.report["views"]]
    assert gains[1] > 1.2 and gains[3] < 1.0
    err, _ = covered_error(res, mesh, M, tex_true, ctx)
    assert np.median(err.mean(-1)) < 14


def test_software_and_gl_depth_agree():
    gl = MV.get_context()
    if gl is None:
        pytest.skip("no GL context")
    mesh, M, views, _ = scene(None, azimuths=(30,), elevs=(25,))
    P, _, UV, IDS, F = MV.world_geometry([mesh], M)
    pc = MV._cam_space(P, views[0].cam_to_room)
    a = MV.render_view(gl, pc, UV, IDS, F, views[0])
    b = MV.render_view(None, pc, UV, IDS, F, views[0])
    assert MV.mask_iou(a[..., 3] > 0, b[..., 3] > 0) > 0.98
    both = (a[..., 3] > 0) & (b[..., 3] > 0)
    assert np.abs(a[..., 2][both] - b[..., 2][both]).max() < 0.02


def test_frame_transform_matches_normalize_capture():
    # normalizeCapture: rotate = (x cos + z sin, -x sin + z cos), then subtract (minX, minZ); y - floorY
    f = {"rotation": 0.9, "minX": -1.5, "minZ": 0.25, "floorY": 0.12}
    p = np.array([3.0, 1.12, -2.0, 1.0])
    out = MV.frame_matrix(f) @ p
    c, s = math.cos(0.9), math.sin(0.9)
    assert np.allclose(out[:3], [3 * c + -2 * s + 1.5, 1.0, -3 * s + -2 * c - 0.25])
    # a camera turned by the capture rotation keeps pointing at the same thing
    cam_world = look_at([1, 1.5, 4], [1.5, 1.0, 1.0])
    cam_room = MV.frame_matrix(f) @ cam_world
    fwd_w, fwd_r = -cam_world[:3, 2], -cam_room[:3, 2]
    assert np.allclose(np.linalg.norm(fwd_r), 1) and np.isclose(fwd_w[1], fwd_r[1])
    # an object rotationY in ARKit world gets +rotation in the room: the room-space object matrix agrees with the frame
    th = 0.4
    Rw = MV.rot_y(th)
    assert np.isclose(math.atan2((MV.frame_matrix(f) @ Rw)[0, 2], (MV.frame_matrix(f) @ Rw)[0, 0]), th + 0.9)


def test_mat16_is_column_major():
    m = np.eye(4)
    m[:3, 3] = [1, 2, 3]
    flat = m.T.reshape(-1)  # simd order: columns
    assert np.allclose(MV.mat16(flat), m) and flat[12:15].tolist() == [1, 2, 3]
    with pytest.raises(ValueError):
        MV.mat16([1, 2, 3])


def test_view_from_meta_scales_intrinsics_and_maps_pose():
    m = np.eye(4)
    m[:3, 3] = [0.5, 1.0, 2.0]
    meta = {"cameraToWorld": m.T.reshape(-1).tolist(), "intrinsics": {"fx": 800, "fy": 800, "cx": 400, "cy": 300, "width": 800, "height": 600}}
    v = MV.view_from_meta(meta, np.zeros((300, 400, 3), np.uint8), {"rotation": 0, "minX": 1, "minZ": 0, "floorY": 0.5})
    assert (v.fx, v.cx, v.cy) == (400.0, 200.0, 150.0) and np.allclose(v.cam_to_room[:3, 3], [-0.5, 0.5, 2.0])


def test_object_matrix_stands_the_model_on_its_position():
    mesh = trimesh.creation.box((1, 2, 1))
    mesh.apply_translation([0.3, 1.0, -0.2])  # not bottom-centred
    M = MV.object_matrix({"x": 5, "y": 0.1, "z": 6, "rotationY": 0}, {"w": 0.5, "h": 1.0, "d": 0.5}, mesh.bounds)
    lo = M @ np.append(mesh.bounds[0], 1)
    hi = M @ np.append(mesh.bounds[1], 1)
    assert np.allclose([lo[0], lo[1], lo[2]], [4.75, 0.1, 5.75]) and np.allclose([hi[0], hi[1], hi[2]], [5.25, 1.1, 6.25])


def test_overlay_draws_the_model_over_the_photo(ctx):
    mesh, M, views, tex_true = scene(ctx, azimuths=(0,), elevs=(20,))
    base = MV.solid_texture((255, 0, 0), 64)
    ov = MV.overlay([mesh], [base], M, views[0], ctx=ctx, alpha=1.0)
    hit = views[0].mask
    assert (ov[hit][:, 0] > 240).mean() > 0.95 and (ov[~hit] == views[0].image[~hit]).all()
