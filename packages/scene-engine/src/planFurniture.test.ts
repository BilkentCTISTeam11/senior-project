import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { footprintCorners } from './geometry';
import { rotatePlanPoint } from './homeView';
import { homePlanDrawing, PLAN_LAYERS, type PlanDrawing, type PlanPoint } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { PLAN_FURNITURE_LAYER, type PlanFurnitureItem } from './planFurniture';
import { planTextWidth } from './planTextMetrics';
import { LEVELS, rect, space } from './roomStairTestKit';
import evimHome from './__fixtures__/evimStairHome.json';

/**
 * PRO-V1-3: placed products on the plan. Every expected position below is derived WITHOUT the drawing code: the item's own footprint
 * (`footprintCorners`, the editor's rectangle) through the room transform (`spaceToHome`), the home-wide view rotation and the drawing's
 * origin, in millimetres. A wrong sign of the yaw, of the room rotation or of the view rotation moves a corner and fails the test.
 */

const item = (o: Partial<PlanFurnitureItem> & { itemId: string; spaceId: string }): PlanFurnitureItem => ({
  productId: 'p-sofa', variantId: null, name: 'Kanepe', variantName: null, vendorName: 'Ahşap Atölye',
  x: 1, y: 0, z: 1, w: 2, d: 0.9, h: 0.8, r: 0, ...o,
});

/** Expected plan-frame corners (mm, y down) of an item, from the drawing's own angle and origin only. */
function expectedCorners(s: DollhouseSpace, it: PlanFurnitureItem, drawing: PlanDrawing): PlanPoint[] {
  return footprintCorners({ cx: it.x, cz: it.z, width: it.w, depth: it.d, rotationY: it.r }).map((c) => {
    const h = spaceToHome(s, 0, c);
    const r = rotatePlanPoint([h.x, h.z], drawing.angle);
    return [(r[0] - drawing.origin[0]) * 1000, (r[1] - drawing.origin[1]) * 1000] as PlanPoint;
  });
}

/** Same point set, any start and direction (the drawing may start the ring anywhere). */
function expectSameRing(actual: readonly PlanPoint[], expected: readonly PlanPoint[], tol = 1): void {
  expect(actual).toHaveLength(expected.length);
  for (const e of expected) {
    const hit = actual.some((a) => Math.abs(a[0] - e[0]) <= tol && Math.abs(a[1] - e[1]) <= tol);
    expect(hit, `corner ${e.map((v) => v.toFixed(1)).join(',')} in ${JSON.stringify(actual)}`).toBe(true);
  }
}

const inside = (pt: readonly [number, number], poly: readonly (readonly [number, number])[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
};

const ROOM = 'room-a', TILTED = 'room-b', UP = 'room-up';
function smallHome(): DollhouseInput {
  return {
    levels: LEVELS,
    spaces: [space(ROOM, 'L0', { room: { name: 'Salon', floorPolygon: rect(5, 4) } }), space(UP, 'L1', { room: { name: 'Yatak', floorPolygon: rect(4, 3) } })],
    connections: [],
  } as unknown as DollhouseInput;
}

describe('homePlanDrawing furniture: position and rotation', () => {
  it('draws an axis-aligned room with a 90° item where the footprint is, front tick on +Z', () => {
    const home = smallHome();
    const drawing = homePlanDrawing(home, 'L0', { furniture: { items: [item({ itemId: 'i1', spaceId: ROOM, x: 1, z: 2, w: 2, d: 1, r: Math.PI / 2 })] } });
    expect(drawing.angle).toBe(0);
    expect(drawing.origin).toEqual([0, 0]);
    expect(drawing.furniture).toHaveLength(1);
    const f = drawing.furniture[0]!;
    // Turned by 90°: 1 m along x, 2 m along z, centred on (1, 2).
    expectSameRing(f.polygon, [[500, 1000], [1500, 1000], [1500, 3000], [500, 3000]]);
    // The model's front (+Z) turned by +90° about Y points to +x: the tick starts on the front edge's midpoint (1.5, 2).
    expect(f.front[0][0]).toBeCloseTo(1500, 3);
    expect(f.front[0][1]).toBeCloseTo(2000, 3);
    expect(f.front[1][0]).toBeLessThan(1500); // and points back into the item
    expect(f.centre).toEqual([1000, 2000]);
  });

  it('turns a non-square item by +30° the three.js way (corners and front tick computed by hand)', () => {
    const drawing = homePlanDrawing(smallHome(), 'L0', { furniture: { items: [item({ itemId: 'i1', spaceId: ROOM, x: 2, z: 2, w: 2, d: 1, r: Math.PI / 6 })] } });
    const f = drawing.furniture[0]!;
    // x' = x·cos r + z·sin r, z' = −x·sin r + z·cos r around (2, 2), in mm.
    expectSameRing(f.polygon, [[884, 2067], [2616, 1067], [3116, 1933], [1384, 2933]]);
    expect(f.front[0][0]).toBeCloseTo(2250, 0);
    expect(f.front[0][1]).toBeCloseTo(2433, 0);
  });

  it('puts the front tick on the turned front edge in a rotated room too', () => {
    const tilted = space(TILTED, 'L0', { x: 6, z: 1, rotationY: 0.4, room: { name: 'Çalışma', floorPolygon: rect(3, 3) } });
    const home = { ...smallHome(), spaces: [...smallHome().spaces, tilted] } as unknown as DollhouseInput;
    const it = item({ itemId: 'i2', spaceId: TILTED, x: 1.2, z: 1.8, w: 1.4, d: 0.6, r: -0.7 });
    const drawing = homePlanDrawing(home, 'L0', { furniture: { items: [it] } });
    // The front-centre point in the room frame: centre + 0.3 m along the item's turned +Z (sin r, cos r).
    const frontRoom: Vec2 = [it.x + 0.3 * Math.sin(it.r), it.z + 0.3 * Math.cos(it.r)];
    const h = spaceToHome(tilted, 0, frontRoom);
    const p = rotatePlanPoint([h.x, h.z], drawing.angle);
    const f = drawing.furniture[0]!;
    expect(f.front[0][0]).toBeCloseTo((p[0] - drawing.origin[0]) * 1000, 3);
    expect(f.front[0][1]).toBeCloseTo((p[1] - drawing.origin[1]) * 1000, 3);
  });

  it('follows a rotated, moved room and the home-wide view rotation', () => {
    const tilted = space(TILTED, 'L0', { x: 6, z: 1, rotationY: 0.4, room: { name: 'Çalışma', floorPolygon: rect(3, 3) } });
    const home = { ...smallHome(), spaces: [...smallHome().spaces, tilted] } as unknown as DollhouseInput;
    const items = [
      item({ itemId: 'i1', spaceId: ROOM, x: 2.5, z: 1, r: 0 }),
      item({ itemId: 'i2', spaceId: TILTED, x: 1.2, z: 1.8, w: 1.4, d: 0.6, r: -0.7 }),
      item({ itemId: 'i3', spaceId: TILTED, x: 2, z: 0.8, w: 0.5, d: 0.5, r: 2.5 }),
    ];
    const drawing = homePlanDrawing(home, 'L0', { furniture: { items } });
    const byId = new Map(drawing.furniture.map((f) => [f.itemId, f]));
    for (const it of items) {
      const s = home.spaces.find((sp) => sp.id === it.spaceId)!;
      expectSameRing(byId.get(it.itemId)!.polygon, expectedCorners(s, it, drawing));
    }
  });

  it('draws only the shown level and every level in the whole-home drawing', () => {
    const items = [item({ itemId: 'down', spaceId: ROOM }), item({ itemId: 'up', spaceId: UP })];
    expect(homePlanDrawing(smallHome(), 'L0', { furniture: { items } }).furniture.map((f) => f.itemId)).toEqual(['down']);
    expect(homePlanDrawing(smallHome(), 'L1', { furniture: { items } }).furniture.map((f) => f.itemId)).toEqual(['up']);
    expect(homePlanDrawing(smallHome(), null, { furniture: { items } }).furniture.map((f) => f.itemId).sort()).toEqual(['down', 'up']);
  });

  it('draws an item whose bottom is 1 m or higher dashed, one on the floor solid', () => {
    const drawing = homePlanDrawing(smallHome(), 'L0', { furniture: { items: [item({ itemId: 'base', spaceId: ROOM }), item({ itemId: 'wall', spaceId: ROOM, y: 1.4, productId: 'p-shelf', name: 'Raf' })] } });
    const outlines = drawing.entities.filter((e) => e.layer === PLAN_FURNITURE_LAYER.outline && e.kind === 'polyline');
    expect(outlines).toHaveLength(2);
    expect(drawing.furniture.find((f) => f.itemId === 'wall')!.dashed).toBe(true);
    expect(drawing.furniture.find((f) => f.itemId === 'base')!.dashed).toBe(false);
    expect(outlines.filter((e) => e.kind === 'polyline' && e.dashed)).toHaveLength(1);
  });
});

describe('homePlanDrawing furniture: numbers and legend', () => {
  const items = [
    item({ itemId: 'c1', spaceId: ROOM, productId: 'p-chair', name: 'Sandalye', vendorName: 'Masa Evi', w: 0.45, d: 0.5, h: 0.82 }),
    item({ itemId: 'c2', spaceId: ROOM, productId: 'p-chair', name: 'Sandalye', vendorName: 'Masa Evi', w: 0.45, d: 0.5, h: 0.82, x: 2 }),
    item({ itemId: 'c3', spaceId: UP, productId: 'p-chair', name: 'Sandalye', vendorName: 'Masa Evi', variantId: 'v-red', variantName: 'Kırmızı', w: 0.45, d: 0.5, h: 0.82 }),
    item({ itemId: 'd1', spaceId: ROOM, productId: 'p-desk', name: 'Çalışma masası', vendorName: null, w: 1.2, d: 0.6, h: 0.75, x: 3 }),
    item({ itemId: 'b1', spaceId: UP, productId: 'p-berjer', name: 'Berjer', vendorName: 'Koltuk A.Ş.', w: 0.8, d: 0.85, h: 0.95 }),
  ];

  it('gives identical products one number over the whole home, ordered by name (Turkish), and lists a level’s own rows', () => {
    const all = homePlanDrawing(smallHome(), null, { furniture: { items } });
    expect(all.furnitureLegend.map((r) => [r.number, r.name, r.count])).toEqual([
      [1, 'Berjer', 1],
      [2, 'Çalışma masası', 1],
      [3, 'Sandalye', 2],
      [4, 'Sandalye · Kırmızı', 1],
    ]);
    const ground = homePlanDrawing(smallHome(), 'L0', { furniture: { items } });
    expect(ground.furnitureLegend.map((r) => [r.number, r.count])).toEqual([[2, 1], [3, 2]]);
    expect(Object.fromEntries(ground.furniture.map((f) => [f.itemId, f.number]))).toEqual({ c1: 3, c2: 3, d1: 2 });
    const upper = homePlanDrawing(smallHome(), 'L1', { furniture: { items } });
    expect(upper.furnitureLegend.map((r) => r.number)).toEqual([1, 4]);
  });

  it('orders equal names by variant, then by size numerically (80 before 100)', () => {
    const rows = homePlanDrawing(smallHome(), null, { furniture: { items: [
      item({ itemId: 'big', spaceId: ROOM, productId: 'p-a', name: 'Masa', w: 1, d: 0.6, h: 0.75 }),
      item({ itemId: 'small', spaceId: ROOM, productId: 'p-z', name: 'Masa', w: 0.8, d: 0.6, h: 0.75 }),
    ] } }).furnitureLegend;
    expect(rows.map((r) => r.size)).toEqual(['80×60×75', '100×60×75']);
  });

  /*
   * Legend cells are clipped by their DRAWN width (the DXF's STANDARD style is arial.ttf, width factor 1), not by a character count.
   * Expected values below are computed by hand from Arial/Liberation Sans advance widths (units of 2048/em), with the text height taken
   * as the cap height (1409/2048 em, the most conservative reading), and one text height (125 mm) kept free before the next column:
   *   Ürün:   3200 − 125 = 3075 mm.  Satıcı: 2400 − 125 = 2275 mm.
   *   'W' = 1933/1409·125 = 171.49 mm, 'M' = 1706/1409·125 = 151.35 mm, 'i' = 'l' = 455/1409·125 = 40.37 mm, '…' = 2048/1409·125 = 181.69 mm.
   */
  const legendOf = (o: Partial<PlanFurnitureItem>) =>
    homePlanDrawing(smallHome(), 'L0', { furniture: { items: [item({ itemId: 'l', spaceId: ROOM, ...o })] } }).furnitureLegend[0]!;

  it('clips a name of wide capitals by its drawn width (16 × W + … fit in 3075 mm; a 40-character limit let 39 through)', () => {
    // (3075 − 181.69) / 171.49 = 16.87 → 16 W.
    expect(legendOf({ name: 'W'.repeat(60) }).name).toBe(`${'W'.repeat(16)}…`);
  });

  it('keeps a long name of narrow letters whole when its drawn width fits (60 characters, 2422 mm)', () => {
    const narrow = 'il'.repeat(30);
    expect(legendOf({ name: narrow }).name).toBe(narrow);
  });

  it('clips the vendor by the Satıcı column width (13 × M + …)', () => {
    // (2275 − 181.69) / 151.35 = 13.83 → 13 M.
    expect(legendOf({ vendorName: 'M'.repeat(40) }).vendor).toBe(`${'M'.repeat(13)}…`);
  });

  it('clips a long Turkish name with its variant and a long vendor, ending in …', () => {
    const row = legendOf({
      name: 'Çok Uzun Bir Ürün Adı Ki Kolonu Taşırabilir Ve Devam Eder',
      variantName: 'Antrasit Gri Kumaş Döşemeli Premium Özel Üretim',
      vendorName: 'Çok Uzun Satıcı Adı Mobilya Dekorasyon Sanayi ve Ticaret Anonim Şirketi',
    });
    expect(row.name.startsWith('Çok Uzun Bir Ürün Adı')).toBe(true);
    expect(row.name.endsWith('…')).toBe(true);
    expect(row.vendor.startsWith('Çok Uzun Satıcı')).toBe(true);
    expect(row.vendor.endsWith('…')).toBe(true);
  });

  it('ends every Ürün and Satıcı cell of a legend of long names one text height before the next column', () => {
    const long = [
      { name: 'W'.repeat(60), vendorName: 'M'.repeat(60) },
      { name: 'Çok Uzun Bir Ürün Adı Ki Kolonu Taşırabilir', variantName: 'Antrasit Gri Kumaş Döşemeli', vendorName: 'Mobilya Dekorasyon Sanayi ve Ticaret Anonim Şirketi' },
      { name: 'ŞĞÜÖÇİ'.repeat(12), vendorName: 'ÇĞİÖŞÜ WMWMWM'.repeat(6) },
      { name: 'il'.repeat(30), vendorName: 'ıi'.repeat(40) },
    ].map((o, k) => item({ itemId: `long-${k}`, spaceId: ROOM, productId: `p-long-${k}`, x: 1 + k * 0.6, ...o }));
    const drawing = homePlanDrawing(smallHome(), 'L0', { furniture: { items: long } });
    const texts = drawing.entities.filter((e) => e.kind === 'text' && e.layer === PLAN_FURNITURE_LAYER.text);
    const headerX = (label: string) => { const t = texts.find((e) => e.kind === 'text' && e.text === label); return t?.kind === 'text' ? t.at[0] : NaN; };
    const [nameX, vendorX, sizeX] = [headerX('Ürün'), headerX('Satıcı'), headerX('Ölçü G×D×Y (cm)')];
    for (const r of drawing.furnitureLegend) {
      expect(planTextWidth(r.name, 125), r.name).toBeLessThanOrEqual(vendorX - nameX - 125);
      expect(planTextWidth(r.vendor, 125), r.vendor).toBeLessThanOrEqual(sizeX - vendorX - 125);
    }
    if (process.env.PLAN_FURNITURE_DXF_OUT) {
      writeFileSync(`${process.env.PLAN_FURNITURE_DXF_OUT}/legend-long.dxf`, planDrawingToDxf(drawing));
      writeFileSync(`${process.env.PLAN_FURNITURE_DXF_OUT}/legend-long.json`, JSON.stringify(drawing.furniture));
    }
  });

  it('leaves names shorter than the column width unclipped', () => {
    const rows = homePlanDrawing(smallHome(), 'L0', { furniture: { items: [item({ itemId: 's', spaceId: ROOM, name: 'Kısa Ad', variantName: 'Mavi', vendorName: 'Küçük Satıcı' })] } }).furnitureLegend;
    expect(rows[0]!.name).toBe('Kısa Ad · Mavi');
    expect(rows[0]!.vendor).toBe('Küçük Satıcı');
  });

  it('writes vendor and size (cm, W×D×H) in the legend; a missing vendor is "-"', () => {
    const rows = homePlanDrawing(smallHome(), null, { furniture: { items } }).furnitureLegend;
    expect(rows[1]).toMatchObject({ vendor: '-', size: '120×60×75' });
    expect(rows[2]).toMatchObject({ vendor: 'Masa Evi', size: '45×50×82' });
    const texts = homePlanDrawing(smallHome(), 'L0', { furniture: { items } }).entities.filter((e) => e.layer === PLAN_FURNITURE_LAYER.text && e.kind === 'text').map((e) => (e.kind === 'text' ? e.text : ''));
    for (const t of ['No', 'Ürün', 'Satıcı', 'Ölçü G×D×Y (cm)', 'Adet', 'Sandalye', 'Masa Evi', '45×50×82', '2', '3']) expect(texts).toContain(t);
  });

  it('puts the legend to the right of the plan, not over a room', () => {
    const drawing = homePlanDrawing(smallHome(), 'L0', { furniture: { items } });
    const maxRoomX = Math.max(...drawing.rooms.flatMap((r) => r.polygon.map((p) => p[0])));
    const legend = drawing.entities.filter((e) => e.layer === PLAN_FURNITURE_LAYER.text && e.kind === 'text' && e.text === 'Ürün');
    expect(legend).toHaveLength(1);
    expect(legend[0]!.kind === 'text' && legend[0]!.at[0]).toBeGreaterThan(maxRoomX);
  });

  it('counts items of unknown or unplaced rooms and products missing from the catalogue in the notes', () => {
    const drawing = homePlanDrawing(smallHome(), 'L0', { furniture: { items: [item({ itemId: 'x', spaceId: 'nowhere' }), item({ itemId: 'ok', spaceId: ROOM })], unknownProducts: 2 } });
    expect(drawing.furniture.map((f) => f.itemId)).toEqual(['ok']);
    expect(drawing.report.furnitureNotDrawn).toBe(1);
    expect(drawing.notes.join(' ')).toContain('Planda çizilemeyen ürün: 1');
    expect(drawing.notes.join(' ')).toContain('Katalogda artık bulunmayan ürün: 2');
  });
});

describe('homePlanDrawing furniture: layers and DXF', () => {
  it('leaves a drawing without furniture exactly as it was (no I-FURN layer, same DXF)', () => {
    const plain = homePlanDrawing(smallHome(), 'L0');
    const empty = homePlanDrawing(smallHome(), 'L0', { furniture: { items: [] } });
    expect(plain.layers).toBe(PLAN_LAYERS);
    expect(planDrawingToDxf(empty)).toBe(planDrawingToDxf(plain));
  });

  it('declares the I-FURN layers and writes outlines and numbers on them', () => {
    const drawing = homePlanDrawing(smallHome(), 'L0', { furniture: { items: [item({ itemId: 'i1', spaceId: ROOM })] } });
    expect(drawing.layers.map((l) => l.name)).toEqual(expect.arrayContaining([PLAN_FURNITURE_LAYER.outline, PLAN_FURNITURE_LAYER.text]));
    const dxf = planDrawingToDxf(drawing);
    expect(dxf).toMatch(/LWPOLYLINE\n5\n[0-9A-F]+\n330\n[0-9A-F]+\n100\nAcDbEntity\n8\nI-FURN--E-/);
    expect(dxf).toMatch(/\nTEXT\n5\n[0-9A-F]+\n330\n[0-9A-F]+\n100\nAcDbEntity\n8\nI-FURN--T-\n/);
  });
});

/** The scanned two-level test home ("Evim", rooms at odd angles): one item per placed room, turned differently, plus a wall cabinet. */
describe('homePlanDrawing furniture: the test home', () => {
  const home = evimHome as unknown as DollhouseInput;
  const placed = home.spaces.filter((s) => s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3);
  const centroid = (poly: readonly Vec2[]): Vec2 => [poly.reduce((a, p) => a + p[0], 0) / poly.length, poly.reduce((a, p) => a + p[1], 0) / poly.length];
  const items = placed.flatMap((s, k) => {
    const [cx, cz] = centroid(s.room.floorPolygon);
    return [
      item({ itemId: `it-${k}`, spaceId: s.id, productId: `p-${k % 3}`, name: ['Kanepe', 'Yatak', 'Dolap'][k % 3]!, x: cx, z: cz, w: 0.8, d: 0.5, r: k * 0.9 - 2 }),
      item({ itemId: `wall-${k}`, spaceId: s.id, productId: 'p-cab', name: 'Üst dolap', x: cx + 0.2, z: cz - 0.1, w: 0.6, d: 0.35, y: 1.5, r: 1 - k }),
    ];
  });

  it('draws every product of every level once, at its footprint, inside its room', () => {
    expect(placed.length).toBeGreaterThan(5);
    const levels = [...new Set(placed.map((s) => s.levelId))];
    expect(levels.length).toBe(2);
    const seen = new Set<string>();
    for (const levelId of levels) {
      const drawing = homePlanDrawing(home, levelId, { furniture: { items } });
      for (const f of drawing.furniture) {
        expect(seen.has(f.itemId)).toBe(false);
        seen.add(f.itemId);
        const it = items.find((i) => i.itemId === f.itemId)!;
        const s = placed.find((sp) => sp.id === it.spaceId)!;
        expect(s.levelId).toBe(levelId);
        expectSameRing(f.polygon, expectedCorners(s, it, drawing));
        const room = drawing.rooms.find((r) => r.spaceId === s.id)!;
        expect(inside(f.centre, room.polygon), `${f.itemId} centre in ${room.name}`).toBe(true);
      }
      if (process.env.PLAN_FURNITURE_DXF_OUT) writeFileSync(`${process.env.PLAN_FURNITURE_DXF_OUT}/evim-${levelId.slice(0, 8)}.dxf`, planDrawingToDxf(drawing));
      if (process.env.PLAN_FURNITURE_DXF_OUT) writeFileSync(`${process.env.PLAN_FURNITURE_DXF_OUT}/evim-${levelId.slice(0, 8)}.json`, JSON.stringify(drawing.furniture));
    }
    expect([...seen].sort()).toEqual(items.map((i) => i.itemId).sort());
  });
});

describe('planTextWidth: drawn width of an arial.ttf TEXT', () => {
  it('measures by Arial advance widths at the cap-height scale (hand-computed)', () => {
    expect(planTextWidth('W', 125)).toBeCloseTo(171.49, 1);
    expect(planTextWidth('i', 125)).toBeCloseTo(40.37, 1);
    expect(planTextWidth('Ş', 125)).toBeCloseTo((1366 / 1409) * 125, 1);
    expect(planTextWidth('WiW', 125)).toBeCloseTo(171.49 * 2 + 40.37, 1);
    expect(planTextWidth('', 125)).toBe(0);
  });

  it('scales with the text height', () => {
    expect(planTextWidth('Kanepe', 250)).toBeCloseTo(planTextWidth('Kanepe', 125) * 2, 6);
  });

  it('counts a character it has no width for as a full em (never narrower than the widest Latin capital)', () => {
    expect(planTextWidth('漢', 125)).toBeCloseTo((2048 / 1409) * 125, 1);
    expect(planTextWidth('漢', 125)).toBeGreaterThan(planTextWidth('W', 125));
  });
});
