"""OC-11 floor removal (docs/tasks/capture/OC-11-floor-removal.md): the operation `remove_floor`.

Concatenated between analyse.py and repair.py for a v2 repair, so analyse.py's measurement and repair.py's patch and
colour helpers are in scope when `remove_floor` is called (from repair.py, after its definitions).

UNLIKE every other operation, this one edits the source meshes: each is cut by a horizontal plane at the stored cut
height and everything below is deleted (the fused floor and the lowest millimetres of what stands in it). Retained faces
keep their UVs and materials; bisect interpolates the UVs of the cut edges. The cut is closed only along its own cross
section: every boundary loop the cut leaves lies on the plane and is filled flat, facing down, in a separate patch object
coloured from the retained faces next to it. Nothing else is added. The model is then moved down onto y = 0."""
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
        for k, (flat, area, _edges, _piece) in enumerate(rings):
            if len(containers[k]) % 2:
                continue
            holes = [j for j in range(len(rings)) if len(containers[j]) == len(containers[k]) + 1 and k in containers[j]]
            group = [k] + holes
            offset = len(points)
            for j in group:
                points.extend(rings[j][0])
                owner.extend([j] * len(rings[j][0]))
            found = tessellate_polygon([rings[j][0] for j in group])
            group_points = points[offset:]
            filled = sum((group_points[b]-group_points[a]).cross(group_points[c]-group_points[a]).length / 2 for a, b, c in found)
            expected = area - sum(rings[j][1] for j in holes)
            if not found or abs(filled - expected) > max(EPS, expected * 0.001):
                return None, 'FLOOR_CUT_FILL_MISMATCH'
            tris.extend((a + offset, b + offset, c + offset) for a, b, c in found)
        patch = Patch()
        ids = [patch.vertex(p) for p in points]
        materials = {}
        codes = {}
        zero = (0.0, 0.0)
        for a, b, c in tris:
            corners = [a, b, c]
            # Down, out of the retained solid above the plane.
            if (points[b]-points[a]).cross(points[c]-points[a]).y > 0:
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
        return (patch, len(rings)), None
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
    patch, loops = found
    if not patch.triangles:
        warn('FLOOR_CUT_EMPTY', 0)
        return None, 0
    build_patch_object(patch, 'Keyif repair remove_floor')
    warn('FLOOR_FACES_REMOVED', removed)
    # Onto y = 0 at the cut: a move of every root object (a glTF +Y move is a Blender +Z move).
    down = Matrix.Translation((0.0, 0.0, -cut_y))
    for obj in bpy.context.scene.objects:
        if obj.parent is None:
            obj.matrix_world = down @ obj.matrix_world
    return dict(cut=measured['layer']['cut'], removedFaceCount=removed, debrisComponents=debris, capLoops=loops), len(patch.triangles)
