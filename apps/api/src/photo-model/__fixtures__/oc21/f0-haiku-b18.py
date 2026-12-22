
import math

def Zof(y):
    D, a, b, f, Hc = 967.0, 0.916, 0.402, 1428.0, 1063.0
    t = y - 1024.0
    u = D * (t * a + f * b) / (f * a - t * b)
    return Hc - u

def Xof(x):
    return (x - 758.5) / 1.348

left_px = [(327,1124),(461,1124),(470,1118.6),(483,1108),(496,1099),(509,1095),
           (526,1093),(547,1093),(569,1096),(586,1101),(603,1108),(620,1114),
           (643,1120),(669,1122),(700,1111),(722,1119),(745,1122.5),(758.5,1123)]
left = [(Xof(x), Zof(y)) for x, y in left_px]
full = left + [(-X, Z) for X, Z in reversed(left[:-1])]
zc = full[0][1]
zc_end = full[-1][1]
poly = [(-340, 530), (-330, zc)] + full + [(330, zc_end), (340, 530)]

def fmt_pts(pts):
    return "[" + ",".join("(%.2f,%.2f)" % (x, y) for x, y in pts) + "]"

def sq(h):
    return [(-h, -h), (h, -h), (h, h), (-h, h)]

out = []
out.append('units("mm")')
out.append('_cutF = extrude2d(%s, 260, 330) | rot(90,0,0)' % fmt_pts(poly))
out.append('_cutR = _cutF | rot(0,0,90)')
out.append('_cutB = _cutF | rot(0,0,180)')
out.append('_cutL = _cutF | rot(0,0,270)')
out.append('tabletop = extrude2d(%s, 555, 630) | cut(_cutF) | cut(_cutR) | cut(_cutB) | cut(_cutL) | mat("dark_lacquer_brown", color=(0.33,0.20,0.13), roughness=0.08)' % fmt_pts([(-320,-320),(320,-320),(320,320),(-320,320)]))
out.append('_shaft = loft([(120,%s),(555,%s)])' % (fmt_pts(sq(91)), fmt_pts(sq(96.0))))
out.append('_foot = loft([(0,%s),(120,%s)])' % (fmt_pts(sq(120)), fmt_pts(sq(91))))
out.append('pedestal = _foot | add(_shaft) | mat("cream_satin", color=(0.80,0.77,0.70), roughness=0.4)')
print("\n".join(out))
