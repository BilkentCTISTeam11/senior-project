"""Bounded evaluated geometry analysis. Coordinates in reports are glTF Y-up metres."""
import bpy, bmesh, sys, json, math, hashlib, os
from mathutils import Vector, Matrix
from mathutils.geometry import tessellate_polygon
from mathutils.kdtree import KDTree
from mathutils.bvhtree import BVHTree

EPS = 1e-5
MAX_TRIANGLES = 500000
MAX_LOOPS = 128
MAX_SAMPLES = 10000

def gltf(v):
    return Vector((v.x, v.z, -v.y))

def blender(v):
    return Vector((v[0], -v[2], v[1]))

def load(src):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)

# Names of the evaluated source objects, indexed by the 'keyif_obj' face layer below.
SOURCE_OBJECTS = []

def analysis_geometry():
    """Welded world-space (glTF Y-up) copy used by analysis AND repair.

    Importers duplicate vertices along UV/material/normal seams. Welding makes those seams invisible, so
    boundary loops describe real geometry holes only. Each face remembers its source object/polygon in
    int layers so repair can sample neighbouring colour/UVs; the output mesh is never welded."""
    bm = bmesh.new()
    obj_layer = bm.faces.layers.int.new('keyif_obj')
    poly_layer = bm.faces.layers.int.new('keyif_poly')
    meshes = sorted((o for o in bpy.context.scene.objects if o.type == 'MESH'), key=lambda o:o.name)
    SOURCE_OBJECTS[:] = [o.name for o in meshes]
    depsgraph = bpy.context.evaluated_depsgraph_get()
    triangles = 0
    for object_index, obj in enumerate(meshes):
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            mesh.calc_loop_triangles()
            triangles += len(mesh.loop_triangles)
            if triangles > MAX_TRIANGLES:
                break
            vertices = [bm.verts.new(gltf(obj.matrix_world @ v.co)) for v in mesh.vertices]
            for polygon in mesh.polygons:
                try:
                    face = bm.faces.new([vertices[i] for i in polygon.vertices])
                    face[obj_layer] = object_index
                    face[poly_layer] = polygon.index
                except ValueError:
                    pass
        finally:
            evaluated.to_mesh_clear()
    if triangles <= MAX_TRIANGLES:
        bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=EPS)
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    bm.edges.index_update()
    bm.faces.index_update()
    bm.normal_update()
    return bm, len(meshes), triangles

def boundary_loops(bm):
    """Closed, simple boundary loops of the welded mesh as (first_edge, vertices, edges).

    A vertex with a boundary degree other than two (branch/dangling chain) ends the walk, so branched
    boundaries are never yielded and therefore never capped."""
    boundary = [e for e in bm.edges if len(e.link_faces)==1]
    adjacency = {}
    for edge in boundary:
        for v in edge.verts:
            adjacency.setdefault(v.index,[]).append(edge)
    remaining = set(boundary)
    for first in boundary:
        if first not in remaining:
            continue
        start = first.verts[0]
        current = start
        vertices = [start]
        edges = []
        edge = first
        closed = False
        while edge in remaining:
            remaining.remove(edge)
            edges.append(edge)
            current = edge.other_vert(current)
            if current == start:
                closed = True
                break
            vertices.append(current)
            candidates = [e for e in adjacency.get(current.index,[]) if e in remaining]
            if len(adjacency.get(current.index,[]))!=2 or len(candidates)!=1:
                break
            edge = candidates[0]
        if closed and len(vertices)>=3:
            yield first, vertices, edges

def mirror_candidates(bm, axis):
    # Infer only a missing patch with an already-existing complete seam. Never reconstruct a half.
    bm.verts.ensure_lookup_table(); bm.verts.index_update()
    tree = KDTree(len(bm.verts))
    for v in bm.verts: tree.insert(v.co, v.index)
    tree.balance()
    surface = BVHTree.FromBMesh(bm, epsilon=0.0)
    known = {frozenset(v.index for v in f.verts) for f in bm.faces}
    candidates = []
    used = set()
    for face in bm.faces:
        if len(face.verts)!=3: continue
        targets = []
        reflected = []
        for vertex in face.verts:
            p = vertex.co.copy(); p[axis] *= -1
            reflected.append(p)
            found = tree.find(p)
            if not found or found[2]>EPS: break
            target=bm.verts[found[1]]
            if not any(e.is_boundary for e in target.link_edges): break
            targets.append(target)
        if len(targets)!=3 or len(set(targets))!=3: continue
        key=frozenset(v.index for v in targets)
        if key in known or key in used: continue
        center=sum(reflected,Vector())/3
        nearest=surface.find_nearest(center)
        if not nearest or nearest[3]<=max(EPS,0.0001): continue
        # A patch is credible only when each edge is an existing boundary edge.
        if any(not any(e.other_vert(targets[i])==targets[(i+1)%3] and e.is_boundary for e in targets[i].link_edges) for i in range(3)): continue
        used.add(key); candidates.append((face,targets))
    return candidates

def analyse(src):
    bm, mesh_count, triangle_count = analysis_geometry()
    try:
        positions = [v.co for v in bm.verts]
        lo = [min((p[a] for p in positions),default=0.0) for a in range(3)]
        hi = [max((p[a] for p in positions),default=0.0) for a in range(3)]
        bounds = dict(min=lo,max=hi,width=hi[0]-lo[0],height=hi[1]-lo[1],depth=hi[2]-lo[2])
        diagonal = (Vector(hi)-Vector(lo)).length
        component = {}
        components = 0
        for vertex in bm.verts:
            if vertex.index in component:
                continue
            stack = [vertex]
            component[vertex.index] = components
            while stack:
                v = stack.pop()
                for edge in v.link_edges:
                    other = edge.other_vert(v)
                    if other.index not in component:
                        component[other.index] = components
                        stack.append(other)
            components += 1
        boundary = [e for e in bm.edges if len(e.link_faces)==1]
        non_manifold = sum(1 for e in bm.edges if len(e.link_faces)>2 or len(e.link_faces)==0)
        adjacency = {}
        for edge in boundary:
            for v in edge.verts:
                adjacency.setdefault(v.index,[]).append(edge)
        branched = sum(1 for edges in adjacency.values() if len(edges)!=2)
        loops = []
        omitted = 0
        for first, vertices, _edges in boundary_loops(bm):
            if len(loops)>=MAX_LOOPS:
                omitted += 1
                continue
            points = [v.co.copy() for v in vertices]
            centroid = sum(points,Vector())/len(points)
            normal = Vector()
            for i,p in enumerate(points):
                normal += p.cross(points[(i+1)%len(points)])
            area = normal.length/2
            normal = normal.normalized() if normal.length>EPS else Vector((0,1,0))
            residual = max(abs((p-centroid).dot(normal)) for p in points)
            perimeter = sum((p-points[(i+1)%len(points)]).length for i,p in enumerate(points))
            # Bounding-box diagonal is a conservative upper bound on diameter.
            diameter = math.sqrt(sum((max(p[a] for p in points)-min(p[a] for p in points))**2 for a in range(3)))
            # tessellate_polygon returns INDEX triples into the polyline it was given, not coordinates.
            tris = tessellate_polygon([points])
            triangulated_area = sum((points[b]-points[a]).cross(points[c]-points[a]).length/2 for a,b,c in tris)
            simple = bool(tris) and abs(triangulated_area-area)<=max(EPS,area*0.001)
            base = abs(normal.y)>=0.99 and max(abs(p.y) for p in points)<=max(0.005,0.01*bounds['height'])
            loops.append(dict(id=str(first.index),componentId=component[vertices[0].index],vertexCount=len(points),perimeter=perimeter,area=area,diameter=diameter,centroid=list(centroid),planeResidual=residual,baseCandidate=base,simple=simple))
        surface = sum(f.calc_area() for f in bm.faces)
        downward = sum(f.calc_area()*abs(f.normal.y) for f in bm.faces if f.normal.y < -0.9)
        base_area = sum(l['area'] for l in loops if l['baseCandidate'])
        coverage = downward/(downward+base_area) if downward+base_area>EPS else None
        symmetry = {}
        # Deterministic surface-centroid samples against evaluated world-space triangles.
        face_list = list(bm.faces)
        samples = [f.calc_center_median() for f in face_list[::max(1,math.ceil(len(face_list)/MAX_SAMPLES))]]
        surface_tree = BVHTree.FromBMesh(bm, epsilon=0.0) if face_list else None
        for name,axis in [('x',0),('z',2)]:
            distances = []
            for p in samples:
                reflected=p.copy(); reflected[axis]*=-1
                found=surface_tree.find_nearest(reflected)
                distances.append(found[3] if found else diagonal)
            matched=sum(d<=max(EPS,0.005*diagonal) for d in distances)/len(distances) if distances else None
            score=max(0.0,1-sum(distances)/len(distances)/max(diagonal,EPS)) if distances else None
            patches=mirror_candidates(bm,axis) if not non_manifold and not branched else []
            areas=[0.0,0.0]
            for face,targets in patches:
                side=0 if sum(v.co[axis] for v in targets)<0 else 1
                areas[side]+=face.calc_area()
            missing_side=None; missing_fraction=None
            if bool(areas[0]) != bool(areas[1]):
                missing_side='negative' if areas[0] else 'positive'
                missing_area=sum(areas)
                missing_fraction=missing_area/(surface+missing_area) if surface+missing_area>EPS else None
            symmetry[name]=dict(score=score,matchedFraction=matched,missingSide=missing_side,missingAreaFraction=missing_fraction)
        best = max(('x','z'),key=lambda p:(symmetry[p]['score'] if symmetry[p]['score'] is not None else -1,p=='x')) if samples else None
        symmetry['bestPlane'] = best
        with open(src,'rb') as source_file:
            input_hash = hashlib.sha256(source_file.read()).hexdigest()
        return dict(schemaVersion=1,inputHash=input_hash,units='m',bounds=bounds,meshCount=mesh_count,componentCount=components,triangleCount=triangle_count,surfaceArea=surface,boundaryEdgeCount=len(boundary),nonManifoldEdgeCount=non_manifold,branchedBoundaryCount=branched,loops=loops,omittedLoopCount=omitted,baseCoverage=coverage,openBase=base_area>EPS,symmetry=symmetry,safetyLimitsHit=triangle_count>MAX_TRIANGLES,selector='heuristic-v1',strategy=dict(strategy='none'),operations=[],skipReasons=[])
    finally:
        bm.free()

# ---- OC-07 (heuristic-v2): alignment to the declared box, and the open back ----------------------------------
# A scan is upright but turned about Y by an unknown angle. Everything here works on the welded analysis copy.
ALIGN_MAX_RATIO = 1.10
ALIGN_MAX_COST = 0.30
ALIGN_MIN_GAP = 0.03
OPENING_MIN_SHARE = 0.25
OPEN_BACK_MIN_SHARE = 0.30
# The opening may run on over the bottom or the top (one loop for a scan without back and bottom). On a low, deep
# product the bottom is the larger part (a sofa: 0.45 of the loop's area looks backwards), so the direction only
# rules out an opening that does not look backwards at all; how much of the back it covers decides.
OPENING_MIN_HORIZONTAL = 0.35
OPEN_BACK_MIN_COS = 0.35
BOX_GROWTH = 0.10

def loop_ring(vertices, edges):
    """The loop's points in the order a cap that continues the retained surface runs, or None when the faces
    around it disagree. The Newell normal of this ring points out of the model through the hole."""
    forward = []
    for i, edge in enumerate(edges):
        direction = None
        for loop in edge.link_faces[0].loops:
            if loop.edge == edge:
                direction = (loop.vert, loop.link_loop_next.vert)
        if direction is None:
            return None
        forward.append(direction[0] == vertices[i] and direction[1] == vertices[(i+1) % len(vertices)])
    if all(forward):
        return [v.co.copy() for v in reversed(vertices)]
    if not any(forward):
        return [v.co.copy() for v in vertices]
    return None

def ring_normal(points):
    normal = Vector((0.0, 0.0, 0.0))
    for i, p in enumerate(points):
        normal += p.cross(points[(i+1) % len(points)])
    return normal / 2

def oriented_rings(bm):
    """(first edge index, ring, vector area, edges) of every closed loop whose orientation is defined."""
    rings = []
    for first, vertices, edges in boundary_loops(bm):
        ring = loop_ring(vertices, edges)
        if ring is not None:
            rings.append((first.index, ring, ring_normal(ring), edges))
    return rings

def convex_hull(points):
    points = sorted(set(points))
    if len(points) <= 2:
        return points
    def half(sequence):
        hull = []
        for p in sequence:
            while len(hull) >= 2 and (hull[-1][0]-hull[-2][0])*(p[1]-hull[-2][1]) - (hull[-1][1]-hull[-2][1])*(p[0]-hull[-2][0]) <= 0:
                hull.pop()
            hull.append(p)
        return hull
    lower = half(points)
    upper = half(reversed(points))
    return lower[:-1] + upper[:-1]

def opening_of(rings, declared):
    """The largest loop that opens sideways and is large enough to be a missing back, as `oriented_rings` gives it."""
    best = None
    for index, ring, area, edges in rings:
        size = area.length
        if size <= EPS:
            continue
        horizontal = math.hypot(area.x, area.z) / size
        if horizontal >= OPENING_MIN_HORIZONTAL and size >= OPENING_MIN_SHARE * declared['width'] * declared['height'] and (best is None or size > best[2].length):
            best = (index, ring, area, edges)
    return best

def alignment(bm, declared):
    """The turn about Y that puts the scan's front at +Z and its width along X.

    The angle comes from the footprint's shape alone: the hull edge whose enclosing rectangle is the smallest. The
    declared size only chooses among that rectangle's four quarter turns and says whether it fits. (Letting the
    declared size choose the angle turns a scan that is a little narrower than declared until its width matches.)"""
    hull = convex_hull([(v.co.x, v.co.z) for v in bm.verts])
    rings = oriented_rings(bm)
    opening = opening_of(rings, declared)
    out = None
    rival = False
    if opening:
        length = math.hypot(opening[2].x, opening[2].z)
        out = (opening[2].x / length, opening[2].z / length)
        # A second opening of about the same size that looks another way: which of them is the back is a guess.
        for index, _ring, area, _edges in rings:
            horizontal = math.hypot(area.x, area.z)
            if (index != opening[0] and area.length >= 0.7 * opening[2].length and horizontal >= OPENING_MIN_HORIZONTAL * area.length
                    and (area.x*out[0] + area.z*out[1]) / horizontal < 0.5):
                rival = True
    none = dict(yaw=0.0, fit=0.0, runnerUpGap=None, width=None, depth=None, uncertain=True, opening=opening is not None, rivalOpening=rival)
    if len(hull) < 3:
        return none
    smallest = None
    for i, p in enumerate(hull):
        q = hull[(i+1) % len(hull)]
        length = math.hypot(q[0]-p[0], q[1]-p[1])
        if length <= EPS:
            continue
        direction = ((q[0]-p[0]) / length, (q[1]-p[1]) / length)
        along = [h[0]*direction[0] + h[1]*direction[1] for h in hull]
        across = [-h[0]*direction[1] + h[1]*direction[0] for h in hull]
        area = (max(along) - min(along)) * (max(across) - min(across))
        angle = math.atan2(direction[1], direction[0]) % (math.pi/2)
        # Among equal rectangles the one that needs the smaller turn.
        key = (round(area, 9), min(angle, math.pi/2 - angle))
        if smallest is None or key < smallest[0]:
            smallest = (key, angle)
    if smallest is None:
        return none
    candidates = []
    for angle in [smallest[1]]:
        for quarter in range(4):
            front = (math.cos(angle + quarter*math.pi/2), math.sin(angle + quarter*math.pi/2))
            across = (-front[1], front[0])
            along = [p[0]*front[0] + p[1]*front[1] for p in hull]
            side = [p[0]*across[0] + p[1]*across[1] for p in hull]
            depth = max(along) - min(along)
            width = max(side) - min(side)
            width_ratio = width / declared['width']
            depth_ratio = depth / declared['depth']
            if width_ratio > ALIGN_MAX_RATIO or depth_ratio > ALIGN_MAX_RATIO:
                continue
            cost = abs(width_ratio - 1)
            # A scan without its back may be shallower than declared; otherwise a short depth counts like any misfit.
            cost += depth_ratio - 1 if depth_ratio > 1 else (0.0 if out else 1 - depth_ratio)
            if out:
                # The opening looks out of the back.
                cost += 0.5 * (1 + out[0]*front[0] + out[1]*front[1])
            yaw = math.atan2(-front[0], front[1])
            candidates.append((cost, abs(yaw), yaw, width, depth))
    candidates.sort()
    if not candidates:
        return none
    best = candidates[0]
    # Without an opening a half turn is the same answer.
    period = 2*math.pi if out else math.pi
    def apart(a, b):
        d = abs(a - b) % period
        return min(d, period - d) > math.radians(1)
    runner = next((c for c in candidates[1:] if apart(c[2], best[2])), None)
    gap = runner[0] - best[0] if runner else None
    uncertain = rival or best[0] > ALIGN_MAX_COST or (gap is not None and gap < ALIGN_MIN_GAP)
    return dict(yaw=best[2], fit=max(0.0, 1 - best[0]), runnerUpGap=gap, width=best[3], depth=best[4], uncertain=uncertain, opening=opening is not None, rivalOpening=rival)

def turn(bm, yaw):
    """Turns the analysis copy about Y, so that an aligned scan faces +Z."""
    c, s = math.cos(yaw), math.sin(yaw)
    for v in bm.verts:
        x, z = v.co.x, v.co.z
        v.co.x = x*c + z*s
        v.co.z = -x*s + z*c
    bm.normal_update()

def panel_outline(ring, plane, merge):
    """The ring seen from behind, on the panel's plane, tidied: points closer than `merge` run together (an edge that
    runs front to back is one point from behind) and out-and-back spikes are dropped. Returns the outline's points
    and, for each ring point, the index of the outline point it is joined to."""
    outline = []
    owner = []
    for p in ring:
        q = Vector((p.x, p.y, plane))
        if not outline or (q - outline[-1]).length > merge:
            outline.append(q)
        owner.append(len(outline) - 1)
    while len(outline) > 1 and (outline[-1] - outline[0]).length <= merge:
        last = len(outline) - 1
        owner = [0 if o == last else o for o in owner]
        outline.pop()
    changed = True
    while changed and len(outline) > 3:
        changed = False
        n = len(outline)
        for k in range(n):
            u = outline[k-1] - outline[k]
            v = outline[(k+1) % n] - outline[k]
            if u.length <= EPS or v.length <= EPS or u.normalized().dot(v.normalized()) > 0.9:
                target = (k - 1) % n
                owner = [(target if o == k else o) for o in owner]
                owner = [(o - 1 if o > k else o) for o in owner]
                outline.pop(k)
                changed = True
                break
    return outline, owner

def open_back(bm, declared):
    """The missing back of an ALIGNED scan: the ring, the plane a panel goes on and what the gate needs, or a reason.

    The loop looks out of the back, covers enough of the declared back face seen from behind, lies inside the
    declared box (grown), and does not cross itself seen from behind. It need not be flat: the ring is swept straight
    back to the panel, so where it runs along the floor or under the top the sweep is the bottom or the top."""
    found = opening_of(oriented_rings(bm), declared)
    if not found:
        return None, 'NO_OPENING'
    index, ring, area, edges = found
    if -area.z / area.length < OPEN_BACK_MIN_COS:
        return None, 'OPENING_NOT_AT_BACK'
    xs = [v.co.x for v in bm.verts]
    centre_x = (min(xs) + max(xs)) / 2
    floor = min(v.co.y for v in bm.verts)
    front = max(v.co.z for v in bm.verts)
    grow = 1 + BOX_GROWTH
    slack = 1e-4
    for p in ring:
        if (abs(p.x - centre_x) > declared['width']*grow/2 + slack or p.y > floor + declared['height']*grow + slack
                or p.z < front - declared['depth']*grow - slack):
            return None, 'OPENING_OUTSIDE_BOX'
    # The panel never sits in front of its ring: the further of the declared back plane and the ring's own back. It
    # stays a millimetre behind the ring, so that every ring point has a sweep of its own: a ring point lying on the
    # plane and merged into a neighbour would leave the panel's edge beside two retained edges, not on them.
    plane = min(front - declared['depth'], min(p.z for p in ring) - 0.001)
    outline, owner = panel_outline(ring, plane, max(0.01, 0.02 * min(declared['width'], declared['height'])))
    if len(outline) < 3:
        return None, 'OPENING_TOO_SMALL'
    projected = abs(ring_normal(outline).z)
    if projected < OPEN_BACK_MIN_SHARE * declared['width'] * declared['height']:
        return None, 'OPENING_TOO_SMALL'
    tris = tessellate_polygon([outline])
    tessellated = sum((outline[b]-outline[a]).cross(outline[c]-outline[a]).length/2 for a,b,c in tris)
    if not tris or abs(tessellated - projected) > max(EPS, projected*0.001):
        return None, 'OPENING_CROSSES_ITSELF'
    perimeter = sum((p-ring[(i+1) % len(ring)]).length for i,p in enumerate(ring))
    return dict(index=index, ring=ring, edges=edges, outline=outline, owner=owner, plane=plane, area=area.length, projectedArea=projected, perimeter=perimeter,
                maxGap=max(p.z for p in ring) - plane, vertexCount=len(ring)), None

def facing_of(normal):
    x, y, z = abs(normal.x), abs(normal.y), abs(normal.z)
    if z >= x and z >= y:
        return 'front' if normal.z > 0 else 'back'
    if x >= y:
        return 'right' if normal.x > 0 else 'left'
    return 'top' if normal.y > 0 else 'bottom'

# ---- Colour of source faces (moved from repair.py; repair.py is concatenated after this file and uses them) ------
MAX_IMAGE_PIXELS = 4096 * 4096
IMAGE_CACHE = {}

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

# ---- OC-11 floor removal: measuring a fused floor layer (docs/tasks/capture/OC-11-floor-removal.md) -------------
# This only MEASURES. Whether the layer is a fused floor is decided in heuristic.ts (detectFusedFloor) from these numbers.
# Heights in the evidence are above the model's lowest point.
FLOOR_CELL = 0.005
FLOOR_MAX_CELLS = 60000
FLOOR_MAX_HITS = 64
FLOOR_MAX_TOP = 0.05
FLOOR_AIR = 0.03
FLOOR_WINDOW_MM = 6
FLOOR_BAND = 0.003
FLOOR_CORE = 0.03
FLOOR_SUPPORT_RISE = 0.01
FLOOR_SUPPORT_REACH = 0.015
FLOOR_STRAY_GROW = 0.04
FLOOR_CUT_MARGIN = 0.001
FLOOR_ABOVE_MARGIN = 0.01
FLOOR_PROJECTION_CELL = 0.004
FLOOR_PROFILE_STEP = 0.001
FLOOR_PROFILE_LEVELS = 70
FLOOR_FLAT_BAND = 0.03
FLOOR_FLAT_COS = 0.9995
FLOOR_PROJECTION_MAX_CELLS = 40000
FLOOR_REST_ABOVE = 0.05
FLOOR_COLOUR_SAMPLES = 2000
# Off the cell centres, so that a ray does not run exactly along the edges of an axis-aligned grid mesh.
FLOOR_JITTER = 1.37e-6

def quantile(values, share):
    ordered = sorted(values)
    if not ordered:
        return None
    position = share * (len(ordered) - 1)
    low = int(math.floor(position))
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)

def column_intervals(tree, x, z, start):
    """Solid intervals [(bottom, top, top face index, bottom face normal y)] along a vertical ray from below the model,
    from the hit normals: a hit on a face that looks down enters the solid, one that looks up leaves it."""
    intervals = []
    depth = 0
    bottom = None
    below = None
    origin = Vector((x, start, z))
    up = Vector((0.0, 1.0, 0.0))
    for _hit in range(FLOOR_MAX_HITS):
        location, normal, index, _distance = tree.ray_cast(origin, up)
        if location is None:
            break
        if normal.y < 0:
            if depth == 0:
                bottom = location.y
                below = normal.y
            depth += 1
        else:
            depth -= 1
            if depth == 0 and bottom is not None:
                intervals.append((bottom, location.y, index, below))
                bottom = None
            depth = max(depth, 0)
        origin = Vector((x, location.y + 1e-6, z))
    return intervals

def projection_profile(tree, lo, hi):
    """Areas of the model above each level lowest + k mm (k = 0 .. FLOOR_PROFILE_LEVELS - 1) seen from the top, the
    front (along z) and the side (along x), counted on a grid; rows 1 mm apart in that band, coarser above it. Areas
    above a height over the lowest point are translation-invariant, so a recentred and regrounded child compares with its
    root at the matching level."""
    def cell_for(a, b):
        return max(FLOOR_PROJECTION_CELL, math.sqrt(max(a * b, 1e-9) / FLOOR_PROJECTION_MAX_CELLS))
    width, depth, top, lowest = hi[0]-lo[0], hi[2]-lo[2], hi[1], lo[1]
    levels = FLOOR_PROFILE_LEVELS
    band = levels * FLOOR_PROFILE_STEP
    profile = dict(step=FLOOR_PROFILE_STEP, top=[0.0] * levels, front=[0.0] * levels, side=[0.0] * levels)
    cell = cell_for(width, depth)
    nx, nz = max(1, int(math.ceil(width / cell))), max(1, int(math.ceil(depth / cell)))
    heights = []
    down = Vector((0.0, -1.0, 0.0))
    for i in range(nx):
        for k in range(nz):
            hit = tree.ray_cast(Vector((lo[0] + (i+0.5)*cell + FLOOR_JITTER, top + 0.01, lo[2] + (k+0.5)*cell + FLOOR_JITTER)), down)
            if hit[0] is not None:
                heights.append(hit[0].y - lowest)
    heights.sort()
    import bisect
    profile['top'] = [(len(heights) - bisect.bisect_right(heights, k * FLOOR_PROFILE_STEP)) * cell * cell for k in range(levels)]
    for name, across, low, high, axis in (('front', width, lo[0], hi[2], 2), ('side', depth, lo[2], hi[0], 0)):
        cell = cell_for(across, max(top - lowest, 1e-3))
        na = max(1, int(math.ceil(across / cell)))
        direction = Vector((0.0, 0.0, -1.0)) if axis == 2 else Vector((-1.0, 0.0, 0.0))
        def row(y, size):
            count = 0
            for i in range(na):
                a = low + (i+0.5)*cell + FLOOR_JITTER
                origin = Vector((a, y, high + 0.01)) if axis == 2 else Vector((high + 0.01, y, a))
                if tree.ray_cast(origin, direction)[0] is not None:
                    count += 1
            return count * cell * size
        # Above the band, rows from the top down, so that a root and its child (same top, different lowest) are sampled
        # alike where they are alike; the row that meets the band is as tall as what is left.
        above_band = 0.0
        upper = top
        while upper > lowest + band + 1e-9:
            lower = max(lowest + band, upper - cell)
            above_band += row((upper + lower) / 2 + FLOOR_JITTER, upper - lower)
            upper = lower
        fine = [row(lowest + (r+0.5)*FLOOR_PROFILE_STEP + FLOOR_JITTER, FLOOR_PROFILE_STEP) for r in range(levels)]
        running = above_band
        for k in range(levels - 1, -1, -1):
            running += fine[k]
            profile[name][k] = running
    return profile

def face_colour(bm, index):
    """Linear texel colour at the UV centre of a welded face, or None when no texture can be read there."""
    bm.faces.ensure_lookup_table()
    if index is None or index < 0 or index >= len(bm.faces):
        return None
    info = source_corners(bm, bm.faces[index])
    if not info:
        return None
    material, corners = info
    uvs = [uv for _position, uv in corners if uv is not None]
    _factor, image, multiplier = material_colour(material)
    if not image or not uvs:
        return None
    texel = sample_texture(image, sum(uvs, Vector((0.0, 0.0))) / len(uvs))
    return componentwise(texel, multiplier) if texel is not None else None

def mean_colour(bm, indices):
    sampled = [c for c in (face_colour(bm, i) for i in indices[::max(1, math.ceil(len(indices) / FLOOR_COLOUR_SAMPLES))]) if c is not None]
    return sum(sampled, Vector((0.0, 0.0, 0.0))) / len(sampled) if sampled else None

def fused_floor(bm, report):
    """Evidence of a thin, flat layer at the bottom of a model with air above it (OC-11 floor removal). The model is closed,
    or (2026-11-26, the owner's partial scan: the capture box cut the floor at its edge, leaving a slit 1 cm up) its only
    open edges lie in the floor band, at most FLOOR_MAX_TOP above the lowest point: a vertical ray's entries and exits stay
    paired there, and the cut, above them, removes them (`detectFusedFloor` asks for them below the cut; `floor_caps`
    refuses any loop off the cut plane)."""
    bounds = report['bounds']
    lo, hi = bounds['min'], bounds['max']
    lowest = lo[1]
    evidence = dict(measured=False, reason=None, cell=FLOOR_CELL, lowest=lowest,
                    footprintArea=bounds['width'] * bounds['depth'], layer=None, above=None, profile=None, flatBottom=None,
                    openEdges=report['boundaryEdgeCount'], openTop=None)
    if report['nonManifoldEdgeCount'] or report['safetyLimitsHit'] or not bm.faces:
        evidence['reason'] = 'FLOOR_OPEN_MESH'
        return evidence
    if report['boundaryEdgeCount']:
        heights = [v.co.y for e in bm.edges if len(e.link_faces) == 1 for v in e.verts]
        evidence['openTop'] = (max(heights) - lowest) if heights else None
        if not heights or evidence['openTop'] > FLOOR_MAX_TOP:
            evidence['reason'] = 'FLOOR_OPEN_MESH'
            return evidence
    bm.faces.ensure_lookup_table()
    tree = BVHTree.FromBMesh(bm, epsilon=0.0)
    evidence['profile'] = projection_profile(tree, lo, hi)
    cell = max(FLOOR_CELL, math.sqrt(max(bounds['width'] * bounds['depth'], 1e-9) / FLOOR_MAX_CELLS))
    evidence['cell'] = cell
    nx = max(1, int(math.ceil(bounds['width'] / cell)))
    nz = max(1, int(math.ceil(bounds['depth'] / cell)))
    columns = {}
    for i in range(nx):
        for k in range(nz):
            intervals = column_intervals(tree, lo[0] + (i+0.5)*cell + FLOOR_JITTER, lo[2] + (k+0.5)*cell + FLOOR_JITTER, lowest - 0.01)
            if intervals:
                columns[(i, k)] = [(b - lowest, t - lowest, f, below) for b, t, f, below in intervals]
    evidence['measured'] = True
    # Flat bottom: cells near the lowest point whose underside is a level face (a flat cap left by a cut, a made base),
    # and the width of the widest such strip (twice its deepest cell's chessboard distance from a cell that is not flat).
    flat = {key for key, intervals in columns.items() if intervals[0][0] <= FLOOR_FLAT_BAND and intervals[0][3] <= -FLOOR_FLAT_COS}
    steps = 0
    if flat:
        rim = [c for c in flat if any((c[0]+di, c[1]+dk) not in flat for di in (-1, 0, 1) for dk in (-1, 0, 1))]
        found = {c: 1 for c in rim}
        frontier = list(rim)
        while frontier:
            following = []
            for i, k in frontier:
                for di in (-1, 0, 1):
                    for dk in (-1, 0, 1):
                        c = (i+di, k+dk)
                        if c in flat and c not in found:
                            found[c] = found[(i, k)] + 1
                            following.append(c)
            frontier = following
        steps = max(found.values())
    evidence['flatBottom'] = dict(area=len(flat) * cell * cell, width=(2 * steps - 1) * cell if steps else 0.0)
    candidates = {}
    for key, intervals in columns.items():
        bottom, top, _face, _below = intervals[0]
        if top <= FLOOR_MAX_TOP and (len(intervals) == 1 or intervals[1][0] - top >= FLOOR_AIR):
            candidates[key] = top
    if not candidates:
        evidence['reason'] = 'FLOOR_NO_LAYER'
        return evidence
    bins = {}
    for top in candidates.values():
        bins[int(top * 1000)] = bins.get(int(top * 1000), 0) + 1
    best = max(sorted(bins), key=lambda b: (sum(bins.get(b + d, 0) for d in range(FLOOR_WINDOW_MM)), -b))
    window = [top for top in candidates.values() if best <= int(top * 1000) < best + FLOOR_WINDOW_MM]
    centre = quantile(window, 0.5)
    layer_cells = {key for key, top in candidates.items() if abs(top - centre) <= FLOOR_BAND}
    # The largest 4-connected group; among equal ones the first in grid order.
    region = set()
    seen = set()
    for start in sorted(layer_cells):
        if start in seen:
            continue
        group = {start}
        seen.add(start)
        stack = [start]
        while stack:
            i, k = stack.pop()
            for n in ((i+1, k), (i-1, k), (i, k+1), (i, k-1)):
                if n in layer_cells and n not in seen:
                    seen.add(n); group.add(n); stack.append(n)
        if len(group) > len(region):
            region = group
    def distances(sources, passable):
        """Chessboard steps from `sources` over the cells for which passable(cell) is true."""
        found = {c: 0 for c in sources}
        frontier = list(sources)
        while frontier:
            following = []
            for i, k in frontier:
                for di in (-1, 0, 1):
                    for dk in (-1, 0, 1):
                        n = (i+di, k+dk)
                        if n not in found and -1 <= n[0] <= nx and -1 <= n[1] <= nz and passable(n):
                            found[n] = found[(i, k)] + 1
                            following.append(n)
            frontier = following
        return found
    # Erosion: the region's cells further than FLOOR_CORE from any cell outside it.
    outside = [(i, k) for i in range(-1, nx+1) for k in range(-1, nz+1) if (i, k) not in region]
    inward = distances(outside, lambda c: c in region)
    core_steps = int(math.ceil(FLOOR_CORE / cell))
    core = sum(1 for c in region if inward.get(c, 0) > core_steps)
    tops = [columns[c][0][1] for c in region]
    bottoms = [columns[c][0][0] for c in region]
    # Least-squares plane top = a x + b z + c through the layer's top points: its tilt.
    sx = sz = sy = sxx = szz = sxz = sxy = szy = 0.0
    for (i, k) in region:
        x, z, y = (i+0.5)*cell, (k+0.5)*cell, columns[(i, k)][0][1]
        sx += x; sz += z; sy += y; sxx += x*x; szz += z*z; sxz += x*z; sxy += x*y; szy += z*y
    matrix = Matrix(((sxx, sxz, sx), (sxz, szz, sz), (sx, sz, float(len(region)))))
    tilt = None
    try:
        a, b, _c = matrix.inverted() @ Vector((sxy, szy, sy))
        tilt = math.degrees(math.atan(math.hypot(a, b)))
    except ValueError:
        tilt = None
    top = quantile(tops, 0.5)
    # Supports: cells near the layer (within FLOOR_SUPPORT_REACH; between the layer and a tube the reconstruction often
    # rounds the joint) whose first interval starts in the layer's height and rises clearly above it.
    supports = set()
    around = set(region)
    frontier = list(region)
    for _step in range(int(math.ceil(FLOOR_SUPPORT_REACH / cell))):
        following = []
        for i, k in frontier:
            for c in ((i+1, k), (i-1, k), (i, k+1), (i, k-1)):
                if c not in around:
                    around.add(c)
                    following.append(c)
        frontier = following
    for c in around - region:
        if c in columns:
            bottom, rise, _face, _below = columns[c][0]
            if bottom <= top + FLOOR_SUPPORT_RISE and rise > top + FLOOR_SUPPORT_RISE:
                supports.add(c)
    # Where the supports' own undersides are seen beside the layer: the height their rounded closure should reach again;
    # and their height there (bottom to top: a lying tube's diameter).
    support_bottoms = [columns[c][0][0] for c in supports]
    support_heights = [columns[c][0][1] - columns[c][0][0] for c in supports]
    cut = quantile(tops, 0.95) + FLOOR_CUT_MARGIN
    # Cells reaching below the cut are the layer and what stands in it (the supports, and where a support runs on, such as
    # a sled's runner curving up into its front tube). A group of such cells that does not reach the layer grown by
    # FLOOR_STRAY_GROW is another contact with the floor that the cut would trim: a stray.
    low = {key for key, intervals in columns.items() if intervals[0][0] < cut}
    grow = int(math.ceil(FLOOR_STRAY_GROW / cell))
    near = set(region)
    frontier = list(region)
    for _step in range(grow):
        following = []
        for i, k in frontier:
            for di in (-1, 0, 1):
                for dk in (-1, 0, 1):
                    c = (i+di, k+dk)
                    if c not in near:
                        near.add(c)
                        following.append(c)
        frontier = following
    reached = {c for c in low if c in near}
    frontier = list(reached)
    while frontier:
        following = []
        for i, k in frontier:
            for di in (-1, 0, 1):
                for dk in (-1, 0, 1):
                    c = (i+di, k+dk)
                    if c in low and c not in reached:
                        reached.add(c)
                        following.append(c)
        frontier = following
    stray = len(low - reached)
    layer_colour = mean_colour(bm, sorted(columns[c][0][2] for c in region))
    above_level = lowest + cut + FLOOR_REST_ABOVE
    rest_faces = sorted({intervals[-1][2] for intervals in columns.values() if intervals[-1][1] + lowest > above_level})
    rest_colour = mean_colour(bm, rest_faces)
    colour = None
    if layer_colour is not None and rest_colour is not None:
        colour = dict(layer=list(layer_colour), rest=list(rest_colour), contrast=(layer_colour - rest_colour).length)
    evidence['layer'] = dict(
        top=top, cut=cut, cells=len(region), area=len(region) * cell * cell, coreArea=core * cell * cell,
        topSpread=quantile(tops, 0.9) - quantile(tops, 0.1), tilt=tilt,
        underside=dict(p10=quantile(bottoms, 0.1), p50=quantile(bottoms, 0.5), p90=quantile(bottoms, 0.9)),
        thickness=quantile([t - b for t, b in zip(tops, bottoms)], 0.5),
        supportCells=len(supports), supportArea=len(supports) * cell * cell, strayLowCells=stray, colour=colour,
        supportBottom=dict(p10=quantile(support_bottoms, 0.1), p50=quantile(support_bottoms, 0.5)) if support_bottoms else None,
        supportHeight=quantile(support_heights, 0.5) if support_heights else None,
        # The plan area of what the cut passes through outside the layer: what a flat closure would cover.
        cutSection=sum(1 for key, intervals in columns.items() if key not in region and intervals[0][0] < cut < intervals[0][1]) * cell * cell)
    # What the child must keep: the profile's areas at the level cut + 1 cm, and the extents there.
    level = min(FLOOR_PROFILE_LEVELS - 1, int(round((cut + FLOOR_ABOVE_MARGIN) / FLOOR_PROFILE_STEP)))
    above_points = [v.co for v in bm.verts if v.co.y > lowest + cut + FLOOR_ABOVE_MARGIN]
    evidence['above'] = dict(level=level * FLOOR_PROFILE_STEP, top=evidence['profile']['top'][level],
        front=evidence['profile']['front'][level], side=evidence['profile']['side'][level],
        width=(max(p.x for p in above_points) - min(p.x for p in above_points)) if above_points else 0.0,
        depth=(max(p.z for p in above_points) - min(p.z for p in above_points)) if above_points else 0.0)
    return evidence

def analyse_v2(src, declared, options=None):
    """The v1 report plus: the alignment, the open back in the aligned frame, and large openings left alone. With the
    option `floor` (OC-11, behind SCAN_REPAIR_FLOOR_REMOVAL), also the evidence of a fused floor layer; without it the
    report has no such key."""
    report = analyse(src)
    report.update(schemaVersion=2, selector='heuristic-v2', declared=declared, alignment=None, openBack=None, unsupported=[])
    if options and options.get('floor'):
        # Measured in the file's own frame (no turn), before anything below can return early.
        bm, _mesh_count, _triangles = analysis_geometry()
        try:
            report['fusedFloor'] = fused_floor(bm, report)
        finally:
            bm.free()
    if report['safetyLimitsHit']:
        return report
    bm, _mesh_count, _triangles = analysis_geometry()
    try:
        found = alignment(bm, declared)
        report['alignment'] = found
        if found['uncertain']:
            return report
        turn(bm, found['yaw'])
        back, reason = open_back(bm, declared)
        if back:
            report['openBack'] = dict(area=back['area'], projectedArea=back['projectedArea'], perimeter=back['perimeter'],
                                      maxGap=back['maxGap'], vertexCount=back['vertexCount'])
        elif reason != 'NO_OPENING':
            report['skipReasons'].append(dict(code=reason, message='A large opening is not a missing back this version can close.'))
        limit = max(0.005, 0.01*report['bounds']['height'])
        for index, ring, area, _edges in oriented_rings(bm):
            if back and index == back['index']:
                continue
            base = abs(area.y) >= 0.99*area.length and max(abs(p.y) for p in ring) <= limit
            if area.length >= 0.05 and not base:
                report['unsupported'].append(dict(facing=facing_of(area), area=area.length))
        # The largest first, and no more than the report may carry.
        report['unsupported'] = sorted(report['unsupported'], key=lambda entry: -entry['area'])[:64]
        return report
    finally:
        bm.free()

# repair.py is concatenated by the controlled wrapper; it sets an extra argv argument.
if __name__ == '__main__' and len(sys.argv[sys.argv.index('--')+1:]) == 2:
    src, dst = sys.argv[sys.argv.index('--')+1:]
    load(src)
    # Compute first: a failing analysis must not leave an empty analysis.json behind.
    encoded = json.dumps(analyse(src),allow_nan=False)
    with open(dst,'w') as f:
        f.write(encoded)
# OC-07: an explicit mode, because the declared size is one more argument.
if __name__ == '__main__' and len(sys.argv[sys.argv.index('--')+1:]) == 4 and sys.argv[sys.argv.index('--')+1] == 'analyse-v2':
    _mode, src, dst, encoded_declared = sys.argv[sys.argv.index('--')+1:]
    load(src)
    encoded = json.dumps(analyse_v2(src, json.loads(encoded_declared)),allow_nan=False)
    with open(dst,'w') as f:
        f.write(encoded)
# OC-11: the same with an options argument (JSON of fixed keys, never Python source): {"floor": true}.
if __name__ == '__main__' and len(sys.argv[sys.argv.index('--')+1:]) == 5 and sys.argv[sys.argv.index('--')+1] == 'analyse-v2':
    _mode, src, dst, encoded_declared, encoded_options = sys.argv[sys.argv.index('--')+1:]
    load(src)
    encoded = json.dumps(analyse_v2(src, json.loads(encoded_declared), json.loads(encoded_options)),allow_nan=False)
    with open(dst,'w') as f:
        f.write(encoded)
