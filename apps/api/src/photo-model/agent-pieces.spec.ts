import { photoModelSculptReportSchema, type PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { describe, expect, it } from 'vitest';
import { boxesGlb, type GlbPart } from './__fixtures__/oc21-glb';
import { driftChangedParts, driftFailures, driftWithinLimit, partBoxesOf, revisionDrift, type PartBox } from './agent-checks';
import { finishInputFailures } from './agent-checks';
import { evidenceZoomGaps, measureDeltas, type MeasureTable } from './agent-gates';
import { pieceGroups, renameGlbNodes, separateFamilies, unitePieces } from './agent-pieces';
import { taperDeltas } from './agent-taper';
import { glbPartMeshes } from './agent-thickness';

type Vec3 = [number, number, number];
/** A report of these parts (boxes in mm on the script's axes), as the worker writes it for a plan build (no union). */
function reportOf(parts: readonly GlbPart[]): PhotoModelSculptReport {
  const box = (part: GlbPart) => {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const b of part.boxes) for (const axis of [0, 1, 2] as const) { min[axis] = Math.min(min[axis], b.min[axis]); max[axis] = Math.max(max[axis], b.max[axis]); }
    return { min, max };
  };
  const all = parts.map(box);
  return photoModelSculptReportSchema.parse({
    v: 1, build: 1, wait: 'abc', tries: 1, language: 'forma', status: 'BUILT', steps: { eval: { exit: 0, killed: null, ms: 1 } }, message: null,
    parts: parts.map((part, i) => ({ name: part.name, material: part.material, tris: 12 * part.boxes.length, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: 1000, bboxMin: all[i]!.min, bboxMax: all[i]!.max })),
    materials: [...new Set(parts.map((part) => part.material))], tris: 12, bounds: { min: [-400, -350, 0], max: [400, 350, 780] }, union: 'NONE', merged: [], findings: [], notes: [], previews: [],
    scriptBytes: 10, glbBytes: 100, ms: 1,
  });
}

/** A roll swept in three overlapping pieces along the right arm and the back, a shell, and four separate legs. */
const ROLL: GlbPart[] = [
  { name: 'roll_1', material: 'fabric', boxes: [{ min: [300, -350, 600], max: [380, 0, 700] }] },
  { name: 'roll_2', material: 'fabric', boxes: [{ min: [250, -10, 640], max: [380, 300, 760] }] },
  { name: 'roll_3', material: 'fabric', boxes: [{ min: [-300, 250, 680], max: [300, 350, 780] }] },
];
const SHELL: GlbPart = { name: 'shell', material: 'fabric', boxes: [{ min: [-385, -350, 250], max: [385, 350, 620] }] };
const LEGS: GlbPart[] = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy], i) => ({
  name: `leg_${i + 1}`, material: 'oak', boxes: [{ min: [sx! * 300 - 20, sy! * 250 - 20, 0], max: [sx! * 300 + 20, sy! * 250 + 20, 250] }],
}));

describe('OC-27 step 2 (sc-4b): a part built from pieces', () => {
  it('pieces are <part>_<k> that touch in one chain, at least two, and no part has the part\'s own name', () => {
    const groups = pieceGroups(reportOf([...ROLL, SHELL, ...LEGS]).parts);
    // The roll's three pieces are one part; the four legs stand apart and stay four parts.
    expect(groups).toEqual([{ part: 'roll', pieces: ['roll_1', 'roll_2', 'roll_3'] }]);
    // Numbers order the pieces (roll_10 after roll_2); a part named "roll" itself means its _k parts are parts of their own.
    expect(pieceGroups(reportOf([ROLL[1]!, { ...ROLL[0]!, name: 'roll_10' }]).parts)).toEqual([{ part: 'roll', pieces: ['roll_2', 'roll_10'] }]);
    expect(pieceGroups(reportOf([...ROLL, { name: 'roll', material: 'fabric', boxes: [{ min: [0, 0, 0], max: [1, 1, 1] }] }]).parts)).toEqual([]);
    expect(pieceGroups(reportOf([ROLL[0]!]).parts)).toEqual([]);
    // Two chains of one name (a gap between roll_1 and roll_3, no roll_2): not one part.
    expect(pieceGroups(reportOf([ROLL[0]!, ROLL[2]!]).parts)).toEqual([]);
    // Names that are not pieces: no number, a number of four digits, an underscore alone.
    expect(pieceGroups(reportOf(['roll_a', 'roll_1234', '_1'].map((name) => ({ ...ROLL[0]!, name }))).parts)).toEqual([]);
  });

  it('review of step 2: a family the accepted table lists as separate rows stays separate parts (drawers 0.5 mm apart); roll pieces still unite', () => {
    // Three drawers stacked with the prompt's 0.5 mm setback: their boxes touch within 1 mm, so without the table they read as one part.
    const drawers: GlbPart[] = [0, 1, 2].map((i) => ({ name: `drawer_${i + 1}`, material: 'oak', boxes: [{ min: [-300, -250, 100 + i * 150.5], max: [300, -230, 250 + i * 150.5] }] }));
    const parts = reportOf([...drawers, ...ROLL, SHELL]).parts;
    expect(pieceGroups(parts).map((group) => group.part)).toEqual(['drawer', 'roll']);
    // The table lists the drawers as rows of their own (and the roll as one part): the drawers stay three parts, the roll unites.
    const rows = ['drawer_1', 'drawer_2', 'drawer_3', 'roll', 'shell'];
    expect(pieceGroups(parts, rows)).toEqual([{ part: 'roll', pieces: ['roll_1', 'roll_2', 'roll_3'] }]);
    const united = unitePieces(reportOf([...drawers, ...ROLL, SHELL]), null, rows);
    expect(united.report.parts.map((part) => part.name)).toEqual(['drawer_1', 'drawer_2', 'drawer_3', 'roll', 'shell']);
    // Two rows of the family are enough, in any case; one row naming one piece (no row for the part) still unites, as does a
    // row naming the part itself; overlap is not required (pieces that meet on one shared face still unite).
    expect(separateFamilies(['Drawer_1', 'drawer_3'])).toEqual(new Set(['drawer']));
    expect(separateFamilies(['drawer 1', 'Drawer-2', 'seat-rail 1', 'seat rail_2'])).toEqual(new Set(['drawer', 'seat_rail']));
    expect(pieceGroups(parts, ['drawer 1', 'drawer 2', 'roll', 'shell']).map((group) => group.part)).toEqual(['roll']);
    expect(separateFamilies(['roll_2', 'shell'])).toEqual(new Set());
    expect(separateFamilies(['roll', 'roll_1', 'roll_2'])).toEqual(new Set());
    expect(pieceGroups(parts, ['roll_2'])).toHaveLength(2);
    const ring: GlbPart[] = [
      { name: 'rim_1', material: 'fabric', boxes: [{ min: [0, 0, 0], max: [100, 40, 40] }] },
      { name: 'rim_2', material: 'fabric', boxes: [{ min: [100, 0, 0], max: [200, 40, 40] }] },
    ];
    expect(pieceGroups(reportOf(ring).parts, ['rim', 'shell'])).toEqual([{ part: 'rim', pieces: ['rim_1', 'rim_2'] }]);
  });

  it('unitePieces: one part in the report (boxes, counts, volume together; one solid), a joined group naming the pieces, the GLB\'s nodes renamed', () => {
    const report = reportOf([SHELL, ...ROLL, ...LEGS]);
    const glb = boxesGlb([SHELL, ...ROLL, ...LEGS]);
    const united = unitePieces(report, glb);
    expect(united.report.parts.map((part) => part.name)).toEqual(['shell', 'roll', 'leg_1', 'leg_2', 'leg_3', 'leg_4']);
    expect(united.report.parts[1]).toMatchObject({ name: 'roll', material: 'fabric', tris: 36, components: 1, volume: 3000, bboxMin: [-300, -350, 600], bboxMax: [380, 350, 780], watertight: true });
    expect(united.report.merged).toEqual([{ keep: 'roll', members: ['roll', 'roll_1', 'roll_2', 'roll_3'] }]);
    // The report itself and its other fields are untouched.
    expect(report.parts.map((part) => part.name)).toContain('roll_2');
    expect(united.report.materials).toEqual(report.materials);
    const meshes = glbPartMeshes(united.glb!)!;
    expect(meshes.map((mesh) => mesh.name)).toEqual(['shell', 'roll', 'leg_1', 'leg_2', 'leg_3', 'leg_4']);
    expect(meshes[1]!.tri.length).toBe(3 * 12 * 9);
    meshes[1]!.min.forEach((value, axis) => expect(value).toBeCloseTo([-300, -350, 600][axis]!, 3));
    // The real GLB still has the pieces; without pieces nothing is copied.
    expect(glbPartMeshes(glb)!.map((mesh) => mesh.name)).toContain('roll_3');
    const plain = reportOf([SHELL, ...LEGS]);
    const same = unitePieces(plain, glb);
    expect(same.report).toBe(plain);
    expect(same.glb).toBe(glb);
    // A piece of several solids makes a part of several.
    const split = unitePieces({ ...report, parts: report.parts.map((part) => (part.name === 'roll_2' ? { ...part, components: 2 } : part)) }, null);
    expect(split.report.parts.find((part) => part.name === 'roll')!.components).toBe(4);
    expect(split.glb).toBeNull();
  });

  it('renameGlbNodes keeps the BIN chunk and a valid header; a file it cannot read is null', () => {
    const glb = boxesGlb(ROLL);
    const renamed = renameGlbNodes(glb, new Map([['roll_1', 'roll'], ['roll_2', 'roll']]))!;
    expect(renamed.readUInt32LE(8)).toBe(renamed.length);
    expect(renamed.readUInt32LE(12) % 4).toBe(0);
    const tail = (bytes: Buffer) => bytes.subarray(20 + bytes.readUInt32LE(12));
    expect(tail(renamed).equals(tail(glb))).toBe(true);
    expect(glbPartMeshes(renamed)!.map((mesh) => mesh.name)).toEqual(['roll', 'roll_3']);
    expect(renameGlbNodes(Buffer.from('not a glb at all, really'), new Map())).toBeNull();
  });

  it('the name-matching checks read a part\'s pieces as the part: the table\'s rows, the evidence, the zoom labels, the tapers', () => {
    const parts = [SHELL, ...ROLL, ...LEGS];
    const report = reportOf(parts);
    const glb = boxesGlb(parts);
    const united = unitePieces(report, glb);
    const row = (part: string, z0: number, height: number) => ({ part, topMm: 100, bottomMm: 100, heightMm: height, z0Mm: z0, photos: [0, 1], single: false });
    const table: MeasureTable = { scales: [], parts: [row('roll', 600, 180), row('shell', 250, 370)], profiles: [], thickness: [] };
    // Today's matcher binds "roll" to its first piece (600..700): a false line on every build. The united view has none.
    expect(measureDeltas(table, report)).toEqual(['roll is 100 high, measured 180 mm']);
    expect(measureDeltas(table, united.report)).toEqual([]);
    // A row that names one piece finds the part (as a joined part's member does).
    expect(measureDeltas({ ...table, parts: [row('roll_2', 600, 180)] }, united.report)).toEqual([]);
    // Evidence for the roll counts for its pieces; evidence that names a piece counts for the roll.
    const photos = [{ width: 64, height: 64 }, { width: 64, height: 64 }, { width: 64, height: 64 }];
    const evidence = [{ part: 'shell', photos: [0, 1] }, { part: 'roll', photos: [0, 2] }, ...LEGS.map((leg) => ({ part: leg.name, photos: [1, 2] }))];
    const finish = { swatches: [], evidence, summary: 's' };
    expect(finishInputFailures(finish, report, photos)).toEqual(['evidence names parts the build does not have: roll', 'evidence: these parts need at least 2 different photos (0 to 2) that show them: roll_1, roll_2, roll_3']);
    expect(finishInputFailures(finish, united.report, photos)).toEqual([]);
    expect(finishInputFailures({ ...finish, evidence: [...evidence.filter((entry) => entry.part !== 'roll'), { part: 'roll_1', photos: [0] }, { part: 'roll_3', photos: [2] }] }, united.report, photos)).toEqual([]);
    // A zoom labelled with the roll covers the roll's evidence.
    expect(evidenceZoomGaps(evidence, united.report, [{ part: 'roll', photos: [0] }, { part: 'shell', photos: [0] }, ...LEGS.map((leg) => ({ part: leg.name, photos: [1] }))])).toEqual([]);
  });

  it('a tapered post built in two pieces is held to its row as one part (today\'s matcher finds no part for the row)', () => {
    // Two frustums, one above the other: 40 mm at the floor, 35 at z 100, 30 at z 200.
    const post: GlbPart[] = [
      { name: 'post_1', material: 'oak', boxes: [{ min: [-20, -20, 0], max: [20, 20, 100], top: { min: [-17.5, -17.5], max: [17.5, 17.5] } }] },
      { name: 'post_2', material: 'oak', boxes: [{ min: [-17.5, -17.5, 100], max: [17.5, 17.5, 200], top: { min: [-15, -15], max: [15, 15] } }] },
    ];
    const report = reportOf(post);
    const glb = boxesGlb(post);
    const rows = [{ part: 'post', topMm: 30, bottomMm: 40, heightMm: 200, z0Mm: 0, photos: [0, 1], single: false, taper: 'outward' as const,
      widths: [{ photo: 0, view: 'front' as const, topMm: 30, bottomMm: 40 }, { photo: 1, view: 'side' as const, topMm: 30, bottomMm: 40 }] }];
    expect(taperDeltas(rows, glb, report)!.results).toEqual([]);
    const united = unitePieces(report, glb);
    const results = taperDeltas(rows, united.glb, united.report)!.results;
    expect(results.map((result) => ({ part: result.part, built: result.built, view: result.view, ok: result.ok }))).toEqual([
      { part: 'post', built: 'post', view: 'front', ok: true }, { part: 'post', built: 'post', view: 'side', ok: true },
    ]);
    expect(results[0]!.build[0]).toBeCloseTo(30, 0);
    expect(results[0]!.build[1]).toBeCloseTo(40, 0);
  });

  it('review of step 2: the revision drift reads base and build as their pieces make up their parts (base of 8 parts, roll_1..2 re-swept as roll_1..5)', () => {
    const box = (name: string, material: string, min: [number, number, number], max: [number, number, number]): PartBox => ({ name, material, min, max });
    const legs = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy], i) => box(`leg_${i + 1}`, 'oak', [sx! > 0 ? 360 : -400, sy! > 0 ? 110 : -150, 0], [sx! > 0 ? 400 : -360, sy! > 0 ? 150 : -110, 250]));
    const seat = box('seat', 'fabric', [-400, -150, 250], [400, 150, 300]);
    const back = box('back', 'fabric', [-400, 100, 300], [400, 150, 500]);
    // The base: 8 parts, its front roll swept in two pieces that meet at x 0.
    const baseParts = [seat, back, box('roll_1', 'fabric', [-400, -150, 300], [0, -100, 340]), box('roll_2', 'fabric', [0, -150, 300], [400, -100, 340]), ...legs];
    // The revision re-sweeps the roll in five pieces and makes it 10 mm higher; nothing else moves.
    const resweep = Array.from({ length: 5 }, (_v, k) => box(`roll_${k + 1}`, 'fabric', [-400 + 160 * k, -150, 300], [-240 + 160 * k, -100, 350]));
    const next = [seat, back, ...resweep, ...legs];
    const size = { width: 0.8, depth: 0.3, height: 0.5 };
    const base = { parts: baseParts, count: baseParts.length, countOnly: null };
    // As before (and as sc-3/sc-4a keep it): two pieces moved and three new, five of at most four: never a passing build.
    const raw = revisionDrift(base, next, size);
    expect(raw).toEqual({ changed: ['roll_1', 'roll_2'], added: ['roll_3', 'roll_4', 'roll_5'], removed: [], differing: 5, limit: 4, countOnly: null, scaled: false });
    expect(driftWithinLimit(raw)).toBe(false);
    // Read on pieces: one part changed, within the bound (still the base's raw 8 parts' bound: 4).
    const united = revisionDrift(base, next, size, true);
    expect(united).toMatchObject({ changed: ['roll'], added: [], removed: [], differing: 1, limit: 4, countOnly: null });
    expect(united.pieces).toEqual([{ part: 'roll', pieces: ['roll_1', 'roll_2', 'roll_3', 'roll_4', 'roll_5'] }]);
    expect(driftWithinLimit(united)).toBe(true);
    // "changed" may name the part or one of its pieces; leaving it out is still refused, with the part's name.
    expect(driftFailures(united, ['roll'])).toEqual([]);
    expect(driftFailures(united, ['roll_3'])).toEqual([]);
    expect(driftFailures(united, ['seat'])).toEqual(['these parts differ from the current model but are not in "changed": roll. Put them back as they were, or name them in "changed" if the request needs them changed']);
    // A family whose _<k> parts are not one chain on one side is read part by part on both sides, as before (uniting the base
    // alone would count one gone and two new); a named part still covers them.
    const apart = revisionDrift(base, [seat, back, box('roll_1', 'fabric', [-400, -150, 300], [-200, -100, 350]), box('roll_2', 'fabric', [200, -150, 300], [400, -100, 350]), ...legs], size, true);
    expect(apart).toMatchObject({ changed: ['roll_1', 'roll_2'], added: [], removed: [], differing: 2, pieces: [] });
    expect(driftFailures(apart, ['roll'])).toEqual([]);
    // Three drawers 0.5 mm apart in the base (a revision has no table to keep them apart); the revision makes the middle one
    // shorter, so they no longer chain: one part changed, as read part by part (never one gone and three new).
    const drawers = (middle: [number, number]) => [
      box('drawer_1', 'oak', [-300, -150, 0], [300, -130, 150]), box('drawer_2', 'oak', [-300, -150, middle[0]], [300, -130, middle[1]]), box('drawer_3', 'oak', [-300, -150, 301], [300, -130, 451]),
    ];
    const chest = { parts: [seat, ...drawers([150.5, 300.5])], count: 4, countOnly: null };
    expect(revisionDrift(chest, [seat, ...drawers([160, 290])], size, true)).toMatchObject({ changed: ['drawer_2'], added: [], removed: [], differing: 1 });
    expect(revisionDrift(chest, [seat, ...drawers([160, 290])], size)).toMatchObject({ changed: ['drawer_2'], differing: 1 });
    // One piece named roll_1 in the base, five that chain in the build: one part.
    expect(revisionDrift({ parts: [seat, box('roll_1', 'fabric', [-400, -150, 300], [400, -100, 340])], count: 2, countOnly: null }, [seat, ...resweep], size, true))
      .toMatchObject({ changed: ['roll'], added: [], removed: [], differing: 1 });
    // A side holding a part named roll beside roll_1 and roll_2: separate parts, never united.
    expect(revisionDrift({ parts: [seat, box('roll', 'fabric', [0, 0, 0], [10, 10, 10]), ...baseParts.slice(2, 4)], count: 4, countOnly: null }, next.slice(0, 7), size, true))
      .toMatchObject({ changed: ['roll_1', 'roll_2'], added: ['back', 'roll_3', 'roll_4', 'roll_5'], removed: ['roll'] });
    // The raw names the drift stands for (the embedding probe and the thickness read the build as built).
    expect([...driftChangedParts(united)].sort()).toEqual(['roll', 'roll_1', 'roll_2', 'roll_3', 'roll_4', 'roll_5']);
    expect(driftChangedParts(raw)).toEqual(new Set(['roll_1', 'roll_2', 'roll_3', 'roll_4', 'roll_5']));
    // A base that recorded only its count (7 parts, made before part A5 and so before pieces): the build counted as its pieces make up its parts.
    expect(revisionDrift({ parts: null, count: 7, countOnly: 'BASE_UNRECORDED' }, next, size, true)).toMatchObject({ differing: 0, countOnly: 'BASE_UNRECORDED' });
    expect(revisionDrift({ parts: null, count: 7, countOnly: 'BASE_UNRECORDED' }, next, size)).toEqual({ changed: [], added: [], removed: [], differing: 4, limit: 4, countOnly: 'BASE_UNRECORDED', scaled: false });
    // partBoxesOf keeps the pieces as built (the version records them so).
    expect(partBoxesOf(reportOf(ROLL)).map((part) => part.name)).toEqual(['roll_1', 'roll_2', 'roll_3']);
  });
});
