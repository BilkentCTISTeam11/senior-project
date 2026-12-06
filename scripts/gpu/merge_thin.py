"""Merge a fine local band mesh (thin parts, e.g. legs) into the main mesh: both back to the canonical frame through their
export shifts, band faces inside the (watertight) main mesh dropped, result in the main mesh's export frame.
Usage: merge_thin.py <main run> <band run> <out glb>"""
import sys, json, numpy as np, trimesh
A, Bd, OUT = sys.argv[1:4]
ma = trimesh.load(f'{A}/chair_gs.glb', force='mesh'); mb = trimesh.load(f'{Bd}/chair_gs.glb', force='mesh')
sa = np.array(json.load(open(f'{A}/export_shift.json'))['shift']); sb = np.array(json.load(open(f'{Bd}/export_shift.json'))['shift'])
mb.vertices = mb.vertices + sb - sa  # band into the main export frame
import open3d as o3d  # inside test by ray-cast occupancy (Open3D venv)
sc = o3d.t.geometry.RaycastingScene(); sc.add_triangles(o3d.core.Tensor(ma.vertices.astype(np.float32)), o3d.core.Tensor(ma.faces.astype(np.uint32)))
inside = sc.compute_occupancy(o3d.core.Tensor(mb.triangles_center.astype(np.float32))).numpy() > 0.5
mb.update_faces(~inside); mb.remove_unreferenced_vertices()
out = trimesh.util.concatenate([ma, mb]); out.export(OUT)
print(f'main {len(ma.faces)} faces + band {len(mb.faces)} faces kept ({inside.mean():.0%} of the band was inside the main mesh)')
