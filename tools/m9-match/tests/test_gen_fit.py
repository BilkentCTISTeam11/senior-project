import math

import numpy as np
import pytest
import trimesh

from m9_match.gen import fit as F


def box(ext, at=(0, 0, 0)):
    m = trimesh.creation.box(extents=ext)
    m.apply_translation(at)
    return m


def ext_of(meshes):
    v = np.vstack([m.vertices for m in meshes])
    return v.max(axis=0) - v.min(axis=0), v.min(axis=0), v.max(axis=0)


BOX = {"w": 2.0, "h": 1.0, "d": 1.0}


def test_bottom_centre_and_uniform_scale_on_width_for_storage():
    # object 4 x 2 x 2 with an offset origin -> width (x) scaled to 2.0, uniform
    meshes, rep = F.fit_meshes([box((4, 2, 2), at=(3, 5, -2))], category="storage.cabinet", box=BOX, azimuth_bin=0, up="+Y")
    e, lo, hi = ext_of(meshes)
    # bin 0 -> phi 22.5 deg then snapped back to the axis: extents unchanged
    assert np.allclose(e, [2, 1, 1], atol=1e-6)
    assert abs(lo[1]) < 1e-9 and abs((lo[0] + hi[0]) / 2) < 1e-9 and abs((lo[2] + hi[2]) / 2) < 1e-9
    assert rep["dominant_axis"] == "width" and rep["fit"] == "BOX" and all(abs(v) < 1e-6 for v in rep["aspect_error"].values())


def test_height_dominant_for_seating_and_appliances():
    assert F.dominant_axis("seating.chair") == "height" and F.dominant_axis("appliances.refrigerator") == "height"
    for c in ("storage.cabinet", "tables.coffee", "seating.sofa", "seating.corner_sofa", "kitchen.wall_cabinet"):
        assert F.dominant_axis(c) == "width"
    meshes, rep = F.fit_meshes([box((1, 4, 1))], category="seating.chair", box={"w": 0.5, "h": 1.0, "d": 0.5}, azimuth_bin=0, up="+Y")
    assert abs(ext_of(meshes)[0][1] - 1.0) < 1e-6 and rep["scale"] == pytest.approx(0.25)


def test_model_never_exceeds_the_proxy_box_and_is_fitted_to_it():
    # depth 2x too large relative to width: the tightest axis (depth) sets the scale, nothing leaves the box
    meshes, rep = F.fit_meshes([box((2, 1, 2))], category="storage.cabinet", box=BOX, azimuth_bin=0, up="+Y")
    e = ext_of(meshes)[0]
    assert e[0] <= BOX["w"] + 1e-9 and e[1] <= BOX["h"] + 1e-9 and e[2] <= BOX["d"] + 1e-9
    assert rep["fit"] == "BOX" and rep["distortion_over_tolerance"] is True
    _, rep = F.fit_meshes([box((2, 1, 1.1))], category="storage.cabinet", box=BOX, azimuth_bin=0, up="+Y")
    assert rep["fit"] == "BOX" and rep["distortion_over_tolerance"] is False


def test_yaw_from_bin_then_snap_to_ninety():
    long_x = box((2, 1, 1))  # long axis along +X
    f = lambda b: ext_of(F.fit_meshes([long_x], category="storage.cabinet", box={"w": 2, "h": 1, "d": 2}, azimuth_bin=b, up="+Y")[0])[0]
    # phi = (b + 0.5) * 45: bin 0 -> 22.5 deg (snaps back, long axis stays on x); bin 2 -> 112.5 deg (snaps to 90: long axis on z)
    assert f(0)[0] > f(0)[2]
    assert f(2)[2] > f(2)[0]
    _, rep = F.fit_meshes([long_x], category="storage.cabinet", box={"w": 2, "h": 1, "d": 2}, azimuth_bin=2, up="+Y")
    assert rep["phi_deg"] == 112.5 and abs(rep["snap_deg"] - (-22.5)) < 1e-3


def test_phi_and_snap_helpers():
    assert [F.phi_deg(b) for b in range(8)] == [22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5]
    assert F.snap_delta(112.5) == pytest.approx(22.5) and F.snap_delta(-45.0) == pytest.approx(-45.0) and F.snap_delta(89) == pytest.approx(-1)


def test_yaw_override_is_added_before_snap():
    m = box((2, 1, 1))
    e0 = ext_of(F.fit_meshes([m], category="storage.cabinet", box={"w": 2, "h": 1, "d": 2}, azimuth_bin=0, up="+Y")[0])[0]
    e90 = ext_of(F.fit_meshes([m], category="storage.cabinet", box={"w": 2, "h": 1, "d": 2}, azimuth_bin=0, up="+Y", yaw_override_deg=90)[0])[0]
    assert e0[0] > e0[2] and e90[2] > e90[0]


def test_floor_plane_small_pieces_removed_largest_component_kept():
    obj = box((1, 1, 1), at=(0, 0.5, 0))
    floor = box((6, 0.01, 6), at=(0, -0.005, 0))
    speck = box((0.05, 0.05, 0.05), at=(2, 0.5, 2))
    meshes, rep = F.fit_meshes([trimesh.util.concatenate([obj, floor, speck])], category="decor.plant", box={"w": 1, "h": 1, "d": 1}, azimuth_bin=0, up="+Y")
    e = ext_of(meshes)[0]
    assert rep["components"]["planes_dropped"] == 1 and rep["components"]["small_dropped"] == 1 and rep["components"]["kept"] == 1
    assert np.allclose(e, [1, 1, 1], atol=1e-6)


def test_a_thin_tabletop_over_legs_is_not_mistaken_for_a_floor():
    top = box((1.2, 0.03, 0.8), at=(0, 0.72, 0))
    legs = [box((0.05, 0.7, 0.05), at=(x, 0.35, z)) for x in (-0.5, 0.5) for z in (-0.3, 0.3)]
    meshes, rep = F.fit_meshes([top] + legs, category="tables", box={"w": 1.2, "h": 0.75, "d": 0.8}, azimuth_bin=0, up="+Y")
    assert rep["components"]["planes_dropped"] == 0 and rep["components"]["kept"] == 5


def test_decimation_to_50k_when_available():
    sphere = trimesh.creation.icosphere(subdivisions=6)  # 81 920 faces
    meshes, rep = F.fit_meshes([sphere], category="decor.plant", box={"w": 1, "h": 1, "d": 1}, azimuth_bin=0, up="+Y")
    assert rep["raw_tris"] == 81920 and rep["decimated"] and rep["fitted_tris"] <= 50_000


def test_z_up_model_is_detected_and_stood_up():
    # a wardrobe-like 1 x 1 x 2 (z tall) exported Z-up for a box that is 2 tall
    m = box((1, 1, 2))
    meshes, rep = F.fit_meshes([m], category="storage.cabinet", box={"w": 1, "h": 2, "d": 1}, azimuth_bin=0, up="auto")
    assert rep["up_axis"] == "+Z" and rep["axes_finding"]["up_error"]["+Z"] < rep["axes_finding"]["up_error"]["+Y"]
    assert ext_of(meshes)[0][1] == pytest.approx(2.0, abs=1e-6)
    meshes, rep = F.fit_meshes([m], category="storage.cabinet", box={"w": 1, "h": 2, "d": 1}, azimuth_bin=0, up="+Z")
    assert ext_of(meshes)[0][1] == pytest.approx(2.0, abs=1e-6) and abs(ext_of(meshes)[1][1]) < 1e-9


def test_glb_roundtrip_and_obj_with_texture(tmp_path):
    from PIL import Image

    d = tmp_path / "raw"
    d.mkdir()
    Image.new("RGB", (8, 8), (200, 10, 10)).save(d / "t.png")
    (d / "model.mtl").write_text("newmtl m\nKd 1 1 1\nmap_Kd t.png\n")
    (d / "model.obj").write_text("mtllib model.mtl\nusemtl m\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nf 1/1 2/2 3/3\nf 1/1 3/3 4/4\nf 1/1 2/2 5/1\n")
    rep = F.fit_dir(d, category="decor.plant", box={"w": 1, "h": 1, "d": 1}, azimuth_bin=0, up="+Y")
    assert rep["source_file"] == "model.obj" and rep["texture_kind_raw"] == "baked texture" and rep["texture_kind"] == "baked texture"
    assert (d / "fitted.glb").read_bytes()[:4] == b"glTF" and rep["fitted_bytes"] > 0 and rep["raw_bytes"] > 0
    back = trimesh.load(str(d / "fitted.glb"), force="scene")
    lo, hi = back.bounds
    assert abs(lo[1]) < 1e-5


def test_textured_mesh_is_never_decimated_only_reported():
    from PIL import Image

    sphere = trimesh.creation.icosphere(subdivisions=6)
    uv = np.column_stack([(sphere.vertices[:, 0] + 1) / 2, (sphere.vertices[:, 1] + 1) / 2])
    sphere.visual = trimesh.visual.TextureVisuals(uv=uv, image=Image.new("RGB", (4, 4), (200, 10, 10)))
    meshes, rep = F.fit_meshes([sphere], category="decor.plant", box={"w": 1, "h": 1, "d": 1}, azimuth_bin=0, up="+Y")
    assert rep["decimated"] is False and rep["fitted_tris"] == 81920 and "UVs" in rep["decimation_note"]
    assert F.texture_kind(meshes) == "baked texture" and meshes[0].visual.kind == "texture"


def test_vertex_colour_mesh_is_still_decimated():
    sphere = trimesh.creation.icosphere(subdivisions=6)
    sphere.visual.vertex_colors = np.tile([10, 200, 10, 255], (len(sphere.vertices), 1))
    meshes, rep = F.fit_meshes([sphere], category="decor.plant", box={"w": 1, "h": 1, "d": 1}, azimuth_bin=0, up="+Y")
    assert rep["decimated"] and rep["fitted_tris"] <= 50_000 and (np.asarray(meshes[0].visual.vertex_colors)[:, :3] == [10, 200, 10]).all()


def test_quarter_turn_picks_footprint_closer_to_box():
    import trimesh
    from m9_match.gen.fit import fit_meshes
    m = trimesh.creation.box(extents=[0.4, 1.0, 1.6])  # long along z, the box is long along x
    m.apply_translation([0, 0.5, 0])
    _, rep = fit_meshes([m], category="storage.cabinet", box={"w": 1.6, "h": 1.0, "d": 0.4}, azimuth_bin=7, up="+Y")
    assert rep["quarter_turn"] is True
    assert abs(rep["aspect_error"]["d"]) < 0.05 and abs(rep["aspect_error"]["w"]) < 0.05


def test_exported_glb_is_dielectric():
    import json, struct, trimesh
    from m9_match.gen.fit import export_glb
    m = trimesh.creation.box(extents=[1, 1, 1])
    m.visual = trimesh.visual.TextureVisuals(uv=m.vertices[:, :2], material=trimesh.visual.material.PBRMaterial(metallicFactor=1.0))
    glb = export_glb([m])
    n = struct.unpack_from("<I", glb, 12)[0]
    doc = json.loads(glb[20:20 + n])
    assert all(x["pbrMetallicRoughness"]["metallicFactor"] == 0.0 for x in doc["materials"])
    assert struct.unpack_from("<I", glb, 8)[0] == len(glb)
    trimesh.load(trimesh.util.wrap_as_stream(glb), file_type="glb")  # still a valid GLB
