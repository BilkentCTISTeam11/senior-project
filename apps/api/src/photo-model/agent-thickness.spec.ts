import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { describe, expect, it } from 'vitest';
import { testGlb } from './__fixtures__/agent-fixtures';
import { boxesGlb, coffeeTableGlb, OPEN_TOP, SOLID_TOP } from './__fixtures__/oc21-glb';
import { glbFacts } from './agent-checks';
import { gateStateOf, parseMeasureInput, withCodeDifferences } from './agent-gates';
import {
  glbPartMeshes, isFlatRow, kindOfName, partThicknesses, stretchAgainstTable, stretchInSource, thicknessDeltas, THICKNESS_KINDS, type ThicknessRow,
} from './agent-thickness';

/** OC-21 A2–A4: the thickness rows, the post-build thickness check and the stretch guard (no paid call). */
const fixture = (name: string): string => readFileSync(join(__dirname, '__fixtures__', 'oc21', name), 'utf8');
const part = (name: string, min: [number, number, number], max: [number, number, number]) =>
  ({ name, material: 'walnut', tris: 12, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: 1, bboxMin: min, bboxMax: max }) as PhotoModelSculptReport['parts'][number];
const noMerge = { merged: [] };

describe('OC-21 A3: the thickness of each part, measured through the build', () => {
  it('a 25 mm board over an open apron ring (one part) reads 25 mm; the solid 114 mm top of 8e4d reads 114 mm', () => {
    const open = partThicknesses(coffeeTableGlb(OPEN_TOP))!;
    expect(open.find((entry) => entry.part === 'top')).toEqual({ part: 'top', mm: 25, axis: 'z', method: 'ray', plate: true, heightMm: 85 });
    const solid = partThicknesses(coffeeTableGlb(SOLID_TOP))!;
    expect(solid.find((entry) => entry.part === 'top')).toMatchObject({ mm: 114.4, axis: 'z', method: 'ray', plate: true });
    // The pedestal is not plate-like.
    expect(solid.find((entry) => entry.part === 'pedestal')!.plate).toBe(false);
  });

  it('a ring with no material at its inner points falls back to its box; a vertical backrest is measured along y', () => {
    const ring = boxesGlb([{ name: 'apron', material: 'oak', boxes: OPEN_TOP.slice(1) }]);
    expect(partThicknesses(ring)![0]).toMatchObject({ mm: 60, axis: 'z', method: 'bbox', heightMm: 60 });
    const back = boxesGlb([{ name: 'backrest', material: 'oak', boxes: [{ min: [-225, 200, 450], max: [225, 240, 900] }] }]);
    expect(partThicknesses(back)![0]).toMatchObject({ mm: 40, axis: 'y', method: 'ray', plate: true });
  });

  it('a GLB without buffers (or not a GLB) gives no measurement, never a refusal', () => {
    expect(glbPartMeshes(testGlb())).toBeNull();
    expect(partThicknesses(testGlb())).toBeNull();
    expect(partThicknesses(Buffer.from('nope'))).toBeNull();
    expect(partThicknesses(null)).toBeNull();
    // The fixture is a GLB the size check reads too.
    expect(glbFacts(coffeeTableGlb(OPEN_TOP))).toMatchObject({ parts: ['top', 'pedestal'], triangles: 72 });
  });

  it('against the table: the solid top is named with its measured board; the open top passes; a top with no row is held to its range', () => {
    const rows: ThicknessRow[] = [{ part: 'top', kind: 'top', thicknessMm: 25, photo: 3, method: 'edge_on' }];
    const solid = thicknessDeltas(rows, partThicknesses(coffeeTableGlb(SOLID_TOP))!, noMerge);
    expect(solid.lines[0]).toBe('top: the build is 114.4 mm thick (along z, measured through the material); your table says 25 mm (photo 3, edge_on)');
    expect(solid.lines.at(-1)).toContain('a board plus a thin apron ring with an open underside');
    expect(solid.differences).toEqual([{ part: 'top', model: '114.4 mm thick', fix: '25 mm as measured (photo 3, edge_on)' }]);
    expect(thicknessDeltas(rows, partThicknesses(coffeeTableGlb(OPEN_TOP))!, noMerge)).toEqual({ lines: [], differences: [] });
    // Within max(3 mm, 10 %): 27 against 25 passes.
    expect(thicknessDeltas([{ ...rows[0]!, thicknessMm: 27 }], partThicknesses(coffeeTableGlb(OPEN_TOP))!, noMerge).lines).toEqual([]);
    const unlisted = thicknessDeltas([], partThicknesses(coffeeTableGlb(SOLID_TOP))!, noMerge);
    expect(unlisted.lines[0]).toContain('top: 114.4 mm thick (along z, measured through the material) is outside 15–60 mm for a table or desk top board, and your table has no thickness for it');
  });

  it('an apron row is compared with its part\'s height; a joined part answers for its members', () => {
    const ring = partThicknesses(boxesGlb([{ name: 'skirt', material: 'oak', boxes: OPEN_TOP.slice(1) }]))!;
    expect(thicknessDeltas([{ part: 'skirt', kind: 'apron', thicknessMm: 60, photo: 1, method: 'side_view' }], ring, noMerge).lines).toEqual([]);
    expect(thicknessDeltas([{ part: 'skirt', kind: 'apron', thicknessMm: 40, photo: 1, method: 'side_view' }], ring, noMerge).lines[0]).toContain('skirt: the build is 60 mm high; your table says 40 mm');
    // The prompt's shape: board and apron separate parts of one material, joined by the union into one `top` 85 mm high:
    // the board is compared through the material, the apron (no height of its own any more) is not, so a correct model is clean.
    const joined = { merged: [{ keep: 'top', members: ['top', 'apron'] }] };
    expect(thicknessDeltas([{ part: 'top', kind: 'top', thicknessMm: 25, photo: 0, method: 'edge_on' }, { part: 'apron', kind: 'apron', thicknessMm: 60, photo: 1, method: 'side_view' }],
      partThicknesses(coffeeTableGlb(OPEN_TOP))!, joined)).toEqual({ lines: [], differences: [] });
    const merged = { merged: [{ keep: 'top', members: ['top', 'board'] }] };
    expect(thicknessDeltas([{ part: 'board', kind: 'top', thicknessMm: 25, photo: 0, method: 'edge_on' }], partThicknesses(coffeeTableGlb(SOLID_TOP))!, merged).differences[0]!.part).toBe('top');
  });

  it('the kinds and their ranges are a closed table (a glass top has its own)', () => {
    expect(THICKNESS_KINDS.top).toMatchObject({ min: 15, max: 60 });
    expect(THICKNESS_KINDS.glass).toMatchObject({ min: 4, max: 19 });
    expect(THICKNESS_KINDS.seat).toMatchObject({ min: 8, max: 100 });
    expect(THICKNESS_KINDS.upholstered_seat).toMatchObject({ min: 40, max: 200 });
    expect(THICKNESS_KINDS.backrest).toMatchObject({ min: 8, max: 120 });
    expect(THICKNESS_KINDS.panel).toMatchObject({ min: 3, max: 50 });
    expect(THICKNESS_KINDS.plate).toMatchObject({ min: 3, max: 20 });
    expect(kindOfName('base_plate')).toBe('plate');
    expect(kindOfName('back_panel')).toBe('panel');
    expect(THICKNESS_KINDS.shelf).toMatchObject({ min: 12, max: 40 });
    expect(kindOfName('seat_cushion')).toBe('upholstered_seat');
    expect(kindOfName('back_leg')).toBeNull();
    expect(kindOfName('tabletop')).toBe('top');
    expect(kindOfName('top apron')).toBe('apron');
  });
});

describe('OC-21 A3: real thin parts and joined groups are not flagged', () => {
  it('a 9 mm plywood seat, a 4 mm hardboard back panel and an 8 mm steel base plate, each without a row, pass their ranges', () => {
    const glb = boxesGlb([
      { name: 'seat', material: 'ply', boxes: [{ min: [-220, -220, 440], max: [220, 220, 449] }] },
      { name: 'back_panel', material: 'hardboard', boxes: [{ min: [-580, 171, 20], max: [580, 175, 780] }] },
      { name: 'base_plate', material: 'steel', boxes: [{ min: [-200, -200, 0], max: [200, 200, 8] }] },
    ]);
    expect(thicknessDeltas([], partThicknesses(glb)!, noMerge)).toEqual({ lines: [], differences: [] });
  });

  it('an all-wood chair joined into one `seat` and a 1200 x 350 x 800 console joined into one `top` have no thickness axis: not flagged', () => {
    const chair = boxesGlb([{ name: 'seat', material: 'oak', boxes: [
      { min: [-225, -250, 430], max: [225, 200, 460] }, { min: [-225, 200, 430], max: [-205, 230, 850] }, { min: [205, 200, 430], max: [225, 230, 850] },
      { min: [-225, -250, 0], max: [-185, -210, 430] }, { min: [185, -250, 0], max: [225, -210, 430] }, { min: [-225, 160, 0], max: [-185, 200, 430] }, { min: [185, 160, 0], max: [225, 200, 430] },
    ] }]);
    const rows: ThicknessRow[] = [{ part: 'seat', kind: 'seat', thicknessMm: 30, photo: 0, method: 'edge_on' }, { part: 'backrest', kind: 'backrest', thicknessMm: 20, photo: 1, method: 'side_view' }];
    expect(thicknessDeltas(rows, partThicknesses(chair)!, { merged: [{ keep: 'seat', members: ['seat', 'legs', 'backrest'] }] })).toEqual({ lines: [], differences: [] });
    const console = boxesGlb([{ name: 'top', material: 'walnut', boxes: [
      { min: [-600, -175, 780], max: [600, 175, 800] }, { min: [-600, -175, 0], max: [-582, 175, 780] }, { min: [582, -175, 0], max: [600, 175, 780] }, { min: [-582, -175, 300], max: [582, 175, 318] },
    ] }]);
    const consoleRows: ThicknessRow[] = [{ part: 'top', kind: 'top', thicknessMm: 20, photo: 0, method: 'edge_on' }, { part: 'shelf', kind: 'shelf', thicknessMm: 18, photo: 0, method: 'edge_on' }];
    expect(thicknessDeltas(consoleRows, partThicknesses(console)!, { merged: [{ keep: 'top', members: ['top', 'sides', 'shelf'] }] })).toEqual({ lines: [], differences: [] });
  });
});

describe('OC-21 A2: thickness rows in the measurement table', () => {
  const ctx = { photos: [{ width: 1536, height: 2048 }, { width: 1536, height: 2048 }, { width: 1080, height: 1920 }], size: { W: 640, D: 640, H: 630 }, zoomed: [{ part: 'top', photos: [0, 1] }, { part: 'seat', photos: [2] }] };
  const table = (thickness: unknown, parts?: unknown[]) => ({
    scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 0.8 }, { photo: 1, known: 'H', px: 900, mm_per_px: 0.7 }],
    parts: parts ?? [
      { part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 80, z0_mm: 550, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
      { part: 'pedestal', top_width_mm: 172, bottom_width_mm: 195, height_mm: 550, z0_mm: 0, photos: [0, 1], taper: 'outward', widths: [{ photo: 0, view: 'front', top_mm: 172, bottom_mm: 195 }, { photo: 1, view: 'side', top_mm: 172, bottom_mm: 195 }] },
    ],
    profiles: [],
    thickness,
  });

  it('every flat part needs a row, in a photo zoomed for it, within its kind\'s range; the accepted rows read back', () => {
    const missing = parseMeasureInput(table([]), ctx).text;
    expect(missing).toContain('thickness: give a row for every flat part (a top board, its apron listed separately with its height, a seat, a backrest, a shelf, a panel): top');
    expect(missing).not.toContain('pedestal');
    expect(parseMeasureInput(table([{ part: 'top', kind: 'top', thickness_mm: 114, photo: 0, method: 'edge_on' }]), ctx).text)
      .toContain('top: a thickness of 114 mm is outside 15–60 mm for a table or desk top board');
    expect(parseMeasureInput(table([{ part: 'top', kind: 'top', thickness_mm: 25, photo: 2, method: 'edge_on' }]), ctx).text)
      .toContain('top: thickness from photo 2, which you have not zoomed for this part');
    expect(parseMeasureInput(table([{ part: 'top', kind: 'board', thickness_mm: 25, photo: 0, method: 'edge_on' }]), ctx).text).toContain('each thickness row needs part');
    // The kind follows the name: a solid top cannot pass as "other" or as an apron; a glass top may be glass.
    expect(parseMeasureInput(table([{ part: 'top', kind: 'other', thickness_mm: 114, photo: 0, method: 'edge_on' }]), ctx).text).toContain('top: kind other does not fit its name; use top or glass');
    expect(parseMeasureInput(table([{ part: 'top', kind: 'apron', thickness_mm: 110, photo: 0, method: 'edge_on' }]), ctx).text).toContain('top: kind apron does not fit its name');
    expect(parseMeasureInput(table([{ part: 'top', kind: 'glass', thickness_mm: 10, photo: 0, method: 'edge_on' }]), ctx).table).not.toBeNull();
    // A hidden edge needs no zoom of it; a row for `top` does not cover a part named `top_apron`.
    expect(parseMeasureInput(table([{ part: 'top', kind: 'top', thickness_mm: 25, photo: 2, method: 'hidden' }]), ctx).table).not.toBeNull();
    const withApron = [
      { part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 30, z0_mm: 600, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
      { part: 'top_apron', top_width_mm: 640, bottom_width_mm: 640, height_mm: 60, z0_mm: 540, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
      { part: 'pedestal', top_width_mm: 172, bottom_width_mm: 195, height_mm: 540, z0_mm: 0, photos: [0, 1], taper: 'outward', widths: [{ photo: 0, view: 'front', top_mm: 172, bottom_mm: 195 }, { photo: 1, view: 'side', top_mm: 172, bottom_mm: 195 }] },
    ];
    expect(parseMeasureInput(table([{ part: 'top', kind: 'top', thickness_mm: 25, photo: 0, method: 'edge_on' }], withApron), ctx).text).toContain('every flat part (a top board, its apron listed separately with its height, a seat, a backrest, a shelf, a panel): top_apron');
    const ok = parseMeasureInput(table([{ part: 'top', kind: 'top', thickness_mm: 25, photo: 0, method: 'edge_on' }, { part: 'apron', kind: 'apron', thickness_mm: 55, photo: 1, method: 'side_view' }].map((row) => ({ ...row, part: row.part === 'apron' ? 'top apron' : row.part }))), ctx);
    expect(ok.table!.thickness).toEqual([
      { part: 'top', kind: 'top', thicknessMm: 25, photo: 0, method: 'edge_on' }, { part: 'top apron', kind: 'apron', thicknessMm: 55, photo: 1, method: 'side_view' },
    ]);
    expect(gateStateOf(JSON.parse(JSON.stringify({ table: ok.table }))).table).toEqual(ok.table);
    // A table stored before OC-21 reads back with no thickness rows.
    expect(gateStateOf({ table: { scales: [], parts: [{ part: 'top', topMm: 1, bottomMm: 1, heightMm: 1, z0Mm: 0, photos: [] }], profiles: [] } }).table!.thickness).toEqual([]);
  });

  it('flat rows: by name (never a leg or a rail) or a horizontal slab', () => {
    expect(isFlatRow({ part: 'seat', topMm: 450, bottomMm: 450, heightMm: 300 })).toBe(true);
    expect(isFlatRow({ part: 'back_leg', topMm: 30, bottomMm: 30, heightMm: 10 })).toBe(false);
    expect(isFlatRow({ part: 'base_plate', topMm: 400, bottomMm: 400, heightMm: 20 })).toBe(true);
    expect(isFlatRow({ part: 'plinth', topMm: 212, bottomMm: 260, heightMm: 80 })).toBe(false);
  });

  // OC-30 step 0 (S0.5): sc-4f names in one line the kinds that fit and hold the value; `trim` only for a band or edge name, only in sc-4f.
  it('sc-4f: a row refused for its kind or range names the kinds that hold it; trim is sc-4f only, for band or edge names', () => {
    const band = [{ part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 80, z0_mm: 550, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
      { part: 'top_band', top_width_mm: 640, bottom_width_mm: 640, height_mm: 12, z0_mm: 538, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] }];
    const rows = (kind: string) => [{ part: 'top', kind: 'top', thickness_mm: 25, photo: 0, method: 'edge_on' }, { part: 'top_band', kind, thickness_mm: 12, photo: 0, method: 'hidden' }];
    const sc4f = { ...ctx, sc4f: true };
    expect(parseMeasureInput(table(rows('apron'), band), sc4f).text).toContain('top_band: kind apron does not fit its name, and 12 mm is outside 20–250 mm for an apron or skirt (its height under the board); use glass (4–19 mm) or trim (3–40 mm), which hold 12 mm');
    expect(parseMeasureInput(table(rows('trim'), band), sc4f).text).not.toContain('top_band');
    // Before sc-4f: trim is an unknown kind, and the two lines are as they were.
    expect(parseMeasureInput(table(rows('trim'), band), ctx).text).toContain('each thickness row needs part');
    const before = parseMeasureInput(table(rows('apron'), band), ctx).text;
    expect(before).toContain('top_band: kind apron does not fit its name; use top or glass');
    expect(before).toContain('top_band: a thickness of 12 mm is outside 20–250 mm for an apron or skirt');
    // A top is not a band: trim is not offered to it, and none of its kinds holds 114 mm.
    expect(parseMeasureInput(table([{ part: 'top', kind: 'trim', thickness_mm: 30, photo: 0, method: 'edge_on' }]), sc4f).text).toContain('top: kind trim does not fit its name; use top (15–60 mm), which hold 30 mm');
    expect(parseMeasureInput(table([{ part: 'top', kind: 'top', thickness_mm: 114, photo: 0, method: 'edge_on' }]), sc4f).text).toContain('top: 114 mm is outside 15–60 mm for a table or desk top board; no kind that fits its name (top (15–60 mm), glass (4–19 mm)) holds 114 mm');
  });
});

describe('OC-21 A4: the stretch guard', () => {
  it('catches the coffee-table stretch of 8e4d (k=1.43) and F0 Sonnet (sz=1.25), and the WP0 test8 shapes', () => {
    expect(stretchInSource(fixture('8e4d-turn7.py'))).toBe('k = 1.43 multiplies coordinates');
    expect(stretchInSource(fixture('f0-sonnet-b9.py'))).toBe('sz = 1.25 multiplies coordinates');
    expect(stretchInSource('DECL_D = 750\nSY = DECL_D / (Y_REAR - Y_FRONT)\ndef Y(y):\n    return y*SY\n')).toBe('SY = DECL_D / (Y_REAR - Y_FRONT) multiplies coordinates');
    expect(stretchInSource('DS = 1.2\nfor v in verts:\n    out.append(v*DS)\n')).toBe('DS = 1.2 multiplies coordinates');
    expect(stretchInSource('k = 630/440\nz = 70 * k\n')).toBe('k = 1.432 multiplies coordinates');
    expect(stretchInSource('units("mm")\na = box(10,10,10) | scale(1,1,1.43)\nb = box(5,5,5) | scale(1,1,1.43)\n')).toBe('2 scale(...) stages stretch one axis');
  });

  it('leaves ordinary scripts alone: the unstretched F0 runs, halves, a factor of 1, one shaping scale', () => {
    expect(stretchInSource(fixture('f0-opusmed-b6.py'))).toBeNull();
    expect(stretchInSource(fixture('f0-haiku-b18.py'))).toBeNull();
    expect(stretchInSource('W = 640\nsx = W/2\nprint(sx*3)\n')).toBeNull();
    expect(stretchInSource('k = 1.0\nz = 70 * k\n')).toBeNull();
    expect(stretchInSource('k = 3\nz = 70 * k\n')).toBeNull();
    expect(stretchInSource('k = 1.43\nprint(k)\n')).toBeNull();
    expect(stretchInSource('units("mm")\nseat = cyl(200, 40) | scale(1, 0.8, 1)\n')).toBeNull();
  });

  it('probes that are not stretches: a taper, a golden ratio on a width, a spacing, a pixel scale', () => {
    expect(stretchInSource('r = 40\nk = 0.75\nr2 = r * k\nprint(r2)\n')).toBeNull();
    expect(stretchInSource('w = 300\nk = 1.618\nw2 = w * k\n')).toBeNull();
    expect(stretchInSource('W = 1200\nk = (W - 40) / (count - 1)\nfor i in range(count):\n    x = i * k\n    z = 10 * k\n')).toBeNull();
    expect(stretchInSource('sx = 1.348\nx_mm = (px - 758) * sx\n')).toBeNull();
  });

  it('the bypasses the source check does not see (`z *= 1.43`, an inline 630/440, a renamed factor) are caught by the table check', () => {
    const bypasses = ['z = 70\nz *= 1.43\n', 'z = 70 * 630/440\n', 'grow = 1.43\nz = 70 * grow\n'];
    for (const code of bypasses) expect(stretchInSource(code)).toBeNull();
    const rows = [{ part: 'top', heightMm: 80 }, { part: 'pedestal', heightMm: 360 }];
    const built = { parts: [part('top', [-320, -320, 515.2], [320, 320, 630]), part('pedestal', [-90, -90, 0], [90, 90, 514.8])], merged: [] };
    expect(stretchAgainstTable(rows, built)).toBe(1.43);
  });

  it('a build whose parts are the table\'s heights times one factor is a stretch; a build at the table\'s heights is not', () => {
    const rows = [{ part: 'top', heightMm: 80 }, { part: 'pedestal', heightMm: 360 }, { part: 'plinth', heightMm: 30 }];
    const at = (k: number) => ({ parts: [part('top', [-320, -320, 0], [320, 320, 80 * k]), part('pedestal', [-90, -90, 0], [90, 90, 360 * k]), part('plinth', [-100, -100, 0], [100, 100, 30 * k])], merged: [] });
    expect(stretchAgainstTable(rows, at(1.43))).toBe(1.43);
    expect(stretchAgainstTable(rows, at(1))).toBeNull();
    expect(stretchAgainstTable(rows, at(1.03))).toBeNull();
    // One part off is a measurement, not a stretch.
    const one = at(1);
    one.parts[0] = part('top', [-320, -320, 0], [320, 320, 114]);
    expect(stretchAgainstTable(rows, one)).toBeNull();
  });
});

describe('OC-21 A3: code differences join the reviewer\'s answer', () => {
  it('adds one entry per part the reviewer did not name; keeps an answer that does not read', () => {
    const code = [{ part: 'top', model: '114.4 mm thick', fix: '25 mm as measured (photo 3, edge_on)' }];
    const joined = JSON.parse(withCodeDifferences(JSON.stringify({ parts: [{ part: 'top', verdict: 'ok' }], differences: [] }), code));
    expect(joined.differences).toEqual([{ part: 'top', photos: '', evidence: 'measured in code through the model', model: '114.4 mm thick', fix: '25 mm as measured (photo 3, edge_on)' }]);
    // A reviewer's own difference for the part (its scallops, say) does not hide the thickness.
    const own = JSON.parse(withCodeDifferences(JSON.stringify({ differences: [{ part: 'Top', model: 'scallops too even', fix: 'trace them' }] }), code));
    expect(own.differences.map((entry: { part: string }) => entry.part)).toEqual(['Top', 'top']);
    expect(withCodeDifferences('no json', code)).toContain('no json\n{"differences":[{"part":"top"');
  });
});
