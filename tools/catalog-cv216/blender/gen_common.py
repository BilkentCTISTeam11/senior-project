"""CV2-16g shared helpers of the Renoda Blender generators (doors now; windows and textiles later). Output licence: CC0-1.0.

Ported from the owner-approved realism prototypes (`door_proto.py` / `common.py`), made deterministic and production-shaped:

* geometry primitives (bmesh), procedural materials used only as BAKE SOURCES (wood), factor materials for everything else;
* per-material merge, product UV charts (planar by dominant normal axis, metric), Cycles bake straight onto those UVs
  (base colour = Diffuse Color pass, roughness = Roughness pass, height = Emission pass -> numpy -> normal map);
* a pure-Python GLB patcher (`patch_glb`): embeds the baked textures, adds `KHR_materials_volume` to glass, normalises the
  generator string, so the GLB does not depend on the exporter version's texture handling;
* receipts, a pure GLB measurer, the Cycles render rig (fixed seed/threads, no denoise). The renders run on the GPU through the shared
  helper `apps/worker/src/blender/keyif_blender_gpu.py` (copied next to this file for a /work run) when BLENDER_GPU allows it (default
  auto, >= BLENDER_GPU_MIN_FREE_MB free VRAM, else the CPU; one CPU retry on a GPU failure); the bakes, whose results are the pinned GLB
  bytes, always run on the CPU. BLENDER_GPU=off renders on the CPU as before.

`bpy` is imported lazily: everything above the "Blender part" marker is pure Python (used by `--check-params` and the tests).
Works on Blender 4.2.3 (pinned image) and 5.x (local development).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import struct

# =========================================================================================== pure part


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def seed_of(asset_id):
    """Fixed Cycles / grain seed per assetId (31 bit)."""
    return int(hashlib.sha256(asset_id.encode("utf-8")).hexdigest()[:8], 16) % (2**31 - 1)


def srgb_encode(linear):
    """Linear -> sRGB transfer (numpy array in, numpy array out)."""
    import numpy as np  # noqa: PLC0415 - Blender ships numpy

    x = np.clip(linear, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1.0 / 2.4) - 0.055)


def normal_from_height(height, texel_u, texel_v, gain):
    """Tangent-space normal map (OpenGL / glTF convention, image rows bottom-up as Blender stores them) from a height field.

    `height` is (h, w) in 'bump units'; `gain` converts bump units to metres of relief; `texel_u` / `texel_v` are the texel edges in
    metres along the image columns / rows. Differences are central inside and one-sided at the border (no wrap-around).
    Returns a float32 (h, w, 3) array in [0, 1]."""
    import numpy as np  # noqa: PLC0415

    h = np.pad(height.astype(np.float64) * gain, 1, mode="edge")
    dx = (h[1:-1, 2:] - h[1:-1, :-2]) / (2.0 * texel_u)
    dy = (h[2:, 1:-1] - h[:-2, 1:-1]) / (2.0 * texel_v)
    n = np.stack([-dx, -dy, np.ones_like(dx)], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return (n * 0.5 + 0.5).astype(np.float32)


# ---- GLB container -------------------------------------------------------------------------------


def parse_glb(data):
    magic, version, length = struct.unpack("<4sII", data[:12])
    if magic != b"glTF" or version != 2 or length != len(data):
        raise ValueError("not a glb 2.0")
    off, doc, binary = 12, None, b""
    while off < len(data):
        clen, ctype = struct.unpack("<I4s", data[off : off + 8])
        body = data[off + 8 : off + 8 + clen]
        if ctype == b"JSON":
            doc = json.loads(body.decode("utf-8"))
        elif ctype == b"BIN\x00":
            binary = bytes(body)
        off += 8 + clen
    if doc is None:
        raise ValueError("glb without JSON chunk")
    return doc, binary


def pack_glb(doc, binary):
    js = json.dumps(doc, separators=(",", ":"), ensure_ascii=False, sort_keys=True).encode("utf-8")
    js += b" " * (-len(js) % 4)
    binary = binary + b"\x00" * (-len(binary) % 4)
    total = 12 + 8 + len(js) + (8 + len(binary) if binary else 0)
    out = struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<I4s", len(js), b"JSON") + js
    if binary:
        out += struct.pack("<I4s", len(binary), b"BIN\x00") + binary
    return out


def glb_stats(data):
    """Measured facts of a GLB: bounds (glTF space), triangle count, material names, extensions, texture sizes, external refs."""
    doc, _ = parse_glb(data)
    mins, maxs, tris = [1e9] * 3, [-1e9] * 3, 0
    prim_materials = []
    meshes = doc.get("meshes", [])
    for node in doc.get("nodes", []):
        if any(k in node for k in ("matrix", "rotation", "scale", "translation")):
            trs = {k: node[k] for k in ("matrix", "rotation", "scale", "translation") if k in node}
            ident = {"matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1], "translation": [0, 0, 0]}
            if any(trs[k] != ident[k] for k in trs):
                raise ValueError("node transform is not identity")
    for mesh in meshes:
        for prim in mesh["primitives"]:
            acc = doc["accessors"][prim["attributes"]["POSITION"]]
            for i in range(3):
                mins[i] = min(mins[i], acc["min"][i])
                maxs[i] = max(maxs[i], acc["max"][i])
            tris += doc["accessors"][prim["indices"]]["count"] // 3
            prim_materials.append(doc["materials"][prim["material"]]["name"])
    images = doc.get("images", [])
    uris = [i for i in images if "uri" in i]
    return {
        "min": [round(v, 6) for v in mins],
        "max": [round(v, 6) for v in maxs],
        "triangles": tris,
        "materials": sorted({m["name"] for m in doc.get("materials", [])}),
        "primitiveMaterials": sorted(set(prim_materials)),
        "extensionsUsed": sorted(doc.get("extensionsUsed", [])),
        "images": len(images),
        "externalImages": len(uris),
        "textureNodes": len(doc.get("textures", [])),
    }


def _compact(doc, binary):
    """Drop bufferViews nothing references (the exporter's placeholder images) and renumber; returns the new binary."""
    used = set()
    for acc in doc.get("accessors", []):
        if "bufferView" in acc:
            used.add(acc["bufferView"])
    for im in doc.get("images", []):
        used.add(im["bufferView"])
    remap, views, out = {}, [], bytearray()
    for i, view in enumerate(doc.get("bufferViews", [])):
        if i not in used:
            continue
        out.extend(b"\x00" * (-len(out) % 4))
        new = dict(view)
        new["byteOffset"] = len(out)
        out.extend(binary[view.get("byteOffset", 0) : view.get("byteOffset", 0) + view["byteLength"]])
        remap[i] = len(views)
        views.append(new)
    for acc in doc.get("accessors", []):
        if "bufferView" in acc:
            acc["bufferView"] = remap[acc["bufferView"]]
    for im in doc.get("images", []):
        im["bufferView"] = remap[im["bufferView"]]
    doc["bufferViews"] = views
    return bytes(out)


def patch_glb(data, material_textures, glass_volume, generator, overrides=None):
    """Embed baked textures and glass volume into an exported GLB; the exporter's own images/textures are stripped first.

    `material_textures`: {materialName: {"baseColor": (bytes, mime), "orm": (bytes, mime), "normal": (bytes, mime)}}; `orm` and `normal`
    may be left out (a base-colour-only material, e.g. a sheer fabric), then the pbr factors come from `overrides`.
    `glass_volume`: {"thickness": m, "attenuationDistance": m, "attenuationColor": [r, g, b]} applied to every `Glass*` material
    (None: no glass volume at all, as for textiles).
    `overrides` (None keeps the door behaviour byte for byte): {materialName: {"alphaMode": "BLEND"|"OPAQUE", "alpha": a, "doubleSided": bool,
    "pbr": {...pbrMetallicRoughness keys...}, "extensions": {...}}}. With overrides, `extensionsUsed` is recomputed from the materials.
    Empty top-level arrays are never written (glTF requires minItems 1).
    """
    doc, binary = parse_glb(data)
    doc["asset"] = {"version": "2.0", "generator": generator}
    doc.pop("extras", None)
    for key in ("images", "textures", "samplers"):
        doc.pop(key, None)
    for mat in doc.get("materials", []):
        for k in ("baseColorTexture", "metallicRoughnessTexture"):
            mat.get("pbrMetallicRoughness", {}).pop(k, None)
        for k in ("normalTexture", "occlusionTexture", "emissiveTexture"):
            mat.pop(k, None)
    binary = _compact(doc, binary)
    materials = {m["name"]: m for m in doc.get("materials", [])}
    uv_ok = set()
    for mesh in doc.get("meshes", []):
        for prim in mesh["primitives"]:
            if "TEXCOORD_0" in prim["attributes"]:
                uv_ok.add(doc["materials"][prim["material"]]["name"])
    binary = bytearray(binary)

    def add_image(blob, mime, name):
        if "samplers" not in doc:
            doc["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        binary.extend(b"\x00" * (-len(binary) % 4))
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(blob)})
        binary.extend(blob)
        doc.setdefault("images", []).append({"bufferView": len(doc["bufferViews"]) - 1, "mimeType": mime, "name": name})
        doc.setdefault("textures", []).append({"sampler": 0, "source": len(doc["images"]) - 1})
        return len(doc["textures"]) - 1

    for name in sorted(material_textures):
        if name not in materials:
            raise ValueError(f"patch_glb: material {name} not in the GLB")
        if name not in uv_ok:
            raise ValueError(f"patch_glb: material {name} has no TEXCOORD_0")
        tex = material_textures[name]
        mat = materials[name]
        pbr = mat.setdefault("pbrMetallicRoughness", {})
        base = add_image(tex["baseColor"][0], tex["baseColor"][1], f"{name}_basecolor")
        pbr["baseColorTexture"] = {"index": base}
        pbr["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
        if "orm" in tex:
            orm = add_image(tex["orm"][0], tex["orm"][1], f"{name}_orm")
            pbr["metallicRoughnessTexture"] = {"index": orm}
            pbr["metallicFactor"] = 1.0
            pbr["roughnessFactor"] = 1.0
            mat["occlusionTexture"] = {"index": orm}
        if "normal" in tex:
            nrm = add_image(tex["normal"][0], tex["normal"][1], f"{name}_normal")
            mat["normalTexture"] = {"index": nrm, "scale": 1.0}
    for name in sorted(overrides or {}):
        if name not in materials:
            raise ValueError(f"patch_glb: override for material {name} not in the GLB")
        ov, mat = overrides[name], materials[name]
        pbr = mat.setdefault("pbrMetallicRoughness", {})
        pbr.update(ov.get("pbr", {}))
        if "alpha" in ov:
            col = list(pbr.get("baseColorFactor", [1.0, 1.0, 1.0, 1.0]))
            col[3] = ov["alpha"]
            pbr["baseColorFactor"] = col
        if ov.get("alphaMode", "OPAQUE") == "OPAQUE":
            mat.pop("alphaMode", None)
        else:
            mat["alphaMode"] = ov["alphaMode"]
        mat.pop("alphaCutoff", None)
        if ov.get("doubleSided"):
            mat["doubleSided"] = True
        else:
            mat.pop("doubleSided", None)
        mat.pop("extensions", None)
        if ov.get("extensions"):
            mat["extensions"] = ov["extensions"]
    used = set(doc.get("extensionsUsed", []))
    if overrides is not None:
        used = {e for m in materials.values() for e in m.get("extensions", {})}
    for name, mat in materials.items():
        if glass_volume is not None and name.startswith("Glass"):
            ext = mat.setdefault("extensions", {})
            ext["KHR_materials_volume"] = {
                "thicknessFactor": glass_volume["thickness"],
                "attenuationDistance": glass_volume["attenuationDistance"],
                "attenuationColor": glass_volume["attenuationColor"],
            }
            used.add("KHR_materials_volume")
    if used:
        doc["extensionsUsed"] = sorted(used)
    else:
        doc.pop("extensionsUsed", None)
    doc.pop("extensionsRequired", None) if not doc.get("extensionsRequired") else None
    doc["buffers"] = [{"byteLength": len(binary) + (-len(binary) % 4)}]
    return pack_glb(doc, bytes(binary))


# =========================================================================================== Blender part

try:  # the pure part above must import without Blender
    import bpy
    import bmesh
    from mathutils import Matrix, Vector
except ImportError:  # pragma: no cover - exercised by --check-params / unit tests
    bpy = bmesh = Matrix = Vector = None


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return bpy.context.scene


# ---- Cycles device (shared helper) ---------------------------------------------------------------

_GPU = []


def gpu_helper():
    """The shared Cycles device helper module, or None when it is not found (then everything stays on the CPU)."""
    if not _GPU:
        import importlib.util  # noqa: PLC0415

        here = os.path.dirname(os.path.abspath(__file__))
        candidates = [os.path.join(here, "keyif_blender_gpu.py"),
                      os.path.join(here, "..", "..", "..", "apps", "worker", "src", "blender", "keyif_blender_gpu.py")]
        module = None
        for path in candidates:
            if os.path.isfile(path):
                spec = importlib.util.spec_from_file_location("keyif_blender_gpu", path)
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                break
        if module is None:
            print('KEYIF_BLENDER_DEVICE {"device": "CPU", "freeMb": null, "reason": "helper-missing"}', flush=True)
        _GPU.append(module)
    return _GPU[0]


# ---- node helpers --------------------------------------------------------------------------------


def N(nt, typ, **kw):
    n = nt.nodes.new(typ)
    for k, v in kw.items():
        setattr(n, k, v)
    return n


def feed(nt, sock, val):
    if val is None:
        return
    if isinstance(val, bpy.types.NodeSocket):
        nt.links.new(val, sock)
    else:
        sock.default_value = val


def newmat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = N(nt, "ShaderNodeOutputMaterial")
    return m, nt, out


def principled(nt, **inputs):
    p = N(nt, "ShaderNodeBsdfPrincipled")
    for k, v in inputs.items():
        feed(nt, p.inputs[k.replace("_", " ")], v)
    return p


def mixc(nt, fac, a, b):
    n = N(nt, "ShaderNodeMix", data_type="RGBA")
    feed(nt, n.inputs[0], fac)
    feed(nt, n.inputs[6], a)
    feed(nt, n.inputs[7], b)
    return n.outputs[2]


def math_(nt, op, a, b=None, clamp=False):
    n = N(nt, "ShaderNodeMath", operation=op, use_clamp=clamp)
    feed(nt, n.inputs[0], a)
    if b is not None:
        feed(nt, n.inputs[1], b)
    return n.outputs[0]


def maprange(nt, v, a, b, c, d, clamp=True):
    n = N(nt, "ShaderNodeMapRange", clamp=clamp)
    feed(nt, n.inputs[0], v)
    n.inputs[1].default_value = a
    n.inputs[2].default_value = b
    n.inputs[3].default_value = c
    n.inputs[4].default_value = d
    return n.outputs[0]


def noise(nt, vec, scale=1.0, detail=2.0, rough=0.5, dist=0.0):
    n = N(nt, "ShaderNodeTexNoise")
    n.noise_dimensions = "3D"
    n.inputs["Scale"].default_value = scale
    n.inputs["Detail"].default_value = detail
    n.inputs["Roughness"].default_value = rough
    n.inputs["Distortion"].default_value = dist
    nt.links.new(vec, n.inputs["Vector"])
    return n.outputs["Fac"]


def mapping(nt, vec, scale=(1, 1, 1), loc=(0, 0, 0), rot=(0, 0, 0)):
    m = N(nt, "ShaderNodeMapping")
    nt.links.new(vec, m.inputs["Vector"])
    m.inputs["Scale"].default_value = scale
    m.inputs["Location"].default_value = loc
    m.inputs["Rotation"].default_value = rot
    return m.outputs["Vector"]


def obj_coord(nt, anchor=None):
    tc = N(nt, "ShaderNodeTexCoord")
    if anchor is not None:
        tc.object = anchor
    return tc.outputs["Object"]


def bump(nt, height, strength=0.3, dist=0.001):
    b = N(nt, "ShaderNodeBump")
    b.inputs["Strength"].default_value = strength
    b.inputs["Distance"].default_value = dist
    nt.links.new(height, b.inputs["Height"])
    return b.outputs["Normal"]


def finish(nt, out, shader):
    nt.links.new(shader, out.inputs["Surface"])


# ---- materials ---------------------------------------------------------------------------------------


def factor_mat(name, base, rough, metal=0.0, transmission=0.0, ior=None):
    """Plain Principled material exported as glTF factors."""
    m, nt, out = newmat(name)
    pr = principled(nt, Base_Color=(*base[:3], 1.0), Roughness=rough, Metallic=metal)
    if transmission:
        pr.inputs["Transmission Weight"].default_value = transmission
    if ior is not None:
        pr.inputs["IOR"].default_value = ior
    finish(nt, out, pr.outputs[0])
    return m


def wood_proc_mat(name, anchor, light, dark, grain, across, along, rough, seed, pore, ring_contrast, arches, knots):
    """Procedural veneer / melamine foil: BAKE SOURCE ONLY. Same shader as the approved prototype plus cathedral arches
    (parabolic band shift around a height z0) and knots (bands pushed around a dark core). Returns the material; the height
    signal that drives the bump is remembered on the material (`height_node`) for the normal bake."""
    import random  # noqa: PLC0415

    m, nt, out = newmat(name)
    rnd = random.Random(seed)
    oc = obj_coord(nt, anchor)
    sep = N(nt, "ShaderNodeSeparateXYZ")
    nt.links.new(oc, sep.inputs[0])
    px, py, pz = sep.outputs[0], sep.outputs[1], sep.outputs[2]
    # the coordinate along which the bands are counted (across the grain) and the one along the grain
    across_c, along_c = (px, pz) if grain == "Z" else (pz, px)
    shift = None
    for z0, amp, width in arches:  # cathedral: bands bend parabolically around `z0` over `width`
        d = math_(nt, "SUBTRACT", along_c, z0)
        env = math_(nt, "EXPONENT", math_(nt, "MULTIPLY", math_(nt, "POWER", math_(nt, "DIVIDE", d, width), 2.0), -1.0))
        term = math_(nt, "MULTIPLY", math_(nt, "MULTIPLY", math_(nt, "POWER", d, 2.0), amp), env)
        shift = term if shift is None else math_(nt, "ADD", shift, term)
    knot_dark = None
    for ka, kb, rx, rz, push in knots:  # (across, along) centre, radii, band push
        da = math_(nt, "SUBTRACT", across_c, ka)
        db = math_(nt, "SUBTRACT", along_c, kb)
        q = math_(nt, "ADD", math_(nt, "POWER", math_(nt, "DIVIDE", da, rx), 2.0), math_(nt, "POWER", math_(nt, "DIVIDE", db, rz), 2.0))
        blob = math_(nt, "EXPONENT", math_(nt, "MULTIPLY", q, -1.0))
        term = math_(nt, "MULTIPLY", math_(nt, "MULTIPLY", da, push), blob)
        shift = term if shift is None else math_(nt, "ADD", shift, term)
        core = maprange(nt, blob, 0.45, 0.9, 0.0, 1.0)
        knot_dark = core if knot_dark is None else math_(nt, "MAXIMUM", knot_dark, core)
    comb = N(nt, "ShaderNodeCombineXYZ")
    if grain == "Z":
        nt.links.new(px if shift is None else math_(nt, "ADD", px, shift), comb.inputs[0])
        nt.links.new(py, comb.inputs[1])
        nt.links.new(pz, comb.inputs[2])
    else:
        nt.links.new(px, comb.inputs[0])
        nt.links.new(py, comb.inputs[1])
        nt.links.new(pz if shift is None else math_(nt, "ADD", pz, shift), comb.inputs[2])
    oc2 = comb.outputs[0]
    loc = (rnd.uniform(0, 5), rnd.uniform(0, 5), rnd.uniform(0, 5))
    if grain == "Z":
        sc, bands, sc2 = (across, across, along), "X", (across * 18, across * 18, along * 1.5)
    else:
        sc, bands, sc2 = (along, across, across), "Z", (along * 1.5, across * 18, across * 18)
    p = mapping(nt, oc2, sc, loc)
    wv = N(nt, "ShaderNodeTexWave", wave_type="BANDS", bands_direction=bands, wave_profile="SAW")
    wv.inputs["Scale"].default_value = 0.8
    wv.inputs["Distortion"].default_value = 5.5
    wv.inputs["Detail"].default_value = 3.0
    wv.inputs["Detail Scale"].default_value = 1.6
    wv.inputs["Detail Roughness"].default_value = 0.55
    nt.links.new(p, wv.inputs["Vector"])
    big = noise(nt, p, 0.35, 3, 0.6, 0.0)
    ringv = math_(nt, "ADD", math_(nt, "MULTIPLY", wv.outputs["Fac"], ring_contrast), math_(nt, "MULTIPLY", big, 1.0 - ring_contrast + 0.3))
    ringv = maprange(nt, ringv, 0.1, 1.2, 0.0, 1.0)
    p2 = mapping(nt, oc2, sc2, loc)
    pores = noise(nt, p2, 1.0, 1, 0.5, 0.0)
    col = mixc(nt, ringv, light, dark)
    col = mixc(nt, math_(nt, "MULTIPLY", maprange(nt, pores, 0.35, 0.7, 1.0, 0.0), pore * 0.6), col, (dark[0] * 0.7, dark[1] * 0.7, dark[2] * 0.7, 1))
    if knot_dark is not None:
        col = mixc(nt, math_(nt, "MULTIPLY", knot_dark, 0.35), col, (dark[0] * 0.7, dark[1] * 0.7, dark[2] * 0.7, 1))
    rough_v = maprange(nt, math_(nt, "ADD", math_(nt, "MULTIPLY", ringv, 0.5), math_(nt, "MULTIPLY", pores, 0.5)), 0.0, 1.0, rough[0], rough[1])
    height = math_(nt, "ADD", math_(nt, "MULTIPLY", pores, 0.6), math_(nt, "MULTIPLY", ringv, 0.4))
    pr = principled(nt, Base_Color=col, Roughness=rough_v, Normal=bump(nt, height, 0.25, 0.0006))
    pr.inputs["Specular IOR Level"].default_value = 0.45
    finish(nt, out, pr.outputs[0])
    m["height_node"] = height.node.name
    m["height_index"] = list(height.node.outputs).index(height)
    return m


def metal_render_mat(name, color, rough, metal):
    return factor_mat(name, color, rough, metal)


# ---- geometry ------------------------------------------------------------------------------------------


def make_obj(name, bm, mat=None, product=False, smooth=True, sharp_angle=0.6):
    # quantise to 0.1 micron: trig results (uv sphere poles, cylinder caps) carry run-to-run noise in the last bits and -0.0
    for v in bm.verts:
        v.co = Vector((round(v.co.x, 7) + 0.0, round(v.co.y, 7) + 0.0, round(v.co.z, 7) + 0.0))
    me = bpy.data.meshes.new(name)
    if smooth:
        for f in bm.faces:
            f.smooth = True
        for e in bm.edges:
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > sharp_angle:
                e.smooth = False
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if mat is not None:
        me.materials.append(mat)
    if product:
        ob["product"] = True
    return ob


def _bevel(bm, width, segs=2, angle=0.5):
    edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > angle]
    if edges and width > 0:
        bmesh.ops.bevel(bm, geom=edges, offset=width, offset_type="OFFSET", segments=segs, profile=0.5, affect="EDGES", clamp_overlap=True)


def box(name, center, size, mat, bevel=0.0015, segs=2, product=True):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    _bevel(bm, min(bevel, 0.45 * min(size)), segs)
    bmesh.ops.translate(bm, verts=bm.verts, vec=center)
    return make_obj(name, bm, mat, product)


def cyl(name, center, r, length, axis, mat, seg=20, bevel=0.0, r2=None, product=True, caps=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=length)
    if axis == "x":
        mx = Matrix.Rotation(math.pi / 2, 3, "Y")
    elif axis == "y":
        mx = Matrix.Rotation(math.pi / 2, 3, "X")
    else:
        mx = Matrix.Identity(3)
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=mx)
    if bevel:
        _bevel(bm, bevel, 2, 0.6)
    bmesh.ops.translate(bm, verts=bm.verts, vec=center)
    return make_obj(name, bm, mat, product)


def sphere(name, center, r, mat, seg=14, rings=8, product=True, scale=(1, 1, 1)):
    """UV sphere built vertex by vertex (bmesh.ops.create_uvsphere is not run-to-run deterministic in its topology)."""
    bm = bmesh.new()
    top = bm.verts.new((0.0, 0.0, r * scale[2]))
    bot = bm.verts.new((0.0, 0.0, -r * scale[2]))
    ring = []
    for j in range(1, rings):
        phi = math.pi * j / rings
        ring.append([
            bm.verts.new((r * scale[0] * math.sin(phi) * math.cos(2 * math.pi * i / seg),
                          r * scale[1] * math.sin(phi) * math.sin(2 * math.pi * i / seg),
                          r * scale[2] * math.cos(phi)))
            for i in range(seg)
        ])
    for i in range(seg):
        n = (i + 1) % seg
        bm.faces.new((top, ring[0][i], ring[0][n]))
        bm.faces.new((bot, ring[-1][n], ring[-1][i]))
        for j in range(len(ring) - 1):
            bm.faces.new((ring[j][i], ring[j + 1][i], ring[j + 1][n], ring[j][n]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.translate(bm, verts=bm.verts, vec=center)
    return make_obj(name, bm, mat, product)


def prism_xz(name, pts, y0, y1, mat, bevel=0.0015, product=True):
    """Polygon in the XZ plane extruded from y0 to y1 (y0<y1)."""
    bm = bmesh.new()
    a = [bm.verts.new((x, y0, z)) for x, z in pts]
    b = [bm.verts.new((x, y1, z)) for x, z in pts]
    n = len(pts)
    bm.faces.new(a)
    bm.faces.new(list(reversed(b)))
    for i in range(n):
        bm.faces.new((a[i], b[i], b[(i + 1) % n], a[(i + 1) % n]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _bevel(bm, bevel, 2, 0.5)
    return make_obj(name, bm, mat, product)


def products():
    return [ob for ob in bpy.context.scene.objects if ob.type == "MESH" and ob.get("product")]


def tri_count(objs=None):
    objs = products() if objs is None else objs
    return sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in objs)


# ---- merge, mirror, UV charts, shift -------------------------------------------------------------------


def merge_by_material():
    """One object per material (a glTF primitive each); returns {materialName: object}. Objects keep world coordinates."""
    groups = {}
    for ob in products():
        groups.setdefault(ob.data.materials[0].name, []).append(ob)
    merged = {}
    for name in sorted(groups):
        bm = bmesh.new()
        mat = groups[name][0].data.materials[0]
        for ob in groups[name]:
            bm.from_mesh(ob.data)
        # from_mesh keeps smooth / sharp flags
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat)
        for ob in groups[name]:
            bpy.data.objects.remove(ob, do_unlink=True)
        new = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(new)
        new["product"] = True
        merged[name] = new
    for me in [m for m in bpy.data.meshes if m.users == 0]:
        bpy.data.meshes.remove(me)
    return merged


def mirror_x(ob):
    """x -> -x with the face winding flipped (left-hand variant)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    for v in bm.verts:
        v.co.x = -v.co.x
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def shift_y(ob, dy):
    for v in ob.data.vertices:
        v.co.y += dy
    ob.data.update()


def make_uv_charts(ob, density, cap_px):
    """Metric planar UV charts by dominant normal axis; the front (-Y) and back (+Y) faces get separate charts, so no two charts overlap.
    Y-normal faces -> (x, z); X-normal -> (y, z); Z-normal -> (x, y). Charts sit side by side (Y front, Y back, X), Z charts above.
    Returns (sheet_w_m, sheet_h_m, base_w_px, base_h_px)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    layer = bm.loops.layers.uv.verify()
    bm.faces.ensure_lookup_table()
    charts = {"yf": [], "yb": [], "x": [], "z": []}
    for f in bm.faces:
        n = f.normal
        axis = max(range(3), key=lambda i: (abs(n[i]), -i))
        charts["x" if axis == 0 else "z" if axis == 2 else ("yf" if n.y < 0 else "yb")].append(f)
    coord = {"yf": (0, 2), "yb": (0, 2), "x": (1, 2), "z": (0, 1)}
    ext = {}
    for key, faces in charts.items():
        if faces:
            cu, cv = coord[key]
            us = [l.vert.co[cu] for f in faces for l in f.loops]
            vs = [l.vert.co[cv] for f in faces for l in f.loops]
            ext[key] = (min(us), min(vs), max(us) - min(us), max(vs) - min(vs))
    gap = 0.014
    origin, cursor, row_h = {}, 0.0, 0.0
    for key in ("yf", "yb", "x"):
        if key in ext:
            origin[key] = (cursor, 0.0)
            cursor += ext[key][2] + gap
            row_h = max(row_h, ext[key][3])
    if "z" in ext:
        origin["z"] = (0.0, row_h + (gap if row_h else 0.0))
    sheet_w = max(cursor, ext["z"][2] + gap if "z" in ext else 0.0)
    sheet_h = row_h + (gap + ext["z"][3] if "z" in ext else 0.0) + gap
    for key, faces in charts.items():
        if key not in ext:
            continue
        cu, cv = coord[key]
        u0, v0, _, _ = ext[key]
        ou, ov = origin[key]
        for f in faces:
            for l in f.loops:
                l[layer].uv = ((l.vert.co[cu] - u0 + ou + gap / 2) / sheet_w, (l.vert.co[cv] - v0 + ov + gap / 2) / sheet_h)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()

    def pow2(px):
        p = 64
        while p < px and p < cap_px:
            p *= 2
        return min(p, cap_px)

    return sheet_w, sheet_h, pow2(sheet_w * density), pow2(sheet_h * density)


# ---- bake ------------------------------------------------------------------------------------------------


def _new_float_image(name, w, h):
    return bpy.data.images.new(name, w, h, alpha=False, float_buffer=True, is_data=True)


def _read(img):
    import numpy as np  # noqa: PLC0415

    w, h = img.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    return arr.reshape(h, w, 4)


def _bake_pass(ob, mat, img, bake_type, margin, pass_filter=None):
    nt = mat.node_tree
    node = nt.nodes.new("ShaderNodeTexImage")
    node.image = img
    for n in nt.nodes:
        n.select = False
    node.select = True
    nt.nodes.active = node
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    kwargs = dict(type=bake_type, margin=margin, margin_type="EXTEND", use_clear=True)
    if pass_filter:
        kwargs["pass_filter"] = pass_filter
    bpy.ops.object.bake(**kwargs)
    nt.nodes.remove(node)


def configure_cycles(render, seed, samples=None, gpu=False):
    """Cycles with a fixed seed. `gpu=False` (bakes): the CPU, also after a GPU render of an earlier asset in this process."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    helper = gpu_helper()
    if helper is not None:
        if gpu:
            helper.enable_gpu()
        elif helper.current_device() != "CPU":
            helper.use_cpu("bake")
    scene.cycles.samples = samples if samples is not None else render["samples"]
    scene.cycles.seed = seed
    scene.cycles.use_animated_seed = False
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.render.threads_mode = "FIXED"
    scene.render.threads = render["threads"]
    return scene


def _save_image(arr_rgb, path, fmt, quality):
    """Write an (h, w, 3) float array in [0, 1] as an 8-bit file exactly as given: `save_render` with the scene's image settings
    (quality / compression are set explicitly, which works the same on 4.2 and 5.x) and the Raw view transform (no colour management)."""
    import numpy as np  # noqa: PLC0415

    h, w, _ = arr_rgb.shape
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False, float_buffer=False, is_data=True)
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :3] = arr_rgb
    img.pixels.foreach_set(rgba.reshape(-1))
    scene = bpy.context.scene
    st = scene.render.image_settings
    old = (st.file_format, st.color_mode, st.quality, st.compression, scene.view_settings.view_transform, scene.view_settings.look)
    st.file_format, st.color_mode = fmt, "RGB"
    if fmt == "JPEG":
        st.quality = quality
    else:
        st.compression = 15
    scene.view_settings.view_transform = "Raw"
    scene.view_settings.look = "None"
    img.save_render(filepath=path, scene=scene)
    st.file_format, st.color_mode, st.quality, st.compression = old[:4]
    scene.view_settings.view_transform, scene.view_settings.look = old[4], old[5]
    bpy.data.images.remove(img)
    with open(path, "rb") as fh:
        return fh.read()


def bake_wood(ob, proc_mat, density, caps, quality, dirpath, relief):
    """Bake `proc_mat` (on `ob`) to base colour / ORM / normal and return
    ({"baseColor": (bytes, mime), "orm": ..., "normal": ...}, info)."""
    import numpy as np  # noqa: PLC0415

    sheet_w, sheet_h, bw, bh = make_uv_charts(ob, density, caps["baseColorPx"])
    ow, oh = max(64, bw // 2), max(64, bh // 2)
    ow, oh = min(ow, caps["ormPx"]), min(oh, caps["ormPx"])
    scene = bpy.context.scene
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.cycles.samples = 1
    # base colour
    base = _new_float_image("bake_base", bw, bh)
    _bake_pass(ob, proc_mat, base, "DIFFUSE", 8, {"COLOR"})
    base_lin = _read(base)[..., :3]
    # roughness
    rough = _new_float_image("bake_rough", ow, oh)
    _bake_pass(ob, proc_mat, rough, "ROUGHNESS", 4)
    rough_v = _read(rough)[..., 1]
    # height through an emission surface
    nt = proc_mat.node_tree
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    old_from = out.inputs["Surface"].links[0].from_socket
    em = nt.nodes.new("ShaderNodeEmission")
    hnode = nt.nodes[proc_mat["height_node"]]
    nt.links.new(hnode.outputs[proc_mat["height_index"]], em.inputs["Color"])
    nt.links.new(em.outputs[0], out.inputs["Surface"])
    height = _new_float_image("bake_height", ow, oh)
    _bake_pass(ob, proc_mat, height, "EMIT", 4)
    nt.links.new(old_from, out.inputs["Surface"])
    nt.nodes.remove(em)
    h_v = _read(height)[..., 0]
    nrm = normal_from_height(h_v, sheet_w / ow, sheet_h / oh, relief)
    base_srgb = srgb_encode(base_lin).astype(np.float32)
    orm = np.zeros((oh, ow, 3), dtype=np.float32)
    orm[..., 0] = 1.0
    orm[..., 1] = np.clip(rough_v, 0.0, 1.0)
    for im in (base, rough, height):
        bpy.data.images.remove(im)
    os.makedirs(dirpath, exist_ok=True)
    name = ob.name
    tex = {
        "baseColor": (_save_image(base_srgb, os.path.join(dirpath, f"{name}_basecolor.jpg"), "JPEG", quality), "image/jpeg"),
        "orm": (_save_image(orm, os.path.join(dirpath, f"{name}_orm.png"), "PNG", 100), "image/png"),
        "normal": (_save_image(nrm, os.path.join(dirpath, f"{name}_normal.png"), "PNG", 100), "image/png"),
    }
    return tex, {"basePx": [bw, bh], "ormPx": [ow, oh], "sheetM": [round(sheet_w, 4), round(sheet_h, 4)]}


def textured_render_mat(name, dirpath, objname):
    """Render-side twin of the exported textured material (loads the files that go into the GLB)."""
    m, nt, out = newmat(name)

    def img(suffix, srgb):
        node = N(nt, "ShaderNodeTexImage")
        node.image = bpy.data.images.load(os.path.join(dirpath, f"{objname}_{suffix}"))
        node.image.colorspace_settings.name = "sRGB" if srgb else "Non-Color"
        node.image.pack()
        return node

    b = img("basecolor.jpg", True)
    o = img("orm.png", False)
    nm = img("normal.png", False)
    sepc = N(nt, "ShaderNodeSeparateColor")
    nt.links.new(o.outputs["Color"], sepc.inputs[0])
    nmap = N(nt, "ShaderNodeNormalMap")
    nt.links.new(nm.outputs["Color"], nmap.inputs["Color"])
    pr = principled(nt, Base_Color=b.outputs["Color"], Roughness=sepc.outputs[1], Normal=nmap.outputs["Normal"])
    pr.inputs["Specular IOR Level"].default_value = 0.45
    finish(nt, out, pr.outputs[0])
    return m


# ---- export --------------------------------------------------------------------------------------------------


def export_glb(objects, path):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        export_animations=False,
    )


# ---- render-room materials shared by the door and textile generators ----------------------------------


def plaster_mat():
    m, nt, out = newmat("plaster_r")
    oc = obj_coord(nt)
    n1 = noise(nt, mapping(nt, oc, (1, 1, 1)), 2.0, 4, 0.6)
    n2 = noise(nt, mapping(nt, oc, (1, 1, 1)), 350.0, 3, 0.6)
    color = (0.66, 0.62, 0.56, 1)
    col = mixc(nt, math_(nt, "MULTIPLY", n1, 0.25), color, (color[0] * 0.88, color[1] * 0.88, color[2] * 0.87, 1))
    pr = principled(nt, Base_Color=col, Roughness=0.88, Normal=bump(nt, n2, 0.35, 0.0006))
    finish(nt, out, pr.outputs[0])
    return m


def parquet_mat():
    m, nt, out = newmat("parquet_r")
    oc = obj_coord(nt)
    pm = mapping(nt, oc, (1, 1, 1), (0, 0, 0), (0, 0, math.pi / 2))
    br = N(nt, "ShaderNodeTexBrick", offset=0.0, offset_frequency=2, squash=1.0, squash_frequency=2)
    br.inputs["Color1"].default_value = (0.23, 0.125, 0.055, 1)
    br.inputs["Color2"].default_value = (0.34, 0.205, 0.10, 1)
    br.inputs["Mortar"].default_value = (0.01, 0.007, 0.005, 1)
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Mortar Size"].default_value = 0.0015
    br.inputs["Mortar Smooth"].default_value = 0.25
    br.inputs["Bias"].default_value = 0.0
    br.inputs["Brick Width"].default_value = 1.2
    br.inputs["Row Height"].default_value = 0.19
    nt.links.new(pm, br.inputs["Vector"])
    gp = mapping(nt, oc, (3.0, 140.0, 1.0), (0, 0, 0), (0, 0, math.pi / 2))
    wv = N(nt, "ShaderNodeTexWave", wave_type="BANDS", bands_direction="Y", wave_profile="SIN")
    wv.inputs["Scale"].default_value = 1.0
    wv.inputs["Distortion"].default_value = 6.0
    wv.inputs["Detail"].default_value = 2.0
    nt.links.new(gp, wv.inputs["Vector"])
    col = mixc(nt, math_(nt, "MULTIPLY", wv.outputs["Fac"], 0.35), br.outputs["Color"], (0.2, 0.11, 0.05, 1))
    pr = principled(nt, Base_Color=col, Roughness=0.38, Normal=bump(nt, br.outputs["Fac"], 0.5, 0.0015))
    pr.inputs["Coat Weight"].default_value = 0.15
    finish(nt, out, pr.outputs[0])
    return m


# ---- textile helpers (CV2-16g3a) ----------------------------------------------------------------------


def png_encode(arr_u8):
    """Deterministic 8-bit PNG (RGB or RGBA) of an (h, w, c) uint8 array with image rows BOTTOM-UP (Blender order; the file is written top-down).
    Sub filter + zlib level 9; no metadata chunks."""
    import zlib  # noqa: PLC0415

    import numpy as np  # noqa: PLC0415

    a = np.ascontiguousarray(arr_u8[::-1])
    h, w, c = a.shape
    sub = a.copy()
    sub[:, 1:, :] = (a[:, 1:, :].astype(np.int16) - a[:, :-1, :].astype(np.int16)).astype(np.uint8)
    raw = np.concatenate([np.ones((h, 1), dtype=np.uint8), sub.reshape(h, w * c)], axis=1).tobytes()

    def chunk(tag, body):
        crc = zlib.crc32(tag + body) & 0xFFFFFFFF
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6 if c == 4 else 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def shift_xyz(ob, dx, dy, dz):
    """Translate the mesh data (not the object) and re-quantise to 0.1 micron so exact extremes stay exact."""
    for v in ob.data.vertices:
        v.co = Vector((round(v.co.x + dx, 7) + 0.0, round(v.co.y + dy, 7) + 0.0, round(v.co.z + dz, 7) + 0.0))
    ob.data.update()


def bbox_of(objs):
    """((minx, miny, minz), (maxx, maxy, maxz)) of the meshes' vertices (objects are at identity transform)."""
    lo, hi = [1e9] * 3, [-1e9] * 3
    for ob in objs:
        for v in ob.data.vertices:
            for i in range(3):
                lo[i] = min(lo[i], v.co[i])
                hi[i] = max(hi[i], v.co[i])
    return tuple(lo), tuple(hi)


def torus_x(name, center, R, r, mat, major=16, minor=8, product=True):
    """Ring with its hole axis along x (a curtain ring on a rod): centre-line radius R, tube radius r."""
    bm = bmesh.new()
    rows = []
    for i in range(major):
        a = 2 * math.pi * i / major
        rows.append([bm.verts.new((r * math.sin(2 * math.pi * j / minor), (R + r * math.cos(2 * math.pi * j / minor)) * math.cos(a),
                                   (R + r * math.cos(2 * math.pi * j / minor)) * math.sin(a))) for j in range(minor)])
    for i in range(major):
        for j in range(minor):
            bm.faces.new((rows[i][j], rows[i][(j + 1) % minor], rows[(i + 1) % major][(j + 1) % minor], rows[(i + 1) % major][j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.translate(bm, verts=bm.verts, vec=center)
    return make_obj(name, bm, mat, product, smooth=True, sharp_angle=3.2)


def add_sun(name, direction, power, angle_deg=2.5, color=(1.0, 0.95, 0.86)):
    ld = bpy.data.lights.new(name, "SUN")
    ld.energy, ld.color, ld.angle = power, color, math.radians(angle_deg)
    ob = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(ob)
    ob.rotation_euler = Vector(direction).normalized().to_track_quat("-Z", "Y").to_euler()
    return ob


# ---- render rig -------------------------------------------------------------------------------------------------


def aim(obj, target, up="Y"):
    d = Vector(target) - Vector(obj.location)
    obj.rotation_euler = d.to_track_quat("-Z", up).to_euler()


def add_area(name, loc, target, size, power, color=(1, 1, 1), size_y=None):
    ld = bpy.data.lights.new(name, "AREA")
    ld.shape = "RECTANGLE"
    ld.size, ld.size_y = size, size_y or size
    ld.energy, ld.color = power, color
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    bpy.context.scene.collection.objects.link(ob)
    aim(ob, target)
    return ob


def world(color, strength):
    w = bpy.data.worlds.new("w")
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (*color, 1.0)
    bg.inputs["Strength"].default_value = strength
    bpy.context.scene.world = w


def camera(loc, target, lens):
    cd = bpy.data.cameras.new("cam")
    cd.lens, cd.sensor_width = lens, 36
    ob = bpy.data.objects.new("cam", cd)
    ob.location = loc
    bpy.context.scene.collection.objects.link(ob)
    aim(ob, target)
    bpy.context.scene.camera = ob
    return ob


def setup_render(render, seed, samples, exposure=0.0):
    sc = configure_cycles(render, seed, samples, gpu=True)
    sc.render.resolution_x = sc.render.resolution_y = render["px"]
    sc.render.resolution_percentage = 100
    c = sc.cycles
    c.max_bounces = 8
    c.transparent_max_bounces = 16
    c.transmission_bounces = 8
    c.glossy_bounces = 6
    c.sample_clamp_indirect = 8.0
    c.sample_clamp_direct = 20.0
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "None"
    sc.view_settings.exposure = exposure
    sc.render.film_transparent = False
    sc.render.image_settings.file_format = "WEBP"
    sc.render.image_settings.color_mode = "RGB"
    sc.render.image_settings.quality = render["webpQuality"]
    return sc


def render_to(path):
    sc = bpy.context.scene
    sc.render.filepath = path
    helper = gpu_helper()
    if helper is None:
        bpy.ops.render.render(write_still=True)
    else:
        helper.with_cpu_fallback(lambda: bpy.ops.render.render(write_still=True))


def clear_non_products():
    """Remove everything except the product meshes (lights, cameras, room) before the next render set-up."""
    for ob in list(bpy.context.scene.objects):
        if not ob.get("product"):
            bpy.data.objects.remove(ob, do_unlink=True)
