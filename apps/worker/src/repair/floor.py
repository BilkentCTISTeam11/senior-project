"""OC-11 floor removal (docs/tasks/capture/OC-11-floor-removal.md): the operation `remove_floor`.

Concatenated between analyse.py and repair.py for a v2 repair, so analyse.py's measurement and repair.py's patch and
colour helpers are in scope when `remove_floor` is called (from repair.py, after its definitions).

UNLIKE every other operation, this one edits the source meshes: each is cut by a horizontal plane at the stored cut
height and everything below is deleted (the fused floor and the lowest millimetres of what stands in it). Retained faces
keep their UVs and materials; bisect interpolates the UVs of the cut edges. The cut is closed only along its own cross
section: every boundary loop the cut leaves lies on the plane and is filled flat, facing down, in a separate patch object
coloured from the retained faces next to it. Nothing else is added. The model is then moved down onto y = 0."""
from mathutils.geometry import delaunay_2d_cdt
FLOOR_CUT_MATCH = 0.0005
FLOOR_ON_PLANE = 1e-4
FLOOR_DEBRIS_HEIGHT = 0.02
FLOOR_DEBRIS_SHARE = 0.01

def floor_mesh_objects():
    return sorted((o for o in bpy.context.scene.objects if o.type == 'MESH'), key=lambda o: o.name)

def floor_cut_sources(cut_y):
    """Cuts every source mesh at glTF height `cut_y` (Blender z), deleting what is below. Returns the number of source
    faces that lay wholly below the plane."""
    removed = 0
    for obj in floor_mesh_objects():
        world = obj.matrix_world.copy()
        bm = bmesh.new()
        try:
            bm.from_mesh(obj.data)
            bm.transform(world)
            removed += sum(1 for f in bm.faces if all(v.co.z < cut_y for v in f.verts))
            geometry = list(bm.verts) + list(bm.edges) + list(bm.faces)
            bmesh.ops.bisect_plane(bm, geom=geometry, dist=1e-7, plane_co=(0.0, 0.0, cut_y), plane_no=(0.0, 0.0, 1.0), clear_inner=True)
            bm.transform(world.inverted())
            bm.to_mesh(obj.data)
            obj.data.update()
        finally:
            bm.free()
    return removed

def floor_drop_debris(cut_y):
    """Deletes the slab's loose remains: welded components that lie wholly below cut + FLOOR_DEBRIS_HEIGHT and hold less
    than FLOOR_DEBRIS_SHARE of the surface. Returns how many were dropped."""
    bm, _mesh_count, _triangles = analysis_geometry()
    try:
        obj_layer = bm.faces.layers.int.get('keyif_obj')
        poly_layer = bm.faces.layers.int.get('keyif_poly')
        total = sum(f.calc_area() for f in bm.faces)
        seen = set()
        doomed = {}
        dropped = 0
        bm.faces.ensure_lookup_table()
        for start in bm.faces:
            if start.index in seen:
                continue
            group = [start]
            seen.add(start.index)
            stack = [start]
            while stack:
                face = stack.pop()
                for edge in face.edges:
                    for other in edge.link_faces:
                        if other.index not in seen:
                            seen.add(other.index); group.append(other); stack.append(other)
            area = sum(f.calc_area() for f in group)
            top = max(v.co.y for f in group for v in f.verts)
            if top <= cut_y + FLOOR_DEBRIS_HEIGHT and area < FLOOR_DEBRIS_SHARE * total:
                dropped += 1
                for f in group:
                    doomed.setdefault(f[obj_layer], set()).add(f[poly_layer])
    finally:
        bm.free()
    for object_index, polygons in doomed.items():
        obj = bpy.data.objects.get(SOURCE_OBJECTS[object_index])
        bm = bmesh.new()
        try:
            bm.from_mesh(obj.data)
            bm.faces.ensure_lookup_table()
            bmesh.ops.delete(bm, geom=[bm.faces[i] for i in sorted(polygons) if i < len(bm.faces)], context='FACES')
            bm.to_mesh(obj.data)
            obj.data.update()
        finally:
            bm.free()
    return dropped

def floor_inside(point, ring):
    """Even-odd test in the horizontal plane (glTF x, z)."""
    inside = False
    for i, a in enumerate(ring):
        b = ring[(i+1) % len(ring)]
        if (a.z > point.z) != (b.z > point.z) and point.x < a.x + (point.z - a.z) * (b.x - a.x) / (b.z - a.z):
            inside = not inside
    return inside

def floor_caps(cut_y):
    """The flat caps of the cut, facing down, or (None, reason). Every boundary loop must lie on the plane, every
    boundary edge must belong to a loop, each loop must be a simple polygon, and the fill must cover exactly the
    region the loops enclose (outer loops less the holes in them)."""
    bm, _mesh_count, _triangles = analysis_geometry()
    try:
        boundary = sum(1 for e in bm.edges if len(e.link_faces) == 1)
        loops = list(boundary_loops(bm))
        if sum(len(edges) for _first, _vertices, edges in loops) != boundary:
            return None, 'FLOOR_CUT_BRANCHED'
        # Welded components: a loop can only be a hole in a loop of its own piece (separate shells may overlap).
        piece = {}
        for start in bm.verts:
            if start.index in piece:
                continue
            piece[start.index] = start.index
            stack = [start]
            while stack:
                v = stack.pop()
                for edge in v.link_edges:
                    other = edge.other_vert(v)
                    if other.index not in piece:
                        piece[other.index] = start.index
                        stack.append(other)
        rings = []
        for _first, vertices, edges in loops:
            points = [v.co.copy() for v in vertices]
            if any(abs(p.y - cut_y) > FLOOR_ON_PLANE for p in points):
                return None, 'FLOOR_CUT_OFF_PLANE'
            flat = [Vector((p.x, cut_y, p.z)) for p in points]
            area = abs(newell(flat).y) / 2
            tris = tessellate_polygon([flat])
            tessellated = sum((flat[b]-flat[a]).cross(flat[c]-flat[a]).length / 2 for a, b, c in tris)
            if area <= EPS * EPS or not tris or abs(tessellated - area) > max(EPS, area * 0.001):
                return None, 'FLOOR_CUT_NOT_SIMPLE'
            rings.append((flat, area, edges, piece[vertices[0].index]))
        if not rings:
            return None, 'FLOOR_CUT_EMPTY'
        # Each outer loop (inside an even number of others of its piece) is filled together with the holes directly inside it.
        containers = [[j for j, other in enumerate(rings) if j != k and other[3] == ring[3] and floor_inside(ring[0][0], other[0])]
                      for k, ring in enumerate(rings)]
        points = []
        owner = []
        tris = []
        retained = floor_retained_tree(bm, cut_y)
        stats = dict(round=0, flat=0, fits=0, radii=[])
        for k, (flat, area, _edges, _piece) in enumerate(rings):
            if len(containers[k]) % 2:
                continue
            holes = [j for j in range(len(rings)) if len(containers[j]) == len(containers[k]) + 1 and k in containers[j]]
            group = [k] + holes
            offset = len(points)
            group_flat = []
            group_owner = []
            for j in group:
                group_flat.extend(rings[j][0])
                group_owner.extend([j] * len(rings[j][0]))
            found = tessellate_polygon([rings[j][0] for j in group])
            filled = sum((group_flat[b]-group_flat[a]).cross(group_flat[c]-group_flat[a]).length / 2 for a, b, c in found)
            expected = area - sum(rings[j][1] for j in holes)
            if not found or abs(filled - expected) > max(EPS, expected * 0.001):
                return None, 'FLOOR_CUT_FILL_MISMATCH'
            # The tube's own continuation where its profile above the cut is a circle; the flat cross-section otherwise.
            rounded, reason = floor_round_group([rings[j][0] for j in group], expected, cut_y, retained)
            if rounded:
                group_points, group_tris, fits, radii = rounded
                # The ring points come first in the same order, so they keep their owners; interior points take the outer loop's.
                points.extend(group_points)
                owner.extend(group_owner + [k] * (len(group_points) - len(group_owner)))
                tris.extend((a + offset, b + offset, c + offset) for a, b, c in group_tris)
                stats['round'] += 1; stats['fits'] += fits; stats['radii'].extend(radii)
            else:
                warn(reason, 0)
                points.extend(group_flat)
                owner.extend(group_owner)
                tris.extend((a + offset, b + offset, c + offset) for a, b, c in found)
                stats['flat'] += 1
        patch = Patch()
        ids = [patch.vertex(p) for p in points]
        materials = {}
        codes = {}
        zero = (0.0, 0.0)
        plan = [Vector((p.x, 0.0, p.z)) for p in points]
        for a, b, c in tris:
            corners = [a, b, c]
            # Down, out of the retained solid above the plane: decided seen from below, so a steep rounded triangle
            # beside a tube's wall is wound like its flat neighbours.
            if (plan[b]-plan[a]).cross(plan[c]-plan[a]).y > 0:
                corners = [a, c, b]
            k = owner[a]
            if k not in materials:
                # The colour of the retained faces along this loop: the cut part's own surface, never the floor's.
                colour, code, _uv = neighbour_colour(bm, rings[k][2])
                materials[k] = (patch.material(colour_material(colour)), code)
            patch.triangle([ids[i] for i in corners], [zero, zero, zero], materials[k][0])
            codes[materials[k][1]] = codes.get(materials[k][1], 0) + 1
        for code, count in codes.items():
            warn(code, count)
        return (patch, len(rings), stats), None
    finally:
        bm.free()

def remove_floor(stored):
    """`remove_floor`: (metrics, new face count), or (None, 0) when the operation refuses (nothing then counts as a repair)."""
    evidence = stored.get('fusedFloor') or {}
    layer = evidence.get('layer')
    if not layer:
        warn('FLOOR_NOT_STORED', 0)
        return None, 0
    current = analyse(src)
    bm, _mesh_count, _triangles = analysis_geometry()
    try:
        measured = fused_floor(bm, current)
    finally:
        bm.free()
    if not measured.get('layer') or abs(measured['layer']['cut'] - layer['cut']) > FLOOR_CUT_MATCH or abs(measured['lowest'] - evidence['lowest']) > FLOOR_CUT_MATCH:
        # Same input, same answer: a mismatch is not a fault to retry.
        warn('FLOOR_MISMATCH', 0)
        return None, 0
    cut_y = measured['lowest'] + measured['layer']['cut']
    removed = floor_cut_sources(cut_y)
    debris = floor_drop_debris(cut_y)
    bpy.context.view_layer.update()
    found, reason = floor_caps(cut_y)
    if not found:
        warn(reason, 0)
        return None, 0
    patch, loops, stats = found
    if not patch.triangles:
        warn('FLOOR_CUT_EMPTY', 0)
        return None, 0
    build_patch_object(patch, 'Keyif repair remove_floor')
    warn('FLOOR_FACES_REMOVED', removed)
    # Onto y = 0 at the new lowest point, the bottom of the rounded tubes (the cut where nothing was rounded): a move of
    # every root object (a glTF +Y move is a Blender +Z move).
    lowest = min([cut_y] + [p.y for p in patch.positions])
    down = Matrix.Translation((0.0, 0.0, -lowest))
    for obj in bpy.context.scene.objects:
        if obj.parent is None:
            obj.matrix_world = down @ obj.matrix_world
    radii = sorted(stats['radii'])
    return dict(cut=measured['layer']['cut'], lowest=lowest - measured['lowest'], removedFaceCount=removed, debrisComponents=debris,
                capLoops=loops, roundLoops=stats['round'], flatLoops=stats['flat'], fittedPoints=stats['fits'],
                medianRadius=radii[len(radii) // 2] if radii else None), len(patch.triangles)

# ---- The rounded closure: the missing lower arc of a tube, from its own profile above the cut ----------------------
FLOOR_ROUND_GRID = 0.003
FLOOR_ALONG_SPREAD = (0.001, 0.0025)
FLOOR_ROUND_MARGIN = 0.0012
FLOOR_FIT_REACH = 0.04
FLOOR_FIT_BAND = 0.045
FLOOR_FIT_SLICE = 0.005
# A section counts as a circle when its points lie within this (rms) of the fitted one. Measured on the owner's chair of
# 2026-11-16: the runners' sections fit radii of 11.5 / 13.3 / 16.6 mm (p10 / p50 / p90) with rms 1.2 / 2.4 / 4.7 mm.
FLOOR_FIT_RMS = 0.003
FLOOR_FIT_MIN_RADIUS = 0.004
FLOOR_FIT_MAX_RADIUS = 0.04
FLOOR_FIT_MIN_SIDE = 3
FLOOR_FIT_SHARE = 0.5
# Along-tube neighbourhoods tried in turn for a point's depth: near first, then further along the same tube.
FLOOR_FILL_REACH = (0.012, 0.04, 0.1)

def floor_retained_tree(bm, cut_y):
    """The retained surface's vertices in the band just above the cut: the tubes' surviving profile."""
    points = [v.co.copy() for v in bm.verts if cut_y - 1e-6 <= v.co.y <= cut_y + FLOOR_FIT_BAND]
    tree = KDTree(max(1, len(points)))
    for i, p in enumerate(points):
        tree.insert(p, i)
    tree.balance()
    return tree

def floor_fit_circle(samples):
    """Least-squares circle (Kasa) through (s, h) samples: (centre s, centre h, radius, rms distance) or None."""
    m = [[0.0] * 3 for _ in range(3)]
    v = [0.0] * 3
    for s, h in samples:
        row = (s, h, 1.0)
        rhs = -(s * s + h * h)
        for i in range(3):
            v[i] += row[i] * rhs
            for j in range(3):
                m[i][j] += row[i] * row[j]
    try:
        d, e, f = Matrix(m).inverted() @ Vector(v)
    except ValueError:
        return None
    cs, ch = -d / 2, -e / 2
    r2 = cs * cs + ch * ch - f
    if r2 <= 0:
        return None
    r = math.sqrt(r2)
    rms = math.sqrt(sum((math.hypot(s - cs, h - ch) - r) ** 2 for s, h in samples) / len(samples))
    return cs, ch, r, rms

def floor_depth(p, boundary, retained, cut_y):
    """(depth below the cut, radius) of the tube's lower arc at plan point p, or None when the surviving profile across the
    tube there is not a circle. The cross-section runs from the nearest point of the cut's outline through p."""
    nearest, _index, distance = boundary.find(Vector((p.x, 0.0, p.z)))
    if distance <= EPS:
        return None
    n = Vector((p.x - nearest.x, p.z - nearest.z)).normalized()
    t = Vector((-n.y, n.x))
    samples = []
    for co, _i, _d in retained.find_range(Vector((p.x, cut_y + FLOOR_FIT_BAND / 2, p.z)), FLOOR_FIT_REACH):
        dx, dz = co.x - p.x, co.z - p.z
        if abs(dx * t.x + dz * t.y) <= FLOOR_FIT_SLICE:
            samples.append((dx * n.x + dz * n.y, co.y - cut_y))
    if sum(1 for s, _h in samples if s < 0) < FLOOR_FIT_MIN_SIDE or sum(1 for s, _h in samples if s > 0) < FLOOR_FIT_MIN_SIDE:
        return None
    fit = floor_fit_circle(samples)
    if not fit:
        return None
    cs, ch, r, rms = fit
    if rms > FLOOR_FIT_RMS or not FLOOR_FIT_MIN_RADIUS <= r <= FLOOR_FIT_MAX_RADIUS or abs(cs) >= r:
        return None
    bottom = ch - math.sqrt(r * r - cs * cs)
    if bottom > 0 or -bottom > 2 * r:
        return None
    return -bottom, r

def floor_round_group(group, expected, cut_y, retained):
    """A rounded closure of one outer loop and its holes (flat 3D rings on the cut plane): (points, triangles, fitted
    points, radii) with the rings' points first in their order, or (None, reason) to keep the flat cross-section."""
    plan_rings = [[Vector((p.x, p.z)) for p in ring] for ring in group]
    boundary_points = []
    for ring in plan_rings:
        for i, a in enumerate(ring):
            b = ring[(i + 1) % len(ring)]
            steps = max(1, int(math.ceil((b - a).length / 0.001)))
            boundary_points.extend(a.lerp(b, s / steps) for s in range(steps))
    boundary = KDTree(len(boundary_points))
    for i, q in enumerate(boundary_points):
        boundary.insert(Vector((q.x, 0.0, q.y)), i)
    boundary.balance()
    # Interior grid points (even-odd by rows), clear of the outline.
    xs = [q.x for q in plan_rings[0]]
    zs = [q.y for q in plan_rings[0]]
    interior = []
    rows = int(math.ceil((max(zs) - min(zs)) / FLOOR_ROUND_GRID))
    for j in range(rows):
        z = min(zs) + (j + 0.5) * FLOOR_ROUND_GRID + 1.1e-7
        crossings = []
        for ring in plan_rings:
            for i, a in enumerate(ring):
                b = ring[(i + 1) % len(ring)]
                if (a.y > z) != (b.y > z):
                    crossings.append(a.x + (z - a.y) * (b.x - a.x) / (b.y - a.y))
        crossings.sort()
        for start, end in zip(crossings[0::2], crossings[1::2]):
            x = min(xs) + (math.floor((start - min(xs)) / FLOOR_ROUND_GRID) + 0.5) * FLOOR_ROUND_GRID
            while x < end:
                if x > start and boundary.find(Vector((x, 0.0, z)))[2] >= FLOOR_ROUND_MARGIN:
                    interior.append(Vector((x, cut_y, z)))
                x += FLOOR_ROUND_GRID
    if not interior:
        return None, 'FLOOR_CAP_TOO_NARROW'
    depths = [floor_depth(p, boundary, retained, cut_y) for p in interior]
    fitted = [(p, d) for p, d in zip(interior, depths) if d]
    if len(fitted) < FLOOR_FIT_SHARE * len(interior):
        return None, 'FLOOR_CAP_NOT_TUBE'
    # A scanned tube's sections are noisy. Each point takes the median depth of the sections fitted within 1 cm of it AT THE
    # SAME DISTANCE FROM THE CUT'S OUTLINE (so along the tube, never across it, which would flatten the arc); this also
    # gives a point whose own section did not fit a depth. None near: the cut.
    wall = [boundary.find(Vector((p.x, 0.0, p.z)))[2] for p in interior]
    fitted_wall = [w for w, d in zip(wall, depths) if d]
    near = KDTree(len(fitted))
    for i, (p, _d) in enumerate(fitted):
        near.insert(p, i)
    near.balance()
    lowered = []
    for p, w in zip(interior, wall):
        around = []
        for reach in FLOOR_FILL_REACH:
            found = near.find_range(p, reach)
            for spread in FLOOR_ALONG_SPREAD:
                around = sorted(fitted[i][1][0] for _co, i, _dist in found if abs(fitted_wall[i] - w) <= spread)
                if around:
                    break
            if around:
                break
        if not around:
            # A wider section (a bend, where the cut runs obliquely through the tube): the fitted sections near it whose
            # distance from the outline is closest to this point's, so the arc's middle stays the arc's lowest part.
            found = near.find_range(p, FLOOR_FILL_REACH[-1])
            if found:
                closest = min(abs(fitted_wall[i] - w) for _co, i, _dist in found)
                around = sorted(fitted[i][1][0] for _co, i, _dist in found if abs(fitted_wall[i] - w) <= closest + FLOOR_ALONG_SPREAD[0])
        # The mean of the middle half: robust to a stray section, and not one shared value (a median would give
        # neighbours the same depth, i.e. a level pad).
        middle = around[len(around) // 4: len(around) - len(around) // 4] or around
        depth = sum(middle) / len(middle) if middle else 0.0
        lowered.append(Vector((p.x, cut_y - depth, p.z)))
    # A constrained Delaunay triangulation of the outline with the interior points; inside = covered an odd number of times.
    ring_points = [p for ring in group for p in ring]
    coordinates = [Vector((p.x, p.z)) for p in ring_points] + [Vector((p.x, p.z)) for p in interior]
    faces = []
    edges = []
    offset = 0
    for ring in group:
        indices = list(range(offset, offset + len(ring)))
        signed = sum(coordinates[a].x * coordinates[b].y - coordinates[b].x * coordinates[a].y for a, b in zip(indices, indices[1:] + indices[:1]))
        faces.append(indices if signed > 0 else list(reversed(indices)))
        edges.extend((a, b) for a, b in zip(indices, indices[1:] + indices[:1]))
        offset += len(ring)
    out_coordinates, _out_edges, out_faces, orig_verts, _orig_edges, orig_faces = delaunay_2d_cdt(coordinates, edges, faces, 1, 1e-9, True)
    if len(out_coordinates) != len(coordinates):
        return None, 'FLOOR_CAP_MERGED'
    position = {}
    for out, origins in enumerate(orig_verts):
        if len(origins) != 1:
            return None, 'FLOOR_CAP_MERGED'
        position[out] = origins[0]
    triangles = [tuple(position[i] for i in face) for face, origins in zip(out_faces, orig_faces) if len(face) == 3 and len(origins) % 2 == 1]
    used = {frozenset((t[i], t[(i + 1) % 3])) for t in triangles for i in range(3)}
    if any(frozenset(edge) not in used for edge in edges):
        return None, 'FLOOR_CAP_OUTLINE_LOST'
    covered = sum((coordinates[b] - coordinates[a]).cross(coordinates[c] - coordinates[a]) / 2 for a, b, c in triangles)
    if abs(abs(covered) - expected) > max(EPS, expected * 0.002) or any(abs((coordinates[b] - coordinates[a]).cross(coordinates[c] - coordinates[a])) <= 1e-12 for a, b, c in triangles):
        return None, 'FLOOR_CAP_FILL_MISMATCH'
    radii = [d[1] for d in depths if d]
    return (ring_points + lowered, triangles, len(fitted), radii), None
