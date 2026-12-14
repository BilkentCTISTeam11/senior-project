import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { dimensionGeometry, PLAN_DIM_TICK, planTextBox } from './planAnnotation';
import { planTextWidth } from './planTextMetrics';
import {
  homePlanDrawing,
  PLAN_LAYER,
  PLAN_LAYERS,
  PLAN_NAME_TEXT_HEIGHT,
  PLAN_TEXT_HEIGHT,
  type PlanDrawing,
  type PlanEntity,
  type PlanPoint,
} from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { furnitureNumbers, PLAN_FURNITURE_LAYER, PLAN_FURNITURE_LAYERS, type PlanFurnitureItem } from './planFurniture';
import { LEVELS, rect, space } from './roomStairTestKit';
import evimHome from './__fixtures__/evimStairHome.json';

/**
 * PRO-V1-4 (docs/tasks/pro/PRO-V1-4-pdf-sheet.md D6, D7, R3–R5): interior room dimensions, the annotation scale and the sheet mode of
 * the drawing. Expected values are worked out by hand from the room sizes, not from the drawing code.
 */

type Dim = Extract<PlanEntity, { kind: 'dimension' }>;
const dims = (d: PlanDrawing): Dim[] => d.entities.filter((e): e is Dim => e.kind === 'dimension');
const op = (o: Partial<RoomOpening> & { id: string }): RoomOpening =>
  ({ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...o }) as RoomOpening;
const home = (spaces: DollhouseSpace[]): DollhouseInput =>
  ({ levels: [{ ...LEVELS[0]!, name: 'Zemin' }], spaces, connections: [] }) as unknown as DollhouseInput;
const oneRoom = (poly: Vec2[], extra: Partial<DollhouseSpace['room']> = {}) => home([space('r1', 'L0', { room: { name: 'Oda', floorPolygon: poly, ...extra } })]);

const inside = (pt: readonly [number, number], poly: readonly (readonly [number, number])[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
};
/** Separating-axis test of two convex quads (any winding). */
function overlaps(p: readonly PlanPoint[], q: readonly PlanPoint[]): boolean {
  for (const poly of [p, q]) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      const ax: Vec2 = [-(b[1] - a[1]), b[0] - a[0]];
      const proj = (r: readonly PlanPoint[]) => r.map((v) => v[0] * ax[0] + v[1] * ax[1]);
      const [pp, qq] = [proj(p), proj(q)];
      if (Math.max(...pp) <= Math.min(...qq) || Math.max(...qq) <= Math.min(...pp)) return false;
    }
  }
  return true;
}
const distToLine = (pt: PlanPoint, a: PlanPoint, b: PlanPoint) => {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
  return Math.abs((pt[0] - a[0]) * d[1] - (pt[1] - a[1]) * d[0]) / Math.hypot(d[0], d[1]);
};

describe('room dimensions (D6, R4, R5)', () => {
  it('gives a rectangle exactly two dimensions in integer centimetres, on A-DIMS--T-', () => {
    const d = homePlanDrawing(oneRoom(rect(4.5, 3.45)), 'L0');
    const ds = dims(d);
    expect(ds.map((x) => x.text).sort()).toEqual(['345', '450']);
    for (const x of ds) {
      expect(x.layer).toBe(PLAN_LAYER.dimension);
      expect(x.height).toBe(PLAN_TEXT_HEIGHT);
      expect(x.offset).toBe(200);
    }
    expect(PLAN_LAYERS).toContainEqual({ name: 'A-DIMS--T-', color: 7, lineweight: 13 });
  });

  it('puts the dimension line 200 mm inside the room for a counter-clockwise and a clockwise ring', () => {
    for (const poly of [rect(4, 3), [...rect(4, 3)].reverse()]) {
      const d = homePlanDrawing(oneRoom(poly), 'L0');
      const room = d.rooms[0]!.polygon;
      for (const x of dims(d)) {
        const g = dimensionGeometry(x);
        const mid: PlanPoint = [(g.line[0][0] + g.line[1][0]) / 2, (g.line[0][1] + g.line[1][1]) / 2];
        expect(inside(mid, room)).toBe(true);
        expect(distToLine(g.line[0], x.a, x.b)).toBeCloseTo(200, 6);
        expect(distToLine(g.line[1], x.a, x.b)).toBeCloseTo(200, 6);
      }
    }
  });

  it('gives an L-shaped room four dimensions (6 m, 4 m, 3 m, 2 m)', () => {
    const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 4], [0, 4]];
    const ds = dims(homePlanDrawing(oneRoom(L), 'L0'));
    expect(ds.map((x) => x.text).sort()).toEqual(['200', '300', '400', '600']);
  });

  it('skips an edge shorter than 300 mm', () => {
    // A 0.2 m × 0.2 m chamfer at one corner (283 mm long): five edges, the chamfer is not dimensioned.
    const poly: Vec2[] = [[0, 0], [4, 0], [4, 2.8], [3.8, 3], [0, 3]];
    const ds = dims(homePlanDrawing(oneRoom(poly), 'L0'));
    expect(ds.some((x) => Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]) < 300)).toBe(false);
    expect(ds.map((x) => x.text).sort()).toEqual(['280', '300', '380', '400']);
  });

  it('skips an edge whose text and ticks are longer than the edge itself (a 40 cm return at 1/100, kept at 1/50)', () => {
    // 0.4 m × 0.4 m notch: at k=2 the text "40" is about 400 mm wide plus a 200 mm tick, more than the 400 mm edge.
    const poly: Vec2[] = [[0, 0], [4, 0], [4, 2.6], [3.6, 2.6], [3.6, 3], [0, 3]];
    const at = (k: 1 | 2) => dims(homePlanDrawing(oneRoom(poly), 'L0', { annotationScale: k })).map((x) => x.text).sort();
    expect(at(1)).toContain('40');
    expect(at(2)).not.toContain('40');
    for (const x of dims(homePlanDrawing(oneRoom(poly), 'L0', { annotationScale: 2 }))) {
      const L = Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]);
      expect(planTextWidth(x.text, x.height) + PLAN_DIM_TICK * x.height).toBeLessThanOrEqual(L);
    }
  });

  it('leaves an edge undimensioned when its dimension line would leave the room (a thin 10 cm arm)', () => {
    const poly: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3], [0, 1.6], [-0.5, 1.6], [-0.5, 1.5], [0, 1.5]];
    const d = homePlanDrawing(oneRoom(poly), 'L0');
    expect(dims(d).map((x) => x.text).sort()).toEqual(['140', '150', '300', '400']);
  });

  it('dedupes opposite sides that differ by 6 mm but round to the same centimetre (R5)', () => {
    // Opposite sides 4.002 m and 3.996 m long (6 mm apart, both "400"), slightly out of parallel.
    const poly: Vec2[] = [[0, 0], [4.002, 0], [3.996, 3], [0, 3]];
    const ds = dims(homePlanDrawing(oneRoom(poly), 'L0'));
    expect(ds).toHaveLength(2);
    expect(ds.map((x) => x.text).sort()).toEqual(['300', '400']);
  });

  it('places the text between the face and the dimension line, centred, read from the bottom or the right', () => {
    const d = homePlanDrawing(oneRoom(rect(4, 3)), 'L0');
    for (const x of dims(d)) {
      const g = dimensionGeometry(x);
      const box = planTextBox(g.text);
      for (const c of box) {
        const fromFace = distToLine(c, x.a, x.b);
        expect(fromFace).toBeGreaterThan(0);
        expect(fromFace).toBeLessThan(200);
      }
      // centred on the edge
      const mid: PlanPoint = [(x.a[0] + x.b[0]) / 2, (x.a[1] + x.b[1]) / 2];
      const u = [(x.b[0] - x.a[0]) / Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]), (x.b[1] - x.a[1]) / Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1])];
      const along = (g.text.at[0] - mid[0]) * u[0]! + (g.text.at[1] - mid[1]) * u[1]!;
      expect(Math.abs(along)).toBeLessThan(1e-6);
      expect(g.text.anchor).toBe('middle');
      // readable: baseline direction points right, or up the page (y down: rotation in [-90°, 90°))
      expect(g.text.rotation).toBeGreaterThanOrEqual(-Math.PI / 2 - 1e-9);
      expect(g.text.rotation).toBeLessThan(Math.PI / 2 - 1e-9);
    }
    const vertical = dims(d).find((x) => Math.abs(x.a[0] - x.b[0]) < 1)!;
    expect(dimensionGeometry(vertical).text.rotation).toBeCloseTo(-Math.PI / 2, 9);
  });

  it('keeps the dimension texts clear of the door and window texts of the room (R4)', () => {
    const d = homePlanDrawing(oneRoom(rect(4, 3), { openings: [
      op({ id: 'd1', wallIndex: 0, offset: 1, swing: 'INWARD_LEFT' }),
      op({ id: 'd2', wallIndex: 3, offset: 0.4, width: 0.8 }),
      op({ id: 'w1', wallIndex: 2, offset: 1.3, type: 'WINDOW', kind: 'WINDOW', width: 1.2, height: 1.35, sillHeight: 0.9 }),
      op({ id: 'w2', wallIndex: 1, offset: 1, type: 'WINDOW', kind: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9 }),
    ] }), 'L0');
    const openingTexts = d.entities.filter((e): e is Extract<PlanEntity, { kind: 'text' }> => e.kind === 'text' && (e.layer === PLAN_LAYER.doorText || e.layer === PLAN_LAYER.windowText));
    expect(openingTexts).toHaveLength(4);
    const ds = dims(d);
    expect(ds).toHaveLength(2);
    for (const x of ds) {
      const box = planTextBox(dimensionGeometry(x).text);
      for (const t of openingTexts) {
        const tb = planTextBox({ at: t.at, size: t.height, text: t.text, anchor: t.align === 'center' ? 'middle' : 'start', rotation: t.rotation ?? 0 });
        expect(overlaps(box, tb), `dimension ${x.text} vs ${t.text}`).toBe(false);
      }
    }
  });

  it('dimensions every drawn room of the level, nothing for an undrawn room', () => {
    const d = homePlanDrawing(home([
      space('a', 'L0', { room: { name: 'A', floorPolygon: rect(4, 3) } }),
      space('b', 'L0', { x: 4.2, room: { name: 'B', floorPolygon: rect(3, 3) } }),
      space('c', 'L0', { placed: false, room: { name: 'C', floorPolygon: rect(2, 2) } }),
    ]), 'L0');
    expect(dims(d).map((x) => x.text).sort()).toEqual(['300', '300', '300', '400']);
  });
});

describe('annotationScale (D5, R3)', () => {
  const items: PlanFurnitureItem[] = [
    { spaceId: 'r1', itemId: 'i1', productId: 'p1', variantId: null, name: 'Kanepe '.repeat(12), variantName: 'Gri', vendorName: 'Satıcı '.repeat(10), x: 2, y: 0, z: 1.5, w: 2, d: 0.9, h: 0.8, r: 0 },
  ];
  const input = oneRoom(rect(4, 3), { openings: [op({ id: 'd1', wallIndex: 0, offset: 1, swing: 'INWARD_LEFT' })] });
  const k1 = homePlanDrawing(input, 'L0', { furniture: { items } });
  const k2 = homePlanDrawing(input, 'L0', { furniture: { items }, annotationScale: 2 });
  const texts = (d: PlanDrawing, layer: string) => d.entities.filter((e): e is Extract<PlanEntity, { kind: 'text' }> => e.kind === 'text' && e.layer === layer);

  it('doubles the room label heights and their pitch', () => {
    const [a, b] = [texts(k1, PLAN_LAYER.roomText), texts(k2, PLAN_LAYER.roomText)];
    expect(a.length).toBeGreaterThan(2);
    expect(b.map((t) => t.height)).toEqual(a.map((t) => t.height * 2));
    expect(a.map((t) => t.height)).toContain(PLAN_NAME_TEXT_HEIGHT);
    const pitch = (ts: typeof a) => ts[1]!.at[1] - ts[0]!.at[1];
    expect(pitch(b)).toBeCloseTo(pitch(a) * 2, 6);
  });

  it('doubles the door text height and its offset, the furniture number and the dimension offset and text', () => {
    const [da, db] = [texts(k1, PLAN_LAYER.doorText)[0]!, texts(k2, PLAN_LAYER.doorText)[0]!];
    expect(db.height).toBe(da.height * 2);
    // the opening centre is on the wall at y = 0; the text moves 330 -> 660 mm into the room
    expect(da.at[1]).toBeCloseTo(330, 6);
    expect(db.at[1]).toBeCloseTo(660, 6);
    expect(texts(k2, PLAN_FURNITURE_LAYER.text)[0]!.height).toBe(texts(k1, PLAN_FURNITURE_LAYER.text)[0]!.height * 2);
    expect(dims(k2).map((x) => [x.offset, x.height])).toEqual(dims(k1).map((x) => [x.offset * 2, x.height * 2]));
  });

  it('leaves walls, door blocks, ticks and furniture outlines identical', () => {
    const geometry = (d: PlanDrawing) => d.entities.filter((e) => e.kind === 'polyline' || e.kind === 'line' || e.kind === 'hatch' || e.kind === 'insert' || e.kind === 'arc')
      .filter((e) => e.layer !== PLAN_LAYER.stair && e.layer !== PLAN_LAYER.levelMark);
    expect(geometry(k2)).toEqual(geometry(k1));
    expect(geometry(k1).some((e) => e.layer === PLAN_LAYER.wall)).toBe(true);
  });

  it('leaves the legend rows and furnitureNumbers clipping independent of k', () => {
    expect(k2.furnitureLegend).toEqual(k1.furnitureLegend);
    expect(k1.furnitureLegend[0]!.name.endsWith('…')).toBe(true);
    expect([...furnitureNumbers(items).entries()]).toEqual([...furnitureNumbers(items, PLAN_TEXT_HEIGHT).entries()]);
  });
});

describe('sheet mode (R1)', () => {
  const items: PlanFurnitureItem[] = [
    { spaceId: 'r1', itemId: 'i1', productId: 'p1', variantId: null, name: 'Kanepe', variantName: null, vendorName: 'Satıcı', x: 2, y: 0, z: 1.5, w: 2, d: 0.9, h: 0.8, r: 0 },
  ];
  const input = oneRoom(rect(4, 3));
  const plain = homePlanDrawing(input, 'L0', { homeName: 'Ev', furniture: { items } });
  const explicit = homePlanDrawing(input, 'L0', { homeName: 'Ev', furniture: { items }, sheet: false, annotationScale: 1 });
  const sheet = homePlanDrawing(input, 'L0', { homeName: 'Ev', furniture: { items }, sheet: true });
  const isSheetOnly = (e: PlanEntity) => e.kind === 'mtext' || e.kind === 'insert' && e.block === 'ROLOVE_LEVELMARK'
    || (e.kind === 'text' && (e.layer === PLAN_LAYER.note || (e.layer === PLAN_LAYER.levelMark && e.at[1] < 0)))
    || (e.kind === 'text' && e.layer === PLAN_FURNITURE_LAYER.text && e.height === PLAN_NAME_TEXT_HEIGHT)
    || (e.kind === 'text' && e.layer === PLAN_FURNITURE_LAYER.text && e.at[0] > 4000);

  it('leaves the default call and sheet: false identical', () => {
    expect(explicit.entities).toEqual(plain.entities);
    expect(planDrawingToDxf(explicit)).toBe(planDrawingToDxf(plain));
  });

  it('leaves out the title, the level marks, the notes and the legend, and keeps the rest', () => {
    expect(plain.entities.filter(isSheetOnly).length).toBeGreaterThan(5);
    expect(sheet.entities.filter(isSheetOnly)).toEqual([]);
    expect(sheet.entities).toEqual(plain.entities.filter((e) => !isSheetOnly(e)));
    expect(sheet.entities.some((e) => e.kind === 'text' && e.text === plain.title)).toBe(false);
  });

  it('returns the notes, the legend rows and the level marks as data', () => {
    // Sheet mode returns the paragraphs unwrapped (the sheet wraps them once, by width): the same words, fewer and longer lines.
    const words = (lines: string[]) => lines.join(' ').split(/\s+/).filter(Boolean);
    expect(words(sheet.notes)).toEqual(words(plain.notes));
    expect(sheet.notes.length).toBeLessThan(plain.notes.length);
    expect(Math.max(...sheet.notes.map((l) => l.length))).toBeGreaterThan(110);
    expect(sheet.furnitureLegend).toEqual(plain.furnitureLegend);
    expect(sheet.levelMarks).toEqual([{ kot: '±0,00', name: 'Zemin' }]);
    expect(plain.levelMarks).toEqual(sheet.levelMarks);
    expect(sheet.sheet).toBe(true);
    expect(plain.sheet).toBe(false);
    expect(sheet.annotationScale).toBe(1);
  });
});

describe('DXF of dimensions and the furniture lineweight (D7, D8)', () => {
  const d = homePlanDrawing(oneRoom(rect(4, 3)), 'L0');
  const dxf = planDrawingToDxf(d);
  const onLayer = (type: string) => (dxf.match(new RegExp(`\\n0\\n${type}\\n5\\n[0-9A-F]+\\n330\\n[0-9A-F]+\\n100\\nAcDbEntity\\n8\\nA-DIMS--T-\\n`, 'g')) ?? []).length;

  it('writes each dimension exploded: two extension lines, the line, two ticks (5 LINEs) and one TEXT', () => {
    expect(dims(d)).toHaveLength(2);
    expect(onLayer('LINE')).toBe(10);
    expect(onLayer('TEXT')).toBe(2);
    expect(onLayer('DIMENSION')).toBe(0);
    expect(dxf).toMatch(/\n1\n400\n/);
    expect(dxf).toMatch(/\n1\n300\n/);
  });

  it('declares the dimension layer with colour 7 and lineweight 13', () => {
    expect(dxf).toMatch(/AcDbLayerTableRecord\n2\nA-DIMS--T-\n70\n0\n62\n7\n6\nCONTINUOUS\n370\n13\n/);
  });

  it('writes the furniture outline layer with lineweight 18', () => {
    expect(PLAN_FURNITURE_LAYERS.find((l) => l.name === PLAN_FURNITURE_LAYER.outline)!.lineweight).toBe(18);
    const items: PlanFurnitureItem[] = [{ spaceId: 'r1', itemId: 'i1', productId: 'p1', variantId: null, name: 'K', variantName: null, vendorName: null, x: 2, y: 0, z: 1.5, w: 1, d: 0.5, h: 0.8, r: 0 }];
    const f = planDrawingToDxf(homePlanDrawing(oneRoom(rect(4, 3)), 'L0', { furniture: { items } }));
    expect(f).toMatch(/AcDbLayerTableRecord\n2\nI-FURN--E-\n70\n0\n62\n30\n6\nCONTINUOUS\n370\n18\n/);
  });
});

/**
 * The scanned two-level test home: every drawn room is dimensioned inside its outline, and with PLAN_DIMENSION_DXF_OUT set the DXFs and
 * the expected dimensions are written for `tools/dxf-check/check_dimension_dxf.py` (ezdxf).
 */
describe('room dimensions: the test home', () => {
  const evim = evimHome as unknown as DollhouseInput;
  it('dimensions each drawn room of each level with its dimension lines inside the room', () => {
    for (const l of [...evim.levels.map((x) => x.id), null]) {
      const d = homePlanDrawing(evim, l, { homeName: 'Evim' });
      const ds = dims(d);
      expect(ds.length).toBeGreaterThanOrEqual(2 * d.rooms.length);
      for (const x of ds) {
        const room = d.rooms.find((r) => r.polygon.some((p) => p[0] === x.a[0] && p[1] === x.a[1]) && r.polygon.some((p) => p[0] === x.b[0] && p[1] === x.b[1]))!;
        expect(room, `room of ${x.text}`).toBeDefined();
        const g = dimensionGeometry(x);
        expect(inside([(g.line[0][0] + g.line[1][0]) / 2, (g.line[0][1] + g.line[1][1]) / 2], room.polygon), `${room.name} ${x.text}`).toBe(true);
        expect(x.text).toBe(String(Math.round(Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]) / 10 + 1e-6)));
      }
      if (process.env.PLAN_DIMENSION_DXF_OUT) {
        const name = `evim-${(l ?? 'all').slice(0, 8)}`;
        writeFileSync(`${process.env.PLAN_DIMENSION_DXF_OUT}/${name}.dxf`, planDrawingToDxf(d));
        writeFileSync(`${process.env.PLAN_DIMENSION_DXF_OUT}/${name}.json`, JSON.stringify(ds.map((x) => ({ ...x, geometry: dimensionGeometry(x) }))));
      }
    }
  });
});
