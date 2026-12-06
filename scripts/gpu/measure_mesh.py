"""Measure a GLB in the chair frame (same rule as fit_parts/track3: width across the front axis, depth along it, height from
the floor; 0.5-99.5 percentiles of area-uniform surface samples). Front axis from the backrest band -> seat band centroids,
snapped to the footprint rectangle. Usage: measure_mesh.py <glb>"""
import sys, numpy as np, trimesh, cv2
m = trimesh.load(sys.argv[1], force='mesh'); Q, _ = trimesh.sample.sample_surface_even(m, 200000, seed=0) if hasattr(trimesh.sample, 'sample_surface_even') else trimesh.sample.sample_surface(m, 200000)
Q = np.asarray(Q); Q[:, 1] -= Q[:, 1].min() * 0  # mesh already has the floor at y = 0
H = np.percentile(Q[:, 1], 99.5)
b = Q[(Q[:, 1] > .7 * H) & (Q[:, 1] < .95 * H)].mean(0); s = Q[(Q[:, 1] > .4 * H) & (Q[:, 1] < .5 * H)].mean(0)
f = (s - b)[[0, 2]]; f /= np.linalg.norm(f)
(_, _), _, ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32)); t = np.radians(ang)
axes = np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]]); k = int(np.argmax(np.abs(axes @ f))); fz = axes[k] * np.sign(axes[k] @ f); fx = np.array([fz[1], -fz[0]])
w = Q[:, [0, 2]] @ fx; d = Q[:, [0, 2]] @ fz; p = lambda a: np.percentile(a, 99.5) - np.percentile(a, 0.5)
print(f'width {p(w)*100:.1f} depth {p(d)*100:.1f} height {np.percentile(Q[:,1],99.5)*100:.1f} cm; watertight {m.is_watertight}; faces {len(m.faces)}')
