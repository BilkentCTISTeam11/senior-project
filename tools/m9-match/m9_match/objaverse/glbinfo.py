"""Standalone GLB inspector. Run as `python -I glbinfo.py <file.glb>`; prints one JSON object. Imports only numpy + trimesh and nothing
from this repo, so the untrusted file is only ever parsed (trimesh's glTF reader), never executed or loaded as code.

Reports: bounds/extents (scene units, transforms applied), triangle count, geometry count, texture presence, a single-object test
(clusters of overlapping/nearby body boxes) and a ground-plane test."""
import json
import sys


def _clusters(boxes, tol):
    n = len(boxes)
    parent = list(range(n))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(n):
        for j in range(i + 1, n):
            a, b = boxes[i], boxes[j]
            if all(a[0][k] - tol <= b[1][k] and b[0][k] - tol <= a[1][k] for k in range(3)):
                parent[root(j)] = root(i)
    out = {}
    for i in range(n):
        out.setdefault(root(i), []).append(i)
    return list(out.values())


def inspect(path):
    import numpy as np
    import trimesh

    res = {"ok": False}
    scene = trimesh.load(path, file_type="glb", force="scene", process=False)
    if not isinstance(scene, trimesh.Scene):
        scene = trimesh.Scene(scene)
    meshes = scene.dump(concatenate=False)  # instances with transforms applied
    meshes = [m for m in meshes if isinstance(m, trimesh.Trimesh) and len(m.faces) and len(m.vertices)]
    if not meshes:
        res["error"] = "no triangle meshes"
        return res
    lo = np.min([m.bounds[0] for m in meshes], axis=0)
    hi = np.max([m.bounds[1] for m in meshes], axis=0)
    ext = hi - lo
    if not np.all(np.isfinite(ext)) or float(ext.max()) <= 0:
        res["error"] = "degenerate bounds"
        return res
    tris = int(sum(len(m.faces) for m in meshes))
    tex_faces = 0
    colour_faces = 0
    for m in meshes:
        vis = m.visual
        has_tex = False
        if getattr(vis, "kind", None) == "texture":
            mat = getattr(vis, "material", None)
            img = getattr(mat, "baseColorTexture", None) if mat is not None else None
            if img is None and mat is not None:
                img = getattr(mat, "image", None)
            has_tex = img is not None and getattr(vis, "uv", None) is not None
        if has_tex:
            tex_faces += len(m.faces)
        elif getattr(vis, "kind", None) == "vertex":
            colour_faces += len(m.faces)
    diag = float(np.linalg.norm(ext))
    boxes = [(m.bounds[0], m.bounds[1]) for m in meshes]
    # merge tiny bodies into the cluster analysis only when they hold >= 2 % of the faces
    big = [i for i, m in enumerate(meshes) if len(m.faces) >= 0.02 * tris] or list(range(len(meshes)))
    cl = _clusters([boxes[i] for i in big], tol=0.03 * diag)
    face_share = sorted((sum(len(meshes[big[k]].faces) for k in c) / tris for c in cl), reverse=True)
    # ground plane: one body whose footprint covers most of the scene and is very thin, with other bodies present
    plane = False
    if len(meshes) > 1:
        for m in meshes:
            e = m.bounds[1] - m.bounds[0]
            thin = int(np.argmin(e))
            others = [k for k in range(3) if k != thin]
            if e[thin] < 0.02 * float(ext.max()) and all(e[k] >= 0.8 * ext[k] for k in others) and len(m.faces) < 0.2 * tris:
                plane = True
                break
    allv = np.concatenate([m.vertices[:: max(1, len(m.vertices) // 5000)] for m in meshes])
    com = ((allv.mean(axis=0) - lo) / np.maximum(ext, 1e-12)).tolist()
    res.update({
        "ok": True, "extents": [float(x) for x in ext], "min": [float(x) for x in lo], "max": [float(x) for x in hi], "tris": tris, "geometries": len(meshes),
        "textured_face_share": tex_faces / tris, "vertex_colour_face_share": colour_faces / tris, "has_texture": tex_faces > 0,
        "clusters": len(cl), "largest_cluster_face_share": float(face_share[0]), "ground_plane": plane, "centre_of_mass_frac": com,
    })
    return res


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(sys.argv[1])))
    except Exception as ex:  # parse failure of an untrusted file is a normal outcome
        print(json.dumps({"ok": False, "error": f"{type(ex).__name__}: {str(ex)[:200]}"}))
