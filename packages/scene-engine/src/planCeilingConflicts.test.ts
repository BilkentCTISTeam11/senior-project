import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DESIGN_ZONE_KINDS, SceneDocumentSchema, type DesignZone, type DesignZoneKind } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { ceilingHome } from './__fixtures__/ceilingHome';
import { designOf, effectiveRoom } from './effectiveRoom';
import { homeCeilingDrawing, type CeilingPlanRoom } from './planCeiling';
import { CEILING_PLAN_CONFLICTS, ceilingLeftOut, OTHER_CONFLICTS, ZONES_NOT_DRAWN } from './planCeilingConflicts';
import type { PlanDrawing } from './planDrawing';

/** PRO-V2-11 D7: nothing is left out of the ceiling plan without a word. */

type Kind = DesignZoneKind | 'FROM_A_NEWER_BUILD';
interface Sample {
  /** Zones that apply in Hol (4.0 by 2.4 m, 2.60 m high). */
  drawn: object[];
  /** Zones of which the engine refuses one, and how the note calls that one; null for a kind that this sheet does not draw. */
  refused: object[];
  name: string | null;
  /** The kind is about the ceiling itself, so an open space has none of it. */
  ceiling?: true;
}
const square = (x: number, z: number, s = 0.8) => [[x, z], [x + s, z], [x + s, z + s], [x, z + s]];
const FAR = 9, lining = { wallId: 'hol-w0', from: 1, to: 2, protrusion: 0.05 };
const wall = { width: 1, depth: 0.1, rotationY: 0 }, cupboard = { wallId: 'hol-w0', from: 1, to: 2, depth: 0.4, height: 2, baseY: 0, type: 'wardrobe' };
const skylight = { z: 0.9, width: 0.6, depth: 0.5, rotationY: 0, wellDepth: 0.2, host: 'ROOF' }, opening = { wallId: 'hol-w0', width: 0.8, height: 1, sillHeight: 0.9 };
const floorGap = { kind: 'WALL', wallId: 'hol-w0', from: 1, edge: 'FLOOR' };
const SAMPLES: Record<Kind, Sample[]> = {
  FLOOR_ZONE: [
    { drawn: [{ polygon: square(0.2, 0.2), elevation: 0.15 }], refused: [{ polygon: square(FAR, 0.2), elevation: 0.15 }], name: 'yükseltilmiş zemin' },
    { drawn: [{ polygon: square(0.2, 0.2), finish: { key: 'floor/oak' } }], refused: [{ polygon: square(FAR, 0.2), finish: { key: 'floor/oak' } }], name: null },
  ],
  CEILING_PRESET: [{ drawn: [{ preset: { kind: 'X', params: {} }, areas: [{ id: 'a', x: 1, z: 0.4, width: 1, depth: 0.8, elevation: 0.1 }] }], refused: [{ preset: { kind: 'X', params: {} }, areas: [{ id: 'a', x: FAR, z: 0.4, width: 1, depth: 0.8, elevation: 0.1 }] }], name: 'asma tavan', ceiling: true }],
  CEILING_ZONE: [{ drawn: [{ polygon: square(0.2, 0.2), finish: { key: 'ceiling/oak' } }], refused: [{ polygon: square(FAR, 0.2), finish: { key: 'ceiling/oak' } }], name: 'tavan kaplaması', ceiling: true }],
  WALL_ZONE: [
    { drawn: [lining], refused: [{ ...lining, to: FAR }], name: 'duvar kaplaması' },
    // Over the door of Hol.
    { drawn: [{ ...lining, top: 2.6 }], refused: [{ ...lining, wallId: 'hol-w1', from: 0.1, to: 1.5 }], name: 'duvar kaplaması' },
    { drawn: [{ ...lining, top: 1.2 }], refused: [{ ...lining, top: 1.2, to: FAR }], name: null },
    { drawn: [{ ...lining, bottom: 0.4 }], refused: [{ ...lining, bottom: 0.4, to: FAR }], name: null },
    { drawn: [{ wallId: 'hol-w0', from: 1, to: 2, finish: { key: 'wall/oak' } }], refused: [{ wallId: 'hol-w0', from: 1, to: FAR, finish: { key: 'wall/oak' } }], name: null },
    { drawn: [{ wallId: 'hol-w0', from: 1, to: 2, niche: 0.05 }], refused: [{ wallId: 'hol-w1', from: 0.1, to: 1.5, niche: 0.05 }], name: null },
  ],
  NEW_WALL: [
    { drawn: [{ x: 1.4, z: 0.8, ...wall, drop: 0.35 }], refused: [{ x: FAR, z: 0.8, ...wall, drop: 0.35 }], name: 'sarkan duvar' },
    { drawn: [{ x: 1.4, z: 0.8, ...wall }], refused: [{ x: 1.4, z: 0.8, ...wall }, { x: 1.5, z: 0.8, ...wall }], name: 'bölme duvar' },
  ],
  JOINERY: [{ drawn: [cupboard], refused: [cupboard, { ...cupboard, from: 1.5, to: 2.5 }], name: null }],
  CEILING_OPENING: [{ drawn: [{ x: 1.5, ...skylight }], refused: [{ x: FAR, ...skylight }], name: 'çatı penceresi', ceiling: true }],
  WALL_OPENING: [
    { drawn: [{ type: 'WINDOW', along: 2, ...opening }], refused: [{ type: 'WINDOW', along: FAR, ...opening }], name: 'pencere' },
    { drawn: [{ type: 'DOOR', along: 2, ...opening, height: 2, sillHeight: 0 }], refused: [{ type: 'DOOR', along: FAR, ...opening, height: 2, sillHeight: 0 }], name: 'kapı' },
  ],
  LIGHT_LINE: [
    { drawn: [{ type: 'SLOT', host: { kind: 'CEILING', a: [1, 0.8], b: [2, 0.8] } }], refused: [{ type: 'SLOT', host: { kind: 'CEILING', a: [1, 0.8], b: [FAR, 0.8] } }], name: 'ışık hattı', ceiling: true },
    { drawn: [{ type: 'SHADOW_GAP', host: { ...floorGap, to: 3 } }], refused: [{ type: 'SHADOW_GAP', host: { ...floorGap, to: FAR } }], name: null },
  ],
  STAIR_LIGHT: [{ drawn: [{ connectionId: 's', mode: 'NOSING', every: 1 }], refused: [{ connectionId: 's', mode: 'NOSING', every: 1 }, { connectionId: 's', mode: 'NOSING', every: 2 }], name: null }],
  // It parses and stays in the design; no build that does not know it can say where it lies.
  FROM_A_NEWER_BUILD: [{ drawn: [], refused: [{ anything: 1 }], name: 'türü bilinmeyen öğe' }],
};
const zonesOf = (kind: Kind, list: object[]): DesignZone[] => list.map((z, i) => ({ id: `z${i}`, kind, ...z }) as unknown as DesignZone);
const ALL = (Object.keys(SAMPLES) as Kind[]).flatMap((kind) => SAMPLES[kind].map((s) => [`${kind}: ${s.name ?? 'not on this sheet'}`, kind, s] as const));

function draw(zones: DesignZone[], o: { outdoor?: boolean; answer?: (r: CeilingPlanRoom) => CeilingPlanRoom } = {}): PlanDrawing {
  const h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, zones, document: { ...r.document, capturedObjects: [] } }) });
  const input = o.outdoor ? { ...h.input, spaces: h.input.spaces.map((s) => ({ ...s, roomType: 'OUTDOOR' })) } : h.input;
  return homeCeilingDrawing(input, { ...h.rooms, rooms: h.rooms.rooms.map(o.answer ?? ((r) => r)) }, 'zemin', { sheet: true });
}
const seen = (d: PlanDrawing) => JSON.stringify([d.entities, d.symbolLegend, d.notes]);
const start = (d: PlanDrawing, words: string) => d.notes.filter((n) => n.startsWith(words));

describe('nothing is left out of the ceiling plan without a word', () => {
  it('the samples are what a stored design can hold', () => {
    for (const [, kind, s] of ALL) for (const list of [s.drawn, s.refused]) {
      expect(SceneDocumentSchema.pick({ designZones: true }).safeParse({ designZones: zonesOf(kind, list) }).error, kind).toBeUndefined();
    }
    expect(Object.keys(SAMPLES).sort()).toEqual([...DESIGN_ZONE_KINDS, 'FROM_A_NEWER_BUILD'].sort());
  });

  it.each(ALL)('%s: what applies is drawn, or the kind stands in the list with its reason', (_name, kind, s) => {
    if (s.drawn.length === 0) return;
    const d = draw(zonesOf(kind, s.drawn));
    if (s.name === null) expect(ZONES_NOT_DRAWN[kind as keyof typeof ZONES_NOT_DRAWN]).toMatch(/\w{3} \w/);
    expect(seen(d) === seen(draw([]))).toBe(s.name === null);
    expect(start(d, 'Çizilmeyen')).toEqual([]);
  });

  it.each(ALL)('%s: what the engine refuses is in the note, or the kind is not on this sheet', (_name, kind, s) => {
    const zones = zonesOf(kind, s.refused), h = ceilingHome({ only: ['hol'], edit: (r) => ({ ...r, zones }) }).rooms.rooms[0]!;
    if (kind !== 'FROM_A_NEWER_BUILD') expect(designOf(effectiveRoom(h.document!, h.scene!)).conflicts.map((c) => c.zoneId)).toEqual([`z${zones.length - 1}`]);
    expect(start(draw(zones), 'Çizilmeyen')).toEqual(s.name === null ? [] : [`Çizilmeyen öğe: Z-01 Hol, 1 ${s.name}.`]);
  });

  it.each(ALL)('%s, in an open space: walls and floors as in a room, the ceiling in a note of its own', (_name, kind, s) => {
    for (const list of [s.drawn, s.refused]) {
      if (list.length === 0) continue;
      const zones = zonesOf(kind, list), d = draw(zones, { outdoor: true });
      expect(start(d, 'Açık alan')).toEqual(s.ceiling ? [`Açık alan, tavanı çizilmedi: Z-01 Hol, 1 ${s.name}.`] : []);
      expect(start(d, 'Çizilmeyen')).toEqual(s.ceiling || s.name === null || list === s.drawn ? [] : [`Çizilmeyen öğe: Z-01 Hol, 1 ${s.name}.`]);
      if (!s.ceiling && list === s.drawn) expect(seen(d) === seen(draw([], { outdoor: true }))).toBe(s.name === null);
    }
  });

  it('every conflict code is in exactly one of the two groups, and the second one says why', () => {
    const source = readFileSync(fileURLToPath(new URL('./designZones.ts', import.meta.url)), 'utf8');
    const union = source.slice(source.indexOf('export type DesignIssueCode ='), source.indexOf('export interface DesignZoneIssue'));
    const codes = [...union.matchAll(/^ {2}\| '([A-Z_]+)'/gm)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(50);
    expect([...CEILING_PLAN_CONFLICTS, ...Object.keys(OTHER_CONFLICTS)].sort()).toEqual([...codes].sort());
    for (const [code, why] of Object.entries(OTHER_CONFLICTS)) expect(why, code).toMatch(/\w{3} \w/);
  });

  it('every code of the first group names what it leaves out, for every kind that the sheet draws; one of the second group names nothing', () => {
    for (const [, kind, s] of ALL) {
      const one = zonesOf(kind, s.refused.slice(-1));
      for (const code of CEILING_PLAN_CONFLICTS) {
        const zones = code === 'DESIGN_ZONE_ID_DUPLICATE' && kind !== 'FROM_A_NEWER_BUILD' ? [...one, { ...one[0]! }] : one;
        const name = code === 'DESIGN_FRAME_CONFLICT' && kind === 'CEILING_PRESET' ? 'tavan çerçevesi' : s.name;
        expect([...ceilingLeftOut(zones, [{ code, zoneId: 'z0' }], 2.6).values()], `${code} ${kind}`).toEqual(name === null ? [] : [name]);
      }
      if (kind !== 'FROM_A_NEWER_BUILD') for (const code of Object.keys(OTHER_CONFLICTS) as (keyof typeof OTHER_CONFLICTS)[]) expect(ceilingLeftOut(one, [{ code, zoneId: 'z0' }], 2.6).size, `${code} ${kind}`).toBe(0);
    }
  });

  it('of zones with one id each refused one counts as what it is, and a zone refused twice counts once', () => {
    const [ceiling, line, floor] = [zonesOf('CEILING_ZONE', SAMPLES.CEILING_ZONE[0]!.drawn)[0]!, zonesOf('LIGHT_LINE', SAMPLES.LIGHT_LINE[0]!.drawn)[0]!, zonesOf('JOINERY', SAMPLES.JOINERY[0]!.drawn)[0]!];
    const twin = { code: 'DESIGN_ZONE_ID_DUPLICATE', zoneId: 'z0' } as const;
    expect([...ceilingLeftOut([ceiling, line, floor], [twin, twin], 2.6).values()]).toEqual(['ışık hattı']);
    expect([...ceilingLeftOut([ceiling, floor], [{ code: 'DESIGN_ZONE_SPANS_PLANES', zoneId: 'z0' }, twin], 2.6).values()]).toEqual(['tavan kaplaması']);
    expect([...ceilingLeftOut([ceiling], [{ code: 'DESIGN_ZONE_GEOMETRY', zoneId: 'z0' }, { code: 'DESIGN_ZONE_OUTSIDE_ROOM', zoneId: 'z0' }], 2.6).values()]).toEqual(['tavan kaplaması']);
  });

  const SKIPPED: Record<keyof CeilingPlanRoom['skipped'], string> = {
    unknownProduct: 'Katalogda artık bulunmayan tavan ürünü, çizilmedi: Z-01 Hol, 1.',
    child: 'Başka bir ürüne bağlı tavan ürünü, çizilmedi: Z-01 Hol, 1.',
  };
  it.each(Object.entries(SKIPPED))('skipped.%s is in a note, in a room and in an open space', (key, text) => {
    const answer = (r: CeilingPlanRoom): CeilingPlanRoom => ({ ...r, skipped: { ...r.skipped, [key]: 1 } });
    expect(draw([], { answer }).notes).toContain(text);
    expect(draw([], { answer, outdoor: true }).notes).toContain('Açık alan, tavanı çizilmedi: Z-01 Hol, 1 tavan ürünü.');
  });
});
