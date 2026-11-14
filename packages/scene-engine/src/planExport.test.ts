import { describe, expect, it } from 'vitest';
import type { RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { homePlan } from './homePlan';
import { areaTableToCsv, homeAreaTable } from './homeAreaTable';
import { homePlanDrawing, PLAN_LAYERS, type PlanDrawing } from './planDrawing';
import { planDrawingToDxf, planDxfFileName } from './planDxf';
import { PLAN_EXPORT_NOTICE } from './planCommon';
import { LEVELS, STRAIGHT, rect, space, stairConn } from './roomStairTestKit';

const ID = (n: string) => `3f6a9c1e-77b2-4d0a-9e51-${n.padEnd(12, '0')}`;
const SALON = ID('a1'), KITCHEN = ID('b2'), NISH = ID('c3'), LOOSE = ID('d4'), BAD = ID('e5'), UPPER = ID('f6');
const op = (o: Partial<RoomOpening> & { id: string }): RoomOpening =>
  ({ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...o }) as RoomOpening;
const column = { id: 'col-1', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 2, width: 0.4, depth: 0.4, rotationY: 0 } as RoomStructure;
const wall = { id: 'wall-1', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 } as RoomStructure;

function golden(): DollhouseInput {
  const spaces: DollhouseSpace[] = [
    space(SALON, 'L0', { room: { name: 'Salon', floorPolygon: rect(5, 4), structures: [column], openings: [
      op({ id: 'door-s', wallIndex: 1, offset: 1 }),
      op({ id: 'slide-s', wallIndex: 0, offset: 1, kind: 'SLIDING_DOOR', width: 1.8 }),
      op({ id: 'win-s', wallIndex: 2, offset: 1, type: 'WINDOW', kind: 'WINDOW', width: 1.2, height: 1.35, sillHeight: 0.9 }),
    ] } }),
    space(KITCHEN, 'L0', { x: 5.2, roomType: 'KITCHEN', room: { name: 'Mutfak', floorPolygon: rect(3, 4), openings: [op({ id: 'door-k', wallIndex: 3, offset: 2.1, swing: 'INWARD_RIGHT' })] } }),
    space(NISH, 'L0', { x: 0.5, z: 0.5, room: { name: 'Niş', floorPolygon: rect(1.5, 1.5) } }),
    space(LOOSE, 'L0', { placed: false, room: { name: 'Depo', floorPolygon: rect(2, 2) } }),
    space(BAD, 'L0', { room: { name: 'Bozuk', floorPolygon: rect(2, 2), invalid: true } }),
    space(UPPER, 'L1', { room: { name: 'Çalışma Odası', floorPolygon: rect(5, 4), structures: [wall] } }),
  ];
  return {
    levels: [{ ...LEVELS[0]!, name: 'Zemin' }, { ...LEVELS[1]!, name: 'Birinci kat' }],
    spaces,
    connections: [
      { id: 'c-door', spaceAId: SALON, spaceBId: KITCHEN, openingAId: 'door-s', openingBId: 'door-k', stale: false },
      { id: 'c-ent', spaceAId: SALON, spaceBId: null, openingAId: 'slide-s', openingBId: null, stale: false },
      stairConn(STRAIGHT, { id: 'c-stair', spaceAId: SALON, spaceBId: UPPER }),
    ],
  } as DollhouseInput;
}

type Rec = { type: string; g: [number, string][] };
function parseDxf(dxf: string): Map<string, Rec[]> {
  const lines = dxf.split('\n');
  const sections = new Map<string, Rec[]>();
  let cur: Rec[] | null = null, rec: Rec | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]), val = lines[i + 1]!;
    if (code === 0 && val === 'SECTION') { rec = { type: 'SECTION', g: [] }; continue; }
    if (rec?.type === 'SECTION' && code === 2) { cur = []; sections.set(val, cur); rec = null; continue; }
    if (code === 0) { if (val === 'ENDSEC' || val === 'EOF') { rec = null; continue; } rec = { type: val, g: [] }; cur?.push(rec); continue; }
    rec?.g.push([code, val]);
  }
  return sections;
}
const gv = (r: Rec, code: number) => r.g.find((x) => x[0] === code)?.[1];
const num = (r: Rec, code: number) => Number(gv(r, code));
const polyOf = (r: Rec): Vec2[] => { const pts: Vec2[] = []; r.g.forEach(([c, v], i) => { if (c === 10) pts.push([Number(v), Number(r.g[i + 1]![1])]); }); return pts; };
const areaOf = (p: readonly Vec2[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
const inside = (pt: Vec2, poly: readonly Vec2[]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i]!, b = poly[j]!; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };

describe('netArea', () => {
  it('leaves area as the polygon area and removes columns and standing walls from netArea', () => {
    const h = golden();
    const l0 = homePlan(h, 'L0'), l1 = homePlan(h, 'L1');
    const salon = l0.rooms.find((r) => r.spaceId === SALON)!;
    expect(salon.area).toBeCloseTo(20, 9);
    expect(salon.netArea).toBeCloseTo(20 - 0.16, 2);
    expect(l0.columns).toHaveLength(1);
    const upper = l1.rooms[0]!;
    expect(upper.area).toBeCloseTo(20, 9);
    expect(upper.netArea).toBeCloseTo(20 - 0.2, 2);
    expect(l0.rooms.find((r) => r.spaceId === KITCHEN)!.netArea).toBeCloseTo(12, 9);
  });
  it('does not count a hanging wall', () => {
    const h = golden();
    h.spaces.find((s) => s.id === UPPER)!.room.structures = [{ ...wall, drop: 0.3 }];
    expect(homePlan(h, 'L1').rooms[0]!.netArea).toBeCloseTo(20, 9);
  });
  it('carries swing, sill and height on PlanDoor', () => {
    const d = homePlan(golden(), 'L0').doors.find((x) => x.openingId === 'win-s')!;
    expect([d.swing, d.sillHeight, d.height]).toEqual(['NONE', 0.9, 1.35]);
  });
});

describe('homePlanDrawing', () => {
  const h = golden();
  const d0 = homePlanDrawing(h, 'L0', { homeName: 'Ev' });
  const d1 = homePlanDrawing(h, 'L1', { homeName: 'Ev' });
  const polys = (d: PlanDrawing) => d.entities.filter((e) => e.kind === 'polyline' && e.layer === 'A-SPACE-E-');

  it('draws every placed valid room once with its area; lists unplaced and invalid', () => {
    expect(polys(d0)).toHaveLength(3);
    for (const r of d0.rooms) {
      const mm = r.polygon.map((p) => [p[0] / 1000, p[1] / 1000] as Vec2);
      expect(areaOf(mm)).toBeCloseTo(r.area, 2);
    }
    expect(d0.rooms.map((r) => r.spaceId)).not.toContain(LOOSE);
    expect(d0.report.unplaced.map((u) => u.name).sort()).toEqual(['Bozuk', 'Depo']);
    expect(d0.notes.join('\n')).toContain('Planda yer almayan odalar: Bozuk (geçersiz), Depo (4,00 m²).');
  });
  it('draws overlapping rooms and lists them', () => {
    expect(d0.rooms.filter((r) => r.overlaps).map((r) => r.name).sort()).toEqual(['Niş', 'Salon']);
    expect(d0.notes.join('\n')).toContain('Üst üste binen odalar:');
  });
  it('carries the notice and numbers rooms stably', () => {
    expect(d0.notes.join(' ')).toContain('Tarama ile üretilmiş rölöve taslağı.');
    expect(PLAN_EXPORT_NOTICE).toContain('imzasız ve onaysızdır');
    expect(d0.notes.join(' ')).toContain('Alanlar tapu/iskan alanı değildir.');
    expect(d0.rooms.map((r) => r.number).sort()).toEqual(['Z-01', 'Z-02', 'Z-03']);
    expect(d1.rooms[0]!.number).toBe('1-01');
    expect(homePlanDrawing(h, 'L0').rooms.map((r) => [r.spaceId, r.number])).toEqual(d0.rooms.map((r) => [r.spaceId, r.number]));
  });
  it('draws one door symbol per connected pair, from B when A has no swing, and no arc for NONE', () => {
    const doors = d0.entities.filter((e) => e.kind === 'insert' && e.block === 'ROLOVE_DOOR');
    expect(doors).toHaveLength(1);
    const ins = doors[0]!;
    if (ins.kind !== 'insert') throw new Error();
    // B's door opens into the kitchen: the arc's midpoint lies in the kitchen.
    const k = d0.rooms.find((r) => r.spaceId === KITCHEN)!.polygon;
    const th = ins.rotation, sx = ins.scale[0], sy = ins.scale[1];
    const mid = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)];
    const p: Vec2 = [ins.at[0] + Math.cos(th) * mid[0]! * sx - Math.sin(th) * mid[1]! * sy, ins.at[1] + Math.sin(th) * mid[0]! * sx + Math.cos(th) * mid[1]! * sy];
    expect(inside(p, k)).toBe(true);
    const none = golden();
    none.spaces.find((s) => s.id === KITCHEN)!.room.openings = [op({ id: 'door-k', wallIndex: 3, offset: 2.1, swing: 'NONE' })];
    const dn = homePlanDrawing(none, 'L0');
    expect(dn.entities.some((e) => e.kind === 'insert' && e.block === 'ROLOVE_DOOR')).toBe(false);
    expect(dn.notes.join('\n')).toContain('Kapı açılımı belirsiz');
  });
  it('draws sliding and window blocks', () => {
    const blocks = d0.entities.flatMap((e) => (e.kind === 'insert' ? [e.block] : []));
    expect(blocks).toContain('ROLOVE_SLIDING');
    expect(blocks).toContain('ROLOVE_WINDOW');
    const texts = d0.entities.flatMap((e) => (e.kind === 'text' ? [e.text] : []));
    expect(texts).toContain('90/210');
    expect(texts).toContain('120/135/90');
  });
  it('draws outer wall lines only where no shared body or interior wall covers the edge', () => {
    const lines = d0.entities.filter((e) => e.kind === 'line' && e.layer === 'A-WALL--E-');
    expect(lines.length).toBeGreaterThan(0);
    expect(d0.entities.some((e) => e.kind === 'polyline' && e.layer === 'A-WALL--E-' && e.closed)).toBe(true);
    // The upper level has an interior wall and no shared body: its outer lines stop short of nothing, wall drawn as polygon.
    expect(d1.entities.some((e) => e.kind === 'hatch' && e.layer === 'A-WALL--H-')).toBe(true);
    const off = homePlanDrawing(h, 'L0', { outerWallThickness: 0.25 });
    expect(off.entities.some((e) => e.layer === 'A-WALLNME-')).toBe(true);
    expect(off.notes.join(' ')).toContain('Dış duvar kalınlığı tahminidir.');
  });
  it('uses one transform for all levels: the stair footprint matches', () => {
    const fp = (d: PlanDrawing) => d.entities.find((e) => e.kind === 'polyline' && e.layer === 'A-STAIR-E-' && e.closed && e.points.length === 4);
    const a = fp(d0), b = fp(d1);
    if (a?.kind !== 'polyline' || b?.kind !== 'polyline') throw new Error('stair footprint missing');
    a.points.forEach((p, i) => { expect(p[0]).toBeCloseTo(b.points[i]![0], 6); expect(p[1]).toBeCloseTo(b.points[i]![1], 6); });
    expect(d0.origin).toEqual(d1.origin);
  });
  it('marks levels relative to the entrance level', () => {
    const t = d1.entities.flatMap((e) => (e.kind === 'text' ? [e.text] : []));
    expect(t.some((x) => x.startsWith('+2,80'))).toBe(true);
    expect(d0.entities.flatMap((e) => (e.kind === 'text' ? [e.text] : [])).some((x) => x.startsWith('±0,00'))).toBe(true);
  });
});

describe('planDrawingToDxf', () => {
  const d = homePlanDrawing(golden(), 'L0', { homeName: 'Ev', outerWallThickness: 0.25 });
  const dxf = planDrawingToDxf(d);
  const sec = parseDxf(dxf);

  it('has the sections in order, unique handles below HANDSEED and declared layers', () => {
    expect([...sec.keys()]).toEqual(['HEADER', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS']);
    const lines = dxf.split('\n');
    const seedIdx = lines.indexOf('$HANDSEED');
    const handleSeed = parseInt(lines[seedIdx + 2]!, 16);
    expect(lines[seedIdx + 1]).toBe('5');
    const handles: string[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) if (lines[i] === '5' || lines[i] === '105') handles.push(lines[i + 1]!);
    const body = handles.filter((_, i) => i !== handles.indexOf(lines[seedIdx + 2]!));
    expect(new Set(body).size).toBe(body.length);
    body.forEach((x) => expect(x).toMatch(/^[0-9A-F]+$/));
    body.forEach((x) => expect(parseInt(x, 16)).toBeLessThan(handleSeed));
    const layerNames = new Set<string>();
    dxf.split('\n').forEach((l, i, a) => { if (l === '100' && a[i + 1] === 'AcDbLayerTableRecord') layerNames.add(a[i + 3]!); });
    for (const l of PLAN_LAYERS) expect(layerNames.has(l.name)).toBe(true);
    for (const r of sec.get('ENTITIES')!) expect(layerNames.has(gv(r, 8)!)).toBe(true);
  });
  it('writes closed polylines without a repeated vertex, no exponents, ASCII only, no ids', () => {
    for (const r of sec.get('ENTITIES')!.filter((x) => x.type === 'LWPOLYLINE' && gv(x, 8) === 'A-SPACE-E-')) {
      expect(num(r, 70)).toBe(1);
      const p = polyOf(r);
      expect(p).toHaveLength(num(r, 90));
      expect(p[0]).not.toEqual(p[p.length - 1]);
    }
    expect(dxf.split("\n").some((l) => /^-?[0-9.]+e[+-]?[0-9]+$/i.test(l))).toBe(false);
    expect(/^[\x20-\x7e\n]*$/.test(dxf)).toBe(true);
    for (const id of [SALON, KITCHEN, NISH, LOOSE, BAD, UPPER, 'door-s', 'win-s']) expect(dxf).not.toContain(id);
    expect(dxf).not.toMatch(/@|LASTSAVEDBY|rölöve projesi|r\\U\+00F6l\\U\+00F6ve projesi/);
  });
  it('round trips room polygons within 1 mm (Y = -y)', () => {
    const recs = sec.get('ENTITIES')!.filter((x) => x.type === 'LWPOLYLINE' && gv(x, 8) === 'A-SPACE-E-');
    expect(recs).toHaveLength(d.rooms.length);
    d.rooms.forEach((room, i) => {
      polyOf(recs[i]!).forEach((p, k) => {
        expect(Math.abs(p[0] - room.polygon[k]![0])).toBeLessThan(1);
        expect(Math.abs(p[1] + room.polygon[k]![1])).toBeLessThan(1);
      });
    });
  });
  it('escapes Turkish text', () => {
    const up = planDrawingToDxf(homePlanDrawing(golden(), 'L1'));
    expect(up).toContain('\\U+00C7al\\U+0131\\U+015Fma Odas\\U+0131');
    expect(dxf).toContain('m\\U+00B2');
    expect(dxf).toContain('\\U+00B1');
  });
  it('writes the door arc counter-clockwise on the room side of the door', () => {
    const ins = sec.get('ENTITIES')!.find((r) => r.type === 'INSERT' && gv(r, 2) === 'ROLOVE_DOOR')!;
    const block = dxf.split('\n');
    const bi = block.indexOf('ROLOVE_DOOR');
    const arcAt = block.findIndex((l, i) => i > bi && l === 'AcDbArc');
    const start = Number(block[arcAt + 2]), end = Number(block[arcAt + 4]);
    const sweep = (((end - start) % 360) + 360) % 360;
    expect(sweep).toBeCloseTo(90, 3);
    const mid = ((start + sweep / 2) * Math.PI) / 180;
    const sx = num(ins, 41), sy = num(ins, 42), rot = (num(ins, 50) * Math.PI) / 180;
    const bx = Math.cos(mid) * sx, by = Math.sin(mid) * sy;
    const p: Vec2 = [num(ins, 10) + bx * Math.cos(rot) - by * Math.sin(rot), num(ins, 20) + bx * Math.sin(rot) + by * Math.cos(rot)];
    const kitchen = d.rooms.find((r) => r.spaceId === KITCHEN)!.polygon.map((q) => [q[0], -q[1]] as Vec2);
    expect(inside(p, kitchen)).toBe(true);
  });
  it('is deterministic and names files in ASCII', () => {
    expect(planDrawingToDxf(d)).toBe(dxf);
    expect(planDxfFileName('Ağaçlı Işık Evi', 'Birinci Kat')).toBe('agacli-isik-evi-birinci-kat-rolove-taslak.dxf');
    expect(planDxfFileName('Ev')).toBe('ev-rolove-taslak.dxf');
  });
});

describe('homeAreaTable', () => {
  const t = homeAreaTable(golden());
  it('groups, subtotals and totals', () => {
    expect(t.groups.map((g) => g.key)).toEqual(['INDOOR', 'OUTDOOR', 'CIRCULATION']);
    const indoor = t.groups[0]!;
    expect(indoor.subtotal).toBeCloseTo(indoor.rows.filter((r) => r.counted).reduce((s, r) => s + r.netArea, 0), 9);
    expect(t.placedCount).toBe(4);
    expect(t.roomCount).toBe(5);
    expect(t.totalLabel).toBe('Toplam (yerleştirilmiş 4/5 oda)');
    const kitchen = t.rows.find((r) => r.name === 'Mutfak')!;
    expect(kitchen.below180).toBeNull();
    expect(kitchen.notes.some((n) => n.includes('PAİY 29'))).toBe(false);
    expect(t.rows.find((r) => r.name === 'Depo')!.number).toBeNull();
  });
  it('subtracts the stair opening from the room above only', () => {
    const upper = t.rows.find((r) => r.name === 'Çalışma Odası')!;
    expect(upper.stairVoid).toBeGreaterThan(0);
    expect(upper.notes.join(' ')).toContain('boşluk');
    expect(t.rows.find((r) => r.name === 'Salon')!.stairVoid).toBe(0);
  });
  it('writes CSV with BOM, semicolons and decimal commas', () => {
    const csv = areaTableToCsv(t);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv).toContain('Toplam (yerleştirilmiş 4/5 oda)');
    expect(csv).toMatch(/19,84/);
    expect(csv.split('\r\n')[0]).toContain(';');
    expect(csv).toContain('bilinmiyor');
  });
});

describe('privacy', () => {
  it('contains no e-mail address or uuid', () => {
    const dxf = planDrawingToDxf(homePlanDrawing(golden(), null));
    expect(dxf).not.toMatch(/[\w.]+@[\w.]+/);
    expect(dxf).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
});


describe('degenerate homes', () => {
  it('handles a home without placed rooms', () => {
    const empty = { levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }], spaces: [], connections: [] } as unknown as DollhouseInput;
    const d = homePlanDrawing(empty, 'L0');
    expect(d.rooms).toHaveLength(0);
    expect(planDrawingToDxf(d)).toContain('EOF');
    expect(homeAreaTable(empty).roomCount).toBe(0);
    const none = { levels: [], spaces: [], connections: [] } as unknown as DollhouseInput;
    expect(planDrawingToDxf(homePlanDrawing(none, null))).toContain('EOF');
  });
});
