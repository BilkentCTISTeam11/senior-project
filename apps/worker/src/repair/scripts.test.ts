import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
// Blender is not available in ordinary CI: these guard the controlled scripts' load-bearing invariants.
const read = (name: string) => readFile(new URL(`./${name}`, import.meta.url), 'utf8');

describe('controlled repair scripts', () => {
  it('analyses a welded copy and records source provenance so UV/material seams are not holes', async () => {
    const analyse = await read('analyse.py');
    expect(analyse).toContain('bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=EPS)');
    expect(analyse).toContain("bm.faces.layers.int.new('keyif_obj')");
    expect(analyse).toContain('for first, vertices, _edges in boundary_loops(bm):');
  });
  it('uses tessellate_polygon index triples, never as coordinates', async () => {
    for (const name of ['analyse.py', 'repair.py']) {
      const source = await read(name);
      expect(source).not.toMatch(/\bt\[[012]\]/);
    }
    expect(await read('analyse.py')).toContain('(points[b]-points[a]).cross(points[c]-points[a]).length/2 for a,b,c in tris');
  });
  it('writes analysis.json only after the analysis succeeded', async () => {
    const analyse = await read('analyse.py');
    expect(analyse.indexOf('encoded = json.dumps(analyse(src)')).toBeLessThan(analyse.indexOf("open(dst,'w')"));
  });
  it('maps glTF Y-up and Blender Z-up in both directions', async () => {
    const analyse = await read('analyse.py');
    expect(analyse).toContain('return Vector((v.x, v.z, -v.y))');
    expect(analyse).toContain('return Vector((v[0], -v[2], v[1]))');
  });
  it('repairs from the same welded loops, writing only a separate patch object', async () => {
    const repair = await read('repair.py');
    expect(repair).toContain('boundary_loops(bm)');
    expect(repair).toContain('analysis_geometry()');
    expect(repair).not.toContain('holes_fill');
    expect(repair).not.toContain('to_mesh(obj');
    expect(repair).not.toMatch(/\.co\s*=[^=]/);
    expect(repair).toContain('bpy.data.objects.new(name, mesh)');
  });
  it('extends neighbouring texture colour and records the fallback explicitly', async () => {
    const repair = await read('repair.py');
    expect(repair).toContain("'COLOUR_EXTENDED'");
    expect(repair).toContain("'COLOUR_FALLBACK'");
    expect(repair).toContain('sample_texture(image, middle)');
    expect(repair).toContain("shader.inputs['Base Color'].default_value = rgba");
  });
  it('renders the fixed six views', async () => {
    const render = await read('render.py');
    for (const view of ['front', 'back', 'left', 'right', 'top', 'bottom']) expect(render).toContain(`('${view}',`);
  });
});
