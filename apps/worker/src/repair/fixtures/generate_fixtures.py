"""Generates the small synthetic GLB fixtures for the scan-repair Blender integration test.

Run with Blender, never imported by the worker:
    blender --background --python generate_fixtures.py -- <output-directory>

Every mesh is built from numbers here (nothing is downloaded or licensed), then exported Y-up with the same
exporter options the production conversion uses. Sizes are in metres; X/Z are centred and the lowest point is
at y=0, i.e. already "normalised", so the fixtures exercise the repair rather than the normaliser.
The expectations for each file live in manifest.json next to this script.

Only API calls that behave the same on Blender 4.2 LTS (production image) and 5.x are used here:
bpy.data.meshes.new / Mesh.from_pydata / bpy.data.objects.new / bpy.ops.export_scene.gltf.
"""
import bpy, sys, os

out_dir = sys.argv[sys.argv.index('--') + 1]
os.makedirs(out_dir, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def add_object(name, vertices, faces, material=None):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    if material is not None:
        mesh.materials.append(material)
        uv_layer = mesh.uv_layers.new(name='UVMap')
        for polygon in mesh.polygons:
            for loop_index in polygon.loop_indices:
                uv_layer.data[loop_index].uv = (0.5, 0.5)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def textured_material(name, srgb, solid=False):
    """Principled material whose base colour comes from a 4x4 8-bit sRGB image.

    The UVs of every fixture point at texel (2, 2), which holds `srgb`. Unless `solid`, texel (0, 0) is a different
    colour so the image is not uniform: glTF-Transform's prune (part of normalizeGlb) turns a single-colour
    texture into a plain baseColorFactor, which would hide the texture-sampling path."""
    image = bpy.data.images.new(name + ' texture', 4, 4)
    pixels = [srgb[0], srgb[1], srgb[2], 1.0] * 16
    if not solid:
        pixels[0:4] = [0.1, 0.9, 0.5, 1.0]
    image.pixels = pixels
    image.pack()
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    texture = nodes.new('ShaderNodeTexImage')
    texture.image = image
    material.node_tree.links.new(texture.outputs['Color'], shader.inputs['Base Color'])
    return material


class Grid:
    """Shared-vertex box surface; every side is an nx x ny grid, optionally with sides left out."""
    def __init__(self):
        self.vertices = []
        self.index = {}
        self.faces = []

    def vid(self, p):
        key = tuple(round(c, 6) for c in p)
        if key not in self.index:
            self.index[key] = len(self.vertices)
            self.vertices.append(key)
        return self.index[key]

    def side(self, origin, u_axis, v_axis, u_steps, v_steps, flip=False, skip=()):
        """Quad grid from origin; u_steps/v_steps are offset lists measured along the axes."""
        for i in range(len(u_steps) - 1):
            for j in range(len(v_steps) - 1):
                if (i, j) in skip:
                    continue
                def point(a, b):
                    return tuple(origin[k] + u_axis[k] * u_steps[a] + v_axis[k] * v_steps[b] for k in range(3))
                quad = [self.vid(point(i, j)), self.vid(point(i + 1, j)), self.vid(point(i + 1, j + 1)), self.vid(point(i, j + 1))]
                self.faces.append(quad[::-1] if flip else quad)


def box_sides(grid, w, d, h, nx, nz, ny, bottom=True, x_steps=None, z_steps=None, hole=None):
    """Axis-aligned box [-w/2,w/2] x [-d/2,d/2] (Blender X,Y) and [0,h] (Blender Z). Outward-facing windings."""
    xs = x_steps or [-w / 2 + w * i / nx for i in range(nx + 1)]
    ys = z_steps or [-d / 2 + d * i / nz for i in range(nz + 1)]
    zs = [h * i / ny for i in range(ny + 1)]
    skip_x_plus = (hole,) if hole else ()
    if bottom:
        grid.side((-w / 2, -d / 2, 0), (1, 0, 0), (0, 1, 0), [x + w / 2 for x in xs], [y + d / 2 for y in ys], flip=True)  # bottom (-Z)
    grid.side((-w / 2, -d / 2, h), (1, 0, 0), (0, 1, 0), [x + w / 2 for x in xs], [y + d / 2 for y in ys])           # top (+Z)
    grid.side((-w / 2, -d / 2, 0), (1, 0, 0), (0, 0, 1), [x + w / 2 for x in xs], zs)                                 # -Y side
    grid.side((-w / 2, d / 2, 0), (1, 0, 0), (0, 0, 1), [x + w / 2 for x in xs], zs, flip=True)                       # +Y side
    grid.side((-w / 2, -d / 2, 0), (0, 1, 0), (0, 0, 1), [y + d / 2 for y in ys], zs, flip=True)                      # -X side
    grid.side((w / 2, -d / 2, 0), (0, 1, 0), (0, 0, 1), [y + d / 2 for y in ys], zs, skip=skip_x_plus)                # +X side


def export(name):
    path = os.path.join(out_dir, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_apply=True, export_yup=True)
    print('KEYIF_FIXTURE', name, os.path.getsize(path), flush=True)


# 1. Open-bottom box: a textured 0.40 x 0.40 x 0.50 m box without its bottom face (the headline "scan has no base" case).
reset()
orange = textured_material('Orange texture', (0.8, 0.4, 0.2))
grid = Grid()
box_sides(grid, 0.4, 0.4, 0.5, 1, 1, 1, bottom=False)
add_object('open_bottom_box', grid.vertices, grid.faces, orange)
export('open_bottom_box')

# 1b. Same box with a single-colour texture: the pipeline's normaliser folds it into baseColorFactor, so colour
#     continuation takes the documented COLOUR_FALLBACK path (factor is already linear) and must give the same colour.
reset()
grid = Grid()
box_sides(grid, 0.4, 0.4, 0.5, 1, 1, 1, bottom=False)
add_object('open_bottom_solid_texture', grid.vertices, grid.faces, textured_material('Orange solid', (0.8, 0.4, 0.2), solid=True))
export('open_bottom_solid_texture')

# 2. Closed box whose +X wall lacks one 2 cm x 2.5 cm cell: a small, planar, simple side hole.
reset()
grid = Grid()
n = 20
box_sides(grid, 0.4, 0.4, 0.5, n, n, n, hole=(n // 2, n // 2))
add_object('box_side_hole', grid.vertices, grid.faces, textured_material('Orange texture', (0.8, 0.4, 0.2)))
export('box_side_hole')

# 3. Half of a mirrored object: X-symmetric triangulated closed block (0.5 x 0.5 x 0.9 m) with one 15 cm triangle
#    missing from the +X wall while its mirror image on the -X wall exists. The Z grid is deliberately irregular so
#    only the X plane can reproduce the missing patch.
reset()
grid = Grid()
y_steps = [-0.25, -0.15, -0.05, 0.1, 0.25]
box_sides(grid, 0.5, 0.5, 0.9, 1, 1, 6, z_steps=y_steps, x_steps=[-0.25, 0.25])
tri_vertices, tri_faces = grid.vertices, []
for face in grid.faces:
    # Split every quad along the diagonal that starts at its lowest (Y, Z, X) corner, so the walls at +X and -X
    # (same Y/Z grid, opposite winding) are exact mirror images of each other.
    first = min(range(4), key=lambda k: (tri_vertices[face[k]][1], tri_vertices[face[k]][2], tri_vertices[face[k]][0]))
    q = face[first:] + face[:first]
    tri_faces.append([q[0], q[1], q[2]])
    tri_faces.append([q[0], q[2], q[3]])
# Remove one interior triangle from the +X wall (x == 0.25): the cell at the middle of the grid.
def centre(face):
    pts = [tri_vertices[i] for i in face]
    return tuple(sum(p[k] for p in pts) / 3 for k in range(3))
plus_x = [f for f in tri_faces if all(abs(tri_vertices[i][0] - 0.25) < 1e-6 for i in f)]
plus_x.sort(key=lambda f: (round(centre(f)[2], 6), round(centre(f)[1], 6)))
missing = plus_x[len(plus_x) // 2]
tri_faces.remove(missing)
add_object('half_chair_mirrored', tri_vertices, tri_faces, textured_material('Orange texture', (0.8, 0.4, 0.2)))
export('half_chair_mirrored')

# 4. Closed box: nothing to repair, the strategy must be "none" and no child may be created.
reset()
grid = Grid()
box_sides(grid, 0.4, 0.4, 0.5, 1, 1, 1)
add_object('closed_box', grid.vertices, grid.faces, textured_material('Orange texture', (0.8, 0.4, 0.2)))
export('closed_box')

# 5. Degenerate: a collapsed (zero-area) triangle at one point plus an object with vertices and no faces at all.
reset()
add_object('collapsed_triangle', [(0.1, 0.1, 0.1)] * 3, [[0, 1, 2]])
add_object('vertices_only', [(0, 0, 0), (0.2, 0, 0), (0, 0.2, 0)], [])
export('degenerate_empty')
