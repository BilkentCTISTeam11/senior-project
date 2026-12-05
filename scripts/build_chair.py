"""OC-13 part-based spike, step 3 (Blender headless): rebuild the chair from clean parts.
Sizes and positions come from the fused cloud (measure.json); shapes, profiles and materials from the AI answer
(ai_parts.json). Unseen regions are filled by symmetry, as the AI listed (rule 40 b), and tagged in the GLB extras.
Usage: blender -b -P build_chair.py -- <measure.json> <ai_parts.json> <out dir>"""
import bpy, bmesh, sys, json, math
from mathutils import Vector

MEAS, AI, OUT = sys.argv[sys.argv.index('--') + 1:][:3]
M = json.load(open(MEAS)); A = json.load(open(AI))['answer']
bpy.ops.wm.read_factory_settings(use_empty=True)


def P(x, y, z):
    """Chair frame (x width, y up, z depth with +z front) -> Blender (z up, front towards -Y)."""
    return Vector((x, -z, y))


def srgb_to_lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def material(spec):
    h = spec['base_color_hex'].lstrip('#'); rgb = [srgb_to_lin(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)]
    m = bpy.data.materials.new(spec['name']); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = spec['roughness']
    b.inputs['Metallic'].default_value = spec['metallic']
    if 'Coat Weight' in b.inputs: b.inputs['Coat Weight'].default_value = spec.get('clearcoat', 0)
    return m


mats = {s['name']: material(s) for s in A['materials']}
leather = next((m for n, m in mats.items() if 'leather' in n), list(mats.values())[0])
paint = next((m for n, m in mats.items() if 'paint' in n or 'metal' in n), list(mats.values())[-1])


def obj_from(bm, name, mat, filled=False, smooth=True):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    for p in me.polygons: p.use_smooth = smooth
    o['filled_unseen'] = bool(filled)
    return o


def bevel(o, w, seg=4):
    md = o.modifiers.new('bevel', 'BEVEL'); md.width = w; md.segments = seg; md.limit_method = 'ANGLE'
    return o


def box(name, corners_bottom, corners_top, mat, bev=0.0, filled=False):
    """corners_*: 4 chair-frame points each (same order), a convex hexahedron."""
    bm = bmesh.new(); vb = [bm.verts.new(P(*c)) for c in corners_bottom]; vt = [bm.verts.new(P(*c)) for c in corners_top]
    bm.faces.new(vb[::-1]); bm.faces.new(vt)
    for i in range(4): bm.faces.new((vb[i], vb[(i + 1) % 4], vt[(i + 1) % 4], vt[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    o = obj_from(bm, name, mat, filled)
    if bev: bevel(o, bev)
    return o


S = M['seat']; seat_top = S['top']; sw_front = S['x1'] - S['x0']
ai_seat = A.get('seat', {}); ai_back = A.get('backrest', {}); ai_legs = A.get('legs', {}); ai_apron = A.get('apron', {})
taper = ai_seat.get('back_width_cm', 40) / ai_seat.get('front_width_cm', 47)
sw_back = sw_front * taper
z_front = S['z_front']
rows = M['backrest']['rows']
# backrest front face as a line z = a*y + b from the cloud (its front surface), thickness from the AI (cloud reads thin parts thick)
n = len(rows); sy = sum(r['y'] for r in rows); sz = sum(r['z_front'] for r in rows)
syy = sum(r['y'] ** 2 for r in rows); syz = sum(r['y'] * r['z_front'] for r in rows)
a_ = (n * syz - sy * sz) / (n * syy - sy ** 2); b_ = (sz - a_ * sy) / n
zf = lambda y: a_ * y + b_
seat_back_z = zf(seat_top) - 0.01  # the cushion tucks under the back
seat_th = ai_seat.get('thickness_cm', 9) / 100
# --- seat cushion (trapezoid, rounded) ---
bot = seat_top - seat_th
seat = box('seat_cushion',
           [(-sw_front / 2, bot, z_front), (sw_front / 2, bot, z_front), (sw_back / 2, bot, seat_back_z), (-sw_back / 2, bot, seat_back_z)],
           [(-sw_front / 2, seat_top, z_front), (sw_front / 2, seat_top, z_front), (sw_back / 2, seat_top, seat_back_z), (-sw_back / 2, seat_top, seat_back_z)],
           leather, bev=ai_seat.get('edge_radius_cm', 2.5) / 100)
# --- apron rail (thin band under the cushion, slightly proud) ---
rail_h = ai_apron.get('height_cm', 2.8) / 100; out_ = 0.005; rt = 0.02
r_top = bot; r_bot = bot - rail_h
fw, bw = sw_front / 2 + out_, sw_back / 2 + out_; zf_, zb_ = z_front + out_, seat_back_z
def band(name, p0, p1):
    (x0, z0), (x1, z1) = p0, p1
    dx, dz = x1 - x0, z1 - z0; L = math.hypot(dx, dz); nx, nz = -dz / L * rt, dx / L * rt
    c = [(x0, z0), (x1, z1), (x1 + nx, z1 + nz), (x0 + nx, z0 + nz)]
    return box(name, [(x, r_bot, z) for x, z in c], [(x, r_top, z) for x, z in c], paint, bev=0.004)
band('rail_front', (fw, zf_), (-fw, zf_)); band('rail_left', (-fw, zf_), (-bw, zb_)); band('rail_right', (bw, zb_), (fw, zf_))
band('rail_rear', (-bw, zb_), (bw, zb_)).__setitem__('filled_unseen', True)
# --- backrest: bowed, flaring, leaning panel with a rolled top lip ---
y0 = bot + 0.02; y1 = M['backrest']['top'] - 0.035
w0 = ai_back.get('bottom_width_cm', 37) / 100; w1 = ai_back.get('top_width_cm', 44) / 100
# keep the AI's flare ratio but the cloud's absolute top width (rows' last x-extent)
w1_cloud = rows[-1]['x1'] - rows[-1]['x0']; w0 = w0 * w1_cloud / w1; w1 = w1_cloud
bow = ai_back.get('horizontal_bow_cm', 5) / 100; th = ai_back.get('thickness_cm', 7) / 100
NU, NV = 24, 16
bm = bmesh.new(); grid = []
for j in range(NV + 1):
    v = j / NV; y = y0 + v * (y1 - y0); w = w0 + (w1 - w0) * v ** 1.3
    row = []
    for i in range(NU + 1):
        u = -1 + 2 * i / NU
        row.append(bm.verts.new(P(u * w / 2, y, zf(y) - bow * (1 - u * u))))
    grid.append(row)
for j in range(NV):
    for i in range(NU):
        bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
back = obj_from(bm, 'backrest', leather)
sol = back.modifiers.new('thick', 'SOLIDIFY'); sol.thickness = th; sol.offset = 1.0 if True else -1.0
bevel(back, ai_back.get('edge_radius_cm', 2.5) / 100 * 0.8, 3)
# rolled top lip: a tube along the top edge, bowed like the panel
lip_r = 0.035 / 2 * 2 * 0.5 + th / 2
cu = bpy.data.curves.new('lip', 'CURVE'); cu.dimensions = '3D'; sp = cu.splines.new('POLY'); sp.points.add(NU)
for i in range(NU + 1):
    u = -1 + 2 * i / NU; y = y1
    p = P(u * (w1 / 2 - lip_r * 0.6), y, zf(y) - bow * (1 - u * u) - th / 2); sp.points[i].co = (*p, 1)
cu.bevel_depth = lip_r; cu.bevel_resolution = 6; cu.use_fill_caps = True
lip = bpy.data.objects.new('backrest_top_lip', cu); bpy.context.scene.collection.objects.link(lip); lip.data.materials.append(leather)
# rear piping (thin cord on the back face, 2 cm in from the sides and top, open at the bottom)
cu2 = bpy.data.curves.new('piping', 'CURVE'); cu2.dimensions = '3D'; sp2 = cu2.splines.new('POLY')
pts = []
for j in range(NV + 1)[::2]:
    v = j / NV; y = y0 + v * (y1 - y0); w = w0 + (w1 - w0) * v ** 1.3; pts.append((-w / 2 + 0.02, y))
for i in range(1, NU):
    u = -1 + 2 * i / NU; pts.append((u * (w1 / 2 - 0.02), y1 - 0.02))
for j in list(range(NV + 1)[::2])[::-1]:
    v = j / NV; y = y0 + v * (y1 - y0); w = w0 + (w1 - w0) * v ** 1.3; pts.append((w / 2 - 0.02, y))
sp2.points.add(len(pts) - 1)
for k, (x, y) in enumerate(pts):
    u = max(-1, min(1, 2 * x / (w0 + (w1 - w0) * ((y - y0) / (y1 - y0)) ** 1.3)))
    sp2.points[k].co = (*P(x, y, zf(y) - bow * (1 - u * u) - th - 0.002), 1)
cu2.bevel_depth = 0.003; cu2.bevel_resolution = 2
pip = bpy.data.objects.new('backrest_rear_piping', cu2); bpy.context.scene.collection.objects.link(pip); pip.data.materials.append(leather)
# --- legs ---
legs = {l['name']: [p for p in l['profile'] if p['r'] and p['y'] < 0.15] for l in M['legs']}
def foot(name):
    ps = legs.get(name) or []
    return (sum(p['cx'] for p in ps) / len(ps), sum(p['cz'] for p in ps) / len(ps)) if ps else None
fl, fr, rl, rr = foot('front_left'), foot('front_right'), foot('rear_left'), foot('rear_right')
fx = (abs(fl[0]) + abs(fr[0])) / 2 if fl and fr else sw_front / 2 - 0.03
fz = (fl[1] + fr[1]) / 2 if fl and fr else z_front - 0.03
rx = (abs(rl[0]) + abs(rr[0])) / 2 if rl and rr else sw_back / 2 - 0.03
rz = (rl[1] + rr[1]) / 2 if rl and rr else seat_back_z + 0.03
leg_top = r_bot
def lathe(name, cx, cz, profile, rmax, height, seg=40):
    bm = bmesh.new(); rings = []
    for pt in profile:
        y = pt['t'] * height; r = pt['r'] * rmax
        rings.append([bm.verts.new(P(cx + r * math.cos(2 * math.pi * k / seg), y, cz + r * math.sin(2 * math.pi * k / seg))) for k in range(seg)])
    for a, b in zip(rings, rings[1:]):
        for k in range(seg): bm.faces.new((a[k], a[(k + 1) % seg], b[(k + 1) % seg], b[k]))
    bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    o = obj_from(bm, name, paint); md = o.modifiers.new('sub', 'SUBSURF'); md.levels = 1; md.render_levels = 1
    return o
fprof = ai_legs.get('front_profile') or [{'t': 0, 'r': 0.6}, {'t': 1, 'r': 1}]
frm = ai_legs.get('front_max_diameter_cm', 6) / 200
lathe('leg_front_left', -fx, fz, fprof, frm, leg_top); lathe('leg_front_right', fx, fz, fprof, frm, leg_top)
# rear legs: tapered square section, splayed back; their tops meet the rear rail
rprof = ai_legs.get('rear_profile') or [{'t': 0, 'r': 0.7}, {'t': 1, 'r': 1}]
rs = ai_legs.get('rear_max_diameter_cm', 4) / 100
def rear_leg(name, x, zfoot, filled):
    ztop = max(zfoot, zb_ + 0.025); s0 = rs * rprof[0]['r'] / 2; s1 = rs * rprof[-1]['r'] / 2
    o = box(name, [(x - s0, 0, zfoot - s0), (x + s0, 0, zfoot - s0), (x + s0, 0, zfoot + s0), (x - s0, 0, zfoot + s0)],
            [(x - s1, leg_top + 0.06, ztop - s1), (x + s1, leg_top + 0.06, ztop - s1), (x + s1, leg_top + 0.06, ztop + s1), (x - s1, leg_top + 0.06, ztop + s1)],
            paint, bev=0.005, filled=filled)
    return o
rear_leg('leg_rear_left', -rx, rz, False); rear_leg('leg_rear_right', rx, rz, False)
# dust cover under the seat (unseen; filled)
box('seat_dust_cover', [(-fw + 0.01, r_bot + 0.002, zf_ - 0.01), (fw - 0.01, r_bot + 0.002, zf_ - 0.01), (bw - 0.01, r_bot + 0.002, zb_ + 0.01), (-bw + 0.01, r_bot + 0.002, zb_ + 0.01)],
    [(-fw + 0.01, r_bot + 0.004, zf_ - 0.01), (fw - 0.01, r_bot + 0.004, zf_ - 0.01), (bw - 0.01, r_bot + 0.004, zb_ + 0.01), (-bw + 0.01, r_bot + 0.004, zb_ + 0.01)],
    paint, filled=True)
# --- export + measure ---
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=f'{OUT}/chair_parts.glb', export_format='GLB', export_apply=True, export_extras=True)
dg = bpy.context.evaluated_depsgraph_get(); lo = Vector((1e9,) * 3); hi = Vector((-1e9,) * 3)
for o in bpy.context.scene.objects:
    if o.type not in ('MESH', 'CURVE'): continue
    me = o.evaluated_get(dg).to_mesh()
    for v in me.vertices:
        w = o.matrix_world @ v.co; lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
    o.evaluated_get(dg).to_mesh_clear()
ext = hi - lo
json.dump({'width_cm': ext.x * 100, 'depth_cm': ext.y * 100, 'height_cm': ext.z * 100}, open(f'{OUT}/parts_bbox.json', 'w'))
print('BBOX cm', round(ext.x * 100, 1), round(ext.y * 100, 1), round(ext.z * 100, 1))
