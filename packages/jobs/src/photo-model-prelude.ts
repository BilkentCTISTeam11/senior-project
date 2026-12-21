/**
 * OC-27 §5.0c B (architect review of 5.0b/5.0c, item 6): the helper preludes of a DETAILED build's Python program. A prelude is
 * our code (product-neutral, `math` only, deterministic): `soft_block`, `bar`, `roll` and `named` encode the step-2 spike's
 * strict-safe recipes, so a soft block, a curved or splayed leg or rail and a rolled edge are one call each, and zero radius
 * and crown give exactly today's primitive (a box build or the sehpa is byte-identical).
 *
 * Worker-side only: the payload names the prelude (`prelude: 'p1'`, sent only on `sc-4c` Python builds); the worker runs
 * `photoModelPreludeProgram(id, source)` instead of the source, and the build's stored `source.py` stays the agent's own text.
 * The program is the prelude, then one line `_keyif_run('<source.py in base64>')`: the prelude's runner decodes it and runs
 * `exec(compile(src, 'program', 'exec'))` in the module's globals, so a traceback names the agent's own lines
 * (`File "program", line 3`). Base64 keeps the program's size bounded by the source cap: 64 KiB of source is 87,384 bytes, and
 * with the prelude the program stays far under a step's input cap (`SCULPT_INPUT_MAX_BYTES`, 256 KiB; a test of the worker holds it).
 *
 * Each id's text is IMMUTABLE once a run may have used it: `PHOTO_MODEL_SCULPT_PRELUDE_SHA256` pins it (a test hashes the text),
 * and a change is a new id. p1 is the spike's prelude (`prelude-spike/prelude.py`, golden calls in the test of the worker) with
 * the notes of its silent limits (`named()` writes `# p1 soft_block <name> crown.<face>=<used>/<asked> edge.<k>=...` above a
 * part whose crown or edge radius a limit changed; the API's shape check compares the build against the used values), the
 * runner with its rebind hint, and the docstring's backticks replaced (a template literal holds the text). Every helper call of
 * the spike's grids and fuzz (16,984) returns the same text as the spike's prelude.
 */

/** The preludes a sculpt job may name. */
export const PHOTO_MODEL_SCULPT_PRELUDES = ['p1', 'p2'] as const;
export type PhotoModelSculptPrelude = (typeof PHOTO_MODEL_SCULPT_PRELUDES)[number];

/** The sha256 of each prelude's text (UTF-8). A test hashes `photoModelPreludeText(id)` against it. */
export const PHOTO_MODEL_SCULPT_PRELUDE_SHA256: Readonly<Record<PhotoModelSculptPrelude, string>> = {
  p1: '44cd4aaa0cdc4055e7d31f55179c23a7f510f26122cc361a5a6c4f61dbb230a3',
  p2: '8c21e11827ad50416e91a7220c0c5fcd009d8eae29e7d2d60c550bff92935ad7',
};

/** A prelude's text, exactly as pinned. */
export function photoModelPreludeText(id: PhotoModelSculptPrelude): string {
  return PRELUDE_TEXT[id];
}

/**
 * The program the worker runs for a Python build with a prelude: the prelude, then the line that runs the agent's source
 * (base64 of its UTF-8 bytes, so no character of it can end the literal). Its size is the prelude's plus 4/3 of the source's
 * plus 16 bytes.
 */
export function photoModelPreludeProgram(id: PhotoModelSculptPrelude, source: string): string {
  return `${PRELUDE_TEXT[id]}\n_keyif_run('${Buffer.from(source, 'utf8').toString('base64')}')\n`;
}

/** p1 (OC-27 step 2, 20 Dec): the text below is the prelude, verbatim (String.raw: no escape is interpreted). */
const PRELUDE_P1 = String.raw`"""keyif forma helper prelude p1 (OC-27 step 2, spec 5.0c B). Product-neutral; our code, no forma text.

The worker sends this file, then one line _keyif_run('<the build's source.py in base64>'), to
"python3 -I -S -B -". _keyif_run runs the program as exec(compile(src, 'program', 'exec')) in this module's globals
(the agent's line numbers stay its own). Imports only math (binascii, sys and traceback inside _keyif_run); internals
live in a closure, so an agent that redefines num, rect, unit, ... changes nothing. Every helper returns forma
Sculta-Pipe text (mm, Z up, front = -Y, left = -X), prints nothing and raises ValueError with a plain message when
asked for something forma cannot build. Output is deterministic: no randomness, time or environment; numbers in fixed
0.01 mm text (0.001 mm where a helper writes today's primitive). No helper uses subsurf, add() or cut(), so every
result is one strict-clean primitive (loft, sweep, box, cyl, cone).

  soft_block(w, d, h, r=0, crown=0, face='top', edges=None, at=(0,0,0)) -> str
      An upholstered block w (x) by d (y) by h (z), its box centred at 'at' and exact to the mm. 'face' is the soft
      face (top, bottom, front, back, left, right). r rounds the four edges of that face; edges={...} sets one edge,
      named by its neighbouring face ('front', 'back', 'left', 'right', 'top', 'bottom'; 'sides' = both side faces;
      the soft face's own name = all four, like r; the opposite face's name = 'base'), plus 'corners' (edges along the face normal; default the smaller adjacent radius) and 'base' (edges of the
      opposite face; default 0, so the face that rests on a frame stays flat). crown bulges the soft face by that many
      mm inside h (a pillow dome: highest at the centre, flat towards the corners). Limits, applied silently: radii fit
      the block; crown <= a quarter of the flat part's half-width; no crown under a 1 % slope or on a face over 25:1.
      All zero: exactly box(w, d, h, at=...). When a limit changes a crown or an edge radius that the build's shape
      check reads, the result carries a note: named() writes it as a comment line above the part (see named).
  bar(axis, section, taper=1) -> str
      A leg, post or rail through 2-8 (x, y, z) axis points (a smooth curve through every point). section: (w, d)
      rectangle, ('round', dia), ('round', w, d) or ('super', w, d, p) (superellipse, p 2 = ellipse, 4 = squircle);
      sizes square to the axis, w horizontal. The main direction is z up to ~51 degrees of lean. taper scales the section linearly to the last point (a number or
      (tw, td)). The ends are flat and square to the axis's main direction (a leg's foot stands on the floor).
      Refused: an axis that turns back along its main direction, or bends tighter than the section allows.
      A straight axis along x, y or z gives exactly today's box / two-section loft / cyl / cone.
  roll(path, section) -> list of str
      A rolled edge along 2-16 (x, y, z) centreline points with the section kept upright (it never rolls over).
      section: ('round', dia), ('round', w, h), ('super', w, h, p) or a list of (u, v) points (u to the right of the
      path, v up). Where the path rises while it turns it is swept in at most 6 pieces that meet on one shared end
      ring. Refused: bends tighter than the section, paths steeper than 58 degrees, sharp kinks.
  named(name, shape, *ops) -> list of str
      Forma lines 'name = shape | op | ...'; a list of several pieces becomes name_1, name_2, ... A soft_block whose
      limits changed a value first gets the comment line
          # p1 soft_block <name> crown.<face>=<used>/<asked> edge.front=<used>/<asked> edge.back=.. edge.sides=.. edge.top=..
      (faces and edges in world terms, as the shape check reads them: the top front, top back, top side edges, and the
      mean of top front and top back; crown.<face> is absent for a bottom face). A result that does not pass through
      named() keeps no note.

Example:  out += named('seat', soft_block(560, 520, 120, r=25, crown=20, edges={'front': 55}, at=(0, -20, 380)), FABRIC)
"""


def _keyif_prelude():
    import math

    sqrt, sin, cos, acos, atan2, pi = math.sqrt, math.sin, math.cos, math.acos, math.atan2, math.pi

    # ------------------------------------------------------------------ numbers and text
    def num(v, places=2):
        """Fixed-decimal text (0.01 mm; 0.001 mm where a helper writes today's primitive) without trailing zeros."""
        v = float(v)
        if v != v or v in (float('inf'), float('-inf')):
            raise ValueError('helper: a number is not finite')
        s = '%.*f' % (places, v)
        if '.' in s:
            s = s.rstrip('0').rstrip('.')
        return '0' if s in ('-0', '') else s

    def n3(v):
        return num(v, 3)

    def p2(pts, places=2):
        return '[' + ','.join('(%s,%s)' % (num(x, places), num(y, places)) for x, y in pts) + ']'

    def p3(pts):
        return '[' + ','.join('(%s,%s,%s)' % (num(x), num(y), num(z)) for x, y, z in pts) + ']'

    def vec(t, n, what):
        try:
            v = tuple(float(c) for c in t)
        except TypeError:
            raise ValueError('%s: expected %d numbers' % (what, n))
        if len(v) != n or any(c != c or abs(c) > 1e6 for c in v):
            raise ValueError('%s: expected %d finite numbers' % (what, n))
        return v

    def pos(v, what, allow_zero=False):
        v = float(v)
        if not (v == v) or v < 0 or (v == 0 and not allow_zero) or v > 1e6:
            raise ValueError('%s must be a %s number of mm' % (what, 'non-negative' if allow_zero else 'positive'))
        return v

    # ------------------------------------------------------------------ 3D vector maths
    def sub(a, b):
        return (a[0] - b[0], a[1] - b[1], a[2] - b[2])

    def add(a, b):
        return (a[0] + b[0], a[1] + b[1], a[2] + b[2])

    def mul(a, s):
        return (a[0] * s, a[1] * s, a[2] * s)

    def dot(a, b):
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    def cross(a, b):
        return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

    def length(a):
        return sqrt(dot(a, a))

    def unit(a):
        n = length(a)
        if n < 1e-12:
            raise ValueError('helper: two axis points coincide')
        return (a[0] / n, a[1] / n, a[2] / n)

    def rodrigues(v, axis, ang):
        c, s = cos(ang), sin(ang)
        return add(add(mul(v, c), mul(cross(axis, v), s)), mul(axis, dot(axis, v) * (1 - c)))

    # ------------------------------------------------------------------ curves
    def catmull(points, per_span):
        """Centripetal Catmull-Rom through the points (passes through every point), per_span samples per span."""
        pts = list(points)
        if len(pts) == 2:
            return pts
        ext = [sub(mul(pts[0], 2), pts[1])] + pts + [sub(mul(pts[-1], 2), pts[-2])]
        out = [pts[0]]
        for i in range(1, len(ext) - 2):
            p0, p1, p2_, p3_ = ext[i - 1], ext[i], ext[i + 1], ext[i + 2]
            t0 = 0.0
            t1 = t0 + max(length(sub(p1, p0)), 1e-9) ** 0.5
            t2 = t1 + max(length(sub(p2_, p1)), 1e-9) ** 0.5
            t3 = t2 + max(length(sub(p3_, p2_)), 1e-9) ** 0.5
            for k in range(1, per_span + 1):
                t = t1 + (t2 - t1) * k / per_span

                def lerp(a, b, ta, tb):
                    return add(mul(a, (tb - t) / (tb - ta)), mul(b, (t - ta) / (tb - ta)))

                a1, a2, a3 = lerp(p0, p1, t0, t1), lerp(p1, p2_, t1, t2), lerp(p2_, p3_, t2, t3)
                b1, b2 = lerp(a1, a2, t0, t2), lerp(a2, a3, t1, t3)
                out.append(lerp(b1, b2, t1, t2))
            out[-1] = pts[i]  # the curve passes exactly through every given point
        return out

    def thin(dense, keep, tol, max_deg=1.0):
        """Indices of the fewest samples of a dense polyline whose chords stay within tol mm of it and within max_deg of
        its direction at both chord ends (keep always stays)."""
        n = len(dense)
        tang = [unit(sub(dense[min(n - 1, k + 1)], dense[max(0, k - 1)])) for k in range(n)]
        cmin = cos(math.radians(max_deg))
        idx = [0]
        i = 0
        while i < n - 1:
            j = i + 1
            while j + 1 < n and j not in keep:
                cand = j + 1
                a, b = dense[i], dense[cand]
                ab = sub(b, a)
                L2 = max(dot(ab, ab), 1e-18)
                d = unit(ab)
                if dot(d, tang[i]) < cmin or dot(d, tang[cand]) < cmin:
                    break
                worst = 0.0
                for k in range(i + 1, cand):
                    t = max(0.0, min(1.0, dot(sub(dense[k], a), ab) / L2))
                    worst = max(worst, length(sub(dense[k], add(a, mul(ab, t)))))
                if worst > tol:
                    break
                j = cand
            idx.append(j)
            i = j
        return idx

    # ------------------------------------------------------------------ 2D outlines
    def arc_steps(r):
        """Segments per quarter circle so the chord error stays under 0.4 mm (2..16)."""
        if r <= 0.4:
            return 1
        return max(2, min(16, int(math.ceil((pi / 4) / acos(1 - 0.4 / r)))))

    def rounded_rect(x0, x1, y0, y1, radii):
        """CCW outline from the middle of the +x side; radii for corners (+x+y, -x+y, -x-y, +x-y)."""
        hw, hh = (x1 - x0) / 2, (y1 - y0) / 2
        lim = min(hw, hh)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        out = [(x1, cy)]
        corners = ((x1, y1, 0.0), (x0, y1, 0.5 * pi), (x0, y0, pi), (x1, y0, 1.5 * pi))
        for (px, py, a0), r in zip(corners, radii):
            r = max(0.0, min(r, lim))
            if r < 1e-3:
                out.append((px, py))
                continue
            ox = px - r if px > cx else px + r
            oy = py - r if py > cy else py + r
            k = arc_steps(r)
            for i in range(k + 1):
                a = a0 + 0.5 * pi * i / k
                out.append((ox + r * cos(a), oy + r * sin(a)))
        clean = [out[0]]
        for q in out[1:]:
            if abs(q[0] - clean[-1][0]) > 1e-6 or abs(q[1] - clean[-1][1]) > 1e-6:
                clean.append(q)
        if abs(clean[-1][0] - clean[0][0]) < 1e-6 and abs(clean[-1][1] - clean[0][1]) < 1e-6:
            clean.pop()
        return clean

    def perimeter(pts):
        return sum(sqrt((pts[i][0] - pts[i - 1][0]) ** 2 + (pts[i][1] - pts[i - 1][1]) ** 2) for i in range(len(pts)))

    def segs_for(per):
        """Loft ring size: about one point per 5 mm of outline, 32..128, a multiple of 4."""
        n = int(math.ceil(per / 5.0))
        return max(32, min(128, (n + 3) // 4 * 4))

    # ------------------------------------------------------------------ soft_block
    # face -> (rot text, local dims from (w, d, h), neighbour face of local sides (+x, -x, +y, -y), side group)
    FACES = {
        'top': ('', (0, 1, 2), ('right', 'left', 'back', 'front'), ('left', 'right')),
        'bottom': ('rot(180,0,0)', (0, 1, 2), ('right', 'left', 'front', 'back'), ('left', 'right')),
        'front': ('rot(90,0,0)', (0, 2, 1), ('right', 'left', 'top', 'bottom'), ('left', 'right')),
        'back': ('rot(-90,0,0)', (0, 2, 1), ('right', 'left', 'bottom', 'top'), ('left', 'right')),
        'right': ('rot(0,90,0)', (2, 1, 0), ('bottom', 'top', 'back', 'front'), ('front', 'back')),
        'left': ('rot(0,-90,0)', (2, 1, 0), ('top', 'bottom', 'back', 'front'), ('front', 'back')),
    }
    EDGE_KEYS = ('front', 'back', 'left', 'right', 'top', 'bottom', 'sides', 'corners', 'base')
    ADJ = ((0, 2), (1, 2), (1, 3), (0, 3))  # corners +x+y, -x+y, -x-y, +x-y
    CROWN_WORLD = {'top': 'top', 'front': 'front', 'back': 'back', 'left': 'sides', 'right': 'sides'}

    class Noted(str):
        """Forma text with the note of the limits that changed it (named() writes it); concatenation gives a plain str."""

    def world_edges(face, names, opposite, rs, base, rc):
        """The radii of the edges the shape check reads, in world terms: top front, top back, the top side edges'
        mean and the mean of top front and top back (the 'top' of an upright part seen from the side)."""
        def between(a, b):
            if face in (a, b):
                return rs[names.index(b if a == face else a)]
            if opposite in (a, b):
                return base
            for i, (p, q) in enumerate(ADJ):
                if {names[p], names[q]} == {a, b}:
                    return rc[i]
            return 0.0
        front, back = between('top', 'front'), between('top', 'back')
        return (('front', front), ('back', back), ('sides', (between('top', 'left') + between('top', 'right')) / 2),
                ('top', (front + back) / 2))

    def soft_block(w, d, h, r=0, crown=0, face='top', edges=None, at=(0, 0, 0)):
        w, d, h = pos(w, 'soft_block w'), pos(d, 'soft_block d'), pos(h, 'soft_block h')
        r, crown = pos(r, 'soft_block r', True), pos(crown, 'soft_block crown', True)
        at = vec(at, 3, 'soft_block at')
        if face not in FACES:
            raise ValueError('soft_block face must be one of ' + ', '.join(sorted(FACES)))
        edges = dict(edges or {})
        for key in sorted(edges):
            if key not in EDGE_KEYS:
                raise ValueError('soft_block edges: unknown key %r (use %s)' % (key, ', '.join(EDGE_KEYS)))
            edges[key] = pos(edges[key], 'soft_block edges[%r]' % key, True)
        rot, perm, names, group = FACES[face]
        if face in edges:  # the soft face's own name: all four of its edges
            r = edges.pop(face)
        opposite = {'top': 'bottom', 'bottom': 'top', 'front': 'back', 'back': 'front', 'left': 'right', 'right': 'left'}[face]
        if opposite in edges:  # the opposite face's name: its edges, i.e. the base
            edges['base'] = edges.pop(opposite)
        dims = (w, d, h)
        W, D, H = dims[perm[0]], dims[perm[1]], dims[perm[2]]

        def side_r(nb):
            if nb in edges:
                return edges[nb]
            if nb in group and 'sides' in edges:
                return edges['sides']
            return r

        rs = [side_r(nb) for nb in names]  # +x, -x, +y, -y
        base = edges.get('base', 0.0)
        asked = (crown, list(rs), base, [edges['corners']] * 4 if 'corners' in edges else [min(rs[a], rs[b]) for a, b in ADJ])
        if max(rs) == 0 and base == 0 and crown == 0 and edges.get('corners', 0.0) == 0:
            return 'box(%s,%s,%s,at=(%s,%s,%s))' % (n3(w), n3(d), n3(h), n3(at[0]), n3(at[1]), n3(at[2]))
        # what the block allows: a crown under 0.9 h, radii within the room left above the base rounding
        crown = min(crown, 0.9 * H)
        base = min(base, 0.49 * min(W, D), 0.98 * (H - crown))
        room = H - crown - base
        rs = [min(x, room) for x in rs]
        for a, b, span in ((0, 1, W), (2, 3, D)):
            if rs[a] + rs[b] > 0.98 * span:
                k = 0.98 * span / (rs[a] + rs[b])
                rs[a], rs[b] = rs[a] * k, rs[b] * k
        adj = ADJ
        if 'corners' in edges:
            rc = [min(edges['corners'], 0.49 * min(W, D))] * 4
        else:
            rc = [min(rs[a], rs[b]) for a, b in adj]
        rc = [max(x, base) for x in rc]
        # a crown is at most a quarter of the half-width of the face's flat part (its slope stays under 27 degrees, so
        # forma's 35-degree auto-smooth hides the seam with the edge rounding); the rest goes back to the sides (h stays exact)
        crown = min(crown, 0.25 * min(W - rs[0] - rs[1], D - rs[2] - rs[3]) / 2)
        flat = (W - rs[0] - rs[1], D - rs[2] - rs[3])
        if crown < max(0.5, 0.005 * max(flat)) or max(W, D) > 25 * min(W, D):
            # under a 1 % slope a dome is not visible and its nearly flat rings trip forma's self-intersection test
            # off the origin; a face over 25:1 is too thin for the loft's 128 outline points to follow a dome
            crown = 0.0
        # the note: each value the shape check reads (crown, world edges) that a limit changed, as used/asked
        used_e = world_edges(face, names, opposite, rs, base, rc)
        asked_e = world_edges(face, names, opposite, asked[1], asked[2], [max(x, asked[2]) for x in asked[3]])
        changed = any(abs(u[1] - a[1]) > 0.05 for u, a in zip(used_e, asked_e)) or (face in CROWN_WORLD and abs(crown - asked[0]) > 0.05)
        note = None
        if changed:
            note = ((['crown.%s=%s/%s' % (CROWN_WORLD[face], num(crown), num(asked[0]))] if face in CROWN_WORLD else [])
                    + ['edge.%s=%s/%s' % (k, num(u), num(a)) for (k, u), (_, a) in zip(used_e, asked_e)])
        zb, zt = -H / 2, H / 2 - crown

        def inset(rad, z):
            s = 0.0
            if rad > 0 and z > zt - rad:
                dz = min(z - (zt - rad), rad)
                s = rad - sqrt(max(0.0, rad * rad - dz * dz))
            if base > 0 and z < zb + base:
                dz = min(zb + base - z, base)
                s = max(s, base - sqrt(max(0.0, base * base - dz * dz)))
            return s

        def contour(z):
            s = [inset(x, z) for x in rs]
            radii = [max(0.0, rc[i] - max(s[a], s[b])) for i, (a, b) in enumerate(adj)]
            return (-W / 2 + s[1], W / 2 - s[0], -D / 2 + s[3], D / 2 - s[2], radii)

        zs = [zb, zt]
        for rad in sorted(set(rs + [base])):
            for i in range(7 if rad > 0 else 0):
                if rad in rs:
                    zs.append(zt - rad + rad * sin(pi * i / 12))
                if rad == base:
                    zs.append(zb + base - base * sin(pi * i / 12))
        kept = []
        for z in sorted(set(zs)):
            if zb <= z <= zt and (not kept or z - kept[-1] > 0.05):
                kept.append(z)
        kept[-1] = zt  # the flat top level is exact even when a band sample fell within 0.05 mm of it
        levels = [(z, contour(z)) for z in kept]
        rings = [(z, rounded_rect(*c[:4], radii=c[4])) for z, c in levels]
        if crown > 0:
            # pillow dome z = zt + crown (1 - u^2)(1 - v^2) over the flat top (u, v = -1..1), clipped to its outline: highest
            # at the centre, flat towards the corners, no creases; rings sampled evenly in u, the last one exactly at h/2
            x0, x1, y0, y1, radii0 = contour(zt)
            cx, cy, A0, B0 = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
            def rays(n):  # directions through n points evenly spaced on the unit square, from (1, 0)
                out = []
                for k in range(n):
                    t = 8.0 * k / n
                    q = [(1, t), (1 - (t - 1), 1), (-1, 1 - (t - 3)), (-1 + (t - 5), -1), (1, -1 + (t - 7))]
                    u, v = q[0 if t <= 1 else 1 if t <= 3 else 2 if t <= 5 else 3 if t <= 7 else 4]
                    m = sqrt(u * u + v * v)
                    out.append((u / m, v / m))
                return out

            def inside(x, y):
                dx, dy = abs(x - cx), abs(y - cy)
                if dx > A0 + 1e-9 or dy > B0 + 1e-9:
                    return False
                rr = radii0[(0 if x >= cx else 1) if y >= cy else (3 if x >= cx else 2)]
                ex, ey = dx - (A0 - rr), dy - (B0 - rr)
                return ex <= 0 or ey <= 0 or ex * ex + ey * ey <= rr * rr + 1e-9

            def clipped(dirs):
                out = []
                for c, s_ in dirs:
                    lo, hi = 0.0, 1.5
                    for _ in range(40):
                        mid = (lo + hi) / 2
                        if inside(cx + A0 * mid * c, cy + B0 * mid * s_):
                            lo = mid
                        else:
                            hi = mid
                    out.append((c, s_, lo))
                return out

            ring_dirs = clipped(rays(48))  # one ray set for every crown ring (mixed counts fold the loft)
            kc, umin = 6, 0.12
            tmax = 1 - umin * umin
            cand = []
            for k in range(1, kc + 1):
                um = 1 - (1 - umin) * k / kc
                cand.append((zt + crown * (1 - um * um) / tmax if k < kc else H / 2, um))
            # nearly flat steps fold forma's self-intersection test: merge rings under a 2 % slope or 0.3 mm apart
            kept = [(zt, 1.0)]
            for z, um in cand:
                dz, dr = z - kept[-1][0], min(A0, B0) * (kept[-1][1] - um)
                if dz >= 0.3 and dz >= 0.02 * dr:
                    kept.append((z, um))
                elif um == umin:
                    if len(kept) > 1:
                        kept.pop()
                    kept.append((z, um))
            for z, um in kept[1:]:
                t = 1 - um * um
                ring = []
                for c, s_, lim in ring_dirs:
                    a = c * c * s_ * s_
                    L = (1 - t) if a < 1e-12 else (1 - sqrt(max(0.0, 1 - 4 * a * (1 - t)))) / (2 * a)
                    lam = min(sqrt(max(L, 0.0)), lim)
                    ring.append((cx + A0 * lam * c, cy + B0 * lam * s_))
                rings.append((z, ring))
        segs = segs_for(max(perimeter(p) for _, p in rings))
        text = 'loft([%s],segs=%d)' % (','.join('(%s,%s)' % (num(z), p2(p)) for z, p in rings), segs)
        if rot:
            text += ' | ' + rot
        if any(abs(c) > 0 for c in at):
            text += ' | move(%s,%s,%s)' % (num(at[0]), num(at[1]), num(at[2]))
        if note:
            text = Noted(text)
            text.note = 'soft_block %s ' + ' '.join(note)
        return text

    # ------------------------------------------------------------------ sections
    def section_of(section, what):
        """-> (kind, w, d, p) with kind 'rect', 'round', 'super', or ('points', pts)."""
        if isinstance(section, (list, tuple)) and section and isinstance(section[0], str):
            kind = section[0]
            vals = [float(v) for v in section[1:]]
            if kind == 'round' and len(vals) in (1, 2):
                return ('round', pos(vals[0], what + ' dia'), pos(vals[-1], what + ' dia'), 2.0)
            if kind == 'super' and len(vals) == 3:
                p = vals[2]
                if not 1.5 <= p <= 12:
                    raise ValueError(what + ': superellipse p must be 1.5..12')
                return ('super', pos(vals[0], what + ' w'), pos(vals[1], what + ' d'), p)
            if kind == 'rect' and len(vals) == 2:
                return ('rect', pos(vals[0], what + ' w'), pos(vals[1], what + ' d'), 0.0)
            raise ValueError(what + ": section is (w, d), ('round', dia), ('round', w, d) or ('super', w, d, p)")
        if isinstance(section, (list, tuple)) and len(section) == 2 and not isinstance(section[0], (list, tuple)):
            return ('rect', pos(section[0], what + ' w'), pos(section[1], what + ' d'), 0.0)
        if isinstance(section, (list, tuple)) and len(section) >= 3:
            return ('points', [vec(q, 2, what + ' point') for q in section], 0.0, 0.0)
        raise ValueError(what + ": section is (w, d), ('round', dia), ('round', w, d) or ('super', w, d, p)")

    def section_points(sec, n):
        kind, w, d, p = sec
        if kind == 'rect':
            return [(w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2), (-w / 2, -d / 2)]
        if kind == 'points':
            return list(w)
        out = []
        for i in range(n):
            a = 2 * pi * i / n
            c, s = cos(a), sin(a)
            e = 2.0 / p
            out.append((w / 2 * math.copysign(abs(c) ** e, c), d / 2 * math.copysign(abs(s) ** e, s)))
        return out

    # ------------------------------------------------------------------ bar
    AXES = {0: ((1, 0, 0), 'x'), 1: ((0, 1, 0), 'y'), 2: ((0, 0, 1), 'z')}

    def bar(axis, section, taper=1):
        pts = [vec(q, 3, 'bar axis point') for q in axis]
        if not 2 <= len(pts) <= 8:
            raise ValueError('bar: give 2 to 8 axis points')
        sec = section_of(section, 'bar')
        if sec[0] == 'points':
            raise ValueError("bar: section is (w, d), ('round', dia), ('round', w, d) or ('super', w, d, p)")
        tw, td = (float(taper), float(taper)) if not isinstance(taper, (list, tuple)) else vec(taper, 2, 'bar taper')
        if not (0.05 <= tw <= 20 and 0.05 <= td <= 20):
            raise ValueError('bar: taper must be 0.05..20')
        chord = sub(pts[-1], pts[0])
        main = 2 if abs(chord[2]) >= 0.8 * max(abs(chord[0]), abs(chord[1])) else (0 if abs(chord[0]) >= abs(chord[1]) else 1)
        e = AXES[main][0]
        if abs(chord[main]) < 1e-6:
            raise ValueError('bar: the first and last axis points coincide')
        straight = all(length(cross(sub(q, pts[0]), unit(chord))) < 0.05 for q in pts)
        aligned = straight and all(abs(chord[i]) < 1e-6 for i in range(3) if i != main)
        kind, w, d, p = sec
        if aligned and kind in ('rect', 'round') and (kind == 'rect' or (w == d and tw == td)):
            lo, hi = (pts[0], pts[-1]) if chord[main] > 0 else (pts[-1], pts[0])
            t0, t1 = ((1.0, 1.0), (tw, td)) if chord[main] > 0 else ((tw, td), (1.0, 1.0))
            L = hi[main] - lo[main]
            mid = mul(add(lo, hi), 0.5)
            at = 'at=(%s,%s,%s)' % (n3(mid[0]), n3(mid[1]), n3(mid[2]))
            if kind == 'rect' and tw == 1 and td == 1:
                size = {0: (L, w, d), 1: (w, L, d), 2: (w, d, L)}[main]
                return 'box(%s,%s,%s,%s)' % (n3(size[0]), n3(size[1]), n3(size[2]), at)
            if main == 2 and kind == 'rect':
                def rect(sx, sy):
                    hx, hy = w * sx / 2, d * sy / 2
                    return [(mid[0] - hx, mid[1] - hy), (mid[0] + hx, mid[1] - hy), (mid[0] + hx, mid[1] + hy), (mid[0] - hx, mid[1] + hy)]
                return 'loft([(%s,%s),(%s,%s)])' % (n3(lo[2]), p2(rect(*t0), 3), n3(hi[2]), p2(rect(*t1), 3))
            if kind == 'round':
                ax = '' if main == 2 else ',axis=%s' % AXES[main][1]
                if tw == 1:
                    return 'cyl(%s,%s%s,%s)' % (n3(w / 2), n3(L), ax, at)
                if main == 2:
                    return 'cone(%s,%s,%s) | move(%s,%s,%s)' % (n3(w / 2 * t0[0]), n3(w / 2 * t1[0]), n3(L), n3(mid[0]), n3(mid[1]), n3(mid[2]))
        # general: a loft along the main direction; each ring is the slice of the bar square to that direction
        dense = catmull(pts, 48) if len(pts) > 2 else pts
        keep = set(range(0, len(dense), 48))
        keep.add(len(dense) - 1)
        if len(pts) > 2:
            coords = [q[main] for q in dense]
            sgn = 1 if chord[main] > 0 else -1
            if any(sgn * (coords[i + 1] - coords[i]) <= 1e-6 for i in range(len(coords) - 1)):
                raise ValueError('bar: the axis turns back along its main direction (%s); split it into two bars' % AXES[main][1])
            reach = 0.5 * max(w * max(1.0, tw), d * max(1.0, td))
            for i in range(1, len(dense) - 1):
                a_, b_ = unit(sub(dense[i], dense[i - 1])), unit(sub(dense[i + 1], dense[i]))
                ang = atan2(length(cross(a_, b_)), dot(a_, b_))
                radius = 0.5 * (length(sub(dense[i], dense[i - 1])) + length(sub(dense[i + 1], dense[i]))) / max(ang, 1e-12)
                if radius < 1.2 * reach:
                    raise ValueError('bar: the axis bends tighter (radius %d mm) than the section allows (%d mm)' % (radius, 1.2 * reach + 1))
            deg = max(1.0, min(3.0, 60.0 / max(w, d)))
            samples = thin(dense, keep, 0.25, deg)
            while len(samples) > 40 and deg < 8:  # at most 40 rings per bar (bytes and triangles): accept more error
                deg *= 1.5
                samples = thin(dense, keep, 0.25 * deg, deg)
        else:
            samples = [0, 1]
        # arc length for the taper
        cum = [0.0]
        for i in range(1, len(dense)):
            cum.append(cum[-1] + length(sub(dense[i], dense[i - 1])))
        total = cum[-1]
        # the section's w axis: horizontal across the bar
        a_w = (1, 0, 0) if main in (1, 2) else (0, 1, 0)
        n_ring = 4 if kind == 'rect' else 32
        base_pts = section_points(sec, n_ring)
        rings = []
        for j, i in enumerate(samples):
            q = dense[i]
            # square to the loft's own chords (their bisector inside, the chord at an end), so each ring's slice is
            # the true section of the solid the loft builds between its rings
            before = unit(sub(q, dense[samples[j - 1]])) if j > 0 else None
            after = unit(sub(dense[samples[j + 1]], q)) if j + 1 < len(samples) else None
            T = unit(add(before, after)) if before and after else (before or after)
            if dot(T, e) < 0:
                T = mul(T, -1)
            n1 = unit(sub(a_w, mul(T, dot(a_w, T))))
            n2 = cross(T, n1)
            f = cum[i] / total
            sw, sd = 1 + (tw - 1) * f, 1 + (td - 1) * f
            ring = []
            for u, v in base_pts:
                u, v = u * sw, v * sd
                off = add(mul(n1, u), mul(n2, v))
                lam = -dot(off, e) / dot(T, e)
                wp = add(q, add(off, mul(T, lam)))
                ring.append(wp)
            rings.append((q, ring))
        # local loft frame: z along the main direction (rot back afterwards)
        if main == 2:
            loc, rot = (lambda P: (P[0], P[1], P[2])), ''
        elif main == 0:
            loc, rot = (lambda P: (-P[2], P[1], P[0])), 'rot(0,90,0)'
        else:
            loc, rot = (lambda P: (P[0], -P[2], P[1])), 'rot(-90,0,0)'
        secs = []
        per = 0.0
        for q, ring in rings:
            lr = [loc(P) for P in ring]
            z = loc(q)[2]
            pts2 = [(P[0], P[1]) for P in lr]
            per = max(per, perimeter(pts2))
            secs.append((z, pts2))
        if kind == 'rect':
            segs = max(16, min(128, int(math.ceil(per / 3.0)) // 4 * 4 + 4))
        else:
            segs = n_ring
        text = 'loft([%s],segs=%d)' % (','.join('(%s,%s)' % (num(z), p2(p)) for z, p in secs), segs)
        return text + (' | ' + rot if rot else '')

    # ------------------------------------------------------------------ roll
    def frames(path):
        """forma 0.4.6 sweep frames (parallel transport from dir x Z) per segment: [(dir, normal, binormal)]."""
        dirs = [unit(sub(path[k + 1], path[k])) for k in range(len(path) - 1)]
        seed = dirs[0]
        normal = unit(cross(seed, (0, 0, 1))) if abs(seed[2]) < 0.9 else unit(cross(seed, (1, 0, 0)))
        out = [(dirs[0], normal, unit(cross(dirs[0], normal)))]
        for k in range(1, len(dirs)):
            ax = cross(dirs[k - 1], dirs[k])
            s = length(ax)
            if s > 1e-9:
                ang = atan2(s, max(-1.0, min(1.0, dot(dirs[k - 1], dirs[k]))))
                normal = unit(rodrigues(normal, mul(ax, 1 / s), ang))
            out.append((dirs[k], normal, unit(cross(dirs[k], normal))))
        return out

    def roll_angle(fr):
        """Signed angle of forma's normal away from the upright normal (dir x Z), towards the binormal."""
        dr, n, _ = fr
        nu = unit(cross(dr, (0, 0, 1)))
        bu = cross(dr, nu)
        return atan2(dot(n, bu), dot(n, nu))

    def piece_twist(path):
        """(twist in degrees that brings the last ring upright, worst residual roll in degrees)."""
        fr = frames(path)
        angs = [roll_angle(f) for f in fr]
        ring_ang = angs + [angs[-1]]  # ring i uses segment i's frame, the last ring the last segment's
        n = len(path)
        end = ring_ang[-1]
        worst = max(abs(ring_ang[i] - end * i / (n - 1)) for i in range(n))
        return -math.degrees(end), math.degrees(worst)

    def folds(path, prof, twist_deg):
        """forma 0.4.6's sweep miter checks, replayed: refuse here rather than fail in forma."""
        fr = frames(path)
        n = len(path)
        rings = []
        for i, origin in enumerate(path):
            k = i if i + 1 < n else i - 1
            dr, nrm, bnm = fr[k]
            plane = None
            if 0 < i < n - 1:
                d_in = fr[i - 1][0]
                bis = add(d_in, dr)
                if 0.5 * length(bis) < 0.05:
                    raise ValueError('roll: the path turns back on itself near (%d, %d, %d)' % origin)
                if length(cross(d_in, dr)) > 1e-9:
                    plane = unit(bis)
            ang = math.radians(twist_deg) * i / max(1, n - 1)
            ct, st = cos(ang), sin(ang)
            ring = []
            for x, y in prof:
                x, y = x * ct - y * st, x * st + y * ct
                o = add(mul(nrm, x), mul(bnm, y))
                if plane is not None:
                    o = sub(o, mul(dr, dot(o, plane) / dot(dr, plane)))
                ring.append(add(origin, o))
            rings.append(ring)
        for k in range(n - 1):
            dr = fr[k][0]
            run = 1e-3 * length(sub(path[k + 1], path[k]))
            if any(dot(sub(q, p), dr) <= run for p, q in zip(rings[k], rings[k + 1])):
                raise ValueError('roll: the path turns too sharply near (%d, %d, %d) for this section; add points or '
                                 'smooth it' % tuple(path[k]))

    def roll(path, section):
        pts = [vec(q, 3, 'roll path point') for q in path]
        if not 2 <= len(pts) <= 16:
            raise ValueError('roll: give 2 to 16 path points')
        sec = section_of(section, 'roll')
        if sec[0] == 'rect':
            raise ValueError("roll: section is ('round', dia), ('round', w, h), ('super', w, h, p) or (u, v) points")
        prof = [(u, -v) for u, v in section_points(sec, 32)]  # forma's sweep binormal points down on an upright frame
        reach = max(sqrt(u * u + v * v) for u, v in prof)
        if len(pts) == 2:
            path2 = pts
        else:
            dense = catmull(pts, 64)
            seg = [length(sub(dense[i + 1], dense[i])) for i in range(len(dense) - 1)]
            turn = [0.0] * len(dense)
            for i in range(1, len(dense) - 1):
                a, b = unit(sub(dense[i], dense[i - 1])), unit(sub(dense[i + 1], dense[i]))
                turn[i] = atan2(length(cross(a, b)), dot(a, b))
                radius = 0.5 * (seg[i - 1] + seg[i]) / max(turn[i], 1e-12)
                if radius < 1.3 * reach:
                    raise ValueError('roll: the path bends tighter (radius %d mm) than the section allows (%d mm)'
                                     % (radius, 1.3 * reach + 1))
            # resample evenly in a metric of turning (4 degrees) and length (200 mm), so the spacing changes smoothly
            dm = [max(0.5 * (turn[i] + turn[i + 1]) / math.radians(4.0), seg[i] / 200.0) for i in range(len(seg))]
            total = sum(dm)
            n = max(1, int(math.ceil(total)))
            path2, acc, i = [dense[0]], 0.0, 0
            for k in range(1, n):
                target = total * k / n
                while acc + dm[i] < target:
                    acc += dm[i]
                    i += 1
                f = (target - acc) / dm[i]
                path2.append(add(dense[i], mul(sub(dense[i + 1], dense[i]), f)))
            path2.append(dense[-1])
        # on a 0.02 mm grid, so a joint (a segment's midpoint) is exact in 0.01 mm text and both end rings stay square to
        # the same direction
        path2 = [tuple(round(c / 0.02) * 0.02 for c in q) for q in path2]
        path2 = [q for k, q in enumerate(path2) if k == 0 or length(sub(q, path2[k - 1])) > 0.1]
        tol = max(0.5, min(3.0, math.degrees(1.0 / reach)))  # residual roll that moves the section's edge <= 1 mm
        for k in range(len(path2) - 1):
            if abs(unit(sub(path2[k + 1], path2[k]))[2]) > 0.85:
                raise ValueError('roll: the path is steeper than 58 degrees; use bar for an upright member')
        # pieces: as long as a linear twist keeps the section upright within tol; a piece ends at the middle of a
        # segment and the next starts there, so both end rings lie square to that one segment and coincide
        def split(tol):
            pieces = []
            a, start = 0, path2[0]
            while a < len(path2) - 1:
                best = None
                for b in range(a + 1, len(path2)):
                    seg_ = [start] + path2[a + 1:b + 1]
                    if b < len(path2) - 1:
                        seg_.append(mul(add(path2[b], path2[b + 1]), 0.5))
                    tw, worst = piece_twist(seg_)
                    if best is None or worst <= tol:
                        best = (b, seg_, tw)
                    if worst > tol:
                        break
                b, seg_, tw = best
                pieces.append((seg_, tw))
                a, start = b, seg_[-1]
            return pieces

        pieces = split(tol)
        while len(pieces) > 6 and tol < 6:  # at most 6 pieces (a build has at most 64 parts): accept more roll instead
            tol *= 1.5
            pieces = split(tol)
        if len(pieces) > 6:
            raise ValueError('roll: the path rises and turns too much for one roll; split it into two rolls')
        for seg_, tw in pieces:
            folds(seg_, prof, tw)
        out = []
        for seg_, tw in pieces:
            twist = ',twist=%s' % num(tw, 3) if abs(tw) >= 0.0005 else ''
            out.append('sweep(%s,%s%s)' % (p2(prof), p3(seg_), twist))
        return out

    # ------------------------------------------------------------------ part
    def named(name, shape, *ops):
        if not (isinstance(name, str) and name[:1].isalpha() and name.replace('_', 'a').isalnum()):
            raise ValueError('named: name must be an identifier')
        tail = ''.join(' | ' + op for op in ops)
        if isinstance(shape, str):
            note = getattr(shape, 'note', None)
            return (['# p1 ' + note % name] if note else []) + ['%s = %s%s' % (name, shape, tail)]
        shapes = list(shape)
        if len(shapes) == 1:
            return ['%s = %s%s' % (name, shapes[0], tail)]
        return ['%s_%d = %s%s' % (name, k, s, tail) for k, s in enumerate(shapes, 1)]

    # ------------------------------------------------------------------ the program
    def run(encoded):
        """The build's program (base64 of its UTF-8 source) in this module's globals, under the file name 'program'. When it
        fails after rebinding a helper's name (bar = 40, for bar in ...), the traceback is followed by a line saying so."""
        import binascii
        src = binascii.a2b_base64(encoded).decode('utf-8')
        scope = globals()
        own = (('soft_block', soft_block), ('bar', bar), ('roll', roll), ('named', named))
        try:
            exec(compile(src, 'program', 'exec'), scope)
        except Exception:
            rebound = [name for name, helper in own if scope.get(name) is not helper]
            if not rebound:
                raise
            import sys
            import traceback
            traceback.print_exc()
            sys.stderr.write('note: your program rebinds %s, predefined helper name%s; if you meant a helper, give your own '
                             'variable another name\n' % (', '.join(rebound), '' if len(rebound) == 1 else 's'))
            raise SystemExit(1)

    return soft_block, bar, roll, named, run


soft_block, bar, roll, named, _keyif_run = _keyif_prelude()
del _keyif_prelude
`;

/**
 * p2 (OC-27 §5.0f, paid run 5e548f91: three of its seven builds failed in Python on a helper call): p1 with refusals that say
 * how to fix the call, and the runner's note when a program puts a helper's list (named(), roll()) where a string goes (that
 * run's `TypeError: sequence item 2: expected str instance, list found`). Nothing else changes: every call that p1 answers with
 * text gives the same text (the note line above a part keeps its `# p1 soft_block` form, which the API reads), and every call p1
 * refuses is refused (a ValueError, its message longer). Made from p1's text by exact replacements, each found exactly once;
 * the result is pinned by its sha256 like any prelude.
 */
const P2_REPLACEMENTS: readonly (readonly [string, string])[] = [
  ['"""keyif forma helper prelude p1 (OC-27 step 2, spec 5.0c B).',
    '"""keyif forma helper prelude p2 (OC-27 step 2b, spec 5.0f: p1 whose refusals say how to fix the call).'],
  ["raise ValueError('bar: give 2 to 8 axis points')",
    "raise ValueError('bar: give 2 to 8 axis points (got %d); keep the points where the axis bends and drop the others' % len(pts))"],
  ["raise ValueError('bar: the first and last axis points coincide')",
    "raise ValueError('bar: the first and last axis points coincide; give the axis from one end of the part to the other')"],
  ["raise ValueError('bar: the axis turns back along its main direction (%s); split it into two bars' % AXES[main][1])",
    "raise ValueError('bar: the axis turns back along its main direction (%s); every point must go on one way along %s: split it '\n"
    + "                                 'into two bars that meet where it turns' % (AXES[main][1], AXES[main][1]))"],
  ["raise ValueError('bar: the axis bends tighter (radius %d mm) than the section allows (%d mm)' % (radius, 1.2 * reach + 1))",
    "raise ValueError('bar: the axis bends tighter (radius %d mm) than the section allows (%d mm); spread the points of that bend '\n"
    + "                                     'further apart, or give a thinner section' % (radius, 1.2 * reach + 1))"],
  ["raise ValueError('roll: the path turns back on itself near (%d, %d, %d)' % origin)",
    "raise ValueError('roll: the path turns back on itself near (%d, %d, %d); remove the point that doubles back' % origin)"],
  ["raise ValueError('roll: give 2 to 16 path points')",
    "raise ValueError('roll: give 2 to 16 path points (got %d); thin the path to at most 16 points, or split it into two rolls '\n"
    + "                             'that share an end point' % len(pts))"],
  ["raise ValueError('roll: the path bends tighter (radius %d mm) than the section allows (%d mm)'\n                                     % (radius, 1.3 * reach + 1))",
    "raise ValueError('roll: the path bends tighter (radius %d mm) than the section allows (%d mm); spread the points of that '\n"
    + "                                     'bend further apart, or give a smaller section' % (radius, 1.3 * reach + 1))"],
  ["raise ValueError('named: name must be an identifier')",
    "raise ValueError('named: name must be an identifier: a letter, then letters, digits or _')"],
  ["        except Exception:\n            rebound = [name for name, helper in own if scope.get(name) is not helper]\n            if not rebound:\n                raise\n",
    "        except Exception as error:\n            rebound = [name for name, helper in own if scope.get(name) is not helper]\n"
    + "            listed = isinstance(error, TypeError) and ('expected str instance, list found' in str(error)\n"
    + "                                                       or 'can only concatenate str (not \"list\")' in str(error))\n"
    + "            if not rebound and not listed:\n                raise\n"],
  ["            sys.stderr.write('note: your program rebinds %s, predefined helper name%s; if you meant a helper, give your own '\n"
    + "                             'variable another name\\n' % (', '.join(rebound), '' if len(rebound) == 1 else 's'))\n",
    "            if rebound:\n"
    + "                sys.stderr.write('note: your program rebinds %s, predefined helper name%s; if you meant a helper, give your own '\n"
    + "                                 'variable another name\\n' % (', '.join(rebound), '' if len(rebound) == 1 else 's'))\n"
    + "            if listed:\n"
    + "                sys.stderr.write('note: named() and roll() return a list (forma lines, pieces), not a string: add it to your list of '\n"
    + "                                 'lines with lines += named(...), never put it inside a string or as one item of a list\\n')\n"],
];
function p2Of(p1: string): string {
  let text = p1;
  for (const [from, to] of P2_REPLACEMENTS) {
    const at = text.indexOf(from);
    if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`prelude p2: "${from.slice(0, 60)}" is not in p1 exactly once`);
    text = text.slice(0, at) + to + text.slice(at + from.length);
  }
  return text;
}
const PRELUDE_P2 = p2Of(PRELUDE_P1);

const PRELUDE_TEXT: Readonly<Record<PhotoModelSculptPrelude, string>> = { p1: PRELUDE_P1, p2: PRELUDE_P2 };
