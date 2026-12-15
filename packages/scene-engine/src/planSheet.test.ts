import { describe, expect, it } from 'vitest';
import type { RoomOpening } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { homePlanDrawing, PLAN_LAYER, type PlanDrawingOptions } from './planDrawing';
import type { PlanFurnitureItem } from './planFurniture';
import { PAPER, planSheet, PLAN_SHEET_LAYER, type PlanSheet, type PlanSheetOptions, type SheetItem } from './planSheet';
import { planSheetToSvg } from './planSheetSvg';
import { planTextWidth } from './planTextMetrics';
import { LEVELS, rect, space } from './roomStairTestKit';

/**
 * PRO-V1-4 (docs/tasks/pro/PRO-V1-4-pdf-sheet.md D3, D4, D8–D10, R1, R6, R8): the paper sheet. Every expected length is worked out
 * from the scale by hand: 4000 mm at 1/50 is 80 mm of paper, 1 m of scale bar is 20 mm at 1/50 and 10 mm at 1/100.
 */

const op = (o: Partial<RoomOpening> & { id: string }): RoomOpening =>
  ({ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...o }) as RoomOpening;
const homeOf = (spaces: DollhouseSpace[]): DollhouseInput =>
  ({ levels: [{ ...LEVELS[0]!, name: 'Zemin kat' }], spaces, connections: [] }) as unknown as DollhouseInput;
const fields = (o: Partial<PlanSheetOptions['fields']> = {}): PlanSheetOptions['fields'] => ({
  project: 'Moda Dairesi', client: 'Ayşe Yılmaz', sheetName: 'Mobilya planı – Zemin kat', date: '14.12.2026', drawnBy: 'Ofis Mimarlık',
  revision: '0', pageNo: 2, pageCount: 3, ...o,
});
const sheetOf = (input: DollhouseInput, opts: Partial<PlanSheetOptions> & { drawing?: PlanDrawingOptions } = {}) => {
  const scale = opts.scale ?? 50;
  const drawing = homePlanDrawing(input, 'L0', { homeName: 'Ev', sheet: true, annotationScale: scale === 100 ? 2 : 1, ...opts.drawing });
  return planSheet(drawing, { paper: opts.paper ?? 'A3', scale, fields: opts.fields ?? fields() });
};
const ok = (r: ReturnType<typeof planSheet>): PlanSheet => {
  if (!r.ok) throw new Error(`does not fit: need ${JSON.stringify(r.need)} have ${JSON.stringify(r.have)}`);
  return r.sheet;
};

/** Absolute M/L/A/Z paths: the vertices (arc end points included) of each subpath. */
function vertices(d: string): [number, number][][] {
  const tokens = d.trim().split(/\s+/);
  const out: [number, number][][] = [];
  let i = 0;
  while (i < tokens.length) {
    const c = tokens[i++]!;
    if (c === 'M') { out.push([[Number(tokens[i]), Number(tokens[i + 1])]]); i += 2; }
    else if (c === 'L') { out[out.length - 1]!.push([Number(tokens[i]), Number(tokens[i + 1])]); i += 2; }
    else if (c === 'A') { out[out.length - 1]!.push([Number(tokens[i + 5]), Number(tokens[i + 6])]); i += 7; }
    else if (c !== 'Z') throw new Error(`unexpected token ${c} in ${d}`);
  }
  return out;
}
const paths = (s: PlanSheet, layer?: string) => s.items.filter((it): it is Extract<SheetItem, { kind: 'path' }> => it.kind === 'path' && (layer === undefined || it.layer === layer));
const texts = (s: PlanSheet, layer?: string) => s.items.filter((it): it is Extract<SheetItem, { kind: 'text' }> => it.kind === 'text' && (layer === undefined || it.layer === layer));
type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (pts: readonly [number, number][]): Box => ({ x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])) });
const textBox = (t: Extract<SheetItem, { kind: 'text' }>): Box => {
  const w = planTextWidth(t.text, t.size);
  const x0 = t.anchor === 'middle' ? t.at[0] - w / 2 : t.at[0];
  return t.rotation ? { x0: t.at[0] - t.size * 1.4 - w, y0: t.at[1] - w - t.size * 1.4, x1: t.at[0] + t.size * 1.4 + w, y1: t.at[1] + w + t.size * 1.4 } : { x0, y0: t.at[1] - t.size, x1: x0 + w, y1: t.at[1] + 0.31 * t.size };
};
const itemBox = (it: SheetItem): Box => (it.kind === 'path' ? boxOf(vertices(it.d).flat()) : textBox(it));
const union = (bs: Box[]): Box => ({ x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) });
const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const PLAN_LAYERS_SET = new Set<string>(Object.values(PLAN_LAYER));

/** A realistic 12 × 9 m flat: six rooms with 0.15 m walls, a door and a window, and 15 different products (15 legend rows). */
function flat(): { input: DollhouseInput; items: PlanFurnitureItem[] } {
  const spaces = [
    space('salon', 'L0', { room: { name: 'Salon', floorPolygon: rect(6, 5), openings: [op({ id: 'd1', wallIndex: 0, offset: 1, swing: 'INWARD_LEFT' }), op({ id: 'w1', wallIndex: 2, offset: 2, type: 'WINDOW', kind: 'WINDOW', width: 1.6, height: 1.4, sillHeight: 0.9 })] } }),
    space('mutfak', 'L0', { x: 6.15, roomType: 'KITCHEN', room: { name: 'Mutfak', floorPolygon: rect(2.7, 5) } }),
    space('yatak1', 'L0', { x: 9, room: { name: 'Ebeveyn yatak odası', floorPolygon: rect(3, 5) } }),
    space('yatak2', 'L0', { z: 5.15, room: { name: 'Çocuk odası', floorPolygon: rect(4, 3.85) } }),
    space('banyo', 'L0', { x: 4.15, z: 5.15, room: { name: 'Banyo', floorPolygon: rect(2.5, 3.85) } }),
    space('antre', 'L0', { x: 6.8, z: 5.15, room: { name: 'Antre', floorPolygon: rect(5.2, 3.85) } }),
  ];
  const at: [string, number, number][] = [
    ['salon', 1.5, 1.5], ['salon', 4, 1.2], ['salon', 3, 3.5], ['salon', 5, 4], ['mutfak', 1, 1], ['mutfak', 1.5, 3.5], ['yatak1', 1.5, 2],
    ['yatak1', 0.6, 4.2], ['yatak2', 1.5, 1.5], ['yatak2', 3, 3], ['banyo', 1, 1], ['banyo', 1.5, 2.8], ['antre', 1, 1], ['antre', 3, 2], ['antre', 4.5, 3],
  ];
  const names = ['Üçlü kanepe', 'Berjer', 'Yemek masası', 'TV ünitesi', 'Buzdolabı', 'Mutfak adası', 'Çift kişilik yatak', 'Gardırop', 'Tek kişilik yatak',
    'Çalışma masası', 'Lavabo dolabı', 'Duş teknesi', 'Portmanto', 'Ayakkabılık', 'Konsol'];
  const items = at.map(([spaceId, x, z], k): PlanFurnitureItem => ({
    spaceId, itemId: `i${k}`, productId: `p${k}`, variantId: null, name: names[k]!, variantName: k % 3 === 0 ? 'Antrasit' : null,
    vendorName: ['Ahşap Atölye', 'Koltuk A.Ş.', 'Masa Evi'][k % 3]!, x, y: 0, z, w: 0.8, d: 0.6, h: 0.8, r: 0,
  }));
  return { input: homeOf(spaces), items };
}

describe('planSheet: scale', () => {
  const room = homeOf([space('r', 'L0', { room: { name: 'Oda', floorPolygon: rect(4, 3) } })]);

  it('draws a 4000 mm room edge as an 80.00 mm segment on A3 at 1/50, and a 3000 mm one as 60.00 mm', () => {
    const s = ok(sheetOf(room));
    expect([s.width, s.height]).toEqual([420, 297]);
    const outline = paths(s, PLAN_LAYER.roomOutline);
    expect(outline).toHaveLength(1);
    const ring = vertices(outline[0]!.d)[0]!;
    expect(ring).toHaveLength(4);
    const sides = ring.map((p, i) => { const q = ring[(i + 1) % ring.length]!; return Math.hypot(q[0] - p[0], q[1] - p[1]); }).sort((a, b) => a - b);
    expect(sides.map((v) => v.toFixed(2))).toEqual(['60.00', '60.00', '80.00', '80.00']);
    // y down stays y down: the room's first edge (along +x at the top) is still horizontal
    expect(Math.abs(ring[0]![1] - ring[1]![1])).toBeLessThan(0.01);
    expect(outline[0]!.stroke).toEqual({ width: 0.25 });
  });

  it('draws the same edge as 40.00 mm at 1/100', () => {
    const s = ok(sheetOf(room, { scale: 100 }));
    const ring = vertices(paths(s, PLAN_LAYER.roomOutline)[0]!.d)[0]!;
    expect(Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]))).toBeCloseTo(40, 2);
  });

  it('draws a graphic scale bar: 1 m = 20.00 mm, 0–5 m at 1/50 and 1 m = 10.00 mm, 0–10 m at 1/100, alternately filled', () => {
    for (const [scale, step, n] of [[50, 20, 5], [100, 10, 10]] as const) {
      const s = ok(sheetOf(room, { scale }));
      const labels = texts(s, PLAN_SHEET_LAYER.scale).filter((t) => /^\d+( m)?$/.test(t.text));
      expect(labels.map((t) => t.text)).toEqual([...Array.from({ length: n }, (_, i) => String(i)), `${n} m`]);
      for (let i = 1; i < labels.length; i++) expect((labels[i]!.at[0] - labels[i - 1]!.at[0]).toFixed(2)).toBe(step.toFixed(2));
      const filled = paths(s, PLAN_SHEET_LAYER.scale).filter((p) => p.fill);
      expect(filled).toHaveLength(Math.ceil(n / 2));
      for (const f of filled) {
        const b = boxOf(vertices(f.d).flat());
        expect((b.x1 - b.x0).toFixed(2)).toBe(step.toFixed(2));
      }
    }
  });

  it('refuses a drawing whose annotation scale does not match the sheet scale', () => {
    const drawing = homePlanDrawing(room, 'L0', { sheet: true });
    expect(() => planSheet(drawing, { paper: 'A3', scale: 100, fields: fields() })).toThrow(/annotationScale/);
    expect(() => planSheet(homePlanDrawing(room, 'L0'), { paper: 'A3', scale: 50, fields: fields() })).toThrow(/sheet/);
  });
});

describe('planSheet: fit (D3, R1)', () => {
  it('fits a 12 × 9 m furnished flat with a 15-row legend on A3 at 1/50, nothing overlapping', () => {
    const { input, items } = flat();
    const drawing = homePlanDrawing(input, 'L0', { sheet: true, furniture: { items } });
    expect(drawing.furnitureLegend).toHaveLength(15);
    const r = planSheet(drawing, { paper: 'A3', scale: 50, fields: fields() });
    const s = ok(r);
    expect([s.width, s.height]).toEqual([420, 297]);
    const plan = union(s.items.filter((it) => it.layer !== undefined && PLAN_LAYERS_SET.has(it.layer) || it.layer?.startsWith('I-FURN')).map(itemBox));
    // 12 m × 9 m at 1/50 is 240 × 180 mm of paper
    expect(plan.x1 - plan.x0).toBeGreaterThanOrEqual(240);
    expect(plan.y1 - plan.y0).toBeGreaterThanOrEqual(180);
    const legendRows = texts(s, PLAN_SHEET_LAYER.legend);
    expect(legendRows.filter((t) => /^\d+$/.test(t.text) && Number(t.text) <= 15).length).toBeGreaterThanOrEqual(15);
    const frame = boxOf(vertices(paths(s, PLAN_SHEET_LAYER.frame)[0]!.d).flat());
    expect(frame).toEqual({ x0: 20, y0: 10, x1: 410, y1: 287 });
    expect(plan.x0).toBeGreaterThanOrEqual(frame.x0);
    expect(plan.y0).toBeGreaterThanOrEqual(frame.y0);
    for (const layer of [PLAN_SHEET_LAYER.legend, PLAN_SHEET_LAYER.notes, PLAN_SHEET_LAYER.levels, PLAN_SHEET_LAYER.scale, PLAN_SHEET_LAYER.title]) {
      const items_ = s.items.filter((it) => it.layer === layer);
      expect(items_.length, layer).toBeGreaterThan(0);
      const b = union(items_.map(itemBox));
      expect(meets(b, plan), `${layer} ${JSON.stringify(b)} meets the plan ${JSON.stringify(plan)}`).toBe(false);
      expect(b.x1).toBeLessThanOrEqual(frame.x1 + 1e-6);
      expect(b.y1).toBeLessThanOrEqual(frame.y1 + 1e-6);
    }
    const title = union(s.items.filter((it) => it.layer === PLAN_SHEET_LAYER.title).map(itemBox));
    for (const layer of [PLAN_SHEET_LAYER.legend, PLAN_SHEET_LAYER.notes, PLAN_SHEET_LAYER.levels, PLAN_SHEET_LAYER.scale]) {
      expect(meets(union(s.items.filter((it) => it.layer === layer).map(itemBox)), title), layer).toBe(false);
    }
  });

  it('refuses a 30 m long home on A4 at 1/50 with the needed and available plan size', () => {
    const long = homeOf([space('r', 'L0', { room: { name: 'Uzun', floorPolygon: rect(30, 4) } })]);
    const r = sheetOf(long, { paper: 'A4' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe('doesNotFit');
    expect(r.part).toBe('plan');
    expect(r.need.w).toBeGreaterThanOrEqual(600);
    expect(r.need.w).toBeGreaterThan(r.have.w);
    expect(r.have.w).toBeLessThanOrEqual(PAPER.A4.w);
    // 600 mm does not fit A3 (390 mm frame) either; at 1/100 it is 300 mm and fits.
    expect(sheetOf(long, { paper: 'A3' }).ok).toBe(false);
    expect(sheetOf(long, { paper: 'A3', scale: 100 }).ok).toBe(true);
  });

  it('names the legend and notes, not the plan, when only they do not fit (furnished flat on A4 at 1/100)', () => {
    const { input, items } = flat();
    const r = sheetOf(input, { paper: 'A4', scale: 100, drawing: { furniture: { items } } });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.part).toBe('blocks');
    // The plan itself fits the room that layout leaves: the refusal is about the blocks.
    expect(r.need.w).toBeLessThanOrEqual(r.have.w);
    expect(r.need.h).toBeLessThanOrEqual(r.have.h);
  });

  it('turns the sheet to portrait only when landscape does not fit', () => {
    const tall = homeOf([space('r', 'L0', { room: { name: 'Derin', floorPolygon: rect(6, 15) } })]);
    const s = ok(sheetOf(tall));
    expect([s.width, s.height]).toEqual([297, 420]);
    const wide = ok(sheetOf(homeOf([space('r', 'L0', { room: { name: 'Geniş', floorPolygon: rect(6, 4) } })])));
    expect([wide.width, wide.height]).toEqual([420, 297]);
  });
});

describe('planSheet: title block, line weights and order (D8–D10, R6)', () => {
  const room = homeOf([space('r', 'L0', { room: { name: 'Oda', floorPolygon: rect(4, 3), openings: [op({ id: 'd', swing: 'INWARD_LEFT' })] } })]);

  it('writes the title block fields with their labels', () => {
    const s = ok(sheetOf(room));
    const t = texts(s, PLAN_SHEET_LAYER.title).map((x) => x.text);
    for (const label of ['Proje', 'Müşteri', 'Pafta adı', 'Ölçek', 'Tarih', 'Çizen', 'Revizyon', 'Pafta no', 'Renoda']) expect(t).toContain(label);
    for (const value of ['Moda Dairesi', 'Ayşe Yılmaz', 'Mobilya planı – Zemin kat', '1/50', '14.12.2026', 'Ofis Mimarlık', '0', '2/3']) expect(t).toContain(value);
    const tb = boxOf(vertices(paths(s, PLAN_SHEET_LAYER.title)[0]!.d).flat());
    expect(tb).toEqual({ x0: 230, y0: 242, x1: 410, y1: 287 });
  });

  it('clips a long value by its drawn width inside its cell, and takes an emoji without throwing', () => {
    const s = ok(sheetOf(room, { fields: fields({ project: 'W'.repeat(60), client: '🏠 Ev 🏠 sahibi '.repeat(4) }) }));
    const project = texts(s, PLAN_SHEET_LAYER.title).find((x) => x.text.startsWith('WWW'))!;
    expect(project.text.endsWith('…')).toBe(true);
    expect(project.at[0] + planTextWidth(project.text, project.size)).toBeLessThanOrEqual(230 + 110);
    const client = texts(s, PLAN_SHEET_LAYER.title).find((x) => x.text.startsWith('🏠'))!;
    expect(client.at[0] + planTextWidth(client.text, client.size)).toBeLessThanOrEqual(410);
    expect(() => planSheetToSvg(s)).not.toThrow();
  });

  it('strokes by layer lineweight (min 0.13 mm), fills hatches 45 % grey without a stroke, dashes 2/1 mm', () => {
    const s = ok(sheetOf(room, { drawing: { furniture: { items: [{ spaceId: 'r', itemId: 'i', productId: 'p', variantId: null, name: 'Raf', variantName: null, vendorName: null, x: 2, y: 1.5, z: 1.5, w: 1, d: 0.3, h: 0.4, r: 0 }] } } }));
    expect(paths(s, PLAN_LAYER.wall).every((p) => p.stroke?.width === 0.5)).toBe(true);
    expect(paths(s, PLAN_LAYER.dimension).every((p) => p.stroke?.width === 0.13)).toBe(true);
    expect(paths(s, PLAN_LAYER.dimension)).toHaveLength(2 * 5);
    expect(paths(s, 'I-FURN--E-').every((p) => p.stroke?.width === 0.18 && p.stroke.dash?.join() === '2,1')).toBe(true);
    const outer = homeOf([space('a', 'L0', { room: { name: 'A', floorPolygon: rect(4, 3) } }), space('b', 'L0', { x: 4.2, room: { name: 'B', floorPolygon: rect(3, 3) } })]);
    const hatched = paths(ok(sheetOf(outer)), PLAN_LAYER.wallHatch);
    expect(hatched.length).toBeGreaterThan(0);
    for (const h of hatched) expect([h.fill, h.stroke]).toEqual(['#737373', undefined]);
  });

  it('orders all fills, then all strokes, then all text', () => {
    const s = ok(sheetOf(homeOf([space('a', 'L0', { room: { name: 'A', floorPolygon: rect(4, 3) } }), space('b', 'L0', { x: 4.2, room: { name: 'B', floorPolygon: rect(3, 3) } })])));
    const rank = (it: SheetItem) => (it.kind === 'text' ? 2 : it.stroke ? 1 : 0);
    const ranks = s.items.map(rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(ranks)).toEqual(new Set([0, 1, 2]));
  });

  it('writes absolute commands only, numbers to 0.01 mm, spaced arc flags', () => {
    const s = ok(sheetOf(room));
    for (const p of paths(s)) {
      expect(p.d).toMatch(/^M( [-\d.]+){2}( (L( [-\d.]+){2}|A( [-\d.]+){7}|Z|M( [-\d.]+){2}))*$/);
      for (const n of p.d.match(/-?\d+(\.\d+)?/g)!) expect(n.split('.')[1]?.length ?? 0).toBeLessThanOrEqual(2);
    }
    expect(paths(s).some((p) => /A [\d.]+ [\d.]+ 0 0 [01] /.test(p.d))).toBe(true); // the door arc
  });

  it('puts the notes, the print note and the level marks on the sheet', () => {
    const s = ok(sheetOf(room));
    const notes = texts(s, PLAN_SHEET_LAYER.notes).map((t) => t.text).join(' ');
    expect(notes).toContain('Ölçek yalnızca %100 / gerçek boyut baskıda doğrudur.');
    expect(notes).toContain('Tarama ile üretilmiş rölöve taslağı.');
    expect(texts(s, PLAN_SHEET_LAYER.levels).map((t) => t.text)).toContain('±0,00  Zemin kat');
    for (const t of texts(s, PLAN_SHEET_LAYER.notes)) expect(t.size).toBeGreaterThanOrEqual(1.8);
  });

  it('plots in-plan text at 2.5 mm cap height at both scales', () => {
    for (const scale of [50, 100] as const) {
      const s = ok(sheetOf(room, { scale }));
      const area = texts(s, PLAN_LAYER.roomText).find((t) => t.text.endsWith('m²'))!;
      expect(area.size).toBeCloseTo(2.5, 9);
    }
  });
});
