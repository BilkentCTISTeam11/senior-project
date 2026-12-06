"""OC-13 GPU spike, step 2 (Open3D venv): TSDF-fuse the 2DGS median depth of every view (alpha > 0.5) into a mesh,
coloured from the splat renders. Keeps the largest component. Usage: fuse_mesh.py <bundle dir> <run dir> [voxel_mm]"""
import sys, json, numpy as np, open3d as o3d, trimesh
B, R = sys.argv[1], sys.argv[2]; vox = (float(sys.argv[3]) if len(sys.argv) > 3 else 3.0) / 1000
bun = json.load(open(f'{B}/bundle.json')); FLOOR = bun['floor']
z = np.load(f'{R}/renders.npz')
vol = o3d.pipelines.integration.ScalableTSDFVolume(voxel_length=vox, sdf_trunc=4 * vox, color_type=o3d.pipelines.integration.TSDFVolumeColorType.RGB8)
for v in bun['views']:
    n = v['name']; d = z[f'{n}__depth'].copy(); a = z[f'{n}__alpha'].astype(np.float32); rgb = z[f'{n}__rgb']; w2c = z[f'{n}__w2c'].astype(np.float64)
    d[a < 0.5] = 0
    K = np.array(v['K']); intr = o3d.camera.PinholeCameraIntrinsic(v['w'], v['h'], K[0, 0], K[1, 1], K[0, 2], K[1, 2])
    rgbd = o3d.geometry.RGBDImage.create_from_color_and_depth(o3d.geometry.Image(np.ascontiguousarray(rgb)), o3d.geometry.Image((d * 1000).astype(np.uint16)),
                                                              depth_scale=1000.0, depth_trunc=4.0, convert_rgb_to_intensity=False)
    vol.integrate(rgbd, intr, w2c)
m = vol.extract_triangle_mesh()
tri, cnt, _ = m.cluster_connected_triangles(); tri = np.asarray(tri); cnt = np.asarray(cnt)
m.remove_triangles_by_mask(tri != np.argmax(cnt)); m.remove_unreferenced_vertices()
V = np.asarray(m.vertices); keep = V[:, 1] > FLOOR + 0.003  # nothing at or below the floor
m.remove_vertices_by_mask(~keep)
m.compute_vertex_normals(); o3d.io.write_triangle_mesh(f'{R}/tsdf_mesh.ply', m)
V = np.asarray(m.vertices); c = np.median(V, 0)
col = np.asarray(m.vertex_colors); lin = np.where(col <= 0.04045, col / 12.92, ((col + 0.055) / 1.055) ** 2.4)
tm = trimesh.Trimesh(V - [c[0], FLOOR, c[2]], np.asarray(m.triangles), vertex_colors=(np.clip(lin, 0, 1) * 255).astype(np.uint8), process=False)
tm.fix_normals(multibody=True); tm.export(f'{R}/chair_gs.glb')
ext = V.max(0) - V.min(0)
print(f'vertices {len(V)} triangles {len(m.triangles)} watertight {tm.is_watertight} aabb {ext*100}')
