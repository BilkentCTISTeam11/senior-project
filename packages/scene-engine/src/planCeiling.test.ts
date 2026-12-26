import type { DesignZone, Vec2 } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ceilingHome, ceilingItem, type CeilingRoomId } from './__fixtures__/ceilingHome';
import { ceilingRegions } from './ceilingRegions';
import { designOf, effectiveRoom } from './effectiveRoom';
import { homePlan } from './homePlan';
import { planTextBox } from './planAnnotation';
import { CeilingPlanError, homeCeilingDrawing, PLAN_CEILING_LAYER, type CeilingPlanRoom } from './planCeiling';
import { homePlanDrawing, PLAN_LAYER, type PlanDrawing, type PlanEntity, type PlanPoint } from './planDrawing';
import { pointInPolygon } from './polygon';
import * as clip from './polygonClip';

const LEVELS = ['zemin', 'kat1'] as const;
const levelOf: Record<CeilingRoomId, (typeof LEVELS)[number]> = {
  salon: 'zemin', mutfak: 'zemin', hol: 'zemin', koridor: 'zemin', banyo: 'zemin', giris: 'zemin', calisma: 'zemin', cati: 'kat1', ebeveyn: 'kat1', yemek: 'kat1', yatak: 'kat1',
};
const E = PLAN_CEILING_LAYER;
type Of<K extends PlanEntity['kind']> = Extract<PlanEntity, { kind: K }>;
const of = <K extends PlanEntity['kind']>(d: PlanDrawing, kind: K, layer?: string): Of<K>[] => d.entities.filter((e): e is Of<K> => e.kind === kind && (layer === undefined || e.layer === layer));
const texts = (d: PlanDrawing) => of(d, 'text').map((t) => t.text);
const heights = (d: PlanDrawing) => texts(d).filter((t) => t.includes('h=')).sort();
const only = (id: CeilingRoomId, k: 1 | 2 = 1): PlanDrawing => { const h = ceilingHome({ only: [id] }); return homeCeilingDrawing(h.input, h.rooms, levelOf[id], { sheet: true, annotationScale: k }); };
const whole = (level: string, k: 1 | 2 = 1, sheet = true): PlanDrawing => { const h = ceilingHome(); return homeCeilingDrawing(h.input, h.rooms, level, { homeName: 'Örnek Ev', sheet, annotationScale: k }); };
const note = (d: PlanDrawing, start: string) => d.notes.filter((n) => n.startsWith(start));
const mm = (v: number) => Math.round(v * 100) / 100 + 0;
const at = (p: PlanPoint) => p.map(mm);

const EXPECTED: [CeilingRoomId, string[]][] = [
  ['salon', ['h=2,45', 'h=2,60', 'h=2,80']],
  ['mutfak', ['h=2,40', 'h=2,45', 'h=2,50', 'h=2,60', 'h=2,70']],
  ['hol', ['h=2,60']],
  ['koridor', ['h=2,30–2,60', 'h=2,60']],
  ['banyo', ['h=2,30']],
  ['giris', ['h=2,60']],
  ['calisma', ['h=2,58', 'h=2,70']],
  ['cati', ['h=2,60', 'h=2,75', 'h=2,90']],
  ['ebeveyn', ['h=2,55–2,80', 'h=2,80']],
  ['yemek', ['h=2,57', 'h=2,75', 'h=2,75']],
  ['yatak', ['h=2,55', 'h=2,70']],
];

/** Every height that a drawing tells: its labels, and its key letters with their notes. */
function told(d: PlanDrawing): string[] {
  const keys = note(d, 'Tavan kotu ').map((n) => /(h=\S+)\.$/.exec(n)![1]!);
  return [...heights(d), ...keys].sort();
}

describe('homeCeilingDrawing: the levels of the test home', () => {
  it.each(EXPECTED)('%s tells exactly %j at 1/50 and 1/100', (id, expected) => {
    expect(heights(only(id))).toEqual(expected);
    expect(told(only(id, 2))).toEqual(expected);
  });

  it.each(LEVELS)('%s: the whole level tells the heights of its rooms and no other', (level) => {
    const expected = EXPECTED.filter(([id]) => levelOf[id] === level).flatMap(([, h]) => h).sort();
    expect(told(whole(level))).toEqual(expected);
    expect(told(whole(level, 2))).toEqual(expected);
  });

  it('a label is in a region of its height, or has a leader that ends in a dot there', () => {
    for (const level of LEVELS) for (const k of [1, 2] as const) {
      const d = whole(level, k), h = ceilingHome();
      const dots = of(d, 'hatch', E.text).map((x) => x.loops[0]!);
      const leaders = of(d, 'line', E.text);
      // The regions in the drawing's frame, through the room outlines of both frames.
      const regions = d.rooms.flatMap((r) => {
        const answer = h.rooms.rooms.find((x) => x.spaceId === r.spaceId)!;
        const room = effectiveRoom(answer.document!, answer.scene ?? undefined);
        const [o, a, , b] = [room.floorPolygon[0]!, room.floorPolygon[1]!, 0, room.floorPolygon[room.floorPolygon.length - 1]!];
        const [P, A, , B] = [r.polygon[0]!, r.polygon[1]!, 0, r.polygon[r.polygon.length - 1]!];
        const w = a[0] - o[0], dep = b[1] - o[1];
        const move = (p: Vec2): PlanPoint => [0, 1].map((i) => P[i]! + ((p[0] - o[0]) / w) * (A[i]! - P[i]!) + ((p[1] - o[1]) / dep) * (B[i]! - P[i]!)) as PlanPoint;
        return ceilingRegions(room).map((g) => ({ text: g.yMin === g.yMax ? `h=${g.yMin.toFixed(2).replace('.', ',')}` : 'slope', rings: g.polygon.map((ring) => ring.map(move)) }));
      });
      const inside = (p: PlanPoint, rings: PlanPoint[][]) => rings.every((ring, i) => pointInPolygon(p, ring) === (i === 0));
      for (const t of of(d, 'text', E.text).filter((x) => /^h=[\d,]+$/.test(x.text) && !['h=2,40', 'h=2,45'].includes(x.text))) {
        const own = regions.filter((r) => r.text === t.text);
        const dot = leaders.map((l) => l.a).filter((p) => dots.some((ring) => pointInPolygon(p, ring)));
        const box = planTextBox({ at: t.at, size: t.height, text: t.text, anchor: 'middle', rotation: t.rotation ?? 0 });
        const reach = Math.max(...box.map((p) => Math.hypot(p[0] - t.at[0], p[1] - t.at[1])));
        expect(own.some((r) => box.every((p) => inside(p, r.rings)) || dot.some((p) => inside(p, r.rings) && Math.hypot(p[0] - t.at[0], p[1] - t.at[1]) < 2500 + reach)), `${level} ${k} ${t.text}`).toBe(true);
      }
    }
  });

  it.each(LEVELS)('%s: the number and the name of a room are in the room, at 1/50 and 1/100', (level) => {
    for (const k of [1, 2] as const) {
      const d = whole(level, k);
      for (const r of d.rooms) {
        const own = of(d, 'text', PLAN_LAYER.roomText).filter((x) => [r.name, r.number, `${r.number} ${r.name}`].includes(x.text));
        expect(own.map((t) => t.text).join(' ')).toBe(`${r.number} ${r.name}`);
        const out = own.filter((t) => planTextBox({ at: t.at, size: t.height, text: t.text, anchor: 'middle', rotation: t.rotation ?? 0 }).some((p) => !pointInPolygon(p, r.polygon)));
        expect(out.map((t) => t.text), `${k}: ${r.name}`).toEqual([]);
      }
    }
  });

  it.each(LEVELS)('%s: no text lies on another text, a symbol or the opening of a stair, at 1/50 and 1/100', (level) => {
    for (const k of [1, 2] as const) {
      const d = whole(level, k);
      const boxes = of(d, 'text').map((t) => ({ name: t.text, ring: planTextBox({ at: t.at, size: t.height, text: t.text, anchor: t.align === 'center' ? 'middle' : 'start', rotation: t.rotation ?? 0 }) }));
      const symbols = of(d, 'insert').filter((i) => i.layer === E.light || i.layer === E.outline).map((i) => ({ name: i.block, ring: corners(i) }));
      const wells = of(d, 'polyline', PLAN_LAYER.stair).filter((p) => p.closed && !p.dashed).map((p) => ({ name: 'well', ring: p.points }));
      const clashes: string[] = [];
      boxes.forEach((a, i) => {
        for (const b of [...boxes.slice(i + 1), ...symbols, ...(a.name.includes('MERDİVEN') || a.name.includes('BOŞLUĞU') ? [] : wells)]) if (overlap(a.ring, b.ring)) clashes.push(`${k}: ${a.name} / ${b.name}`);
      });
      expect(clashes).toEqual([]);
    }
  });
});

function corners(i: Of<'insert'>): PlanPoint[] {
  const c = Math.cos(i.rotation), s = Math.sin(i.rotation);
  return ([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const).map(([x, y]) => { const u = x * i.scale[0], v = y * i.scale[1]; return [i.at[0] + u * c - v * s, i.at[1] + u * s + v * c]; });
}
/** Separating axes of two convex rings; touching is no overlap. */
function overlap(a: readonly PlanPoint[], b: readonly PlanPoint[]): boolean {
  for (const ring of [a, b]) for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!, q = ring[(i + 1) % ring.length]!, n = [q[1] - p[1], p[0] - q[0]];
    const span = (r: readonly PlanPoint[]) => { const v = r.map((x) => x[0] * n[0]! + x[1] * n[1]!); return [Math.min(...v), Math.max(...v)] as const; };
    const [a0, a1] = span(a), [b0, b1] = span(b);
    const slack = 0.5 * Math.hypot(n[0]!, n[1]!);
    if (a1 <= b0 + slack || b1 <= a0 + slack) return false;
  }
  return true;
}

describe('what the sheet shows of a room', () => {
  it('Çalışma, without any symmetry: area, spot, slot and skylight at coordinates written by hand, on either level', () => {
    // The room's corner is 6.60 m under the home's top-left corner on the ground floor and 0.70 m lower below that of the upper one.
    const byHand = (h: ReturnType<typeof ceilingHome>, level: string) => {
      const d = homeCeilingDrawing(h.input, h.rooms, level, { sheet: true });
      const top = 7300;
      expect(d.rooms.find((r) => r.spaceId === 'calisma')!.polygon.map(at)).toEqual([[0, 7300], [5000, 7300], [5000, 9300], [2200, 9300], [2200, 11800], [0, 11800]]);
      const inRoom = (p: PlanPoint) => p[1] > top && p[0] < 5000;
      expect(of(d, 'polyline', E.outline).filter((p) => inRoom(p.points[0]!) && p.points.length === 4 && p.points[0]![0] > 3000).map((p) => p.points.map(at).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)))
        .toEqual([[[3100, 7700], [3100, 8600], [4300, 7700], [4300, 8600]]]);
      expect(of(d, 'polyline', E.outline).filter((p) => inRoom(p.points[0]!) && p.closed && p.points[0]![0] < 2200).map((p) => p.points.map(at).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)))
        .toEqual([[[750, 8100], [750, 8700], [1650, 8100], [1650, 8700]]]);
      expect(texts(d).filter((t) => t === '90/60')).toHaveLength(1);
      expect(of(d, 'insert', E.light).filter((i) => inRoom(i.at)).map((i) => [i.block, at(i.at), i.scale.map(mm)])).toEqual([['TAVAN_SPOT', [600, 10900], [200, 200]]]);
      expect(of(d, 'polyline', E.led).filter((p) => inRoom(p.points[0]!)).map((p) => [p.points.map(at).sort((a, b) => a[1]! - b[1]!), p.linetype])).toEqual([[[[1500, 9900], [1500, 11300]], undefined]]);
    };
    byHand(ceilingHome(), 'zemin');
    byHand(ceilingHome({ edit: (r) => (r.id === 'calisma' ? { ...r, level: 'kat1' } : r) }), 'kat1');
  });

  it('lies on the floor plan: the same frame, room outlines and walls', () => {
    const h = ceilingHome();
    for (const level of LEVELS) {
      const ceiling = homeCeilingDrawing(h.input, h.rooms, level), floor = homePlanDrawing(h.input, level);
      expect(ceiling.angle).toBe(floor.angle);
      expect(ceiling.origin).toEqual(floor.origin);
      expect(of(ceiling, 'polyline', PLAN_LAYER.roomOutline)).toEqual(of(floor, 'polyline', PLAN_LAYER.roomOutline));
      // The net area is without the partition of the design; the sheet does not print it.
      const shown = (d: PlanDrawing) => d.rooms.map(({ netArea: _, ...room }) => room);
      expect(shown(ceiling)).toEqual(shown(floor));
      expect(ceiling.levelMarks).toEqual(floor.levelMarks);
    }
    const plain = homeCeilingDrawing(h.input, { ...h.rooms, rooms: h.rooms.rooms.map((r) => ({ ...r, designId: null, scene: null })) }, 'zemin', { sheet: true });
    for (const layer of [PLAN_LAYER.wall, PLAN_LAYER.wallHatch, PLAN_LAYER.window]) expect(plain.entities.filter((e) => e.layer === layer)).toEqual(homePlanDrawing(h.input, 'zemin').entities.filter((e) => e.layer === layer));
  });

  it('the walls of the design are drawn: a partition cut, a hanging wall dashed', () => {
    const walls = (d: PlanDrawing, dashed: boolean) => of(d, 'polyline', PLAN_LAYER.wall).filter((p) => p.closed && Boolean(p.dashed) === dashed).length;
    const h = ceilingHome({ only: ['salon'] });
    const floor = homePlanDrawing(h.input, 'zemin');
    expect([walls(floor, false), walls(floor, true)]).toEqual([0, 0]);
    expect([walls(only('salon'), false), walls(only('salon'), true)]).toEqual([1, 1]);
  });

  it('doors are two ticks, windows keep their symbol, and neither has a size', () => {
    const d = whole('zemin');
    expect(of(d, 'line', PLAN_LAYER.door)).toHaveLength(6);
    expect(of(d, 'insert', PLAN_LAYER.window)).toHaveLength(1);
    expect(of(d, 'insert', PLAN_LAYER.door)).toEqual([]);
    expect([...of(d, 'text', PLAN_LAYER.doorText), ...of(d, 'text', PLAN_LAYER.windowText)]).toEqual([]);
    expect(texts(d).some((t) => t.includes('m²'))).toBe(false);
    expect(of(d, 'dimension')).toEqual([]);
  });

  it('a stair opening is an outline with both diagonals and its words below, and a dashed outline above', () => {
    const below = whole('zemin'), above = whole('kat1');
    const solid = of(below, 'polyline', PLAN_LAYER.stair);
    expect(solid.map((p) => [p.closed, Boolean(p.dashed), p.points.length])).toEqual([[true, false, 4]]);
    // Two diagonals, each broken by the words.
    expect(of(below, 'line', PLAN_LAYER.stair)).toHaveLength(4);
    expect(of(below, 'text', PLAN_LAYER.stair).map((t) => t.text).join(' ')).toBe('MERDİVEN BOŞLUĞU');
    expect(of(above, 'polyline', PLAN_LAYER.stair).map((p) => [p.closed, p.dashed, p.points.map(at).sort()])).toEqual([[true, true, solid[0]!.points.map(at).sort()]]);
    expect(of(above, 'line', PLAN_LAYER.stair)).toEqual([]);
  });

  /** The words of the opening in the floor, their boxes, and its row in the legend. */
  const floorOpening = (d: PlanDrawing) => {
    const words = of(d, 'text', PLAN_LAYER.stair);
    return {
      text: words.map((t) => t.text).join(' '), ring: of(d, 'polyline', PLAN_LAYER.stair)[0]?.points ?? [],
      boxes: words.map((t) => planTextBox({ at: t.at, size: t.height, text: t.text, anchor: 'middle', rotation: t.rotation ?? 0 })),
      legend: d.symbolLegend.filter((r) => r.text === 'Merdiven boşluğu (döşeme)'),
    };
  };
  const upstairs = (o: { k: 1 | 2; sheet?: boolean; bare?: boolean; width?: number }) => {
    // `bare`: Yemek with a flat ceiling and nothing on it, so that only its name and height take room.
    const h = ceilingHome({ only: ['hol', 'yemek'], edit: (r) => (o.bare && r.id === 'yemek' ? { ...r, document: {}, zones: [], items: [] } : r) });
    if (o.width) for (const c of h.input.connections) (c as { params: { width: number } }).params = { ...(c as { params: { width: number } }).params, width: o.width };
    return homeCeilingDrawing(h.input, h.rooms, 'kat1', { sheet: o.sheet ?? true, annotationScale: o.k });
  };

  it.each([
    ['on two lines at 1/50', { k: 1, bare: true }, 2],
    ['in the DXF', { k: 1, bare: true, sheet: false }, 2],
    ['on three lines at 1/100 in a wide opening', { k: 2, bare: true, width: 1.3 }, 3],
  ] as const)('the opening in the floor above says what it is, in the opening: %s', (_name, o, lines) => {
    const own = floorOpening(upstairs(o));
    expect(own.text).toBe('MERDİVEN BOŞLUĞU (döşeme)');
    expect(own.boxes).toHaveLength(lines);
    expect(own.boxes.flat().every((p) => pointInPolygon(p, own.ring))).toBe(true);
    expect(own.legend).toEqual([]);
  });

  it('where the words have no place in the opening, the legend says it, and only then', () => {
    const d = upstairs({ k: 2 }), own = floorOpening(d);
    expect(own.text).toBe('');
    expect(own.legend).toHaveLength(1);
    expect(own.legend[0]).toMatchObject({ quantity: '', symbol: [{ layer: PLAN_LAYER.stair, dashed: true }] });
    for (const k of [1, 2] as const) for (const level of LEVELS) {
      const all = floorOpening(whole(level, k));
      if (level === 'zemin') expect(all.legend).toEqual([]);
      else expect([all.text === 'MERDİVEN BOŞLUĞU (döşeme)', all.legend.length === 1].filter(Boolean)).toHaveLength(1);
      // Never over a line of the ceiling.
      const borders = of(whole(level, k), 'polyline', E.outline).flatMap((b) => b.points.slice(b.closed ? 0 : 1).map((q, i) => (b.closed ? [q, b.points[(i + 1) % b.points.length]!] : [b.points[i]!, q])));
      if (level === 'kat1') for (const box of all.boxes) expect(borders.filter((b) => overlap(box, b))).toEqual([]);
    }
  });

  it('a gallery void leaves the lower sheet as it is and is dashed on the upper one, in each room it opens into', () => {
    const tall = ceilingHome({ only: ['salon', 'yemek', 'yatak'], edit: (r) => (r.id === 'salon' ? { ...r, height: 5.6 } : r) });
    expect(homePlan(tall.input, 'kat1').voids.length).toBeGreaterThan(0);
    const below = homeCeilingDrawing(tall.input, tall.rooms, 'zemin'), above = homeCeilingDrawing(tall.input, tall.rooms, 'kat1');
    expect(heights(below)).toEqual(['h=5,25', 'h=5,40', 'h=5,60']);
    expect(texts(below)).not.toContain('BOŞLUK');
    expect(texts(above).filter((t) => t === 'BOŞLUK')).toHaveLength(2);
    expect(of(above, 'polyline', PLAN_LAYER.stair).every((p) => p.dashed)).toBe(true);
  });

  it('the hidden LED is dash-dot, one line on each wall of the cove, with the lengths of its strips', () => {
    const h = ceilingHome().rooms.rooms.find((r) => r.spaceId === 'salon')!;
    const cove = designOf(effectiveRoom(h.document!, h.scene!)).lightLines.find((l) => l.type === 'COVE')!;
    const lines = of(only('salon'), 'polyline', E.led);
    expect(lines.map((l) => l.linetype)).toEqual(['dashdot', 'dashdot', 'dashdot', 'dashdot']);
    const drawn = lines.map((l) => Math.hypot(l.points[1]![0] - l.points[0]![0], l.points[1]![1] - l.points[0]![1]));
    expect(drawn.map(mm).sort()).toEqual(cove.runs.map((r) => mm((r.box.s[1] - r.box.s[0]) * 1000)).sort());
    // 0.40 m from the wall: inside the lip (0.30 to 0.45 m).
    const inset = cove.runs[0]!.box.d.reduce((s, v) => s + v, 0) * 500;
    expect(inset).toBeGreaterThan(300);
    expect(inset).toBeLessThan(450);
    expect(lines.map((l) => mm(Math.min(...[l.points[0]!, l.points[1]!].map((p) => Math.min(p[0], p[1], 6000 - p[0], 4000 - p[1])))))).toEqual([1, 1, 1, 1].map(() => mm(inset)));
  });

  it('GENEL-28: a hidden LED between two steps is drawn where it is, beside the one of the lip, and counts in the legend', () => {
    const profile = [{ run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0, drop: 0.05 }, { run: 0.15, drop: 0.05 }, { run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0.1, drop: 0.2, thickness: 0.05 }];
    const home = (zones: object[]) => ceilingHome({ only: ['salon'], edit: (r) => ({ ...r, document: { ...r.document, ceilingFrame: { width: 0.65, elevation: 0.2, profile } }, zones: zones as never }) });
    const cove = { id: 'cove', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } };
    const drawn = (zones: object[]) => {
      const h = home(zones), d = homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true });
      const leds = of(d, 'polyline', E.led);
      return { leds, insets: leds.map((l) => mm(Math.min(...l.points.map((p) => Math.min(p[0], p[1], 6000 - p[0], 4000 - p[1]))))), legend: d.symbolLegend.map((r) => r.quantity) };
    };
    const one = drawn([{ ...cove, id: 'between', gap: 1 }]);
    expect(one.leds.map((l) => l.linetype)).toEqual(['dashdot', 'dashdot', 'dashdot', 'dashdot']);
    // 0.342 m from the wall: against the side of the inner step, which begins 0.35 m in.
    expect(one.insets).toEqual([342, 342, 342, 342]);
    const both = drawn([cove, { ...cove, id: 'between', gap: 1 }]);
    expect([...new Set(both.insets)]).toHaveLength(2);
    expect(both.leds).toHaveLength(8);
    // 2 x (5.3 + 3.3) m.
    expect(one.legend.some((q) => q.includes('17,20'))).toBe(true);
  });

  it('a shadow gap at the ceiling is drawn 1 mm on paper inside the wall line, one at the floor not at all', () => {
    const line = (k: 1 | 2) => of(only('yemek', k), 'polyline', E.led);
    expect(line(1).map((l) => [l.linetype, l.points.map(at)])).toEqual([['dashdot', [[500, 50], [3500, 50]]]]);
    expect(line(2)[0]!.points.map(at)).toEqual([[500, 100], [3500, 100]]);
    const floor = ceilingHome({ only: ['yemek'], edit: (r) => ({ ...r, zones: [{ ...r.zones![0]!, host: { kind: 'WALL', wallId: 'yemek-w0', from: 0.5, to: 3.5, edge: 'FLOOR' } } as DesignZone] }) });
    expect(of(homeCeilingDrawing(floor.input, floor.rooms, 'kat1', { sheet: true }), 'polyline', E.led)).toEqual([]);
  });

  it('a visible LED is a broad line, on paper 0.7 mm at both scales, so it is no border without its colour', () => {
    const line = (k: 1 | 2) => of(only('cati', k), 'polyline', E.led).map((l) => [l.width, l.linetype]);
    expect([line(1), line(2)]).toEqual([[[35, undefined]], [[70, undefined]]]);
    expect(of(only('salon'), 'polyline', E.led).map((l) => l.width)).toEqual([undefined, undefined, undefined, undefined]);
    expect(only('cati').symbolLegend!.find((r) => r.text.startsWith('Görünür LED'))!.symbol).toEqual([expect.objectContaining({ width: 35 })]);
  });

  it('a hidden LED shorter than its pattern is solid between two end ticks', () => {
    const short = ceilingHome({ only: ['yemek'], edit: (r) => ({ ...r, zones: [{ ...r.zones![0]!, host: { kind: 'WALL', wallId: 'yemek-w0', from: 0.5, to: 0.8, edge: 'CEILING' } } as DesignZone] }) });
    const d = homeCeilingDrawing(short.input, short.rooms, 'kat1', { sheet: true });
    expect(of(d, 'polyline', E.led).map((l) => [l.linetype, l.points.map(at)])).toEqual([[undefined, [[500, 50], [800, 50]]]]);
    expect(of(d, 'line', E.led).map((l) => [mm(l.a[0]), mm(l.b[0])])).toEqual([[500, 500], [800, 800]]);
  });

  it('a skylight has both diagonals and its size', () => {
    const d = only('cati');
    expect(texts(d)).toContain('120/80');
    const outline = of(d, 'polyline', E.outline).find((p) => p.points.some((q) => mm(q[0]) === 1100 && mm(q[1]) === 1600))!;
    expect(outline.points.map(at).sort()).toEqual([[1100, 1600], [1100, 2400], [2300, 1600], [2300, 2400]]);
    expect(of(d, 'line', E.outline).filter((l) => mm(Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1])) === mm(Math.hypot(1200, 800)))).toHaveLength(2);
  });

  it('each slope has an arrow to its low side', () => {
    /** The heads of the arrows: two short lines that meet in the tip. */
    const tips = (id: CeilingRoomId) => of(only(id), 'polyline', E.outline).filter(({ closed, points: [a, b, c, ...more] }) => !closed && c && more.length === 0 && Math.hypot(b![0] - a![0], b![1] - a![1]) < 200).map((p) => p.points[1]!);
    expect(tips('ebeveyn')).toHaveLength(4);
    expect(tips('mutfak')).toHaveLength(4);
    expect(tips('koridor')).toHaveLength(1);
    expect(tips('salon')).toHaveLength(0);
    const shaft = of(only('koridor'), 'line', E.outline)[0]!;
    // Koridor falls to the right.
    expect(shaft.b[0]).toBeGreaterThan(shaft.a[0] + 100);
    expect(mm(shaft.b[1])).toBe(mm(shaft.a[1]));
  });

  it('a raised floor keeps its dashed outline and its mark', () => {
    const d = only('yatak');
    // The mark counts from ±0,00 on the ground floor, as on the floor plan.
    expect(texts(d)).toContain('+3,15');
    expect(of(d, 'polyline', PLAN_LAYER.raisedFloor).map((p) => p.dashed)).toEqual([true]);
  });

  it('a ceiling zone is a dashed outline without a name', () => {
    const h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, zones: [{ id: 'cz', kind: 'CEILING_ZONE', name: 'Ahşap', polygon: [[2.5, 0.2], [3.8, 0.2], [3.8, 1.2], [2.5, 1.2]], finish: { key: 'ceiling/oak' } } as unknown as DesignZone] }) });
    const d = homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true });
    expect(of(d, 'polyline', E.outline).map((p) => [p.closed, p.dashed])).toEqual([[true, true]]);
    expect(texts(d).some((t) => t.includes('Ahşap'))).toBe(false);
    expect(d.symbolLegend!.map((r) => r.text)).toContain('Tavan kaplaması sınırı');
  });

  it('an outdoor space has its outline, its name and its floor, and a note says what hangs there', () => {
    const outdoor = (change: Partial<Parameters<NonNullable<NonNullable<Parameters<typeof ceilingHome>[0]>['edit']>>[0]> = {}, roomType: string | null = null) => {
      const h = ceilingHome({ only: ['hol', 'koridor'], edit: (r) => (r.id === 'koridor' ? { ...r, ...change } : r) });
      h.input = { ...h.input, spaces: h.input.spaces.map((s) => (s.id === 'koridor' ? { ...s, ...(roomType ? { roomType } : { kind: 'OUTDOOR' }) } : s)) };
      return homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true });
    };
    const OPEN = 'Açık alan, tavanı çizilmedi';
    const d = outdoor();
    expect(heights(d)).toEqual(['h=2,60']);
    expect(texts(d)).toContain('Koridor');
    expect(of(d, 'insert', E.light).map((i) => i.block)).toEqual(['TAVAN_PLAFONYER_M']);
    // The invisible scanned light of Koridor is not in 3D either.
    expect(note(d, OPEN)).toEqual([`${OPEN}: Z-02 Koridor, 1 tavan ürünü, 1 asma tavan.`]);
    for (const roomType of ['OUTDOOR', 'TERRACE', 'GARDEN']) expect(note(outdoor({}, roomType), OPEN)).toHaveLength(1);

    const [spot, vent] = [ceilingItem('p-spot', 1, 1, 0.1, 0.1), ceilingItem('p-vent', 2, 1, 0.1, 0.1)];
    expect(note(outdoor({ document: {}, items: [spot, vent] }), OPEN)).toEqual([`${OPEN}: Z-02 Koridor, 2 tavan ürünü.`]);
    const lamp = (id: string, visible: boolean) => ({ id, category: 'lighting.ceiling', anchor: 'CEILING', width: 0.3, depth: 0.3, height: 0.1, position: { x: 1, y: 2.4, z: 1 }, rotationY: 0, visible });
    expect(note(outdoor({ document: { capturedObjects: [lamp('a', true), lamp('b', false), lamp('c', true)], ceilingFrame: { width: 0.3, elevation: 0.1 } }, items: [], edits: [{ capturedId: 'c', hidden: true }] }), OPEN))
      .toEqual([`${OPEN}: Z-02 Koridor, 1 mevcut aydınlatma, 1 tavan çerçevesi.`]);
    // Nothing hangs there: nothing to say.
    expect(note(outdoor({ document: {}, items: [] }), OPEN)).toEqual([]);

    // Its raised floor and a hanging wall are drawn as in a room, the wall with its height and its row in the legend.
    const beam = { id: 'beam', kind: 'WALL', shape: 'RECT', x: 2, z: 1, width: 1.4, depth: 0.12, rotationY: 0, drop: 0.3 };
    const open = outdoor({ document: { structures: [beam], raisedAreas: [{ id: 'deck', x: 0, z: 0, width: 1, depth: 1, elevation: 0.15 }] }, items: [] });
    expect(of(open, 'polyline', PLAN_LAYER.raisedFloor)).toHaveLength(1);
    expect(texts(open)).toContain('+0,15');
    expect(heights(open)).toEqual(['h=2,30', 'h=2,60']);
    expect(open.symbolLegend!.map((r) => `${r.text}: ${r.quantity}`)).toContain('Sarkan duvar (h: alt kotu): 1');
  });

  it('a designed wall that the engine refuses is named, a hanging one and one to the floor', () => {
    const refused = (zones: object[], document = {}) => { const h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, document, zones: zones.map((z, i) => ({ id: `n${i}`, kind: 'NEW_WALL', z: 1, width: 1, depth: 0.1, rotationY: 0, ...z })) as unknown as DesignZone[] }) }); return note(homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true }), 'Çizilmeyen'); };
    const column = { structures: [{ id: 'c', kind: 'COLUMN', shape: 'RECT', x: 2, z: 1, width: 0.3, depth: 0.3, rotationY: 0 }] };
    expect(refused([{ x: 2, drop: 0.35 }], column)).toEqual(['Çizilmeyen öğe: Z-01 Hol, 1 sarkan duvar.']);
    expect(refused([{ x: 2 }, { x: 9, drop: 0.35 }, { x: 8, drop: 0.35 }], column)).toEqual(['Çizilmeyen öğe: Z-01 Hol, 1 bölme duvar, 2 sarkan duvar.']);
  });

  it('a hanging wall that the 3D ceiling hides is not drawn; one that shows in part is', () => {
    const lowered = (areas: object[]) => ceilingHome({ only: ['mutfak'], edit: (r) => ({ ...r, document: { ...r.document, ceilingAreas: areas } }) });
    const dashed = (h: ReturnType<typeof ceilingHome>) => { const d = homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true }); return [of(d, 'polyline', PLAN_LAYER.wall).filter((p) => p.dashed).length, heights(d)]; };
    expect(dashed(lowered([{ id: 'deep', x: 0, z: 1.5, width: 3.5, depth: 1.5, elevation: 0.3 }]))).toEqual([0, ['h=2,40', 'h=2,70']]);
    expect(dashed(lowered([{ id: 'half', x: 0, z: 1.5, width: 1, depth: 1.5, elevation: 0.3 }]))).toEqual([1, ['h=2,40', 'h=2,40', 'h=2,70']]);
    // A frame without an open centre is not built in 3D, so it hides nothing.
    const wide = ceilingHome({ only: ['mutfak'], edit: (r) => ({ ...r, document: { ...r.document, ceilingAreas: [], ceilingFrame: { width: 1.6, elevation: 0.3 } } }) });
    expect(dashed(wide)).toEqual([1, ['h=2,40', 'h=2,70']]);
  });
});

describe('the lights', () => {
  const blocks = (id: CeilingRoomId) => of(only(id), 'insert').filter((i) => i.block.startsWith('TAVAN')).map((i) => [i.block, i.layer]);

  it('the symbol follows the category, then the fixture type', () => {
    const h = ceilingHome({ only: ['salon'], edit: (r) => ({ ...r, document: {}, zones: [], edits: [], items: ['p-chandelier', 'p-pendant', 'p-flush', 'p-spot', 'p-track', 'p-fan', 'p-panel', 'p-linear', 'p-odd', 'p-vent', 'external:lamp'].map((p, i) => ceilingItem(p, 0.5 + i * 0.5, 1, 0.3, 0.3)) }) });
    const d = homeCeilingDrawing(h.input, h.rooms, 'zemin');
    expect(of(d, 'insert').filter((i) => i.block.startsWith('TAVAN')).map((i) => i.block)).toEqual([
      'TAVAN_AVIZE', 'TAVAN_SARKIT', 'TAVAN_PLAFONYER', 'TAVAN_SPOT', 'TAVAN_RAYSPOT', 'TAVAN_VANTILATOR', 'TAVAN_PANEL', 'TAVAN_LINEER', 'TAVAN_AYDINLATMA', 'TAVAN_URUN', 'TAVAN_URUN',
    ]);
    const names = d.blocks.map((b) => b.name);
    for (const i of of(d, 'insert')) expect(names).toContain(i.block);
  });

  it('the symbol has the size and the turn of the product, and at least 2.5 mm on paper', () => {
    expect(of(only('mutfak'), 'insert', E.light).map((i) => i.scale.map(mm))).toEqual([[1200, 125]]);
    expect(of(only('mutfak', 2), 'insert', E.light).map((i) => i.scale.map(mm))).toEqual([[1200, 250]]);
    // Mutfak lies a quarter turn in the home, so the light along the room's wall runs down the page.
    expect(Math.abs(Math.sin(of(only('mutfak'), 'insert', E.light)[0]!.rotation))).toBeCloseTo(1, 9);
    const h = ceilingHome({ only: ['koridor'], edit: (r) => ({ ...r, document: {}, items: [ceilingItem('p-linear', 2, 1, 1, 0.2, { rotationY: Math.PI / 6 })] }) });
    // A positive yaw turns counter-clockwise from above, and the page's y runs down.
    expect(of(homeCeilingDrawing(h.input, h.rooms, 'zemin'), 'insert', E.light)[0]!.rotation).toBeCloseTo(-Math.PI / 6, 9);
  });

  it('a scanned light is dashed with an M; one that the design replaces or hides, or that 3D does not show, is not drawn', () => {
    expect(blocks('hol')).toEqual([['TAVAN_PLAFONYER_M', E.light]]);
    expect(texts(only('hol'))).toContain('M');
    expect(only('hol').blocks.find((b) => b.name === 'TAVAN_PLAFONYER_M')!.entities.every((e) => 'dashed' in e && e.dashed === true)).toBe(true);
    // The floor lamp that replaced the scanned chandelier is not on the ceiling; `itemIds` has it.
    expect(blocks('salon')).toEqual([['TAVAN_AVIZE', E.light]]);
    expect(blocks('koridor')).toEqual([['TAVAN_RAYSPOT', E.light]]);
    expect(blocks('yatak')).toEqual([['TAVAN_PLAFONYER', E.light]]);
  });

  it('a product that is not a light is a plain outline on the ceiling layer, an off-platform one with its size', () => {
    expect(blocks('mutfak')).toEqual([['TAVAN_LINEER', E.light], ['TAVAN_URUN', E.outline]]);
    expect(blocks('cati').filter(([b]) => b === 'TAVAN_URUN')).toEqual([['TAVAN_URUN', E.outline]]);
    expect(texts(only('cati'))).toContain('40/30');
    expect(texts(only('mutfak'))).not.toContain('15/15');
  });

  it('the legend lists what is on the sheet, with pieces or metres', () => {
    const rows = (d: PlanDrawing) => d.symbolLegend!.map((r) => `${r.text}: ${r.quantity}`);
    expect(rows(only('salon'))).toEqual(['Tavan kotu sınırı: ', 'Sarkan duvar (h: alt kotu): 1', 'Gizli LED: 17,60 m', 'Avize: 1']);
    expect(rows(only('cati'))).toEqual(['Tavan kotu sınırı: ', 'Çatı penceresi (cm): 1', 'Görünür LED (kanal, duvar yıkama): 1,60 m', 'Spot: 2', 'Tavan ürünü (tür belirsiz): 1']);
    expect(rows(only('hol'))).toEqual(['Plafonyer (mevcut): 1']);
    expect(rows(only('ebeveyn'))).toEqual(['Tavan kotu sınırı: ', 'Eğim (ok alçak yönü gösterir): ', 'Tavan vantilatörü: 1']);
    expect(rows(only('mutfak'))).toContain('Tavan ürünü (aydınlatma değil): 1');
  });

  it('in the DXF drawing the legend stands right of the plan and adds no block', () => {
    const d = whole('zemin', 1, false), forSheet = whole('zemin');
    expect(texts(d)).toContain('TAVAN LEJANDI');
    expect(texts(forSheet)).not.toContain('TAVAN LEJANDI');
    expect(of(d, 'insert').filter((i) => i.block.startsWith('TAVAN'))).toHaveLength(of(forSheet, 'insert').filter((i) => i.block.startsWith('TAVAN')).length);
    const right = Math.max(...d.rooms.flatMap((r) => r.polygon.map((p) => p[0])));
    expect(of(d, 'text').find((t) => t.text === 'TAVAN LEJANDI')!.at[0]).toBeGreaterThan(right);
  });
});

describe('the notes', () => {
  it('say what the sheet is, how heights count, and everything that is left out', () => {
    expect(note(whole('zemin'), 'Tavan planı:')).toEqual(['Tavan planı: yukarıdan bakış, kat planı ile aynı yönde (aynalanmamış).']);
    expect(note(whole('zemin'), 'h:')).toHaveLength(1);
    expect(note(whole('zemin'), 'Çizilmeyen öğe')).toEqual(['Çizilmeyen öğe: Z-01 Salon, 1 ışık hattı.']);
    expect(note(whole('zemin'), 'Tavan ölçüleri tutarsız')).toEqual([expect.stringMatching(/^Tavan ölçüleri tutarsız, yerinde kontrol edin: Z-\d\d Giriş\.$/)]);
    expect(note(whole('zemin'), 'Tasarımı olmayan oda')).toEqual([expect.stringMatching(/: Z-\d\d Giriş\.$/)]);
    expect(note(whole('zemin'), 'Başka bir ürüne bağlı tavan ürünü')).toEqual([expect.stringMatching(/: Z-\d\d Banyo, 1\.$/)]);
    expect(note(whole('kat1'), 'Katalogda artık bulunmayan tavan ürünü')).toEqual([expect.stringMatching(/: 1-\d\d Yatak odası, 2\.$/)]);
    expect(note(whole('kat1'), 'Çizilmeyen')).toEqual([]);
    expect(note(whole('kat1'), 'Tavan ölçüleri tutarsız')).toEqual([]);
  });

  it('leave out the door swing, the furniture and the opening sizes', () => {
    for (const d of [whole('zemin'), whole('kat1')]) expect(d.notes.some((n) => /Kapı açılımı|Mobilya|Ölçü yazıları/.test(n))).toBe(false);
  });

  it('the home itself, without designs, names no room without a design', () => {
    const h = ceilingHome();
    const d = homeCeilingDrawing(h.input, { ...h.rooms, rooms: h.rooms.rooms.map((r) => ({ ...r, designId: null, scene: null })) }, 'zemin');
    expect(note(d, 'Tasarımı olmayan oda')).toEqual([]);
  });

  it('a level without any design is named while another level has one, an open space too', () => {
    const h = ceilingHome();
    const rooms = h.rooms.rooms.map((r) => (r.spaceId === 'salon' ? r : { ...r, designId: null, scene: null }));
    h.input = { ...h.input, spaces: h.input.spaces.map((s) => (s.id === 'cati' ? { ...s, kind: 'OUTDOOR' } : s)) };
    const [text] = note(homeCeilingDrawing(h.input, { ...h.rooms, rooms }, 'kat1'), 'Tasarımı olmayan oda');
    for (const name of ['Çatı odası', 'Ebeveyn', 'Yemek', 'Yatak odası']) expect(text).toContain(name);
  });

  it('a conflict of a floor finish is not named', () => {
    const h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, zones: [
      { id: 'f', kind: 'FLOOR_ZONE', polygon: [[3, 1], [9, 1], [9, 2]], finish: { key: 'floor/oak' } }, { id: 'c', kind: 'CEILING_ZONE', polygon: [[3, 1], [9, 1], [9, 2]], finish: { key: 'ceiling/oak' } },
    ] as unknown as DesignZone[] }) });
    expect(note(homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true }), 'Çizilmeyen')).toEqual(['Çizilmeyen öğe: Z-01 Hol, 1 tavan kaplaması.']);
  });
});

describe('labels that do not fit', () => {
  const band = (width: number, k: 1 | 2 = 1, height = 2.6) => {
    const h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, height, document: { ceilingAreas: [{ id: 'band', x: 0.6, z: 0, width, depth: 2.4, elevation: 0.12 }] } }) });
    return homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true, annotationScale: k });
  };
  it('a narrow band gets a leader that ends in a dot inside it', () => {
    const d = band(0.08);
    // The band parts the main ceiling in two.
    expect(heights(d)).toEqual(['h=2,48', 'h=2,60', 'h=2,60']);
    const [leader] = of(d, 'line', E.text), [dot] = of(d, 'hatch', E.text);
    // Hol lies a half turn in the home: the band from 0.60 to 0.68 m is 3.32 to 3.40 m from the left.
    expect(leader!.a[0]).toBeGreaterThan(3320);
    expect(leader!.a[0]).toBeLessThan(3400);
    expect(pointInPolygon(leader!.a, dot!.loops[0]!)).toBe(true);
    const label = of(d, 'text').find((t) => t.text === 'h=2,48')!;
    expect(label.height).toBe(125);
    expect(Math.abs(label.at[0] - 3360)).toBeLessThan(1000 + 700);
  });

  it('without room beside it, a key letter, with the height in the notes', () => {
    // Fifteen bands of 0.08 m, 0.16 m apart, in a room of 4.0 by 2.4 m at 1/100: no label fits between them.
    const areas = Array.from({ length: 15 }, (_, i) => ({ id: `b${i}`, x: 0.1 + i * 0.25, z: 0, width: 0.09, depth: 2.4, elevation: 0.1 + i * 0.01 }));
    const h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, height: 2.8, document: { ceilingAreas: areas } }) });
    const d = homeCeilingDrawing(h.input, h.rooms, 'zemin', { sheet: true, annotationScale: 2 });
    const keys = note(d, 'Tavan kotu ');
    expect(keys.length).toBeGreaterThan(0);
    const letters = keys.map((n) => /^Tavan kotu ([a-z]+): Z-01 Hol h=\d,\d\d\.$/.exec(n)![1]!);
    expect(letters).toEqual(letters.map((_, i) => String.fromCharCode(97 + i)));
    for (const l of letters) expect(texts(d).filter((t) => t === l)).toHaveLength(1);
    // Every height is told once: the 15 bands, and the strips of the main ceiling beside them.
    for (let i = 0; i < 15; i++) expect(told(d).filter((t) => t === `h=${(2.7 - i * 0.01).toFixed(2).replace('.', ',')}`)).toHaveLength(1);
  });
});

describe('a sheet that cannot be made', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const failure = (rooms: (all: CeilingPlanRoom[]) => CeilingPlanRoom[], format = 'home-plan-rooms@1'): unknown => {
    const h = ceilingHome();
    try { homeCeilingDrawing(h.input, { ...h.rooms, format, rooms: rooms([...h.rooms.rooms]) }, 'zemin'); } catch (e) { return e instanceof CeilingPlanError ? [e.code, e.roomName] : e; }
    return null;
  };
  it.each<[string, unknown, (all: CeilingPlanRoom[]) => CeilingPlanRoom[], string?]>([
    ['another format', ['FORMAT', null], (all) => all, 'home-plan-rooms@2'],
    ['a placed room that is not in the answer', ['CHANGED', 'Mutfak'], (all) => all.filter((r) => r.spaceId !== 'mutfak')],
    ['a document that could not be read, also on another level', ['ROOM', 'Yemek'], (all) => all.map((r) => (r.spaceId === 'yemek' ? { ...r, invalid: 'DOCUMENT', document: null } : r))],
    ['a design that could not be read', ['ROOM', 'Salon'], (all) => all.map((r) => (r.spaceId === 'salon' ? { ...r, invalid: 'SCENE', scene: null } : r))],
    ['an outline that is not the home’s', ['CHANGED', 'Hol'], (all) => all.map((r) => (r.spaceId === 'hol' ? { ...r, document: { ...r.document!, floorPolygon: [[0, 0], [4.1, 0], [4.1, 2.4], [0, 2.4]] } } : r))],
    ['a room that the home does not have', ['CHANGED', null], (all) => [...all, { ...all[0]!, spaceId: 'new' }]],
  ])('%s', (_name, expected, rooms, format) => { expect(failure(rooms, format)).toEqual(expected); });

  it('a failure of the polygon library names the room and gives no drawing', () => {
    vi.spyOn(clip.default, 'difference').mockImplementation(() => { throw new Error('no result'); });
    expect(failure((all) => all)).toEqual(['DRAW', 'Salon']);
  });

  it('a room that is placed in the answer only, or in the home only: the home changed', () => {
    const h = ceilingHome({ only: ['hol', 'koridor'] });
    const unplaced = { ...h.input, spaces: h.input.spaces.map((s) => (s.id === 'koridor' ? { ...s, placed: false } : s)) };
    expect(() => homeCeilingDrawing(unplaced, h.rooms, 'zemin')).toThrow(expect.objectContaining({ code: 'CHANGED', roomName: 'Koridor' }));
  });

  it('an unplaced room is not needed: it is in the note, as on the floor plan', () => {
    const h = ceilingHome({ only: ['hol', 'koridor'] });
    h.input = { ...h.input, spaces: h.input.spaces.map((s) => (s.id === 'koridor' ? { ...s, placed: false } : s)) };
    const d = homeCeilingDrawing(h.input, { ...h.rooms, rooms: h.rooms.rooms.filter((r) => r.spaceId === 'hol') }, 'zemin');
    expect(d.notes.join(' ')).toContain('Planda yer almayan odalar: Koridor');
  });
});
