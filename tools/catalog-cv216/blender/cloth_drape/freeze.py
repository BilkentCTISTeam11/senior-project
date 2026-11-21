"""CV2-24 step 4g: byte-canonical frozen cloth meshes, their manifest and the verifier (pure Python, no bpy; spec CV2-24 rev 15 §4.2b.2).

Frozen file `<leaf>-<width>.bin` (little endian):

    header (64 bytes): magic b"CDM1", u32 format version (1), u32 vertex count, u32 triangle count, u32 flags (bit 0 = UVs present), zero padding
    vertices  int32 x 3 per vertex   micrometres, SIM space (glTF axes, mattress top at y = 0, x centred, z as in the B1 bed design space)
    triangles int32 x 3 per triangle vertex indices (polygons fan-triangulated in a fixed order)
    uvs       int32 x 2 per vertex   METRIC UVs in micrometres (x, z - z0 of the sheet); generation divides by the look's tileM

No timestamps, no encoder strings: the sha256 of the bytes is the contract. The manifest (`manifest.json`) pins per file the mesh sha256 and counts plus the
inputs that produced it (collider-envelope hash, params hash, per-function sim-source hashes, the tune, the seed, the Blender version, the image digest and the
server receipt); `verify` recomputes the bytes' sha256 and the decoded counts and fails on any difference.

CLI:
    python3 freeze.py manifest --dir DIR --image-digest sha256:... --archive-sha256 ... [--receipts-dir DIR ...] [--keep-from OLD_MANIFEST [--replace STEM]]
                                                                                       build DIR/manifest.json from DIR/*.meta.json
    python3 freeze.py verify --dir DIR                                                                       exit 1 on any mismatch
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import os
import struct
import sys

MAGIC = b"CDM1"
FORMAT_VERSION = 1
HEADER = 64
MANIFEST_VERSION = 1
LICENCE = "CC0-1.0, author Renoda (own parametric output of gen_cloth_drape.py; no third-party geometry)"
# the functions whose source decides the settled mesh (rev 15 F11); `normalise` and `turn_down_band` are generation-side but included so a change is visible
SIM_FUNCTIONS = ("plane_grid", "sheet", "pillow_sheet", "perturbation", "envelope", "tent_profile", "_tent_side", "_tent_offset", "tent_sheet_size",
                 "mattress_collider", "tent_collider", "build_colliders", "build_cloth", "simulate", "post_process", "soften", "thickness_weights",
                 "fold_band", "turn_down_band", "fitted_sheet", "normalise")
PARAM_FILES = ("params-24b1.json", "params-24b2.json", "bedding-sizes-v1.json")


def um(v):
    return int(round(v * 1e6))


def triangulate(faces):
    out = []
    for fc in faces:
        for k in range(1, len(fc) - 1):
            out.append((fc[0], fc[k], fc[k + 1]))
    return out


def encode_mesh(verts, faces, uvs_metric):
    """Byte-canonical encoding (see the module docstring). `faces` may hold polygons; they are fan-triangulated."""
    tris = triangulate(faces)
    nv = len(verts)
    if len(uvs_metric) != nv:
        raise ValueError("one UV per vertex expected")
    for t in tris:
        if min(t) < 0 or max(t) >= nv:
            raise ValueError("face index out of range")
    head = struct.pack("<4sIIII", MAGIC, FORMAT_VERSION, nv, len(tris), 1)
    head += b"\0" * (HEADER - len(head))
    body = struct.pack("<%di" % (3 * nv), *[um(c) for v in verts for c in v])
    body += struct.pack("<%di" % (3 * len(tris)), *[i for t in tris for i in t])
    body += struct.pack("<%di" % (2 * nv), *[um(c) for uv in uvs_metric for c in uv])
    return head + body


def decode_mesh(data):
    """-> {verts (metres), tris, uvs (metres), counts}. Raises ValueError on a malformed file."""
    if len(data) < HEADER:
        raise ValueError("short file")
    magic, ver, nv, nt, flags = struct.unpack_from("<4sIIII", data, 0)
    if magic != MAGIC or ver != FORMAT_VERSION or flags != 1:
        raise ValueError("not a CDM1 v1 file")
    if any(data[20:HEADER]):
        raise ValueError("non-zero header padding")
    need = HEADER + 4 * (3 * nv + 3 * nt + 2 * nv)
    if len(data) != need:
        raise ValueError(f"size {len(data)} != {need}")
    o = HEADER
    v = struct.unpack_from("<%di" % (3 * nv), data, o)
    o += 12 * nv
    t = struct.unpack_from("<%di" % (3 * nt), data, o)
    o += 12 * nt
    u = struct.unpack_from("<%di" % (2 * nv), data, o)
    if t and (min(t) < 0 or max(t) >= nv):
        raise ValueError("triangle index out of range")
    return {"verts": [(v[3 * i] / 1e6, v[3 * i + 1] / 1e6, v[3 * i + 2] / 1e6) for i in range(nv)],
            "tris": [(t[3 * i], t[3 * i + 1], t[3 * i + 2]) for i in range(nt)],
            "uvs": [(u[2 * i] / 1e6, u[2 * i + 1] / 1e6) for i in range(nv)], "counts": {"verts": nv, "tris": nt}}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def canonical(obj):
    """Canonical JSON bytes: sorted keys, no whitespace, floats rounded to 1e-7 (so the hash does not depend on float repr noise)."""
    def norm(x):
        if isinstance(x, float):
            return round(x, 7) + 0.0
        if isinstance(x, dict):
            return {str(k): norm(v) for k, v in x.items()}
        if isinstance(x, (list, tuple)):
            return [norm(v) for v in x]
        return x
    return json.dumps(norm(obj), sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def envelope_doc(cd, env, tune):
    """The collider-envelope inputs of one width (rev 15 F11): every B1 frame box of the four styles relative to the mattress top, the mattress envelope, the
    floor, the plateau / tent profile and the fitted-sheet constants. `cd` is the gen_cloth_drape module."""
    boxes = sorted([[b[0]] + [float(c) for c in b[1:7]] + [bool(b[7])] for b in env["boxes"]], key=lambda r: r[0])
    return {"boxes": boxes,
            "mattress": {k: float(env[k]) for k in ("w", "l", "z0", "z1", "zmax", "mattressH", "hxMax")},
            "floor": float(env["floor"]),
            "tent": cd.tent_profile(env, tune) if tune.get("collider") == "tent" else None,
            "sheet": {"sheetOffsetM": tune["sheetOffsetM"], "sheetThickM": tune["sheetThickM"], "mattressEdgeR": cd.MATTRESS_EDGE_R,
                      "inflate": float(env.get("inflate", 0.0))}}


def envelope_sha(cd, env, tune):
    return sha256(canonical(envelope_doc(cd, env, tune)))


def params_sha(base_dir, names=PARAM_FILES):
    h = hashlib.sha256()
    for name in sorted(names):
        with open(os.path.join(base_dir, name), "rb") as fh:
            h.update(name.encode() + b"\0" + fh.read() + b"\0")
    return h.hexdigest()


def sim_source_hashes(cd):
    """{function: sha256 of its source} for SIM_FUNCTIONS (absent ones are recorded as null) plus `combined`."""
    out = {}
    for name in SIM_FUNCTIONS:
        fn = getattr(cd, name, None)
        out[name] = sha256(inspect.getsource(fn).encode("utf-8")) if fn is not None else None
    out["combined"] = sha256(canonical({k: v for k, v in out.items()}))
    return out


def file_sha(path):
    with open(path, "rb") as fh:
        return sha256(fh.read())


def build_manifest(directory, image_digest, archive_sha256, receipts_dir=None):
    """Manifest from the `<name>.bin` + `<name>.meta.json` pairs written by `gen_cloth_drape.py --freeze-out` (one per width)."""
    files = {}
    for fn in sorted(os.listdir(directory)):
        if not fn.endswith(".bin"):
            continue
        stem = fn[:-4]
        with open(os.path.join(directory, fn), "rb") as fh:
            data = fh.read()
        mesh = decode_mesh(data)
        with open(os.path.join(directory, stem + ".meta.json"), "rb") as fh:
            meta = json.loads(fh.read().decode("utf-8"))
        if meta.get("meshSha256") != sha256(data):
            raise ValueError(f"{fn}: meta meshSha256 does not match the file")
        entry = {"file": fn, "sha256": sha256(data), "bytes": len(data), "counts": mesh["counts"],
                 "envelopeSha256": meta["envelopeSha256"], "paramsSha256": meta["paramsSha256"], "simSourceSha256": meta["simSourceSha256"],
                 "scriptSha256": meta["scriptSha256"], "tune": meta["tune"], "seed": meta["seed"], "blender": meta["blender"],
                 "leaf": meta["leaf"], "member": meta["member"], "runs": meta["runs"]}
        if receipts_dir:
            dirs = [receipts_dir] if isinstance(receipts_dir, str) else list(receipts_dir)  # step 4m: the 4g (duvet) and 4m (bedspread) receipt directories
            hits = [os.path.join(d, f"{meta['leaf']}-{meta['member']}.report.json") for d in dirs]
            hits = [p for p in hits if os.path.isfile(p)]
            entry["serverReceipt"] = {"file": os.path.basename(hits[0]), "sha256": file_sha(hits[0])} if hits else None
        files[stem] = entry
    if not files:
        raise ValueError("no frozen .bin files")
    blenders = {e["blender"] for e in files.values()}
    return {"manifestVersion": MANIFEST_VERSION, "set": "cloth-drape-v1", "format": f"CDM1 v{FORMAT_VERSION} (see freeze.py)", "licence": LICENCE,
            "imageDigest": image_digest, "blenderArchiveSha256": archive_sha256, "blender": sorted(blenders), "files": files}


def manifest_bytes(manifest):
    return (json.dumps(manifest, sort_keys=True, indent=1, ensure_ascii=False) + "\n").encode("utf-8")


def verify(directory, manifest=None):
    """List of problems (empty = OK): every manifest file exists, its bytes hash to the pinned sha256, decode, and the counts match; no unlisted .bin."""
    if manifest is None:
        with open(os.path.join(directory, "manifest.json"), "rb") as fh:
            manifest = json.loads(fh.read().decode("utf-8"))
    bad = []
    if manifest.get("manifestVersion") != MANIFEST_VERSION:
        bad.append("unknown manifest version")
    listed = set()
    for stem, e in sorted(manifest.get("files", {}).items()):
        path = os.path.join(directory, e["file"])
        listed.add(e["file"])
        if not os.path.isfile(path):
            bad.append(f"{e['file']}: missing")
            continue
        with open(path, "rb") as fh:
            data = fh.read()
        if sha256(data) != e["sha256"] or len(data) != e["bytes"]:
            bad.append(f"{e['file']}: bytes differ from the manifest")
            continue
        try:
            counts = decode_mesh(data)["counts"]
        except ValueError as err:
            bad.append(f"{e['file']}: {err}")
            continue
        if counts != e["counts"]:
            bad.append(f"{e['file']}: counts {counts} != {e['counts']}")
    for fn in os.listdir(directory):
        if fn.endswith(".bin") and fn not in listed:
            bad.append(f"{fn}: not in the manifest")
    return bad


def kept_entries(old_manifest, new_manifest, replace=None):
    """Step 4m pin discipline: every entry of the previous manifest must be carried over unchanged (an added leaf may not re-bake or re-describe an existing
    mesh). Returns the list of stems whose entry differs or is missing; the manifest-level fields must be equal too (reported as `<manifest>`).

    Step 4m-c (`replace`, one stem): a single-width re-bake. Exactly that entry must exist in both manifests (same leaf / member / file) and must differ,
    including its server receipt (the re-bake's report, not the old one); every other entry and every manifest-level field (here including the `blender` list) must be unchanged, and no entry may be added. Problems are reported
    as `<stem>` or `<stem>: reason`."""
    old_files, new_files = old_manifest.get("files", {}), new_manifest.get("files", {})
    bad = []
    if replace is not None:
        e_old, e_new = old_files.get(replace), new_files.get(replace)
        if e_old is None:
            bad.append(f"{replace}: not in the previous manifest (nothing to replace)")
        elif e_new is None:
            bad.append(f"{replace}: missing from the new manifest")
        elif e_new == e_old:
            bad.append(f"{replace}: unchanged (the re-baked files were not copied in)")
        elif any(e_new.get(k) != e_old.get(k) for k in ("leaf", "member", "file")):
            bad.append(f"{replace}: leaf / member / file differ from the entry it replaces")
        elif e_new.get("serverReceipt") == e_old.get("serverReceipt"):
            bad.append(f"{replace}: server receipt unchanged (list the re-bake's receipts directory first)")
        bad += [f"{stem}: added (a --replace merge may not add entries)" for stem in sorted(set(new_files) - set(old_files))]
    bad += [stem for stem, e in sorted(old_files.items()) if stem != replace and new_files.get(stem) != e]
    fields = ("manifestVersion", "set", "format", "licence", "imageDigest", "blenderArchiveSha256") + (("blender",) if replace is not None else ())
    for k in fields:
        if old_manifest.get(k) != new_manifest.get(k):
            bad.append(f"<manifest>.{k}")
    return bad


def main(argv):
    ap = argparse.ArgumentParser(prog="freeze.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("manifest")
    m.add_argument("--dir", required=True)
    m.add_argument("--image-digest", required=True)
    m.add_argument("--archive-sha256", required=True)
    m.add_argument("--receipts-dir", action="append", help="repeatable: every directory holding <leaf>-<member>.report.json")
    m.add_argument("--keep-from", help="the previous manifest.json: refuse unless all its entries and manifest-level fields are carried over unchanged")
    m.add_argument("--replace", metavar="STEM", help="with --keep-from: exactly this one entry (e.g. yatak-ortusu-140) is re-baked; everything else must be unchanged")
    v = sub.add_parser("verify")
    v.add_argument("--dir", required=True)
    a = ap.parse_args(argv)
    if a.cmd == "manifest":
        if a.replace and not a.keep_from:
            print(json.dumps({"ok": False, "error": "--replace needs --keep-from"}, sort_keys=True))
            return 2
        man = build_manifest(a.dir, a.image_digest, a.archive_sha256, a.receipts_dir)
        if a.keep_from:
            with open(a.keep_from, "rb") as fh:
                old = json.loads(fh.read().decode("utf-8"))
            changed = kept_entries(old, man, a.replace)
            if changed:
                print(json.dumps({"ok": False, "changedEntries": changed}, sort_keys=True))
                return 1
        with open(os.path.join(a.dir, "manifest.json"), "wb") as fh:
            fh.write(manifest_bytes(man))
        print(json.dumps({"ok": True, "files": {k: e["sha256"] for k, e in man["files"].items()}}, sort_keys=True))
        return 0
    bad = verify(a.dir)
    print(json.dumps({"ok": not bad, "problems": bad}, sort_keys=True))
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
