# Pure-Python composition solver per MOD-00 §3.2 (glTF frame: x right, +z front, origin = footprint centre).
# Writes one Blender sheet spec per test composition. Args: inspect.json out_dir
import json, math, sys, os

insp, out_dir = sys.argv[1], sys.argv[2]
rows = {r['name']: r for r in json.load(open(insp))}
N = {'LEFT': (-1, 0), 'RIGHT': (1, 0), 'FRONT': (0, 1)}

def mod(name, kind):
    r = rows[name]; w, d = r['bbox_blender'][0], r['bbox_blender'][1]
    c = {}
    if kind in ('ARM_LEFT', 'ARMLESS', 'CHAISE', 'CONSOLE'): c['R'] = ('RIGHT', (w / 2, -d / 2))
    if kind in ('ARM_RIGHT', 'ARMLESS', 'CHAISE', 'CONSOLE'): c['L'] = ('LEFT', (-w / 2, -d / 2))
    if kind == 'CORNER':      # right-back corner: open left + open front (front mates a LEFT)
        c['L'] = ('LEFT', (-w / 2, -d / 2)); c['F'] = ('FRONT', (w / 2, d / 2))
    if kind == 'CORNER_SOFA_L':   # arm left, integrated corner right
        c['F'] = ('FRONT', (w / 2, d / 2))
    if kind == 'CORNER_SOFA_R':   # arm right, integrated corner left
        c['F'] = ('FRONT', (-w / 2, d / 2))
    return {'id': r['id'], 'name': name, 'w': w, 'd': d, 'c': c}

def rot(t, v):
    x, z = v; return (x * math.cos(t) + z * math.sin(t), -x * math.sin(t) + z * math.cos(t))

def solve(chain):
    # chain: [(module, None)] then [(module, (parentIndex, parentConn, ownConn))]
    placed = []
    for m, att in chain:
        if att is None:
            placed.append((m, 0.0, (0.0, 0.0))); continue
        pi, pc, oc = att
        pm, pt, pp = placed[pi]
        side_p, pt_local = pm['c'][pc]; side_c, c_local = m['c'][oc]
        legal = {('RIGHT', 'LEFT'), ('LEFT', 'RIGHT'), ('FRONT', 'LEFT')}
        assert (side_p, side_c) in legal or (side_c, side_p) in legal, (side_p, side_c)
        np_w = rot(pt, N[side_p]); want = (-np_w[0], -np_w[1]); nc = N[side_c]
        t = math.atan2(nc[0] * want[1] - nc[1] * want[0], nc[0] * want[0] + nc[1] * want[1])
        t = -t  # rot() turns clockwise in (x,z) for positive t
        assert abs(rot(t, nc)[0] - want[0]) < 1e-6 and abs(rot(t, nc)[1] - want[1]) < 1e-6
        p_w = rot(pt, pt_local); p_w = (p_w[0] + pp[0], p_w[1] + pp[1])
        c_w = rot(t, c_local)
        placed.append((m, t, (p_w[0] - c_w[0], p_w[1] - c_w[1])))
    return placed

B = 'Bagley Sectional Component'
tests = {
 'A_bagley_straight': [(mod(B + ', Left-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_LEFT'), None),
                       (mod(B + ' Armless Chair, 23"W, Dove', 'ARMLESS'), (0, 'R', 'L')),
                       (mod(B + ', Right-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_RIGHT'), (1, 'R', 'L'))],
 'B_bagley_L_right_corner': [(mod(B + ', Left-Facing Sofa, Fabric, 75"W, Dove', 'ARM_LEFT'), None),
                             (mod(B + ', Corner, Fabric, 40"W, Dove', 'CORNER'), (0, 'R', 'L')),
                             (mod(B + ', Right-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_RIGHT'), (1, 'F', 'L'))],
 'C_bagley_L_left_corner_rotated': [(mod(B + ', Left-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_LEFT'), None),
                             (mod(B + ', Corner, Fabric, 40"W, Dove', 'CORNER'), (0, 'R', 'L')),
                             (mod(B + ', Right-Facing Sofa, Fabric, 75"W, Dove', 'ARM_RIGHT'), (1, 'F', 'L'))],
 'D_bagley_L_corner_sofa': [(mod(B + ', Left-Facing Corner Sofa, Fabric, 90"W, Dove', 'CORNER_SOFA_L'), None),
                            (mod(B + ', Right-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_RIGHT'), (0, 'F', 'L'))],
 'E_bagley_L_wedge': [(mod(B + ', Left-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_LEFT'), None),
                      (mod(B + ', Wedge, Fabric, 67"W, Dove', 'CORNER'), (0, 'R', 'L')),
                      (mod(B + ', Right-Facing Loveseat, Fabric, 52"W, Dove', 'ARM_RIGHT'), (1, 'F', 'L'))],
 'F_bagley_mixed_finish': [(mod(B + ', Left-Facing Loveseat, Fabric, 52"W, Linen', 'ARM_LEFT'), None),
                           (mod(B + ', Armless Sofa, Fabric, 78"W, Linen', 'ARMLESS'), (0, 'R', 'L')),
                           (mod(B + ', Right Facing Loveseat, Fabric, 52"W, Linen', 'ARM_RIGHT'), (1, 'R', 'L'))],
 'G_elvas_straight': [(mod('Alkove Elvas - Divano Modulare - Modulo a seduta singola con vano contenitore e cuscino extra, 93 x 100 cm, beige', 'ARMLESS'), None),
                      (mod('Alkove Elvas - Módulo uniplaza con almacenaje y cojín adicional para sofá modular, 93 x 100 cm, de lunares', 'ARMLESS'), (0, 'R', 'L')),
                      (mod('Alkove Elvas - Divano Modulare - Modulo chaise longue con vano contenitore e cuscino extra, 93 x 145 cm, lime', 'CHAISE'), (1, 'R', 'L')),
                      (mod('Alkove Modular Sofa', 'ARMLESS'), (0, 'L', 'R'))],
}
summary = {}
for name, chain in tests.items():
    placed = solve(chain)
    items = []
    for m, t, (x, z) in placed:
        items.append({'id': m['id'], 'x': round(x, 4), 'y': round(-z, 4), 'rot': round(math.degrees(t), 3)})
    json.dump({'items': items, 'w': 1200, 'h': 900}, open(os.path.join(out_dir, name + '.json'), 'w'))
    summary[name] = [(m['name'][len(B):] if m['name'].startswith(B) else m['name'][:40], round(math.degrees(t), 1),
                      round(x, 3), round(z, 3), round(m['w'], 3), round(m['d'], 3)) for m, t, (x, z) in placed]
json.dump(summary, open(os.path.join(out_dir, 'joins-summary.json'), 'w'), indent=1)
print(json.dumps(summary, indent=1))
