"""OC-11 slice 2a: the AI refinement layer's T1 clean-up operations on one candidate
(docs/tasks/capture/OC-11-ai-directed-repair.md, R4 and "As built: slice 2a").

Concatenated after analyse.py and the definition part of repair.py (refine.ts cuts repair.py at its main section's fixed
first line), so `load`, `analysis_geometry`, `boundary_loops`, `SOURCE_OBJECTS`, `Patch`, `build_patch_object`,
`neighbour_colour`, `colour_material`, `crosses_retained`, `face_direction`, `newell` and `warn` are in scope, and repair.py's
header has already read the arguments (src, dst, report) and loaded the model. The report carries `refine`: the frame of the
six renders the model's regions refer to (glTF bounds, as render.py frames them), the suspected closed side (07e) and the
operations, each with its regions. Everything here is in glTF coordinates (Y up), as the analysis is.

Operations. Each is found on the welded copy of the model as it came in, then applied; a refused one changes nothing:
  remove_debris  (no AI; PREPARE) every component with less than 0.5 % of the surface, at least 2 cm from the largest, that
                 sets none of the model's bounds (within 1 cm of the frame's min or max on any axis) and does not lie on the
                 suspected closed side: no frame is cited, so a piece that decides the size is never removed (rule 19, R4)
  remove_piece   the component(s) a region names: never the largest, at most 5 % of the surface, visible in that view and
                 wholly inside the region's box (a piece the region only partly covers is refused)
Every removal of a step together is at most REMOVAL_MAX_SHARE of the surface (an operation that would pass it is refused
whole). The metrics list at most MAX_TARGETS targets per operation (the largest first) with the count and the union extent
of every removed component, so the step checks still see each axis a removal reached.
  close_hole     the largest visible boundary loop a region names: a patch relaxed to the ring (not a flat lid), one colour
                 sampled from the texture around the ring; added area <= 1.3 x the ring's spanning area, inside its box + 1 cm
  cap_tube_end   a small, flat, near-circular loop a region names (<= 6 cm across, plane residual <= 2 mm): a flat cap whose
                 area is <= 1.1 x the loop's
  replace_tube   (T3, slice 3; tube.py, concatenated before this file) a damaged round tube in the box where two views'
                 regions meet: refit from the scan's own kept cross-sections, its span's faces deleted, a swept tube zipped
                 to both cut loops; chrome from our list or the tube's own colour
Source faces are only ever deleted whole (a removed component, or a replaced tube's span); new faces are separate patch
objects. No vertex moves.
A region maps to faces through the known orthographic camera of its view (render.py's: centre of the frame, ortho scale
1.15 x the largest side) and a visibility ray per sample, so a fault seen in one view never acts on a hidden face."""

REFINE = report['refine']
FRAME = REFINE['frame']
CLOSED_SIDE = REFINE.get('closedSide')
VIEW_DIRECTIONS = {'front': (0, 0, -1), 'back': (0, 0, 1), 'left': (-1, 0, 0), 'right': (1, 0, 0), 'top': (0, 1, 0), 'bottom': (0, -1, 0)}
DEBRIS_SHARE = 0.005
DEBRIS_GAP = 0.02
PIECE_MAX_SHARE = 0.05
# Every removal of one step together (debris and pieces), as a share of the surface.
REMOVAL_MAX_SHARE = 0.05
# A component this close (m) to the frame's min or max on an axis sets that bound (refine-checks.ts: half its 2 cm tolerance).
BOUND_TOLERANCE = 0.01
# Targets listed per operation in the metrics (refine-contracts.ts `refineOpResultSchema`); the rest are counted.
MAX_TARGETS = 64
HOLE_MAX_GROWTH = 1.3
HOLE_BOX_MARGIN = 0.01
HOLE_RELAX_ITERATIONS = 40
TUBE_MAX_DIAMETER = 0.06
TUBE_MAX_RESIDUAL = 0.002
# perimeter^2 / (4 pi area): 1 for a circle, about 1.27 for a square.
TUBE_MAX_ROUNDNESS = 1.35
TUBE_MAX_GROWTH = 1.1
# How far outside its box a target's projected centre may lie (fractions of the render), and how much of it must be seen.
BOX_SLACK = 0.02
LOOP_VISIBLE_SHARE = 0.3
REGION_MIN_FACES = 20
SUSPECT_SIDE_SHARE = 0.25

centre = Vector([(FRAME['min'][i] + FRAME['max'][i]) / 2 for i in range(3)])
span = max(FRAME['width'], FRAME['height'], FRAME['depth'], 0.01)
ortho_scale = span * 1.15

def camera_basis(view):
    """(backward, right, image_up) of render.py's camera for `view`, in glTF axes (the axis map is a rotation, so the cross
    products are the same as render.py's in Blender axes)."""
    backward = Vector(VIEW_DIRECTIONS[view])
    up = Vector((0, 0, -1)) if view in ('top', 'bottom') else Vector((0, 1, 0))
    right = up.cross(backward).normalized()
    image_up = backward.cross(right).normalized()
    return backward, right, image_up

def project(view, point):
    """The point's place on the view's render, as fractions (x to the right, y down), as the model reads its regions."""
    _backward, right, image_up = camera_basis(view)
    offset = point - centre
    return 0.5 + offset.dot(right) / ortho_scale, 0.5 - offset.dot(image_up) / ortho_scale

def in_box(xy, box):
    return box[0] - BOX_SLACK <= xy[0] <= box[2] + BOX_SLACK and box[1] - BOX_SLACK <= xy[1] <= box[3] + BOX_SLACK

def visible(tree, view, point):
    """Whether the view's camera sees `point`: the first surface along its ray is within a few millimetres of it."""
    backward, _right, _up = camera_basis(view)
    origin = point + backward * (span * 3)
    hit = tree.ray_cast(origin, -backward, span * 6)
    tolerance = max(0.004, 0.01 * span)
    return hit[0] is not None and (hit[0] - point).length <= tolerance

def on_suspect_side(point):
    if not CLOSED_SIDE or CLOSED_SIDE not in VIEW_DIRECTIONS:
        return False
    direction = Vector(VIEW_DIRECTIONS[CLOSED_SIDE])
    extent = abs(direction.dot(Vector((FRAME['width'], FRAME['height'], FRAME['depth']))))
    return (point - centre).dot(direction) > SUSPECT_SIDE_SHARE * extent

def topology(bm):
    faces = list(bm.faces)
    seen = set()
    components = 0
    for start in faces:
        if start.index in seen:
            continue
        components += 1
        stack = [start]
        seen.add(start.index)
        while stack:
            face = stack.pop()
            for edge in face.edges:
                for other in edge.link_faces:
                    if other.index not in seen:
                        seen.add(other.index); stack.append(other)
    return dict(faces=len(faces), boundaryEdges=sum(1 for e in bm.edges if len(e.link_faces) == 1),
                nonManifoldEdges=sum(1 for e in bm.edges if len(e.link_faces) > 2 or len(e.link_faces) == 0),
                components=components, surfaceArea=sum(f.calc_area() for f in faces))

def face_components(bm):
    """Edge-connected face groups: [{faces, area, centroid, min, max}], largest area first."""
    bm.faces.ensure_lookup_table()
    seen = set()
    groups = []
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
        weighted = sum((f.calc_center_median() * f.calc_area() for f in group), Vector())
        points = [v.co for f in group for v in f.verts]
        groups.append(dict(faces=group, area=area, centroid=weighted / area if area > EPS else points[0].copy(),
                           min=[min(p[a] for p in points) for a in range(3)], max=[max(p[a] for p in points) for a in range(3)]))
    groups.sort(key=lambda g: -g['area'])
    for index, group in enumerate(groups):
        group['index'] = index
    return groups

def measured_loops(bm, face_group):
    """Closed boundary loops of the welded copy with what the operations decide on."""
    loops = []
    for _first, vertices, edges in boundary_loops(bm):
        points = [v.co.copy() for v in vertices]
        middle = sum(points, Vector()) / len(points)
        normal = newell(points)
        area = normal.length / 2
        unit = normal.normalized() if normal.length > EPS else Vector((0, 1, 0))
        residual = max(abs((p - middle).dot(unit)) for p in points)
        diameter = math.sqrt(sum((max(p[a] for p in points) - min(p[a] for p in points)) ** 2 for a in range(3)))
        perimeter = sum((p - points[(i + 1) % len(points)]).length for i, p in enumerate(points))
        base = abs(unit.y) >= 0.99 and max(abs(p.y) for p in points) <= max(0.005, 0.01 * FRAME['height'])
        loops.append(dict(vertices=vertices, edges=edges, points=points, centroid=middle, area=area, residual=residual,
                          diameter=diameter, perimeter=perimeter, base=base, component=face_group.get(edges[0].link_faces[0].index)))
    return loops

def region_faces(tree, group, region):
    """How many of the component's faces lie in the region and are seen from its view (sampled, at most 400)."""
    faces = group['faces']
    step = max(1, len(faces) // 400)
    count = 0
    for face in faces[::step]:
        point = face.calc_center_median()
        if in_box(project(region['view'], point), region['box']) and visible(tree, region['view'], point):
            count += step
    return count

def loop_in_region(tree, loop, region):
    if not in_box(project(region['view'], loop['centroid']), region['box']):
        return False
    seen = sum(1 for p in loop['points'] if visible(tree, region['view'], p))
    return seen >= max(3, LOOP_VISIBLE_SHARE * len(loop['points']))

def target_summary(kind, centroid, area, extra):
    return dict(kind=kind, centroid=[round(c, 5) for c in centroid], area=area, **extra)

def sets_bound(group):
    """Whether the component reaches the frame's min or max on any axis (its removal could change the model's size)."""
    return any(group['min'][a] <= FRAME['min'][a] + BOUND_TOLERANCE or group['max'][a] >= FRAME['max'][a] - BOUND_TOLERANCE for a in range(3))

def wholly_in_region(group, region):
    """Every vertex of the component projects inside the region's box (with the box's own slack)."""
    return all(in_box(project(region['view'], v.co), region['box']) for v in {v for f in group['faces'] for v in f.verts})

def oriented_ring(loop):
    """The ring in the order a new surface must traverse it (opposite to the retained faces), or None (mixed winding)."""
    vertices, edges = loop['vertices'], loop['edges']
    directions = [face_direction(e) for e in edges]
    if any(d is None for d in directions):
        return None
    forward = [directions[i][0] == vertices[i] and directions[i][1] == vertices[(i + 1) % len(vertices)] for i in range(len(vertices))]
    if not (all(forward) or not any(forward)):
        return None
    return [v.co.copy() for v in (reversed(vertices) if all(forward) else vertices)]

def triangle_adder(patch):
    def add(ids):
        if len(set(ids)) < 3:
            return
        a, b, c = (patch.positions[i] for i in ids)
        if (b - a).cross(c - a).length <= 2 * EPS * EPS:
            return
        patch.triangle(tuple(ids), [(0.0, 0.0)] * 3, 0)
    return add

def patch_area(patch):
    return sum((patch.positions[b] - patch.positions[a]).cross(patch.positions[c] - patch.positions[a]).length / 2 for a, b, c in patch.triangles)

def relaxed_patch(ring, diameter):
    """Concentric rows from the ring to its centre, then the inner vertices relaxed (each to its neighbours' mean, the ring
    fixed): a membrane spanning the ring, flat when the ring is flat."""
    patch = Patch()
    add = triangle_adder(patch)
    n = len(ring)
    levels = max(2, min(10, math.ceil(diameter / 0.01)))
    middle = sum(ring, Vector()) / n
    rows = [[patch.vertex(p) for p in ring]]
    for j in range(1, levels):
        rows.append([patch.vertex(ring[i].lerp(middle, j / levels)) for i in range(n)])
    centre_id = patch.vertex(middle)
    for j in range(levels - 1):
        a, b = rows[j], rows[j + 1]
        for i in range(n):
            k = (i + 1) % n
            add((a[i], a[k], b[k]))
            add((a[i], b[k], b[i]))
    last = rows[-1]
    for i in range(n):
        add((last[i], last[(i + 1) % n], centre_id))
    neighbours = {}
    for tri in patch.triangles:
        for i in range(3):
            neighbours.setdefault(tri[i], set()).update((tri[(i + 1) % 3], tri[(i + 2) % 3]))
    fixed = set(rows[0])
    inner = [v for v in neighbours if v not in fixed]
    for _ in range(HOLE_RELAX_ITERATIONS):
        moved = {v: sum((patch.positions[u] for u in neighbours[v]), Vector()) / len(neighbours[v]) for v in inner}
        for v, p in moved.items():
            patch.positions[v] = p
    return patch

def flat_cap(ring):
    patch = Patch()
    add = triangle_adder(patch)
    ids = [patch.vertex(p) for p in ring]
    normal = newell(ring)
    if normal.length <= EPS:
        return patch
    for a, b, c in tessellate_polygon([ring]):
        tri = (ids[a], ids[b], ids[c])
        if (ring[b] - ring[a]).cross(ring[c] - ring[a]).dot(normal) < 0:
            tri = (tri[0], tri[2], tri[1])
        add(tri)
    return patch

def coloured(bm, patch, loop):
    colour, code, uv = neighbour_colour(bm, loop['edges'])
    uv = (uv[0], uv[1]) if uv is not None else (0.0, 0.0)
    patch.materials = [colour_material(colour)]
    patch.uvs = [[uv, uv, uv] for _ in patch.triangles]
    patch.material_ids = [0 for _ in patch.triangles]
    return code

def within_box(patch, points, margin):
    lo = [min(p[a] for p in points) - margin for a in range(3)]
    hi = [max(p[a] for p in points) + margin for a in range(3)]
    return all(lo[a] - EPS <= p[a] <= hi[a] + EPS for p in patch.positions for a in range(3))

def nearest_distance(tree, point):
    hit = tree.find_nearest(point)
    return hit[3] if hit[0] is not None else 0.0

def source_face_count():
    return sum(len(o.data.polygons) for o in bpy.context.scene.objects if o.type == 'MESH')

def delete_source_faces(doomed):
    """Deletes whole source faces by their source object and polygon (the welded copy's int layers)."""
    for object_index, polygons in doomed.items():
        obj = bpy.data.objects.get(SOURCE_OBJECTS[object_index])
        if obj is None:
            continue
        mesh_bm = bmesh.new()
        try:
            mesh_bm.from_mesh(obj.data)
            mesh_bm.faces.ensure_lookup_table()
            bmesh.ops.delete(mesh_bm, geom=[mesh_bm.faces[i] for i in sorted(polygons) if i < len(mesh_bm.faces)], context='FACES')
            mesh_bm.to_mesh(obj.data)
            obj.data.update()
        finally:
            mesh_bm.free()

results = []
removed_groups = {}
patches = []
tubes = []
bm, _mesh_count, _triangles = analysis_geometry()
try:
    before = topology(bm)
    source_before = source_face_count()
    groups = face_components(bm)
    face_group = {f.index: g['index'] for g in groups for f in g['faces']}
    total = sum(g['area'] for g in groups) or EPS
    tree = BVHTree.FromBMesh(bm, epsilon=0.0)
    loops = measured_loops(bm, face_group)
    body = groups[0] if groups else None
    body_tree = None
    if body is not None:
        body_verts = sorted({v.index for f in body['faces'] for v in f.verts})
        position = {index: k for k, index in enumerate(body_verts)}
        bm.verts.ensure_lookup_table()
        body_tree = BVHTree.FromPolygons([bm.verts[i].co.copy() for i in body_verts],
                                         [[position[v.index] for v in f.verts] for f in body['faces']], epsilon=0.0)
    for operation in REFINE['ops']:
        op = operation['op']
        result = dict(id=operation['id'], op=op, status='REFUSED', code=None, targets=[], addedFaces=0, removedFaces=0, addedArea=0.0, removedArea=0.0)
        results.append(result)
        regions = [r for r in operation.get('regions', []) if r.get('view') in VIEW_DIRECTIONS]
        if op == 'remove_debris':
            chosen = []
            refused = None
            for group in groups[1:]:
                if group['area'] >= DEBRIS_SHARE * total or group['index'] in removed_groups or body_tree is None:
                    continue
                gap = min((nearest_distance(body_tree, v.co) for f in group['faces'] for v in f.verts), default=0.0)
                if gap < DEBRIS_GAP:
                    continue
                # No frame is cited: a piece that decides a bound, or lies on the suspected side, stays (rule 19).
                if sets_bound(group):
                    refused = 'SETS_BOUND'
                elif on_suspect_side(group['centroid']):
                    refused = refused or 'ON_SUSPECT_SIDE'
                else:
                    chosen.append(group)
            if not chosen:
                result['code'] = refused or 'NO_TARGET'
                continue
        elif op == 'remove_piece':
            if not regions:
                result['code'] = 'NO_REGION'
                continue
            chosen = []
            refused = None
            for group in groups:
                if group['index'] in removed_groups:
                    continue
                needed = min(REGION_MIN_FACES, max(1, len(group['faces']) // 2))
                named = [r for r in regions if in_box(project(r['view'], group['centroid']), r['box']) and region_faces(tree, group, r) >= needed]
                if not named:
                    continue
                if group['index'] == 0:
                    refused = 'LARGEST_COMPONENT'
                elif group['area'] > PIECE_MAX_SHARE * total:
                    refused = 'PIECE_TOO_LARGE'
                elif on_suspect_side(group['centroid']):
                    refused = 'ON_SUSPECT_SIDE'
                elif not any(wholly_in_region(group, r) for r in named):
                    refused = 'PARTLY_IN_REGION'
                else:
                    chosen.append(group)
            if not chosen:
                result['code'] = refused or 'NO_TARGET'
                continue
        elif op == 'replace_tube':
            # T3 (slice 3, tube.py): measured and built on the welded copy as it came in; committed after every operation,
            # so that twins can be compared and two operations never act on the same faces.
            code, extra, patch, faces = tube_replace(bm, operation, total, TUBE_RULES)
            result['fit'] = extra['fit']
            if code is not None:
                result['code'] = code
                continue
            result['colour'] = extra['colour']
            tubes.append(dict(result=result, patch=patch, faces=faces, part=operation.get('part')))
            continue
        else:
            chosen = None
        if chosen is not None:
            step_removed = sum(groups[index]['area'] for index in removed_groups)
            if step_removed + sum(group['area'] for group in chosen) > REMOVAL_MAX_SHARE * total:
                result['code'] = 'REMOVAL_TOO_LARGE'
                continue
            chosen.sort(key=lambda g: -g['area'])
            for group in chosen:
                removed_groups[group['index']] = operation['id']
                if len(result['targets']) < MAX_TARGETS:
                    result['targets'].append(target_summary('component', group['centroid'], group['area'],
                                                            dict(faces=len(group['faces']), min=group['min'], max=group['max'])))
                result['removedFaces'] += len(group['faces'])
                result['removedArea'] += group['area']
            result['targetCount'] = len(chosen)
            result['extent'] = dict(min=[min(g['min'][a] for g in chosen) for a in range(3)], max=[max(g['max'][a] for g in chosen) for a in range(3)])
            result['status'] = 'APPLIED'
            continue
        if op not in ('close_hole', 'cap_tube_end'):
            result['code'] = 'UNKNOWN_OPERATION'
            continue
        if not regions:
            result['code'] = 'NO_REGION'
            continue
        candidates = [loop for loop in loops if loop['component'] not in removed_groups and any(loop_in_region(tree, loop, r) for r in regions)]
        if not candidates:
            result['code'] = 'NO_TARGET'
            continue
        loop = max(candidates, key=lambda l: l['area'])
        result['targets'].append(target_summary('loop', loop['centroid'], loop['area'],
                                                dict(diameter=loop['diameter'], residual=loop['residual'], vertices=len(loop['points']))))
        if loop['base']:
            result['code'] = 'LOOP_IS_BASE'
            continue
        if on_suspect_side(loop['centroid']):
            result['code'] = 'ON_SUSPECT_SIDE'
            continue
        if loop['area'] <= EPS:
            result['code'] = 'LOOP_DEGENERATE'
            continue
        ring = oriented_ring(loop)
        if ring is None:
            result['code'] = 'LOOP_WINDING'
            continue
        if op == 'cap_tube_end':
            roundness = loop['perimeter'] ** 2 / (4 * math.pi * loop['area'])
            if loop['diameter'] > TUBE_MAX_DIAMETER or loop['residual'] > TUBE_MAX_RESIDUAL or roundness > TUBE_MAX_ROUNDNESS:
                result['code'] = 'NOT_A_TUBE_END'
                continue
            patch = flat_cap(ring)
            limit = TUBE_MAX_GROWTH * loop['area']
        else:
            patch = relaxed_patch(ring, loop['diameter'])
            limit = HOLE_MAX_GROWTH * loop['area']
        if not patch.triangles:
            result['code'] = 'PATCH_EMPTY'
            continue
        added = patch_area(patch)
        if added > limit + EPS:
            result['code'] = 'PATCH_TOO_LARGE'
            continue
        if not within_box(patch, loop['points'], HOLE_BOX_MARGIN):
            result['code'] = 'PATCH_OUTSIDE_LOOP'
            continue
        if crosses_retained(bm, patch):
            result['code'] = 'PATCH_CROSSES_SURFACE'
            continue
        result['colour'] = coloured(bm, patch, loop)
        result['status'] = 'APPLIED'
        result['addedFaces'] = len(patch.triangles)
        result['addedArea'] = added
        patches.append((operation['id'], op, patch))
    # T3: two replaced tubes never share a face (the second is refused), and twins of the same part kind must agree in radius
    # (both refused otherwise): a twin cross-checks a measurement, it never supplies one (rule 19).
    taken = set()
    built = []
    for tube in tubes:
        if tube['faces'] & taken:
            tube['result']['code'] = 'OVERLAPS_OTHER'
            continue
        # Nor may two new tubes of one step cross each other.
        patch = tube['patch']
        tree = BVHTree.FromPolygons([tuple(p) for p in patch.positions], [list(t) for t in patch.triangles], epsilon=0.0)
        if any(tree.overlap(other) for other in built):
            tube['result']['code'] = 'TUBES_CROSS'
            continue
        built.append(tree)
        taken |= tube['faces']
    live = [t for t in tubes if t['result']['code'] is None]
    for tube in live:
        twins = [o for o in live if o is not tube and o['part'] and o['part'] == tube['part']]
        radius = tube['result']['fit']['radius']
        for twin in twins:
            other = twin['result']['fit']['radius']
            if abs(radius - other) > max(TUBE_RULES['twinRadius'], TUBE_RULES['twinShare'] * max(radius, other)):
                tube['result']['code'] = 'TWIN_MISMATCH'
        if twins:
            tube['result']['fit']['twinRadius'] = twins[0]['result']['fit']['radius']
    t3_removed = sum(t['result']['fit']['removedArea'] for t in tubes if t['result']['code'] is None)
    if t3_removed > TUBE_RULES['maxRemovalShare'] * total:
        for tube in tubes:
            if tube['result']['code'] is None:
                tube['result']['code'] = 'REMOVAL_TOO_LARGE'
    t3_doomed = set()
    for tube in tubes:
        result = tube['result']
        if result['code'] is not None:
            continue
        result['status'] = 'APPLIED'
        result['addedFaces'] = len(tube['patch'].triangles)
        result['addedArea'] = result['fit']['addedArea']
        result['removedFaces'] = len(tube['faces'])
        result['removedArea'] = result['fit']['removedArea']
        result['extent'] = result['fit']['removedExtent']
        t3_doomed |= tube['faces']
        patches.append((result['id'], 'replace_tube', tube['patch']))
    doomed = {}
    obj_layer = bm.faces.layers.int.get('keyif_obj')
    poly_layer = bm.faces.layers.int.get('keyif_poly')
    for group in groups:
        if group['index'] in removed_groups:
            for face in group['faces']:
                doomed.setdefault(face[obj_layer], set()).add(face[poly_layer])
    bm.faces.ensure_lookup_table()
    for index in t3_doomed:
        face = bm.faces[index]
        doomed.setdefault(face[obj_layer], set()).add(face[poly_layer])
finally:
    bm.free()

delete_source_faces(doomed)
removed_source = sum(len(polygons) for polygons in doomed.values())
for op_id, op, patch in patches:
    build_patch_object(patch, 'Keyif refine ' + op + ' ' + op_id)
bpy.context.view_layer.update()
source_after = source_face_count() - sum(len(patch.triangles) for _id, _op, patch in patches)
after_bm, _mesh_count, _triangles = analysis_geometry()
try:
    after = topology(after_bm)
finally:
    after_bm.free()
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_yup=True)
with open(os.path.join(os.path.dirname(dst), 'metrics.json'), 'w') as f:
    kind = 'refine-t3' if any(r['op'] == 'replace_tube' for r in results) else 'refine-t1'
    json.dump(dict(schemaVersion=1, kind=kind, operations=results, before=before, after=after,
                   sourceFaces=dict(before=source_before, removed=removed_source, after=source_after)), f, allow_nan=False)
