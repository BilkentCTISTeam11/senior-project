"""OC-11 slice 3 (T3): `replace_tube`, a damaged round tube, rod, leg or rail replaced by a clean tube fitted to the scan's own
surviving surface (docs/tasks/capture/OC-11-ai-directed-repair.md, R4 T3 and "As built: slice 3").

Definitions only. Concatenated after analyse.py, floor.py (its `floor_fit_circle`) and repair.py's definitions, and before
refine.py, whose main section calls `tube_replace` for each `replace_tube` operation; `camera_basis`, `centre` and
`ortho_scale` (refine.py's camera of the six views) are read when called. glTF coordinates (Y up) throughout.

1. Region: the boxes of at least two views at right angles are prisms through the known orthographic cameras; their
   intersection is one 3D box (+ 1 cm). No visibility ray: the faces of the tube the views do not see are in it too.
2. Fit: the box's surface is cut by planes across the tube. A seed is a cross-section whose cut points fit a circle; from it
   the tube is followed both ways along its own tangent, one cross-section every 6 mm, each fitted with a circle (Kasa, one
   trimmed refit). A section is *kept* when its fit is tight (rms <= the slice limit), its radius agrees with the tube's and
   its points go round the centre (>= 7 of 12 sectors). Following stops at the box, or after a run of unkept sections longer
   than the bridge limit; unkept sections after the last kept one at either end are dropped. So the replaced span runs
   strictly from the first kept section to the last: a tube is never extended beyond surviving geometry and no path is
   invented beyond what the scan's kept sections and their tangents give (rule 19).
3. Shape: the radius is the kept sections' median, or a straight taper when one fits clearly better (at most one taper);
   the centreline is the kept centres (averaged with their kept neighbours) and, across an unkept run, a cubic Hermite curve
   between the kept ends with their own tangents.
4. Replace: whole source faces whose centre lies in the box, within the span and within the tube's envelope around the
   centreline are deleted; loose fragments that this leaves inside the box go too. The deletion must open exactly two new
   boundary loops, one round each end of the span (otherwise CUT_NOT_CLEAN). A swept tube (24 sides, a ring every 6 mm,
   parallel-transported frames) is built between them and joined to each loop by a zipper band through the loop's exact
   vertices, so the result stays as closed as the input. Material: `metal_chrome` from our list when the operation says the
   cited frames show chrome (rule 33 b), otherwise the median texel colour of the tube's own kept sections.
5. Measured (the step checks in refine-checks.ts decide; this file refuses the same limits per operation so that one bad
   operation does not cost the step): kept sections, fit rms, radius spread, coverage, bridged and unsupported length,
   envelope share (new tube vertices inside the old surface or within the tolerance of it, where old surface existed),
   join steps (median radial mismatch between a cut loop and the new tube), crossings with the kept surface, kept faces left
   inside the new tube, faces removed outside the region (always 0 by construction, measured)."""

TUBE_LIMITS = (report.get('refine') or {}).get('tubeLimits') or {}
TUBE_STEP = 0.006
TUBE_SLAB = 0.0035
TUBE_SIDES = 24
TUBE_RING_SPACING = 0.006
TUBE_REGION_MARGIN = 0.01
TUBE_SEED_SAMPLES = 160
TUBE_SEED_REACH = 0.035
TUBE_SEED_TRIES = 6
TUBE_MIN_POINTS = 8
TUBE_SECTORS = 12
TUBE_MIN_SECTORS = 7
TUBE_TRIM = 0.005
TUBE_RADIUS_AGREE = 0.25
TUBE_RADIUS_AGREE_FINAL = 0.2
# A span is split at most this many times where the tube turns out fused with another part.
TUBE_MAX_SPLITS = 3
TUBE_TAPER_MIN = 0.0015
TUBE_SMOOTH = 2
TUBE_FRAGMENT_SHARE = 0.01
TUBE_JOIN_SLACK = 0.002
# Sections followed each way at most (a closed ring of tube would otherwise be followed round and round).
TUBE_MAX_SECTIONS = 400

def tube_limit(name, default):
    value = TUBE_LIMITS.get(name)
    return float(value) if isinstance(value, (int, float)) else default

# The limits (metres, shares, degrees). The worker sends its own (refine-checks.ts `TUBE_LIMITS`, the one source of truth,
# which the step checks apply again to what this file measured); these defaults are the same numbers.
TUBE_DEFAULTS = dict(sliceRms=0.0025, fitRms=0.003, radiusSpread=0.003, minCoverage=0.4, maxBridge=0.15, maxGap=0.06,
                     maxBridgeTurn=60.0, minRadius=0.004, maxRadius=0.04, envelopeTol=0.004, minEnvelopeShare=0.95,
                     joinStep=0.003, maxRemovalShare=0.25, twinRadius=0.002, twinShare=0.2)
TUBE_RULES = {name: tube_limit(name, value) for name, value in TUBE_DEFAULTS.items()}

def tube_region_box(regions):
    """The 3D box where the views' prisms meet, or None when the views do not pin all three axes."""
    lo = [-math.inf] * 3
    hi = [math.inf] * 3
    pinned = set()
    for region in regions:
        _backward, right, image_up = camera_basis(region['view'])
        x0, y0, x1, y1 = region['box']
        for vector, a0, a1 in ((right, x0 - 0.5, x1 - 0.5), (image_up, 0.5 - y1, 0.5 - y0)):
            axis = max(range(3), key=lambda i: abs(vector[i]))
            sign = 1.0 if vector[axis] > 0 else -1.0
            p, q = sorted((centre[axis] + sign * a0 * ortho_scale, centre[axis] + sign * a1 * ortho_scale))
            lo[axis] = max(lo[axis], p)
            hi[axis] = min(hi[axis], q)
            pinned.add(axis)
    if len(pinned) < 3 or any(lo[a] >= hi[a] for a in range(3)):
        return None
    return [lo[a] - TUBE_REGION_MARGIN for a in range(3)], [hi[a] + TUBE_REGION_MARGIN for a in range(3)]

def tube_inside(point, box, margin=0.0):
    lo, hi = box
    return all(lo[a] - margin <= point[a] <= hi[a] + margin for a in range(3))

def tube_basis(axis):
    helper = Vector((1, 0, 0)) if abs(axis.x) < 0.9 else Vector((0, 1, 0))
    u = axis.cross(helper).normalized()
    return u, axis.cross(u).normalized()

class TubeSurface:
    """The box's triangles of the welded copy, searchable by centre, cut by planes across the tube."""
    def __init__(self, bm, box):
        self.triangles = []
        reach = 0.0
        for face in bm.faces:
            if len(face.verts) < 3:
                continue
            middle = face.calc_center_median()
            if not tube_inside(middle, box, 0.02):
                continue
            points = [v.co.copy() for v in face.verts]
            for k in range(1, len(points) - 1):
                tri = (points[0], points[k], points[k + 1])
                self.triangles.append(tri)
                reach = max(reach, max((p - middle).length for p in tri))
        self.reach = reach
        self.tree = KDTree(max(1, len(self.triangles)))
        for i, tri in enumerate(self.triangles):
            self.tree.insert((tri[0] + tri[1] + tri[2]) / 3, i)
        self.tree.balance()

    def section(self, origin, axis, reach):
        """Points where the plane through `origin` across `axis` cuts the surface within `reach` of origin: (u, v) pairs."""
        u, v = tube_basis(axis)
        points = []
        for _co, index, _d in self.tree.find_range(origin, reach + self.reach):
            tri = self.triangles[index]
            d = [(p - origin).dot(axis) for p in tri]
            for a, b in ((0, 1), (1, 2), (2, 0)):
                if (d[a] < 0) != (d[b] < 0) and abs(d[a] - d[b]) > EPS * EPS:
                    t = d[a] / (d[a] - d[b])
                    q = tri[a].lerp(tri[b], t) - origin
                    if q.length <= reach:
                        points.append((q.dot(u), q.dot(v)))
        return points, u, v

def tube_circle(points, reach):
    """A circle through the section's points (one trimmed refit), with its rms and how many of 12 sectors it covers."""
    if len(points) < TUBE_MIN_POINTS:
        return None
    fit = floor_fit_circle(points)
    if not fit:
        return None
    cs, ch, r, rms = fit
    trimmed = [(s, h) for s, h in points if abs(math.hypot(s - cs, h - ch) - r) <= max(TUBE_TRIM, 2 * rms)]
    if len(trimmed) >= max(TUBE_MIN_POINTS, 0.75 * len(points)) and len(trimmed) < len(points):
        refit = floor_fit_circle(trimmed)
        if refit:
            cs, ch, r, _rms = refit
    rms = math.sqrt(sum((math.hypot(s - cs, h - ch) - r) ** 2 for s, h in points) / len(points))
    sectors = {int(((math.atan2(h - ch, s - cs) + math.pi) / (2 * math.pi)) * TUBE_SECTORS) % TUBE_SECTORS for s, h in points}
    if r > reach:
        return None
    return cs, ch, r, rms, len(sectors)

def tube_reach(radius):
    return max(2.2 * radius, radius + 0.012)

def tube_fit_at(surface, origin, axis, radius):
    """The section across `axis` at `origin`: (centre, radius, rms, sectors, points) or (None, points)."""
    reach = tube_reach(radius) if radius else TUBE_SEED_REACH
    points, u, v = surface.section(origin, axis, reach)
    fit = tube_circle(points, reach)
    if not fit:
        return None, len(points)
    cs, ch, r, rms, sectors = fit
    return (origin + u * cs + v * ch, r, rms, sectors, len(points)), len(points)

def tube_good(fit, radius, limits):
    _c, r, rms, sectors, _n = fit
    if rms > limits['sliceRms'] or sectors < TUBE_MIN_SECTORS or not limits['minRadius'] <= r <= limits['maxRadius']:
        return False
    return radius is None or abs(r - radius) <= max(0.002, TUBE_RADIUS_AGREE * radius)

def tube_seeds(surface, box, limits):
    """Kept cross-sections to start from, best first: the local axis at sample points (PCA of the triangle centres within
    3 cm), the section through the point across it, then the axis refined from two sections either side."""
    count = len(surface.triangles)
    if count == 0:
        return []
    centres = [(t[0] + t[1] + t[2]) / 3 for t in surface.triangles]
    step = max(1, count // TUBE_SEED_SAMPLES)
    seeds = []
    for index in range(0, count, step):
        p = centres[index]
        if not tube_inside(p, box):
            continue
        near = [centres[i] for _co, i, _d in surface.tree.find_range(p, 0.03)]
        if len(near) < 6:
            continue
        mean = sum(near, Vector()) / len(near)
        cov = Matrix(((0.0,) * 3,) * 3)
        for q in near:
            d = q - mean
            for a in range(3):
                for b in range(3):
                    cov[a][b] += d[a] * d[b]
        axis = Vector((1.0, 1.0, 1.0)).normalized()
        for _ in range(30):
            nxt = cov @ axis
            if nxt.length <= EPS * EPS:
                break
            axis = nxt.normalized()
        fit, _n = tube_fit_at(surface, p, axis, None)
        if not fit or not tube_good(fit, None, limits):
            continue
        c = fit[0]
        ahead, _ = tube_fit_at(surface, c + axis * TUBE_STEP, axis, fit[1])
        behind, _ = tube_fit_at(surface, c - axis * TUBE_STEP, axis, fit[1])
        if ahead and behind and tube_good(ahead, fit[1], limits) and tube_good(behind, fit[1], limits):
            refined = (ahead[0] - behind[0])
            if refined.length > EPS:
                axis = refined.normalized() if refined.dot(axis) > 0 else -refined.normalized()
                again, _ = tube_fit_at(surface, c, axis, fit[1])
                if again and tube_good(again, fit[1], limits):
                    fit = again
        seeds.append((fit[2] / max(fit[1], EPS), -fit[3], fit, axis))
    seeds.sort(key=lambda s: (s[0], s[1]))
    return [(fit, axis) for _score, _sectors, fit, axis in seeds]

def tube_follow(surface, box, fit, axis, limits):
    """Sections from the seed both ways, in order along the tube: dicts (point, radius, rms, kept, supported)."""
    seed = dict(point=fit[0], radius=fit[1], rms=fit[2], kept=True, supported=True)
    sides = []
    # Unkept sections dropped after the last kept one at either end (damage with no kept tube beyond it), per direction.
    trimmed = []
    for direction in (1.0, -1.0):
        trimmed.append(0)
        c = fit[0].copy()
        t = axis * direction
        radii = [fit[1]]
        run = []
        misses = 0.0
        while len(run) < TUBE_MAX_SECTIONS:
            predicted = c + t * TUBE_STEP
            if not tube_inside(predicted, box):
                break
            radius = sorted(radii)[len(radii) // 2]
            found, points = tube_fit_at(surface, predicted, t, radius)
            if found and tube_good(found, radius, limits) and (found[0] - predicted).length <= radius:
                chord = found[0] - c
                if chord.length > EPS:
                    t = (t + chord.normalized()).normalized()
                c = found[0]
                radii.append(found[1])
                run.append(dict(point=found[0], radius=found[1], rms=found[2], kept=True, supported=True))
                misses = 0.0
            else:
                c = predicted
                misses += TUBE_STEP
                run.append(dict(point=predicted, radius=radius, rms=found[2] if found else None, kept=False,
                                supported=points >= TUBE_MIN_POINTS))
                if misses > limits['maxBridge']:
                    break
        while run and not run[-1]['kept']:
            run.pop()
            trimmed[-1] += 1
        sides.append(run)
    # In order along the tube: the -1 side reversed, the seed, the +1 side; trimmed as (start, end) of that order.
    return list(reversed(sides[1])) + [seed] + sides[0], (trimmed[1], trimmed[0])

def tube_reclassify(sections, limits):
    """After following: the tube's radius is the median of its best-fitting half of kept sections, and a kept section whose
    radius disagrees with it by more than max(2 mm, 20 %) is unkept after all (following agrees with a running median, which
    a long swollen stretch can drag along)."""
    kept = sorted((s for s in sections if s['kept']), key=lambda s: s['rms'])
    best = kept[:max(1, (len(kept) + 1) // 2)]
    reference = sorted(s['radius'] for s in best)[len(best) // 2]
    for s in sections:
        if s['kept'] and abs(s['radius'] - reference) > max(0.002, TUBE_RADIUS_AGREE_FINAL * reference):
            s['kept'] = False
    # A kept section alone between unkept ones has no direction of its own to bridge from: it is not an end to trust.
    for i, s in enumerate(sections):
        if s['kept'] and not (i > 0 and sections[i - 1]['kept']) and not (i + 1 < len(sections) and sections[i + 1]['kept']):
            s['kept'] = False
    return reference

def tube_spans(sections, breaks, limits):
    """The runs of sections between breaks (indices of sections that end a span: an unkept run longer than the bridge limit,
    or one where the tube is fused with another part), each trimmed to its kept ends: [(first index, last index)]."""
    spans = []
    start = 0
    bounds = sorted(set(breaks)) + [len(sections)]
    for stop in bounds:
        part = [i for i in range(start, min(stop, len(sections))) if sections[i]['kept']]
        if part:
            spans.append((part[0], part[-1]))
        start = stop + 1
    return spans

def tube_long_runs(sections, limits):
    """Indices of the unkept sections in runs longer than the bridge limit (they end a span, never bridged)."""
    out = []
    i = 0
    while i < len(sections):
        if sections[i]['kept']:
            i += 1
            continue
        j = i
        while j < len(sections) and not sections[j]['kept']:
            j += 1
        if (j - i) * TUBE_STEP > limits['maxBridge']:
            out.extend(range(i, j))
        i = j
    return out

def tube_hermite(p0, p1, t0, t1, u):
    h00 = 2 * u ** 3 - 3 * u ** 2 + 1
    h10 = u ** 3 - 2 * u ** 2 + u
    h01 = -2 * u ** 3 + 3 * u ** 2
    h11 = u ** 3 - u ** 2
    return p0 * h00 + t0 * h10 + p1 * h01 + t1 * h11

def tube_shape(sections, limits):
    """The fitted tube from the sections, or (None, code, numbers)."""
    kept = [i for i, s in enumerate(sections) if s['kept']]
    numbers = dict(slices=len(sections), kept=len(kept))
    if len(kept) < 4:
        return None, 'NO_GOOD_ENDS', numbers
    s_at = [0.0]
    for a, b in zip(sections, sections[1:]):
        s_at.append(s_at[-1] + (b['point'] - a['point']).length)
    length = s_at[-1]
    numbers['length'] = length
    numbers['coverage'] = min(1.0, len(kept) * TUBE_STEP / max(length + TUBE_STEP, EPS))
    rms_kept = math.sqrt(sum(sections[i]['rms'] ** 2 for i in kept) / len(kept))
    numbers['rmsKept'] = rms_kept
    radii = [sections[i]['radius'] for i in kept]
    xs = [s_at[i] for i in kept]
    mean_x = sum(xs) / len(xs)
    mean_r = sum(radii) / len(radii)
    sxx = sum((x - mean_x) ** 2 for x in xs)
    slope = sum((x - mean_x) * (r - mean_r) for x, r in zip(xs, radii)) / sxx if sxx > EPS * EPS else 0.0
    median = sorted(radii)[len(radii) // 2]
    flat_res = [r - median for r in radii]
    taper_res = [r - (mean_r + slope * (x - mean_x)) for x, r in zip(xs, radii)]
    def spread(values):
        ordered = sorted(values)
        return ordered[int(0.9 * (len(ordered) - 1))] - ordered[int(0.1 * (len(ordered) - 1))]
    tapered = abs(slope) * length >= TUBE_TAPER_MIN and spread(taper_res) < 0.8 * spread(flat_res)
    numbers['radius'] = median if not tapered else mean_r
    numbers['taper'] = slope if tapered else 0.0
    numbers['radiusSpread'] = spread(taper_res if tapered else flat_res)
    radius_at = (lambda x: mean_r + slope * (x - mean_x)) if tapered else (lambda _x: median)
    # Bridged (unkept) and unsupported (no surface at all) lengths.
    bridged = 0.0
    gap = 0.0
    bridges = 0
    for i in range(1, len(sections)):
        if not sections[i]['kept'] or not sections[i - 1]['kept']:
            seg = s_at[i] - s_at[i - 1]
            bridged += seg
            if not sections[i]['supported'] or not sections[i - 1]['supported']:
                gap += seg
        if sections[i]['kept'] and not sections[i - 1]['kept']:
            bridges += 1
    numbers.update(bridged=bridged, gap=gap, bridges=bridges)
    if rms_kept > limits['fitRms'] or numbers['radiusSpread'] > limits['radiusSpread']:
        return None, 'FIT_TOO_NOISY', numbers
    if numbers['coverage'] < limits['minCoverage']:
        return None, 'COVERAGE_TOO_LOW', numbers
    if gap > limits['maxGap']:
        return None, 'GAP_TOO_LONG', numbers
    # Centreline: kept centres averaged with their kept neighbours; unkept runs bridged by Hermite between kept ends.
    points = [s['point'].copy() for s in sections]
    for i in kept:
        # A symmetric window of kept neighbours (both sides or neither), so the ends of a short kept run stay its ends.
        window = [sections[i]['point']]
        for d in range(1, TUBE_SMOOTH + 1):
            if i - d < 0 or i + d >= len(sections) or not (sections[i - d]['kept'] and sections[i + d]['kept']):
                break
            window += [sections[i - d]['point'], sections[i + d]['point']]
        points[i] = sum(window, Vector()) / len(window)
    def tangent(i, direction):
        """The unit tangent (along increasing s) at kept section i from its kept neighbours on the side `direction` points
        away from (-1: the run before i, +1: the run after it), or None when it has no kept neighbour there."""
        back = [j for j in (i - 2 * direction, i - direction) if 0 <= j < len(sections) and sections[j]['kept']]
        if (i - direction) not in back:
            return None
        vector = (points[i] - points[back[0]]) * direction
        return vector.normalized() if vector.length > EPS else None
    i = 0
    while i < len(sections):
        if sections[i]['kept']:
            i += 1
            continue
        a = i - 1
        b = i
        while not sections[b]['kept']:
            b += 1
        # The kept end before the run looks back along its own run; the one after it looks ahead along its own.
        ta = tangent(a, 1)
        tb = tangent(b, -1)
        chord = points[b] - points[a]
        if ta is None or tb is None or chord.length <= EPS:
            return None, 'NO_GOOD_ENDS', numbers
        if ta.angle(chord) > math.radians(limits['maxBridgeTurn']) or tb.angle(chord) > math.radians(limits['maxBridgeTurn']):
            return None, 'BRIDGE_BENT', numbers
        for k in range(a + 1, b):
            u = (s_at[k] - s_at[a]) / max(s_at[b] - s_at[a], EPS)
            points[k] = tube_hermite(points[a], points[b], ta * chord.length, tb * chord.length, u)
        i = b
    return dict(points=points, s=s_at, radius_at=radius_at, kept=[s['kept'] for s in sections],
                supported=[s['supported'] for s in sections]), None, numbers

def tube_nearest(shape, point):
    """(arc length, distance, index of the segment) of the centreline point nearest to `point`."""
    best = (None, math.inf, 0)
    points = shape['points']
    for k in range(len(points) - 1):
        a, b = points[k], points[k + 1]
        ab = b - a
        t = 0.0 if ab.length_squared <= EPS * EPS else max(0.0, min(1.0, (point - a).dot(ab) / ab.length_squared))
        d = (point - a.lerp(b, t)).length
        if d < best[1]:
            best = (shape['s'][k] + t * ab.length, d, k)
    return best

def tube_envelope(shape, k, radius):
    """How far from the centreline the old tube's surface may lie at segment k: tight where both ends were kept, the whole
    section's reach across an unkept run (a blob)."""
    if shape['kept'][k] and shape['kept'][min(k + 1, len(shape['kept']) - 1)]:
        return radius + max(0.004, 0.35 * radius)
    return tube_reach(radius)

def tube_frames(points):
    """Unit tangents and parallel-transported normals along a polyline."""
    tangents = []
    for k in range(len(points)):
        a = points[max(0, k - 1)]
        b = points[min(len(points) - 1, k + 1)]
        tangents.append((b - a).normalized())
    normals = [tube_basis(tangents[0])[0]]
    for k in range(1, len(points)):
        n = normals[-1] - tangents[k] * normals[-1].dot(tangents[k])
        normals.append(n.normalized() if n.length > EPS else tube_basis(tangents[k])[0])
    return tangents, normals

def tube_resample(shape, s0, s1):
    """Centreline points and radii from arc length s0 to s1, about one ring spacing apart."""
    count = max(2, int(math.ceil((s1 - s0) / TUBE_RING_SPACING)) + 1)
    out = []
    for j in range(count):
        s = s0 + (s1 - s0) * j / (count - 1)
        k = 0
        while k < len(shape['s']) - 2 and shape['s'][k + 1] < s:
            k += 1
        seg = shape['s'][k + 1] - shape['s'][k]
        t = 0.0 if seg <= EPS else max(0.0, min(1.0, (s - shape['s'][k]) / seg))
        out.append((shape['points'][k].lerp(shape['points'][k + 1], t), shape['radius_at'](s)))
    return out

def tube_angles(ring, middle, tangent, normal):
    binormal = tangent.cross(normal)
    return [math.atan2((p - middle).dot(binormal), (p - middle).dot(normal)) for p in ring]

def tube_zipper(patch, add, loop_ids, loop_angles, ring_ids, ring_angles, loop_first):
    """Triangles between a cut loop and a tube ring, both in increasing angle. `loop_first`: the loop lies before the ring
    along the tube (the start end); otherwise after it (the far end)."""
    n, m = len(loop_ids), len(ring_ids)
    # The loop's angles unwrapped step by step (a cut through a scan's triangles may step back a little; the merge follows
    # their running maximum), the ring's from the vertex nearest the loop's first.
    base = loop_angles[0]
    la = [base]
    for i in range(1, n + 1):
        la.append(la[-1] + math.remainder(loop_angles[i % n] - loop_angles[i - 1], 2 * math.pi))
    for i in range(1, n + 1):
        la[i] = max(la[i], la[i - 1])
    lv = [loop_ids[i % n] for i in range(n + 1)]
    j0 = min(range(m), key=lambda j: abs(math.remainder(ring_angles[j] - base, 2 * math.pi)))
    ra = [base + math.remainder(ring_angles[j0] - base, 2 * math.pi)]
    for j in range(1, m + 1):
        ra.append(ra[-1] + 2 * math.pi / m)
    rv = [ring_ids[(j0 + j) % m] for j in range(m + 1)]
    i = j = 0
    while i < n or j < m:
        advance_loop = j == m or (i < n and la[i + 1] <= ra[j + 1])
        if loop_first:
            if advance_loop:
                add((lv[i], lv[i + 1], rv[j])); i += 1
            else:
                add((lv[i], rv[j + 1], rv[j])); j += 1
        else:
            if advance_loop:
                add((rv[j], lv[i + 1], lv[i])); i += 1
            else:
                add((rv[j], rv[j + 1], lv[i])); j += 1

TUBE_BACKSTEP = 0.35

def tube_monotone(angles, increasing):
    """The loop goes once round the tube in the given sense; a step back of up to 0.35 rad (a jagged cut through a scan's
    triangles) is allowed, a loop that turns back further or goes round other than once is not."""
    steps = [math.remainder(angles[(i + 1) % len(angles)] - angles[i], 2 * math.pi) for i in range(len(angles))]
    if not increasing:
        steps = [-s for s in steps]
    return all(s > -TUBE_BACKSTEP for s in steps) and abs(sum(steps) - 2 * math.pi) < 0.5

def tube_inside_old(tree, point, tolerance):
    """Within `tolerance` of the old surface, or inside it (odd number of crossings along +X)."""
    hit = tree.find_nearest(point)
    if hit[0] is not None and hit[3] <= tolerance:
        return True
    crossings = 0
    origin = point.copy()
    direction = Vector((1.0, 0.0, 0.0))
    for _ in range(64):
        found = tree.ray_cast(origin, direction)
        if found[0] is None:
            break
        crossings += 1
        origin = found[0] + direction * 1e-5
    return crossings % 2 == 1

def tube_chrome_material():
    material = bpy.data.materials.new('metal_chrome_refine')
    material.use_nodes = True
    shader = next(n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Base Color'].default_value = (0.8, 0.8, 0.8, 1.0)
    shader.inputs['Metallic'].default_value = 1.0
    shader.inputs['Roughness'].default_value = 0.08
    material.diffuse_color = (0.8, 0.8, 0.8, 1.0)
    return material

def tube_colour(bm, faces):
    """Median texel colour of the tube's own kept-section faces (linear), or None."""
    samples = [c for c in (face_colour(bm, f.index) for f in faces[::max(1, len(faces) // 400)]) if c is not None]
    if not samples:
        return None
    return Vector([sorted(c[a] for c in samples)[len(samples) // 2] for a in range(3)])

def tube_components(bm, alive):
    """Edge-connected groups of the faces in `alive` (welded indices)."""
    bm.faces.ensure_lookup_table()
    seen = set()
    groups = []
    for start in alive:
        if start in seen:
            continue
        seen.add(start)
        group = [start]
        stack = [start]
        while stack:
            face = bm.faces[stack.pop()]
            for edge in face.edges:
                for other in edge.link_faces:
                    if other.index in alive and other.index not in seen:
                        seen.add(other.index); group.append(other.index); stack.append(other.index)
        groups.append(group)
    return groups

def tube_fragments(bm, doomed, box, total_area):
    """Loose fragments the deletion leaves inside the box go with it (blob remains that no longer touch anything): a group of
    kept faces next to the cut, wholly inside the box, at most 1 % of the surface. Adds them to `doomed`; returns how many."""
    near = set()
    for index in doomed:
        for edge in bm.faces[index].edges:
            for other in edge.link_faces:
                if other.index not in doomed:
                    near.add(other.index)
    fragments = 0
    whole = {f.index for f in bm.faces if f.index not in doomed}
    for group in tube_components(bm, whole):
        if not any(i in near for i in group):
            continue
        if all(tube_inside(bm.faces[i].calc_center_median(), box) for i in group) and sum(bm.faces[i].calc_area() for i in group) <= TUBE_FRAGMENT_SHARE * total_area:
            doomed.update(group)
            fragments += 1
    return fragments

def tube_new_loops(bm, doomed):
    """Boundary loops of the welded copy without `doomed` faces that pass along a deleted face (the cut), as vertex lists in
    the order a new surface must traverse them (opposite to the kept faces), or None when one is not a simple loop."""
    bm.faces.ensure_lookup_table()
    def kept_faces(edge):
        return [f for f in edge.link_faces if f.index not in doomed]
    cut_edges = set()
    for index in doomed:
        for edge in bm.faces[index].edges:
            if len(kept_faces(edge)) == 1:
                cut_edges.add(edge)
    adjacency = {}
    for edge in cut_edges:
        for v in edge.verts:
            adjacency.setdefault(v.index, []).append(edge)
    if any(len(edges) != 2 for edges in adjacency.values()):
        return None
    loops = []
    remaining = set(cut_edges)
    while remaining:
        first = next(iter(remaining))
        face = kept_faces(first)[0]
        # The kept face traverses its edge a -> b; a new surface goes b -> a, so the loop is walked against the kept faces.
        a, b = None, None
        for loop in face.loops:
            if loop.edge == first:
                a, b = loop.vert, loop.link_loop_next.vert
        if a is None:
            return None
        ring = [b, a]
        remaining.discard(first)
        current, edge = a, first
        while True:
            nxt = [e for e in adjacency[current.index] if e != edge]
            if not nxt:
                return None
            edge = nxt[0]
            other = edge.other_vert(current)
            if edge not in remaining:
                if other == ring[0]:
                    break
                return None
            remaining.discard(edge)
            # Every edge must be traversed by its kept face the other way round (consistent winding).
            kept = kept_faces(edge)[0]
            forward = any(l.edge == edge and l.vert == other and l.link_loop_next.vert == current for l in kept.loops)
            if not forward:
                return None
            if other == ring[0]:
                break
            ring.append(other)
            current = other
        loops.append(ring)
    return loops

def tube_replace(bm, operation, total_area, limits):
    """One `replace_tube`: (result fields, Patch or None, doomed welded face indices). Refusals leave the model unchanged."""
    out = dict(fit=None)
    regions = [r for r in operation.get('regions', []) if r.get('view') in VIEW_DIRECTIONS]
    box = tube_region_box(regions)
    if box is None:
        return 'REGION_NOT_3D', out, None, set()
    if CLOSED_SIDE and (CLOSED_SIDE in [r['view'] for r in regions] or on_suspect_side(Vector([(box[0][a] + box[1][a]) / 2 for a in range(3)]))):
        return 'ON_SUSPECT_SIDE', out, None, set()
    surface = TubeSurface(bm, box)
    seeds = tube_seeds(surface, box, limits)
    if not seeds:
        return 'NOT_TUBULAR', out, None, set()
    best = None
    for fit, axis in seeds[:TUBE_SEED_TRIES]:
        sections, trimmed = tube_follow(surface, box, fit, axis, limits)
        count = sum(1 for s in sections if s['kept'])
        if best is None or count > best[0]:
            best = (count, sections, trimmed)
    _count, sections, trimmed = best
    reference = tube_reclassify(sections, limits)
    long_runs = set(tube_long_runs(sections, limits))
    fused = set()
    splits = 0
    while True:
        spans = tube_spans(sections, long_runs | fused, limits)
        if not spans:
            out['fit'] = dict(slices=len(sections), kept=0, trimmed=sum(trimmed), splits=splits, reference=reference)
            return 'NO_GOOD_ENDS', out, None, set()
        first, last = max(spans, key=lambda sp: sum(1 for i in range(sp[0], sp[1] + 1) if sections[i]['kept']))
        shape, code, numbers = tube_shape(sections[first:last + 1], limits)
        numbers.update(trimmed=sum(trimmed), splits=splits, reference=reference)
        out['fit'] = numbers
        if shape is None:
            return code, out, None, set()
        # Damage next to the span with no kept tube beyond it (a blob up to the tube's free end, a swollen stretch too long
        # to bridge) is never replaced, and replacing only the sound stretch next to it would not touch it. A place where the
        # tube is fused with another part ends a span as a join does; it is not damage of this kind.
        before = [i for i in range(first) if not sections[i]['kept'] and i not in fused]
        after = [i for i in range(last + 1, len(sections)) if not sections[i]['kept'] and i not in fused]
        at_start = all(not sections[i]['kept'] or i in fused for i in range(first)) and trimmed[0] > 0
        at_end = all(not sections[i]['kept'] or i in fused for i in range(last + 1, len(sections))) and trimmed[1] > 0
        adjacent = (first - 1 in before) or (last + 1 in after) or at_start or at_end
        if numbers['bridges'] == 0 and adjacent:
            return 'NO_GOOD_ENDS', out, None, set()
        s_first, s_last = shape['s'][0], shape['s'][-1]
        # The faces of the tube's span: in the box, between the end sections, within the envelope.
        bm.faces.ensure_lookup_table()
        doomed = set()
        for face in bm.faces:
            middle = face.calc_center_median()
            if not tube_inside(middle, box):
                continue
            s, d, k = tube_nearest(shape, middle)
            if s is None or s <= s_first + EPS or s >= s_last - EPS:
                continue
            if d <= tube_envelope(shape, k, shape['radius_at'](s)):
                doomed.add(face.index)
        if not doomed:
            return 'NO_TARGET', out, None, set()
        numbers['fragments'] = tube_fragments(bm, doomed, box, total_area)
        loops = tube_new_loops(bm, doomed)
        if loops is None or len(loops) <= 2 or splits >= TUBE_MAX_SPLITS:
            break
        # More than the two end loops: where an extra loop lies on an unkept run, the tube is fused with another part there
        # (its cross-sections took in that part's surface). The span is split there and the longest kept stretch is tried.
        ends = [shape['points'][0], shape['points'][-1]]
        new_breaks = set()
        for ring in loops:
            middle = sum((v.co for v in ring), Vector()) / len(ring)
            if min((middle - e).length for e in ends) <= shape['radius_at'](s_first) + 0.01:
                continue
            _s, _d, k = tube_nearest(shape, middle)
            if shape['kept'][k] and shape['kept'][min(k + 1, len(shape['kept']) - 1)]:
                continue
            # The whole unkept run around that section, in the indices of `sections`.
            a = b = first + k
            if sections[a]['kept']:
                a = b = first + k + 1
            while a - 1 >= 0 and not sections[a - 1]['kept']:
                a -= 1
            while b + 1 < len(sections) and not sections[b + 1]['kept']:
                b += 1
            new_breaks.update(range(a, b + 1))
        if not new_breaks - fused:
            break
        fused |= new_breaks
        splits += 1
    numbers['splits'] = splits
    removed_area = sum(bm.faces[i].calc_area() for i in doomed)
    numbers['removedArea'] = removed_area
    numbers['removedFaces'] = len(doomed)
    numbers['removedOutsideRegion'] = sum(1 for i in doomed if not tube_inside(bm.faces[i].calc_center_median(), box, 0.02))
    removed_points = [v.co for i in doomed for v in bm.faces[i].verts]
    numbers['removedExtent'] = dict(min=[round(min(p[a] for p in removed_points), 5) for a in range(3)],
                                    max=[round(max(p[a] for p in removed_points), 5) for a in range(3)])
    if removed_area > limits['maxRemovalShare'] * total_area:
        return 'REMOVAL_TOO_LARGE', out, None, set()
    loops = tube_new_loops(bm, doomed)
    if loops is None or len(loops) != 2:
        numbers['cutLoops'] = -1 if loops is None else len(loops)
        return 'CUT_NOT_CLEAN', out, None, set()
    numbers['cutLoops'] = 2
    ends = [shape['points'][0], shape['points'][-1]]
    tangents, _normals = tube_frames(shape['points'])
    end_tangents = [tangents[0], tangents[-1]]
    assigned = [None, None]
    for ring in loops:
        middle = sum((v.co for v in ring), Vector()) / len(ring)
        which = 0 if (middle - ends[0]).length <= (middle - ends[1]).length else 1
        if assigned[which] is not None or (middle - ends[which]).length > shape['radius_at'](s_first if which == 0 else s_last) + 0.01:
            return 'CUT_NOT_CLEAN', out, None, set()
        assigned[which] = ring
    # Where the body of the new tube starts and ends: just past the cut loops' furthest vertex along the tube.
    start_offset = max((v.co - ends[0]).dot(end_tangents[0]) for v in assigned[0]) + TUBE_JOIN_SLACK
    end_offset = max((ends[1] - v.co).dot(end_tangents[1]) for v in assigned[1]) + TUBE_JOIN_SLACK
    s0 = s_first + max(0.0, start_offset)
    s1 = s_last - max(0.0, end_offset)
    if s1 - s0 < 2 * TUBE_RING_SPACING:
        return 'TOO_SHORT', out, None, set()
    samples = tube_resample(shape, s0, s1)
    centres = [p for p, _r in samples]
    tangents, normals = tube_frames(centres)
    patch = Patch()
    add = triangle_adder(patch)
    rings = []
    ring_angles = [2 * math.pi * j / TUBE_SIDES for j in range(TUBE_SIDES)]
    for (p, r), t, n in zip(samples, tangents, normals):
        b = t.cross(n)
        rings.append([patch.vertex(p + (n * math.cos(a) + b * math.sin(a)) * r) for a in ring_angles])
    body_start = len(patch.triangles)
    for k in range(len(rings) - 1):
        for j in range(TUBE_SIDES):
            jn = (j + 1) % TUBE_SIDES
            add((rings[k][j], rings[k][jn], rings[k + 1][jn]))
            add((rings[k][j], rings[k + 1][jn], rings[k + 1][j]))
    body_end = len(patch.triangles)
    # Zippers: the start loop must go round the tube with increasing angle, the far one with decreasing (outward faces).
    joins = []
    for which, ring_index, loop_first in ((0, 0, True), (1, len(rings) - 1, False)):
        loop = assigned[which]
        middle, tangent, normal = centres[ring_index], tangents[ring_index], normals[ring_index]
        angles = tube_angles([v.co for v in loop], middle, tangent, normal)
        if not tube_monotone(angles, loop_first):
            return 'LOOP_WINDING', out, None, set()
        ids = [patch.vertex(v.co) for v in loop]
        if not loop_first:
            ids, angles = ids[::-1], angles[::-1]
        tube_zipper(patch, add, ids, angles, rings[ring_index], ring_angles, loop_first)
        radius = samples[ring_index][1]
        axis_point = ends[which]
        radial = []
        for v in loop:
            offset = v.co - axis_point
            radial.append(abs((offset - end_tangents[which] * offset.dot(end_tangents[which])).length - radius))
        radial.sort()
        joins.append(dict(step=radial[len(radial) // 2], max=radial[-1], vertices=len(loop)))
    numbers['joins'] = joins
    if any(j['step'] > limits['joinStep'] for j in joins):
        return 'JOIN_MISMATCH', out, None, set()
    # Kept surface: nothing of it may lie inside the new tube, and the new tube may cross none of it.
    kept_ids = [f.index for f in bm.faces if f.index not in doomed]
    bm.verts.ensure_lookup_table()
    kept_verts = sorted({v.index for i in kept_ids for v in bm.faces[i].verts})
    position = {index: k for k, index in enumerate(kept_verts)}
    kept_tree = BVHTree.FromPolygons([bm.verts[i].co.copy() for i in kept_verts],
                                     [[position[v.index] for v in bm.faces[i].verts] for i in kept_ids], epsilon=0.0)
    body_tris = patch.triangles[body_start:body_end]
    body_tree = BVHTree.FromPolygons([tuple(p) for p in patch.positions], [list(t) for t in body_tris], epsilon=0.0)
    numbers['crossings'] = len(kept_tree.overlap(body_tree))
    inside = 0
    for index in kept_ids:
        middle = bm.faces[index].calc_center_median()
        if not tube_inside(middle, box):
            continue
        s, d, _k = tube_nearest(shape, middle)
        if s is not None and s0 + 0.01 < s < s1 - 0.01 and d < 0.8 * shape['radius_at'](s):
            inside += 1
    numbers['insideFaces'] = inside
    if numbers['crossings'] or inside:
        return 'PASSES_THROUGH', out, None, set()
    # Envelope: where old surface existed, the new tube lies inside it or within the tolerance of it.
    old_tree = BVHTree.FromBMesh(bm, epsilon=0.0)
    tolerance = limits['envelopeTol']
    considered = 0
    within = 0
    for (p, _r), ring in zip(samples, rings):
        s, _d, k = tube_nearest(shape, p)
        if not (shape['supported'][k] and shape['supported'][min(k + 1, len(shape['supported']) - 1)]):
            continue
        for vid in ring:
            considered += 1
            if tube_inside_old(old_tree, patch.positions[vid], tolerance):
                within += 1
    numbers['envelopeShare'] = within / considered if considered else 0.0
    if numbers['envelopeShare'] < limits['minEnvelopeShare']:
        return 'OUTSIDE_ENVELOPE', out, None, set()
    # Material: chrome from our list when the cited frames show chrome (rule 33 b); else the tube's own colour.
    if operation.get('material') == 'metal_chrome':
        patch.materials = [tube_chrome_material()]
        out['colour'] = 'METAL_CHROME'
    else:
        own = [bm.faces[i] for i in doomed if shape['kept'][min(tube_nearest(shape, bm.faces[i].calc_center_median())[2], len(shape['kept']) - 1)]]
        colour = tube_colour(bm, own)
        if colour is None:
            colour = Vector((0.5, 0.5, 0.5))
            out['colour'] = 'COLOUR_FALLBACK'
        else:
            out['colour'] = 'COLOUR_OWN'
        patch.materials = [colour_material(colour)]
        numbers['colour'] = [round(c, 4) for c in colour]
    patch.uvs = [[(0.0, 0.0)] * 3 for _ in patch.triangles]
    patch.material_ids = [0 for _ in patch.triangles]
    numbers['addedFaces'] = len(patch.triangles)
    numbers['addedArea'] = patch_area(patch)
    numbers['region'] = dict(min=[round(v, 5) for v in box[0]], max=[round(v, 5) for v in box[1]])
    picks = sorted({round(i * (len(centres) - 1) / 23) for i in range(24)})
    numbers['centreline'] = [[round(c, 5) for c in centres[i]] for i in picks]
    return None, out, patch, doomed
