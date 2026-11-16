"""Selected-loop repair. Source objects, faces, UVs, images and materials are never modified.

Controlled analyse.py definitions precede this file in the workspace script (same Blender process), so the
repair reads exactly the welded world-space (glTF Y-up) geometry the analysis measured. UV/material seams
are welded away there, which keeps seam loops from being mistaken for holes. New faces are written into a
separate patch object with their own vertices, UVs and materials, so no source vertex is moved and no
source UV/material is touched. Colour of new faces extends the neighbouring texture colour."""
src, dst, encoded_report = sys.argv[sys.argv.index('--')+1:]
report = json.loads(encoded_report)
load(src)
operations = report['operations']
completed = []
new_count = 0
warning_counts = {}
original_area = report['surfaceArea']
used_area = 0.0
MAX_IMAGE_PIXELS = 4096 * 4096
IMAGE_CACHE = {}

def warn(code, count):
    warning_counts[code] = warning_counts.get(code, 0) + count

def source_corners(bm, face):
    """(material, [(glTF position, uv)]) of the source polygon behind a welded face, or None."""
    obj_layer = bm.faces.layers.int.get('keyif_obj')
    poly_layer = bm.faces.layers.int.get('keyif_poly')
    if obj_layer is None or poly_layer is None:
        return None
    object_index = face[obj_layer]
    polygon_index = face[poly_layer]
    if object_index < 0 or object_index >= len(SOURCE_OBJECTS):
        return None
    obj = bpy.data.objects.get(SOURCE_OBJECTS[object_index])
    if obj is None or obj.type != 'MESH' or polygon_index < 0 or polygon_index >= len(obj.data.polygons):
        return None
    mesh = obj.data
    polygon = mesh.polygons[polygon_index]
    uv_layer = mesh.uv_layers.active
    corners = []
    for loop_index in polygon.loop_indices:
        position = gltf(obj.matrix_world @ mesh.vertices[mesh.loops[loop_index].vertex_index].co)
        corners.append((position, uv_layer.data[loop_index].uv.copy() if uv_layer else None))
    material = mesh.materials[polygon.material_index] if polygon.material_index < len(mesh.materials) else None
    return material, corners

def corner_uv(corners, position):
    best = min(corners, key=lambda c: (c[0]-position).length)
    if (best[0]-position).length <= 1e-4 and best[1] is not None:
        return best[1]
    return None

def componentwise(a, b):
    return Vector((a[0]*b[0], a[1]*b[1], a[2]*b[2]))

def find_image(socket, depth=3):
    """(image, colour multiplier) feeding a colour socket, or (None, None).

    The glTF importer multiplies the texture by baseColorFactor with a Mix(MULTIPLY) node when the factor is not
    white, so the unlinked colour input of such a node is the factor that must be applied to every texel."""
    for link in socket.links:
        node = link.from_node
        if node.type == 'TEX_IMAGE' and node.image:
            return node.image, Vector((1.0,1.0,1.0))
        if depth <= 0:
            continue
        if node.type in {'MIX', 'MIX_RGB'} and getattr(node, 'blend_type', '') == 'MULTIPLY':
            image = None
            multiplier = Vector((1.0,1.0,1.0))
            for candidate in node.inputs:
                if candidate.type != 'RGBA' or not getattr(candidate, 'enabled', True):
                    continue
                if candidate.is_linked:
                    found, inner = find_image(candidate, depth-1)
                    if found:
                        image = found
                        multiplier = componentwise(multiplier, inner)
                else:
                    multiplier = componentwise(multiplier, candidate.default_value)
            if image:
                return image, multiplier
        for candidate in node.inputs:
            if candidate.is_linked:
                image, multiplier = find_image(candidate, depth-1)
                if image:
                    return image, multiplier
    return None, None

def material_colour(material):
    """(linear base colour factor, base colour image or None, texel multiplier); 50% grey when nothing is known."""
    one = Vector((1.0,1.0,1.0))
    if material is None:
        return Vector((0.5,0.5,0.5)), None, one
    factor = Vector(material.diffuse_color[:3])
    image = None
    multiplier = one
    if material.use_nodes and material.node_tree:
        shader = next((n for n in material.node_tree.nodes if n.type=='BSDF_PRINCIPLED'), None)
        if shader:
            socket = shader.inputs['Base Color']
            factor = Vector(socket.default_value[:3])
            image, found = find_image(socket)
            if image:
                multiplier = found
    return factor, image, multiplier

def image_pixels(image):
    if image.name in IMAGE_CACHE:
        return IMAGE_CACHE[image.name]
    result = None
    try:
        import numpy
        width, height = image.size
        if width > 0 and height > 0 and width * height <= MAX_IMAGE_PIXELS:
            data = numpy.empty(len(image.pixels), dtype=numpy.float32)
            image.pixels.foreach_get(data)
            channels = len(data) // (width * height)
            if channels >= 3:
                result = (width, height, channels, data)
    except Exception:
        result = None
    IMAGE_CACHE[image.name] = result
    return result

def srgb_to_linear(value):
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

def sample_texture(image, uv):
    """Texel colour in LINEAR space (what Principled 'Base Color' and glTF baseColorFactor use).

    Image.pixels returns the stored values without colour management: for an 8-bit sRGB image they are
    sRGB-encoded, so they are decoded here. Float images hold linear values already."""
    pixels = image_pixels(image)
    if not pixels:
        return None
    width, height, channels, data = pixels
    x = min(width-1, max(0, int((uv[0] % 1.0) * width)))
    y = min(height-1, max(0, int((uv[1] % 1.0) * height)))
    i = (y * width + x) * channels
    rgb = [float(data[i]), float(data[i+1]), float(data[i+2])]
    if not image.is_float and image.colorspace_settings.name == 'sRGB':
        rgb = [srgb_to_linear(min(1.0, max(0.0, c))) for c in rgb]
    return Vector(rgb)

def neighbour_colour(bm, edges):
    """Edge-length weighted colour next to a loop: (colour, code, uv).

    Valid UV-backed texture samples extend the neighbouring texture colour (COLOUR_EXTENDED). When UV
    sampling is impossible the neighbouring base colour factor is used and recorded as COLOUR_FALLBACK.
    Source texels are read, never written."""
    sampled = Vector((0.0,0.0,0.0)); sampled_weight = 0.0; sampled_uv = Vector((0.0,0.0))
    fallback = Vector((0.0,0.0,0.0)); fallback_weight = 0.0
    for edge in edges:
        face = edge.link_faces[0]
        length = edge.calc_length()
        info = source_corners(bm, face)
        material, corners = info if info else (None, None)
        factor, image, multiplier = material_colour(material)
        fallback += factor * length; fallback_weight += length
        if image and corners:
            a = corner_uv(corners, edge.verts[0].co)
            b = corner_uv(corners, edge.verts[1].co)
            if a is not None and b is not None:
                middle = (a + b) / 2
                texel = sample_texture(image, middle)
                if texel is not None:
                    sampled += componentwise(texel, multiplier) * length; sampled_weight += length; sampled_uv += middle * length
    if sampled_weight > EPS:
        return sampled / sampled_weight, 'COLOUR_EXTENDED', sampled_uv / sampled_weight
    if fallback_weight > EPS:
        return fallback / fallback_weight, 'COLOUR_FALLBACK', None
    return Vector((0.5,0.5,0.5)), 'COLOUR_FALLBACK', None

def colour_material(colour):
    material = bpy.data.materials.new('Repair neighbouring colour')
    material.use_nodes = True
    rgba = (colour[0], colour[1], colour[2], 1.0)
    material.diffuse_color = rgba
    shader = next(n for n in material.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
    shader.inputs['Base Color'].default_value = rgba
    return material

def face_direction(edge):
    """(from, to) vertices in which the edge's single retained face traverses it."""
    for loop in edge.link_faces[0].loops:
        if loop.edge == edge:
            return loop.vert, loop.link_loop_next.vert
    return None

def newell(points):
    normal = Vector((0.0,0.0,0.0))
    for i, p in enumerate(points):
        normal += p.cross(points[(i+1) % len(points)])
    return normal

class Patch:
    """New geometry in glTF coordinates; each triangle has its own UV corners and material slot."""
    def __init__(self):
        self.positions = []; self.triangles = []; self.uvs = []; self.materials = []; self.material_ids = []

    def vertex(self, position):
        self.positions.append(position.copy())
        return len(self.positions) - 1

    def material(self, material):
        if material not in self.materials:
            self.materials.append(material)
        return self.materials.index(material)

    def triangle(self, ids, uvs, material_id):
        self.triangles.append(tuple(ids)); self.uvs.append(uvs); self.material_ids.append(material_id)

def build_patch_object(patch, name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(blender(p)) for p in patch.positions], [], [list(t) for t in patch.triangles])
    if len(mesh.polygons) != len(patch.triangles):
        raise RuntimeError('Patch mesh construction changed the face count')
    for material in patch.materials:
        mesh.materials.append(material)
    uv_layer = mesh.uv_layers.new(name='UVMap')
    for polygon, uvs, material_id in zip(mesh.polygons, patch.uvs, patch.material_ids):
        polygon.material_index = material_id
        for corner, loop_index in enumerate(polygon.loop_indices):
            uv_layer.data[loop_index].uv = (uvs[corner][0], uvs[corner][1])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj

def crosses_retained(bm, patch):
    """True when a new triangle crosses retained surface it does not touch at the seam."""
    if not patch.triangles:
        return False
    bm.faces.ensure_lookup_table()
    retained_tree = BVHTree.FromBMesh(bm, epsilon=0.0)
    new_tree = BVHTree.FromPolygons([tuple(p) for p in patch.positions], [list(t) for t in patch.triangles], epsilon=0.0)
    for old_index, new_index in retained_tree.overlap(new_tree):
        if old_index >= len(bm.faces) or new_index >= len(patch.triangles):
            continue
        new_positions = [patch.positions[i] for i in patch.triangles[new_index]]
        touches = any((v.co - n).length <= 2 * EPS for v in bm.faces[old_index].verts for n in new_positions)
        if not touches:
            return True
    return False

def repair_loops(bm, operation):
    """cap_base / fill_holes on welded boundary loops. Returns a Patch (possibly empty)."""
    global used_area
    patch = Patch()
    height_limit = max(0.005, 0.01 * report['bounds']['height'])
    diagonal = math.sqrt(sum(report['bounds'][a]**2 for a in ['width','height','depth']))
    for _first, vertices, edges in list(boundary_loops(bm)):
        points = [v.co.copy() for v in vertices]
        center = sum(points, Vector((0.0,0.0,0.0))) / len(points)
        normal = newell(points)
        area = normal.length / 2
        if area <= EPS:
            continue
        normal.normalize()
        residual = max(abs((p-center).dot(normal)) for p in points)
        diameter = math.sqrt(sum((max(p[a] for p in points)-min(p[a] for p in points))**2 for a in range(3)))
        base = abs(normal.y) >= 0.99 and max(abs(p.y) for p in points) <= height_limit
        if residual > 0.002:
            continue
        if operation == 'cap_base' and not base:
            continue
        if operation == 'fill_holes' and (base or diameter > min(0.05, diagonal * 0.05) or used_area + area > original_area * 0.05):
            continue
        # The new surface traverses each shared edge opposite to the retained face (consistent winding).
        directions = [face_direction(e) for e in edges]
        if any(d is None for d in directions):
            continue
        forward = [directions[i][0] == vertices[i] and directions[i][1] == vertices[(i+1) % len(vertices)] for i in range(len(vertices))]
        if not (all(forward) or not any(forward)):
            continue
        ring = [v.co.copy() for v in (reversed(vertices) if all(forward) else vertices)]
        loop = Patch()
        top_ids = [loop.vertex(p) for p in ring]
        cap_ids = list(top_ids)
        skirt = False
        if operation == 'cap_base':
            # Project only the vertices that are above the ground plane (<= height_limit); a skirt bridges the gap so no
            # source vertex moves. Vertices already on the plane are reused, so no coincident duplicates are created.
            for i, p in enumerate(ring):
                if abs(p.y) > EPS:
                    skirt = True
                    cap_ids[i] = loop.vertex(Vector((p.x, 0.0, p.z)))
        cap_points = [loop.positions[i] for i in cap_ids]
        cap_normal = newell(cap_points)
        if cap_normal.length <= EPS:
            continue
        tessellated = tessellate_polygon([cap_points])
        tessellated_area = sum((cap_points[b]-cap_points[a]).cross(cap_points[c]-cap_points[a]).length / 2 for a, b, c in tessellated)
        if not tessellated or abs(tessellated_area - cap_normal.length / 2) > max(EPS, cap_normal.length / 2 * 0.001):
            continue
        zero = (0.0, 0.0)
        def add(ids):
            """Append a triangle unless it is degenerate (repeated vertex or area below EPS^2)."""
            if len(set(ids)) < 3:
                return
            a, b, c = (loop.positions[i] for i in ids)
            if (b-a).cross(c-a).length <= 2 * EPS * EPS:
                return
            loop.triangle(ids, [zero, zero, zero], 0)
        for a, b, c in tessellated:
            ids = (cap_ids[a], cap_ids[b], cap_ids[c])
            triangle_normal = (cap_points[b]-cap_points[a]).cross(cap_points[c]-cap_points[a])
            if triangle_normal.dot(cap_normal) < 0:
                ids = (ids[0], ids[2], ids[1])
            add(ids)
        if skirt:
            # The retained edge runs ring[i+1] -> ring[i]; skirt triangles traverse it the other way.
            n = len(ring)
            for i in range(n):
                u, v = (i+1) % n, i
                add((top_ids[v], top_ids[u], cap_ids[u]))
                add((top_ids[v], cap_ids[u], cap_ids[v]))
        if not loop.triangles:
            continue
        if crosses_retained(bm, loop):
            warn('LOOP_SKIPPED_OVERLAP', 1)
            continue
        colour, code, uv = neighbour_colour(bm, edges)
        uv = (uv[0], uv[1]) if uv is not None else zero
        material_id = patch.material(colour_material(colour))
        offset = len(patch.positions)
        patch.positions.extend(loop.positions)
        for ids in loop.triangles:
            patch.triangle(tuple(i + offset for i in ids), [uv, uv, uv], material_id)
        warn(code, len(loop.triangles))
        if operation == 'fill_holes':
            used_area += area
    return patch

def repair_mirror(bm, current_report, operation):
    """Copy only the inferred missing patch across the plane, with source materials and mirrored UVs."""
    axis = 0 if operation == 'mirror_x' else 2
    patch = Patch()
    plane = current_report['symmetry']['x' if axis == 0 else 'z']
    candidates = mirror_candidates(bm, axis)
    patch_area = sum(face.calc_area() for face, _targets in candidates)
    if not (plane['score'] is not None and plane['score'] >= 0.95 and plane['matchedFraction'] is not None
            and plane['matchedFraction'] >= 0.9 and plane['missingSide'] and patch_area / (original_area + patch_area) <= 0.15):
        return patch
    for source, targets in candidates:
        side = 'negative' if sum(v.co[axis] for v in targets) < 0 else 'positive'
        if side != plane['missingSide']:
            continue
        # Mirroring reverses winding: new corner i sits on targets[2-i], the reflection of source.verts[2-i].
        order = [2, 1, 0]
        info = source_corners(bm, source)
        material, corners = info if info else (None, None)
        uvs = []
        missing = False
        for k in order:
            uv = corner_uv(corners, source.verts[k].co) if corners else None
            missing = missing or uv is None
            uvs.append((uv[0], uv[1]) if uv is not None else (0.0, 0.0))
        if missing:
            warn('MIRROR_UV_MISSING', 1)
        ids = [patch.vertex(targets[k].co) for k in order]
        patch.triangle(ids, uvs, patch.material(material if material is not None else colour_material(Vector((0.5,0.5,0.5)))))
    return patch

# The rim of a reconstructed scan curls by a few millimetres across the sweep that starts at it (measured: up to 9 mm
# on a wardrobe); a panel through the body of a product is centimetres deep.
CUT_TOLERANCE = 0.01

# How far from the new surface retained surface is followed when it is asked whether it passes through.
CUT_BAND = 0.05

def cuts_retained(bm, patch, tolerance=CUT_TOLERANCE):
    """True when retained surface passes through a new triangle: within the triangle's outline it reaches more than
    the tolerance to both sides of the triangle's plane.

    The retained surface is followed from each face that meets the new triangle, through neighbours that stay over
    the triangle and near its plane, so the answer does not depend on how finely the scan is tessellated. A sweep
    along the floor meets the bottom edges of the sides, which rise from the plane to one side only: that is
    contact, not a cut (v1's `crosses_retained` refuses it)."""
    if not patch.triangles:
        return False
    bm.faces.ensure_lookup_table()
    retained_tree = BVHTree.FromBMesh(bm, epsilon=0.0)
    new_tree = BVHTree.FromPolygons([tuple(p) for p in patch.positions], [list(t) for t in patch.triangles], epsilon=0.0)
    pairs = {}
    for old_index, new_index in retained_tree.overlap(new_tree):
        if old_index < len(bm.faces) and new_index < len(patch.triangles):
            pairs.setdefault(new_index, []).append(old_index)
    for new_index, starts in pairs.items():
        corners = [patch.positions[i] for i in patch.triangles[new_index]]
        normal = (corners[1]-corners[0]).cross(corners[2]-corners[0])
        if normal.length <= EPS * EPS:
            continue
        normal.normalize()
        def over(point):
            return all((corners[(i+1) % 3]-corners[i]).cross(point-corners[i]).dot(normal) >= -1e-9 for i in range(3))
        seen = set(starts)
        queue = list(starts)
        low = high = 0.0
        while queue:
            face = bm.faces[queue.pop()]
            distances = [(v.co - corners[0]).dot(normal) for v in face.verts]
            near = [d for v, d in zip(face.verts, distances) if abs(d) <= CUT_BAND and over(v.co - normal * d)]
            # The faces that meet the triangle count whole; further faces only where they are over it.
            for d in (distances if face.index in starts else near):
                low = min(low, d)
                high = max(high, d)
            if low < -tolerance and high > tolerance:
                return True
            if near or face.index in starts:
                for edge in face.edges:
                    for other in edge.link_faces:
                        if other.index not in seen:
                            seen.add(other.index)
                            queue.append(other.index)
    return False

def repair_back(bm):
    """cap_back (OC-07): a flat panel on the back plane of the aligned declared box. The ring need not be flat: a skirt
    joins it to the panel, so no source vertex moves. Returns a Patch (possibly empty)."""
    patch = Patch()
    back, reason = open_back(bm, report['declared'])
    if not back:
        warn('CAP_BACK_SKIPPED_' + reason, 0)
        return patch
    ring = back['ring']
    outline = back['outline']
    owner = back['owner']
    loop = Patch()
    top_ids = [loop.vertex(p) for p in ring]
    # A ring vertex that already is its outline point is reused, so no coincident duplicates are created.
    cap_ids = []
    for k, q in enumerate(outline):
        same = next((i for i, p in enumerate(ring) if owner[i] == k and (p - q).length <= EPS), None)
        cap_ids.append(top_ids[same] if same is not None else loop.vertex(q))
    cap_points = [loop.positions[i] for i in cap_ids]
    cap_normal = newell(cap_points)
    if cap_normal.length <= EPS:
        warn('CAP_BACK_SKIPPED_SHAPE', 0)
        return patch
    zero = (0.0, 0.0)
    def add(ids):
        if len(set(ids)) < 3:
            return
        a, b, c = (loop.positions[i] for i in ids)
        if (b-a).cross(c-a).length <= 2 * EPS * EPS:
            return
        loop.triangle(ids, [zero, zero, zero], 0)
    n = len(outline)
    # Every edge of the panel's outline must carry a panel triangle, or the panel and the skirt do not meet. A fan
    # from the middle does that whenever the outline is seen whole from its middle (a rectangle with ragged, partly
    # straight sides is); a polygon tessellation may skip the points of a straight side.
    middle = sum(cap_points, Vector((0.0, 0.0, 0.0))) / n
    unit = cap_normal.normalized()
    if all((cap_points[i]-middle).cross(cap_points[(i+1) % n]-middle).dot(unit) > 4 * EPS * EPS for i in range(n)):
        middle_id = loop.vertex(middle)
        for i in range(n):
            add((middle_id, cap_ids[i], cap_ids[(i+1) % n]))
    else:
        used = set()
        for a, b, c in tessellate_polygon([cap_points]):
            ids = (cap_ids[a], cap_ids[b], cap_ids[c])
            if (cap_points[b]-cap_points[a]).cross(cap_points[c]-cap_points[a]).dot(cap_normal) < 0:
                ids = (ids[0], ids[2], ids[1])
            before = len(loop.triangles)
            add(ids)
            if len(loop.triangles) > before:
                used.update(frozenset((ids[k], ids[(k+1) % 3])) for k in range(3))
        if any(cap_ids[i] != cap_ids[(i+1) % n] and frozenset((cap_ids[i], cap_ids[(i+1) % n])) not in used for i in range(n)):
            warn('CAP_BACK_SKIPPED_SHAPE', 0)
            return patch
    # The sweep from the ring to the outline. The retained edge runs ring[i+1] -> ring[i]; these run the other way.
    for i in range(len(ring)):
        u, v = (i+1) % len(ring), i
        add((top_ids[v], top_ids[u], cap_ids[owner[u]]))
        add((top_ids[v], cap_ids[owner[u]], cap_ids[owner[v]]))
    if not loop.triangles:
        return patch
    if cuts_retained(bm, loop):
        warn('LOOP_SKIPPED_OVERLAP', 1)
        return patch
    colour, code, uv = neighbour_colour(bm, back['edges'])
    uv = (uv[0], uv[1]) if uv is not None else zero
    material_id = patch.material(colour_material(colour))
    patch.positions.extend(loop.positions)
    for ids in loop.triangles:
        patch.triangle(ids, [uv, uv, uv], material_id)
    warn(code, len(loop.triangles))
    return patch

# OC-07: a v2 report carries the turn that puts the scan's front at +Z. It is applied to the objects' transforms
# (no vertex is edited), after checking that this geometry still gives the same turn.
applied_yaw = 0.0
if report.get('schemaVersion') == 2:
    stored = report.get('alignment')
    if stored and not stored['uncertain']:
        bm, _mesh_count, _triangles = analysis_geometry()
        try:
            found = alignment(bm, report['declared'])
        finally:
            bm.free()
        difference = abs(found['yaw'] - stored['yaw']) % (2*math.pi)
        if found['uncertain'] or min(difference, 2*math.pi - difference) > math.radians(0.5):
            # The same input gives the same answer, so this is not a fault to retry: nothing is done, and the caller
            # reads a repair without operations as 'no safe repair'.
            warn('ALIGNMENT_MISMATCH', 0)
            operations = []
        else:
            applied_yaw = stored['yaw']
            # A turn about glTF +Y is a turn about Blender +Z.
            turn_matrix = Matrix.Rotation(applied_yaw, 4, 'Z')
            for obj in bpy.context.scene.objects:
                if obj.parent is None:
                    obj.matrix_world = turn_matrix @ obj.matrix_world
    else:
        operations = [operation for operation in operations if operation != 'cap_back']

for operation in operations:
    bpy.context.view_layer.update()
    current_report = analyse(src)
    if current_report['nonManifoldEdgeCount'] or current_report['branchedBoundaryCount'] or current_report['safetyLimitsHit'] or current_report['omittedLoopCount']:
        continue
    bm, _mesh_count, _triangles = analysis_geometry()
    try:
        patch = repair_back(bm) if operation == 'cap_back' else repair_mirror(bm, current_report, operation) if operation.startswith('mirror_') else repair_loops(bm, operation)
        if patch.triangles:
            build_patch_object(patch, 'Keyif repair ' + operation)
            completed.append(operation)
            new_count += len(patch.triangles)
    finally:
        bm.free()
# A no-op never becomes a purported repaired version.
if not completed:
    warn('NO_SAFE_REPAIR_OPERATION', 0)
bpy.context.view_layer.update()
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_yup=True)
warnings = [dict(code=code, faceCount=count) for code, count in sorted(warning_counts.items())]
with open(os.path.join(os.path.dirname(dst), 'metrics.json'), 'w') as f:
    metrics = dict(schemaVersion=1, operations=completed, newFaceCount=new_count, warnings=warnings)
    if report.get('schemaVersion') == 2:
        metrics.update(schemaVersion=2, yaw=applied_yaw)
    json.dump(metrics, f, allow_nan=False)
