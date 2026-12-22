import { describe, expect, it } from 'vitest';
import { axisCheck, cornerRadius, crownCheck, edgeCheck, flatAreaShare, formChecks, formHeld, formLines, FORM_HELD_MIN_CROWN_MM, FORM_HELD_MIN_EDGE_MM, helperNotes, HELPER_NOTES_MAX, sliceAlong, type PartForm } from './agent-form';
import { SC4C_TEXT } from './agent-prompts';
import type { PartMesh } from './agent-thickness';
import type { Point3 } from './agent-shape';

/** OC-27 §5.0c C (`sc-4c`, architect item 7): the per-part form checks on synthetic meshes (mm, z up). */
type V = [number, number, number];
const meshOf = (name: string, triangles: V[][]): PartMesh => {
  const tri = Float64Array.from(triangles.flatMap((t) => t.flat()));
  const min: V = [Infinity, Infinity, Infinity], max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tri.length; i++) { min[i % 3] = Math.min(min[i % 3]!, tri[i]!); max[i % 3] = Math.max(max[i % 3]!, tri[i]!); }
  return { name, tri, min, max };
};
/** A closed prism: the polygon `outline` (points in the y-z plane, counter-clockwise) extruded along x from x0 to x1. */
function prismX(name: string, outline: [number, number][], x0: number, x1: number): PartMesh {
  const tris: V[][] = [];
  const cy = outline.reduce((s, p) => s + p[0], 0) / outline.length, cz = outline.reduce((s, p) => s + p[1], 0) / outline.length;
  for (let k = 0; k < outline.length; k++) {
    const [ay, az] = outline[k]!, [by, bz] = outline[(k + 1) % outline.length]!;
    tris.push([[x0, ay, az], [x1, ay, az], [x1, by, bz]], [[x0, ay, az], [x1, by, bz], [x0, by, bz]]);
    tris.push([[x0, cy, cz], [x0, by, bz], [x0, ay, az]], [[x1, cy, cz], [x1, ay, az], [x1, by, bz]]);
  }
  return meshOf(name, tris);
}
/** A rectangle in (y, z) with its top front corner (low y, high z) rounded at `r` (16 segments) and its top back corner at `rb`. */
function roundedSection(y0: number, y1: number, z0: number, z1: number, r: number, rb = 0): [number, number][] {
  const arc = (cy: number, cz: number, radius: number, from: number, to: number): [number, number][] => (radius === 0 ? [[cy, cz]]
    : Array.from({ length: 17 }, (_v, i) => { const a = from + ((to - from) * i) / 16; return [cy + radius * Math.cos(a), cz + radius * Math.sin(a)] as [number, number]; }));
  return [[y0, z0], [y1, z0], ...arc(y1 - rb, z1 - rb, rb, 0, Math.PI / 2), ...arc(y0 + r, z1 - r, r, Math.PI / 2, Math.PI)];
}
/** A tube of square section `side` along a polyline (z up), with caps; each segment its own closed box. */
function tube(name: string, path: V[], side: number): PartMesh {
  const tris: V[][] = [];
  for (let k = 0; k < path.length - 1; k++) {
    const a = path[k]!, b = path[k + 1]!;
    const d: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    const t: V = [d[0] / len, d[1] / len, d[2] / len];
    const helper: V = Math.abs(t[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u: V = [t[1] * helper[2] - t[2] * helper[1], t[2] * helper[0] - t[0] * helper[2], t[0] * helper[1] - t[1] * helper[0]];
    const ul = Math.hypot(...u); u[0] /= ul; u[1] /= ul; u[2] /= ul;
    const w: V = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
    const corner = (p: V, su: number, sw: number): V => [p[0] + (su * u[0] + sw * w[0]) * side / 2, p[1] + (su * u[1] + sw * w[1]) * side / 2, p[2] + (su * u[2] + sw * w[2]) * side / 2];
    // Extend each piece by half a side so neighbours overlap at the joints.
    const a2: V = [a[0] - t[0] * side / 2, a[1] - t[1] * side / 2, a[2] - t[2] * side / 2], b2: V = [b[0] + t[0] * side / 2, b[1] + t[1] * side / 2, b[2] + t[2] * side / 2];
    const ring = (p: V) => [corner(p, -1, -1), corner(p, 1, -1), corner(p, 1, 1), corner(p, -1, 1)];
    const ra = ring(a2), rb = ring(b2);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      tris.push([ra[i]!, rb[i]!, rb[j]!], [ra[i]!, rb[j]!, ra[j]!]);
    }
    tris.push([ra[0]!, ra[2]!, ra[1]!], [ra[0]!, ra[3]!, ra[2]!], [rb[0]!, rb[1]!, rb[2]!], [rb[0]!, rb[2]!, rb[3]!]);
  }
  return meshOf(name, tris);
}
/** A block over x0..x1, y0..y1 from z 0 whose top is `h + crown·(1-(2u-1)²)(1-(2v-1)²)` on an n x n grid; closed. */
function crownedBlock(name: string, x0: number, x1: number, y0: number, y1: number, h: number, crown: number, n = 24): PartMesh {
  const z = (i: number, j: number) => h + crown * (1 - (2 * i / n - 1) ** 2) * (1 - (2 * j / n - 1) ** 2);
  const p = (i: number, j: number, top = true): V => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * j) / n, top ? z(i, j) : 0];
  const tris: V[][] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    tris.push([p(i, j), p(i + 1, j), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i, j + 1)]);
    tris.push([p(i, j, false), p(i + 1, j + 1, false), p(i + 1, j, false)], [p(i, j, false), p(i, j + 1, false), p(i + 1, j + 1, false)]);
  }
  for (let k = 0; k < n; k++) {
    for (const [a, b] of [[p(k, 0), p(k + 1, 0)], [p(n, k), p(n, k + 1)], [p(k + 1, n), p(k, n)], [p(0, k + 1), p(0, k)]] as [V, V][]) {
      const a0: V = [a[0], a[1], 0], b0: V = [b[0], b[1], 0];
      tris.push([a0, b0, b], [a0, b, a]);
    }
  }
  return meshOf(name, tris);
}
const box = (name: string, min: V, max: V): PartMesh => prismX(name, [[min[1], min[2]], [max[1], min[2]], [max[1], max[2]], [min[1], max[2]]], min[0], max[0]);
const C_AXIS: Point3[] = [[0, 0, 0], [0, 25, 100], [0, 40, 200], [0, 25, 300], [0, 0, 400]];

describe('OC-27 sc-4c C: sliceAlong', () => {
  it('a box cut across: one closed loop at its centre, its area and extent', () => {
    const loops = sliceAlong(box('b', [-100, -50, 0], [100, 50, 30]), [0, 0, 15], [1, 0, 0]);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.area).toBeCloseTo(100 * 30, 3);
    expect(loops[0]!.extent).toBeCloseTo(100, 3);
    loops[0]!.centre.forEach((value, i) => expect(value).toBeCloseTo([0, 0, 15][i]!, 3));
  });

  it('a plane through vertices is nudged off them and still cuts closed loops; a plane that misses gives none', () => {
    // The plane through the box's bottom front edge and its top back edge (a diagonal through eight vertices).
    const loops = sliceAlong(box('b', [-100, -50, 0], [100, 50, 30]), [0, -50, 0], [0, 30, -100]);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.closed).toBe(true);
    expect(Math.abs(loops[0]!.area - 200 * Math.hypot(100, 30))).toBeLessThan(10);
    expect(sliceAlong(box('b', [-100, -50, 0], [100, 50, 30]), [0, 0, 500], [0, 0, 1])).toEqual([]);
  });

  it('a C-shaped leg: a horizontal cut through both arms gives two loops; a cut across the axis at its bow gives the arm there', () => {
    const leg = tube('leg', [[0, 0, 0], [0, 60, 150], [0, 60, 250], [0, 0, 400]], 30);
    const across = sliceAlong(leg, [0, 30, 200], [0, 0, 1]).filter((loop) => loop.closed);
    expect(across.length).toBeGreaterThanOrEqual(1);
    const arms = sliceAlong(tube('u', [[0, -100, 0], [0, -100, 300], [0, 100, 300], [0, 100, 0]], 30), [0, 0, 100], [0, 0, 1]).filter((loop) => loop.closed);
    expect(arms).toHaveLength(2);
    expect(arms.map((loop) => Math.round(loop.centre[1])).sort((a, b) => a - b)).toEqual([-100, 100]);
  });
});

describe('OC-27 sc-4c C: the checks', () => {
  it('axis: a tube built along the declared C axis matches; a straight one built where a C is declared is off by its bow; a missed part is not read', () => {
    const along = axisCheck(tube('leg', C_AXIS.map((p) => [...p] as V), 30), C_AXIS);
    expect(along).toMatchObject({ check: 'axis', ok: true, toleranceMm: 5 });
    expect(along.measuredMm!).toBeLessThan(5);
    const straight = axisCheck(tube('leg', [[0, 0, 0], [0, 0, 400]], 30), C_AXIS);
    expect(straight.ok).toBe(false);
    expect(straight.measuredMm!).toBeGreaterThan(30);
    // A part 500 mm off the axis is 500 mm off; one no cut across the axis meets is not read.
    expect(axisCheck(tube('leg', [[500, 0, 0], [500, 0, 400]], 30), [[0, 0, 0], [0, 0, 200], [0, 0, 400]])).toMatchObject({ ok: false, measuredMm: 500 });
    expect(axisCheck(tube('leg', [[0, 0, 1000], [0, 0, 1400]], 30), [[0, 0, 0], [0, 0, 200], [0, 0, 400]])).toMatchObject({ ok: null, measuredMm: null });
  });

  it('crown: a crowned top reads its crown; a flat one reads 0; a face the lines miss is not read', () => {
    const crowned = crownCheck(crownedBlock('seat', -300, 300, -250, 250, 150, 30), 30, 'top', {});
    expect(crowned.ok).toBe(true);
    expect(crowned.measuredMm!).toBeGreaterThan(25);
    expect(crowned.measuredMm!).toBeLessThanOrEqual(30);
    const flat = crownCheck(box('seat', [-300, -250, 0], [300, 250, 150]), 30, 'top', {});
    expect(flat).toMatchObject({ ok: false, measuredMm: 0, declaredMm: 30, toleranceMm: 9 });
    expect(crownCheck(box('seat', [-300, -250, 0], [300, 250, 150]), 0, 'front', {})).toMatchObject({ ok: true, measuredMm: 0 });
    // A radius too large for the face: not read.
    expect(crownCheck(box('rail', [-300, -10, 0], [300, 10, 150]), 5, 'top', { front: 9 })).toMatchObject({ ok: null, measuredMm: null });
  });

  it('edge radius: a 40 mm front edge reads 40 (±3); a sharp corner reads 0; the back of the same section reads sharp', () => {
    const seat = prismX('seat', roundedSection(-250, 250, 0, 150, 40), -300, 300);
    const front = edgeCheck(seat, 'front', 40);
    expect(front.ok).toBe(true);
    expect(Math.abs(front.measuredMm! - 40)).toBeLessThanOrEqual(3);
    expect(edgeCheck(seat, 'back', 0)).toMatchObject({ ok: true, measuredMm: 0 });
    expect(edgeCheck(seat, 'back', 40)).toMatchObject({ ok: false, measuredMm: 0 });
    // A declared 40 mm edge built sharp.
    expect(edgeCheck(box('seat', [-300, -250, 0], [300, 250, 150]), 'front', 40)).toMatchObject({ ok: false, measuredMm: 0 });
    // Both top corners of an upright part.
    const back = prismX('back', roundedSection(-40, 40, 0, 600, 15, 15), -300, 300);
    expect(Math.abs(edgeCheck(back, 'top', 15).measuredMm! - 15)).toBeLessThanOrEqual(3);
    // A radius past the section (a round section): not read.
    expect(edgeCheck(back, 'top', 60)).toMatchObject({ ok: null, measuredMm: null });
    // A section of two loops (a U-shaped or hollow part: another wall may be in the way): not read.
    const u = prismX('shell', roundedSection(-250, -150, 0, 600, 20), -300, 300);
    const twoWalls: PartMesh = { ...u, tri: Float64Array.from([...u.tri, ...prismX('x', roundedSection(150, 250, 0, 600, 20), -300, 300).tri]), max: [300, 250, 600] };
    expect(edgeCheck(twoWalls, 'front', 20)).toMatchObject({ ok: null, measuredMm: null });
    expect(Math.abs(edgeCheck(u, 'front', 20).measuredMm! - 20)).toBeLessThanOrEqual(3);
  });

  it('crown: a flat top whose edges roll over more than the table says is not read (never a false match)', () => {
    const rolled = prismX('seat', roundedSection(-250, 250, 0, 150, 30, 30), -300, 300);
    expect(crownCheck(rolled, 4, 'top', {})).toMatchObject({ ok: null, measuredMm: null });
    // With the radius given, the rim is read past it: flat (0 against 4 differs; against 2 it matches).
    expect(crownCheck(rolled, 4, 'top', { front: 30, back: 30 })).toMatchObject({ ok: false, measuredMm: 0 });
    expect(crownCheck(rolled, 2, 'top', { front: 30, back: 30 })).toMatchObject({ ok: true, measuredMm: 0 });
  });

  it('cornerRadius reads either top corner of a section, in any position, and gives up on a section too small for the radius', () => {
    const r = 30;
    const arc = Array.from({ length: 17 }, (_v, i) => { const a = Math.PI / 2 + (Math.PI / 2 * i) / 16; return [r + r * Math.cos(a), 100 - r + r * Math.sin(a)] as [number, number]; });
    const left: [number, number][] = [[0, 0], [400, 0], [400, 100], ...arc];
    expect(Math.abs(cornerRadius([left], -1, r)! - r)).toBeLessThanOrEqual(3);
    expect(cornerRadius([left], 1, 0)).toBe(0);
    // Mirrored and moved: the same radius on the high side.
    const right = left.map(([h, z]) => [1000 - h, z + 300] as [number, number]).reverse();
    expect(Math.abs(cornerRadius([right], 1, r)! - r)).toBeLessThanOrEqual(3);
    expect(cornerRadius([left], -1, 80)).toBeNull();
    // A 60 mm chamfer is not a round edge: its faces' lines are the chamfer itself, so it is not read as a radius.
    expect(cornerRadius([[[0, 0], [400, 0], [400, 100], [60, 100], [0, 40]]], -1, 10)).toBeNull();
  });

  it('flat-area share: a box is all flat; a crowned block is mostly not', () => {
    expect(flatAreaShare(box('b', [-100, -50, 0], [100, 50, 30]))).toBe(1);
    expect(flatAreaShare(crownedBlock('seat', -300, 300, -250, 250, 150, 30))!).toBeLessThan(0.7);
  });
});

describe('OC-27 sc-4c C: formChecks', () => {
  const seat = prismX('seat', roundedSection(-250, 250, 0, 150, 40), -300, 300);
  const leg = tube('leg_front_1', C_AXIS.map((p) => [...p] as V), 30);
  it('reads only the rows declared curved or soft; a row naming a piece reads that piece; a part the build lacks reads nothing', () => {
    const forms = formChecks([
      { part: 'top', section: 'rect', crownMm: 0, edges: { front: 0 } },
      { part: 'seat', section: 'superellipse', edges: { front: 40, back: 0 } },
      { part: 'leg_front_1', axis: C_AXIS },
      { part: 'cushion', crownMm: 20 },
    ], [seat, leg, box('top', [-300, -300, 600], [300, 300, 630])], [seat, { ...leg, name: 'leg_front' }]);
    expect(forms.map((form) => form.part)).toEqual(['seat', 'leg_front_1', 'cushion']);
    expect(forms[0]).toMatchObject({ mesh: 'seat', checks: [{ check: 'edge', edge: 'front', ok: true }, { check: 'edge', edge: 'back', ok: true, measuredMm: 0 }] });
    expect(forms[0]!.flatShare).toBeGreaterThan(0.5);
    expect(forms[1]).toMatchObject({ mesh: 'leg_front_1', checks: [{ check: 'axis', ok: true }] });
    expect(forms[2]).toEqual({ part: 'cushion', mesh: null, flatShare: null, checks: [] });
  });

  it('a row naming the part reads the pieces as one (the united mesh); a joined member reads its part', () => {
    const forms = formChecks([{ part: 'leg_front', axis: C_AXIS }, { part: 'arm', crownMm: 0, edges: { front: 40 } }], [leg], [{ ...leg, name: 'leg_front' }, seat], new Map([['arm', 'seat']]));
    expect(forms[0]).toMatchObject({ mesh: 'leg_front', checks: [{ check: 'axis', ok: true }] });
    expect(forms[1]).toMatchObject({ mesh: 'seat', checks: [{ check: 'crown', ok: true }, { check: 'edge', edge: 'front', ok: true }] });
  });
});

describe('OC-27 §5.0c B: the helper prelude\'s notes', () => {
  // As p1's named() writes them (the worker's sculpt-prelude test holds the prelude to these lines).
  const ARM = '# p1 soft_block arm crown.top=5/12 edge.front=50/50 edge.back=30/30 edge.sides=30/30 edge.top=40/40';
  const PAD = '# p1 soft_block pad crown.top=0/0 edge.front=20/30 edge.back=20/30 edge.sides=20/30 edge.top=20/30';

  it('reads the exact note lines of a script, by part name; anything else is ignored; a later note of a name wins; at most HELPER_NOTES_MAX', () => {
    const script = ['units("mm")', ARM, 'arm = loft([(0,[(1,0)])])', PAD, '# p1 soft_block pad crown.top=0/0 edge.front=10/30', `${ARM} trailing`,
      '#p1 soft_block x edge.front=1/2', '# p1 soft_block 1x edge.front=1/2', '# p1 soft_block y edge.left=1/2', '# p1 soft_block z crown.bottom=1/2',
      '# p1 soft_block w edge.front=-1/2', `# p1 soft_block ${'v'.repeat(65)} edge.front=1/2`, '  # p1 soft_block u edge.front=1/2', '# p2 soft_block t edge.front=1/2'].join('\n');
    const notes = helperNotes(script);
    expect([...notes.keys()]).toEqual(['arm', 'pad']);
    expect(notes.get('arm')).toEqual({ crown: { face: 'top', usedMm: 5, askedMm: 12 },
      edges: { front: { usedMm: 50, askedMm: 50 }, back: { usedMm: 30, askedMm: 30 }, sides: { usedMm: 30, askedMm: 30 }, top: { usedMm: 40, askedMm: 40 } } });
    expect(notes.get('pad')).toEqual({ crown: { face: 'top', usedMm: 0, askedMm: 0 }, edges: { front: { usedMm: 10, askedMm: 30 } } });
    const many = Array.from({ length: HELPER_NOTES_MAX + 5 }, (_v, i) => `# p1 soft_block p${i} edge.front=1/2`).join('\n');
    expect(helperNotes(many).size).toBe(HELPER_NOTES_MAX);
    expect(helperNotes('').size).toBe(0);
  });

  it('a value the helper limited is checked against what it used: the build matches, and a line says the table\'s value was not built', () => {
    const flat = box('arm', [-385, -350, 300], [-285, 340, 540]);
    const rows = [{ part: 'arm', crownMm: 12, edges: { back: 0 } }];
    // Without the note: the flat top differs from the table's 12 mm crown.
    const plain = formChecks(rows, [flat], [flat]);
    expect(plain[0]!.checks[0]).toMatchObject({ check: 'crown', declaredMm: 12, measuredMm: 0, ok: false });
    expect(plain[0]!.checks[0]).not.toHaveProperty('helperMm');
    // With a note that the helper built it flat (crown 0, asked 12): checked against 0, it matches.
    const noted = formChecks(rows, [flat], [flat], new Map(), () => false, helperNotes('# p1 soft_block arm crown.top=0/12 edge.front=0/0 edge.back=0/0 edge.sides=0/0 edge.top=0/0'));
    expect(noted[0]!.checks[0]).toMatchObject({ check: 'crown', face: 'top', declaredMm: 12, helperMm: 0, measuredMm: 0, ok: true });
    expect(noted[0]!.checks[1]).toMatchObject({ check: 'edge', edge: 'back', declaredMm: 0, measuredMm: 0, ok: true });
    expect(noted[0]!.checks[1]).not.toHaveProperty('helperMm');
    expect(formLines(noted)).toEqual([SC4C_TEXT.formLimited('arm', 'crown (top)', 0, 12), SC4C_TEXT.formOk(1)]);
    // A note the build does not match (the part was changed after the helper): not trusted; the table's value is checked.
    const stale = formChecks(rows, [flat], [flat], new Map(), () => false, helperNotes('# p1 soft_block arm crown.top=8/12 edge.front=0/0'));
    expect(stale[0]!.checks[0]).toEqual(plain[0]!.checks[0]);
    // A note for another face, or for another part, changes nothing.
    expect(formChecks(rows, [flat], [flat], new Map(), () => false, helperNotes('# p1 soft_block arm crown.front=0/12'))[0]!.checks[0]).toEqual(plain[0]!.checks[0]);
    expect(formChecks(rows, [flat], [flat], new Map(), () => false, helperNotes('# p1 soft_block seat crown.top=0/12'))[0]!.checks[0]).toEqual(plain[0]!.checks[0]);
  });

  it('a limited edge radius: read where the helper\'s radius is, and a limit within the tolerance is simply a match', () => {
    const pad = prismX('pad', roundedSection(-200, 200, 0, 120, 10), -200, 200);
    const rows = [{ part: 'pad', edges: { front: 30 } }];
    const noted = formChecks(rows, [pad], [pad], new Map(), () => false, helperNotes('# p1 soft_block pad crown.top=0/0 edge.front=10/30'));
    expect(noted[0]!.checks[0]).toMatchObject({ check: 'edge', edge: 'front', declaredMm: 30, helperMm: 10, ok: true });
    expect(formLines(noted)).toEqual([SC4C_TEXT.formLimited('pad', 'front edge radius', 10, 30)]);
    // Too thin to read at either radius: not read (never a false match), and the note is what the agent hears instead.
    const thin = prismX('pad', roundedSection(-200, 200, 0, 20, 10), -200, 200);
    const unread = formChecks(rows, [thin], [thin], new Map(), () => false, helperNotes('# p1 soft_block pad edge.front=10/30'));
    expect(unread[0]!.checks[0]).toMatchObject({ ok: null, measuredMm: null, declaredMm: 30, helperMm: 10 });
    expect(formLines(unread)).toEqual([SC4C_TEXT.formLimited('pad', 'front edge radius', 10, 30)]);
    // Without a note it stays "not read".
    expect(formLines(formChecks(rows, [thin], [thin]))).toEqual([SC4C_TEXT.formNotRead('pad', 'front edge radius')]);
    // A seat whose 40 mm front edge the helper built at 38: within the table's tolerance, a match like any other.
    const seat = prismX('seat', roundedSection(-250, 250, 0, 150, 38), -300, 300);
    const close = formChecks([{ part: 'seat', edges: { front: 40 } }], [seat], [seat], new Map(), () => false, helperNotes('# p1 soft_block seat edge.front=38/40'));
    expect(close[0]!.checks[0]).toMatchObject({ declaredMm: 40, helperMm: 38, ok: true });
    expect(formLines(close)).toEqual([SC4C_TEXT.formOk(1)]);
  });

  it('a value the note lists but the helper did not change is checked against the table: a real difference stays a difference', () => {
    // The helper built the asked 55 mm (55/55; the note exists because another value was limited); the table says 40.
    const seat = prismX('seat', roundedSection(-250, 250, 0, 150, 55), -300, 300);
    const rows = [{ part: 'seat', edges: { front: 40 } }];
    const noted = formChecks(rows, [seat], [seat], new Map(), () => false, helperNotes('# p1 soft_block seat crown.top=5/12 edge.front=55/55 edge.back=0/0'));
    expect(noted[0]!.checks[0]).toEqual(formChecks(rows, [seat], [seat])[0]!.checks[0]);
    expect(noted[0]!.checks[0]).not.toHaveProperty('helperMm');
    expect(noted[0]!.checks[0]).toMatchObject({ declaredMm: 40, ok: false });
    expect(formLines(noted)).toEqual([SC4C_TEXT.formEdge('seat', 'front', noted[0]!.checks[0]!.measuredMm!, 40)]);
    // Unreadable either way and unchanged by the helper: "not read", never "limited".
    const thin = prismX('pad', roundedSection(-200, 200, 0, 20, 10), -200, 200);
    expect(formLines(formChecks([{ part: 'pad', edges: { front: 30 } }], [thin], [thin], new Map(), () => false, helperNotes('# p1 soft_block pad crown.top=0/4 edge.front=10/10'))))
      .toEqual([SC4C_TEXT.formNotRead('pad', 'front edge radius')]);
  });
});

describe('OC-27 sc-4c C: the agent\'s lines', () => {
  it('differences and values not read are listed, then how many matched; nothing read gives no line', () => {
    const forms: PartForm[] = [
      { part: 'seat', mesh: 'seat', flatShare: 0.8, checks: [
        { check: 'crown', face: 'top', declaredMm: 30, measuredMm: 0, toleranceMm: 9, ok: false },
        { check: 'edge', edge: 'front', declaredMm: 40, measuredMm: 38.5, toleranceMm: 12, ok: true },
        { check: 'edge', edge: 'back', declaredMm: 10, measuredMm: null, toleranceMm: 3, ok: null },
      ] },
      { part: 'leg_front_1', mesh: 'leg_front_1', flatShare: 0.9, checks: [{ check: 'axis', declaredMm: null, measuredMm: 41.3, toleranceMm: 5, ok: false, z: 200 }] },
    ];
    expect(formLines(forms)).toEqual([
      SC4C_TEXT.formCrown('seat', 'top', 0, 30), SC4C_TEXT.formNotRead('seat', 'back edge radius'), SC4C_TEXT.formAxis('leg_front_1', 41.3, 200, 5), SC4C_TEXT.formOk(1),
    ]);
    expect(formLines([{ part: 'cushion', mesh: null, flatShare: null, checks: [] }])).toEqual([]);
    expect(formLines([])).toEqual([]);
    // Many lines: the count of matches stays the last of the twelve shown.
    const many: PartForm[] = Array.from({ length: 14 }, (_v, i) => ({ part: `p${i}`, mesh: `p${i}`, flatShare: null, checks: [{ check: 'crown', face: 'top', declaredMm: 9, measuredMm: 0, toleranceMm: 3, ok: false }, { check: 'edge', edge: 'front', declaredMm: 0, measuredMm: 0, toleranceMm: 3, ok: true }] }));
    const lines = formLines(many);
    expect(lines).toHaveLength(12);
    expect(lines[11]).toBe(SC4C_TEXT.formOk(14));
  });
});


describe('OC-27 §5.0f: the declared curvature finish refuses once (formHeld)', () => {
  const check = (over: Record<string, unknown>) => ({ check: 'edge', edge: 'front', declaredMm: 10, measuredMm: 0, toleranceMm: 3, ok: false, ...over }) as PartForm['checks'][number];
  // Paid run 5e548f91's final build, as its build log recorded it.
  const paid: PartForm[] = [
    { part: 'shell_rim', mesh: 'shell_rim', flatShare: 0, checks: [check({ check: 'crown', edge: undefined, face: 'top', declaredMm: 0, measuredMm: null, ok: null }), check({ edge: 'top', declaredMm: 40, measuredMm: null, toleranceMm: 12, ok: null })] },
    { part: 'seat', mesh: 'seat', flatShare: 0.75, checks: [
      check({ check: 'crown', edge: undefined, face: 'top', declaredMm: 10, measuredMm: 0 }), check({ edge: 'front', declaredMm: 25, measuredMm: 25.1, toleranceMm: 7.5, ok: true }),
      check({ edge: 'sides', declaredMm: 10, measuredMm: 21.9 }),
    ] },
    { part: 'front_post_left', mesh: 'front_post_left', flatShare: 0.42, checks: [check({ check: 'axis', edge: undefined, declaredMm: null, measuredMm: 4.9, toleranceMm: 5, ok: true, z: 53.6 }), check({ edge: 'sides', declaredMm: 3, measuredMm: 0, ok: true })] },
  ];

  it('a crown of 5 mm or more, or an edge radius of 8 mm or more, read outside its tolerance; never a value not read, a small one, an axis or a match', () => {
    expect([FORM_HELD_MIN_CROWN_MM, FORM_HELD_MIN_EDGE_MM]).toEqual([5, 8]);
    expect(formHeld(paid)).toEqual([
      { part: 'seat', what: 'crown (top)', measuredMm: 0, declaredMm: 10 },
      { part: 'seat', what: 'sides edge radius', measuredMm: 21.9, declaredMm: 10 },
    ]);
    const one = (over: Record<string, unknown>): number => formHeld([{ part: 'p', mesh: 'p', flatShare: null, checks: [check(over)] }]).length;
    expect(one({ check: 'crown', edge: undefined, face: 'top', declaredMm: 5 })).toBe(1);
    expect(one({ check: 'crown', edge: undefined, face: 'top', declaredMm: 4.9 })).toBe(0);
    expect(one({ declaredMm: 8 })).toBe(1);
    expect(one({ declaredMm: 7.9 })).toBe(0);
    expect(one({ ok: null, measuredMm: null })).toBe(0);
    expect(one({ ok: true })).toBe(0);
    expect(one({ check: 'axis', edge: undefined, declaredMm: null, measuredMm: 40 })).toBe(0);
    // A value a helper limited and the build matches is ok (withHelper): never held.
    expect(one({ declaredMm: 30, helperMm: 10, measuredMm: 10, ok: true })).toBe(0);
  });

  it('reads a stored build entry defensively; formLines(held) leaves the held ones out (they are listed as must-fix)', () => {
    for (const junk of [undefined, null, 'x', [null], [{ part: 3 }], [{ part: 'p', checks: 'x' }], [{ part: 'p', checks: [null, { check: 'edge', ok: false, declaredMm: '9', measuredMm: 0 }] }]]) expect(formHeld(junk)).toEqual([]);
    expect(formLines(paid)).toContain(SC4C_TEXT.formCrown('seat', 'top', 0, 10));
    const lines = formLines(paid, true);
    expect(lines).not.toContain(SC4C_TEXT.formCrown('seat', 'top', 0, 10));
    expect(lines).not.toContain(SC4C_TEXT.formEdge('seat', 'sides', 21.9, 10));
    expect(lines).toEqual([SC4C_TEXT.formNotRead('shell_rim', 'crown (top)'), SC4C_TEXT.formNotRead('shell_rim', 'top edge radius'), SC4C_TEXT.formOk(3)]);
  });
});
