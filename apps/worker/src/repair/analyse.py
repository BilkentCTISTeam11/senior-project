"""Bounded evaluated geometry analysis. Coordinates in reports are glTF Y-up metres."""
import bpy, bmesh, sys, json, math, hashlib, os
from mathutils import Vector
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

# repair.py is concatenated by the controlled wrapper; it sets an extra argv argument.
if __name__ == '__main__' and len(sys.argv[sys.argv.index('--')+1:]) == 2:
    src, dst = sys.argv[sys.argv.index('--')+1:]
    load(src)
    # Compute first: a failing analysis must not leave an empty analysis.json behind.
    encoded = json.dumps(analyse(src),allow_nan=False)
    with open(dst,'w') as f:
        f.write(encoded)
