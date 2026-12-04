/**
 * CV3-09b2 §4.5 — the storage generators: Part roles, counts, sizes (0.1 mm), materials, motion groups, top box, filler and
 * end panel, the envelope, a property test (inside the envelope, no overlap except at joints), phone budgets, and the golden
 * Part lists of the four default presets.
 */
import { describe, expect, it } from 'vitest';
import { type StorageInterior, type StorageZone } from '@keyif/scene-schema';
import { carcassConfigIssues, carcassFeasibility } from '../carcass/feasibility';
import { meshTriangles, partsToMeshData } from '../carcass/mesh';
import { carcassEnvelope, carcassLayout, type CarcassLayout, type Part } from '../carcass/parts';
import { CARCASS_VARIANTS_WITHOUT_GENERATOR } from '../carcass/options';
import { type CarcassInput } from '../carcass/partFormat';
import { closedStorageFilter, frontSetsOf } from './parts';
import { resolveStorageInteriorOf } from './resolve';
import { zoneMaxUnits, zoneMinUnits } from './constants';
import { STORAGE_LINE, STORAGE_PRESETS, extent, overlaps, rng, storageInput, storageLayout, storagePayload } from './storageLine.testkit';

const DOOR = (extra: Partial<StorageZone> = {}): StorageZone => ({ kind: 'HANG', front: 'DOOR', ...extra });
const one = (zones: StorageZone[], w?: number): StorageInterior => ({ bays: [{ ...(w ? { w } : {}), zones }] });
const layoutOf = (interior: StorageInterior, over: Parameters<typeof storageLayout>[2] = {}) => {
  const layout = storageLayout('STORAGE', interior, over);
  expect(layout.issues).toEqual([]);
  return layout.parts;
};
const role = (parts: Part[], r: Part['role']) => parts.filter((p) => p.role === r);
const narrow = { size: { width: 0.6, height: 2.2, depth: 0.6 } }; // one bay, 564 mm clear, a single leaf (0.60 m front)

describe('registry', () => {
  it('every storage variant has a generator (sliding and corner arrived in 09c)', () => {
    expect([...CARCASS_VARIANTS_WITHOUT_GENERATOR]).toEqual([]);
  });
});

describe('storage generator: doors and zone kinds', () => {
  it('motion: every part of a group carries the same motion; leaves hinge on the side away from the handle, drawers slide by the box depth', () => {
    const wide = layoutOf(one([DOOR()]), { size: { width: 0.9, height: 2.2, depth: 0.6 } });
    expect(role(wide, 'DOOR').map((p) => p.motion)).toEqual([{ kind: 'hinge', side: 'L' }, { kind: 'hinge', side: 'R' }]);
    const right = layoutOf({ bays: [{ hinge: 'R', zones: [DOOR()] }] }, narrow);
    expect(role(right, 'HANDLE')[0]!.motion).toEqual({ kind: 'hinge', side: 'R' });
    const drawers = layoutOf(one([{ kind: 'DRAWERS', n: 2, h: 500, front: 'OPEN' }, { kind: 'SHELVES', n: 2, front: 'OPEN' }]), narrow);
    for (const p of drawers.filter((q) => q.group)) {
      const box = drawers.find((q) => q.group === p.group && q.key.endsWith('-side-l'))!;
      expect(p.motion).toEqual({ kind: 'slide', travel: box.sizeMm[1] });
    }
    for (const p of [...wide, ...drawers]) expect(p.motion === undefined).toBe(p.group === undefined);
  });

  it('one 600 mm bay: one leaf, a rail 25 x 15 mm in the metal slot, a handle, all in group door-b1-1', () => {
    const parts = layoutOf(one([DOOR()]), narrow);
    const doors = role(parts, 'DOOR');
    expect(doors).toHaveLength(1);
    expect(doors[0]).toMatchObject({ key: 'door-b1-1', slot: 'front', group: 'door-b1-1', zone: 'b1z1' });
    const handles = role(parts, 'HANDLE');
    expect(handles).toHaveLength(1);
    expect(handles[0]).toMatchObject({ key: 'handle-b1-1', slot: 'handle', kind: 'HARDWARE', group: 'door-b1-1' });
    const [rail, ...more] = role(parts, 'HANGING_RAIL');
    expect(more).toHaveLength(0);
    // length along the bay (X), 25 mm deep, 15 mm high; no group (it never moves)
    expect(rail).toMatchObject({ key: 'rail-b1z1', slot: 'metal', kind: 'HARDWARE', thicknessAxis: 'y', sizeMm: [5640, 250, 150], zone: 'b1z1' });
    expect(rail!.group).toBeUndefined();
    // 80 mm under the zone top: the zone top is 2.2 - 18 mm; plinth 0.1 m.
    expect(rail!.positionMm[1]).toBe(22_000 - 180 - 800 - 75);
  });

  it('a bay wider than 0.60 m gets two leaves hinged at the outer edges; the bay hinge decides a single leaf', () => {
    const wide = layoutOf(one([DOOR()]), { size: { width: 0.9, height: 2.2, depth: 0.6 } });
    expect(role(wide, 'DOOR').map((p) => [p.key, p.group])).toEqual([['door-b1-1', 'door-b1-1'], ['door-b1-2', 'door-b1-2']]);
    expect(role(wide, 'HANDLE')).toHaveLength(2);
    // Left leaf hinged left: its handle is on its right edge (nearer the centre).
    const [h1, h2] = role(wide, 'HANDLE');
    expect(h1!.positionMm[0]).toBeGreaterThan(role(wide, 'DOOR')[0]!.positionMm[0]);
    expect(h2!.positionMm[0]).toBeLessThan(role(wide, 'DOOR')[1]!.positionMm[0]);
    const right = layoutOf({ bays: [{ hinge: 'R', zones: [DOOR()] }] }, narrow);
    expect(role(right, 'HANDLE')[0]!.positionMm[0]).toBeLessThan(role(right, 'DOOR')[0]!.positionMm[0]);
  });

  it('the leaf count follows the clear bay width: exactly 0.60 m clear is one leaf, above it two (09b2 review MINOR 1)', () => {
    // 0.636 m envelope = 0.600 m clear between the 18 mm sides (the old rule counted the 0.618 m front pitch and made two).
    const exact = storageLayout('STORAGE', one([DOOR()]), { size: { width: 0.636, height: 2.2, depth: 0.6 } });
    expect(exact.issues).toEqual([]);
    expect(role(exact.parts, 'DOOR')).toHaveLength(1);
    const over = storageLayout('STORAGE', one([DOOR()]), { size: { width: 0.638, height: 2.2, depth: 0.6 } });
    expect(over.issues).toEqual([]);
    expect(role(over.parts, 'DOOR')).toHaveLength(2);
    // a top box door set decides alike
    const top = storageLayout('STORAGE', one([DOOR()]), { size: { width: 0.636, height: 2.6, depth: 0.6 }, options: { topBox: 300 } });
    expect(role(top.parts, 'DOOR').filter((p) => p.zone === 'top')).toHaveLength(1);
  });

  it('a door taller than 1.4 m has its handle at 1.05 m above the floor', () => {
    const [handle] = role(layoutOf(one([DOOR()]), narrow), 'HANDLE');
    expect(handle!.positionMm[1]).toBe(10_500);
  });

  it('consecutive DOOR zones share one door set; GLASS or OPEN zones and a change of front break it', () => {
    const bay = (zones: StorageZone[]) => {
      const r = resolveStorageInteriorOf(storagePayload(), 'STORAGE', STORAGE_LINE, { ...narrow.size, options: {}, interior: one(zones) });
      if (!r.ok) throw new Error(JSON.stringify(r.issues));
      return frontSetsOf(r.interior.bays[0]!);
    };
    const shelf = (front: StorageZone['front'], h?: number): StorageZone => ({ kind: 'SHELVES', n: 1, front, ...(h ? { h } : {}) });
    expect(bay([shelf('DOOR', 500), DOOR()]).map((s) => s.zones)).toEqual([['b1z1', 'b1z2']]);
    expect(bay([shelf('DOOR', 500), shelf('GLASS', 500), DOOR()]).map((s) => [s.front, s.zones])).toEqual([['DOOR', ['b1z1']], ['GLASS', ['b1z2']], ['DOOR', ['b1z3']]]);
    expect(bay([shelf('DOOR', 500), shelf('OPEN', 500), DOOR()]).map((s) => s.zones)).toEqual([['b1z1'], ['b1z3']]);
    const parts = layoutOf(one([shelf('DOOR', 500), shelf('OPEN', 500), DOOR()]), narrow);
    expect(role(parts, 'DOOR').map((p) => [p.key, p.zone])).toEqual([['door-b1-1', 'b1z1'], ['door-b1-2', 'b1z3']]);
  });

  it('SHELVES: n shelves at equal clear pitch, 18 mm thick, keyed by zone; an empty compartment has none', () => {
    const parts = layoutOf(one([{ kind: 'SHELVES', n: 3, front: 'OPEN' }]), narrow);
    const shelves = role(parts, 'SHELF');
    expect(shelves.map((s) => s.key)).toEqual(['shelf-b1z1-1', 'shelf-b1z1-2', 'shelf-b1z1-3']);
    expect(shelves.every((s) => s.slot === 'carcass' && s.sizeMm[2] === 180 && s.zone === 'b1z1' && s.group === undefined)).toBe(true);
    const ys = shelves.map((s) => s.positionMm[1]);
    const gaps = ys.slice(1).map((y, i) => y - ys[i]!);
    expect(new Set(gaps).size).toBe(1);
    expect(role(layoutOf(one([{ kind: 'SHELVES', n: 0, front: 'OPEN' }]), narrow), 'SHELF')).toHaveLength(0);
  });

  it('an OPEN zone draws no front and no group', () => {
    const parts = layoutOf(one([{ kind: 'SHELVES', n: 2, front: 'OPEN' }]), narrow);
    expect(role(parts, 'DOOR')).toHaveLength(0);
    expect(parts.some((p) => p.group !== undefined)).toBe(false);
  });

  it('external drawers (front OPEN): fronts with handles and hidden boxes, one PULL group each', () => {
    const parts = layoutOf(one([{ kind: 'DRAWERS', n: 3, front: 'OPEN' }]), { size: { width: 0.6, height: 0.7, depth: 0.5 } });
    const fronts = role(parts, 'DRAWER_FRONT');
    expect(fronts.map((p) => p.group)).toEqual(['drawer-b1z1-1', 'drawer-b1z1-2', 'drawer-b1z1-3']);
    expect(fronts.every((p) => p.slot === 'front' && p.visible)).toBe(true);
    expect(role(parts, 'HANDLE').map((p) => p.group)).toEqual(fronts.map((p) => p.group));
    const boxes = role(parts, 'DRAWER_BOX');
    expect(boxes).toHaveLength(12);
    expect(boxes.every((p) => !p.visible && p.slot === 'carcass' && p.zone === 'b1z1' && /^drawer-b1z1-[123]-(side-l|side-r|back|bottom)$/.test(p.key))).toBe(true);
    expect(boxes.every((p) => p.group && p.key.startsWith(p.group))).toBe(true);
    // The front reaches over the carcass edge (z up to the envelope front); the box stays behind it.
    expect(Math.max(...boxes.map((p) => p.positionMm[2] + p.sizeMm[p.thicknessAxis === 'z' ? 2 : 1] / 2))).toBeLessThanOrEqual(fronts[0]!.positionMm[2]);
  });

  it('internal drawers (behind a door): lower fronts inside the carcass, no handle, a finger gap; the door set covers them', () => {
    const parts = layoutOf(one([{ kind: 'DRAWERS', n: 2, h: 300, front: 'DOOR' }, DOOR()]), narrow);
    const inner = role(parts, 'DRAWER_FRONT');
    expect(inner).toHaveLength(2);
    expect(role(parts, 'HANDLE')).toHaveLength(1); // the door's only
    const door = role(parts, 'DOOR')[0]!;
    expect(inner.every((p) => p.positionMm[2] < door.positionMm[2])).toBe(true);
    expect(inner.every((p) => p.group?.startsWith('drawer-b1z1-'))).toBe(true);
    expect(role(parts, 'DRAWER_BOX')).toHaveLength(8);
    // one door set over both zones
    expect(role(parts, 'DOOR')).toHaveLength(1);
    // Finger gap: the 300 mm zone holds two fronts, each lower than half the zone minus gaps.
    expect(inner.every((p) => p.sizeMm[0] < (3000 - 3 * 15) / 2 - 100)).toBe(true);
  });

  it('GLASS: a 20 mm metal frame and a glass pane, in the door group; the front style is ignored', () => {
    for (const frontStyle of ['flat', 'shaker', 'cane'] as const) {
      const parts = layoutOf(one([{ kind: 'SHELVES', n: 2, front: 'GLASS' }]), { ...narrow, options: { frontStyle } });
      const frame = role(parts, 'DOOR');
      expect(frame).toHaveLength(4);
      expect(frame.every((p) => p.slot === 'metal' && p.group === 'door-b1-1')).toBe(true);
      expect(frame[0]!.sizeMm[1]).toBe(200); // stile width: 20 mm
      const pane = role(parts, 'GLASS_PANE');
      expect(pane).toHaveLength(1);
      expect(pane[0]).toMatchObject({ slot: 'glass', group: 'door-b1-1', sizeMm: [expect.any(Number), expect.any(Number), 40] });
    }
  });
});

describe('storage generator: front styles', () => {
  const doorParts = (frontStyle: string) => layoutOf(one([DOOR()]), { ...narrow, options: { frontStyle } }).filter((p) => p.group === 'door-b1-1' && p.role === 'DOOR');
  it.each(['flat', 'fluted', 'arched'])('%s: one panel (fluted is a material effect; arched is flat until 09l)', (style) => {
    expect(doorParts(style).map((p) => p.key)).toEqual(['door-b1-1']);
  });
  it('shaker: four 70 mm frame members proud of a 6 mm recessed panel', () => {
    const parts = doorParts('shaker');
    expect(parts.map((p) => p.key)).toEqual(['door-b1-1-stile-l', 'door-b1-1-stile-r', 'door-b1-1-rail-b', 'door-b1-1-rail-t', 'door-b1-1-panel']);
    const stile = parts[0]!;
    expect(stile.sizeMm[1]).toBe(700);
    expect(stile.sizeMm[2]).toBe(180);
    expect(parts[4]!.sizeMm[2]).toBe(60);
    expect(parts.every((p) => p.slot === 'front')).toBe(true);
  });
  it('cane: the shaker frame with the recessed panel flagged `inset` (the web draws it with the cane look)', () => {
    const parts = doorParts('cane');
    expect(parts).toHaveLength(5);
    expect(parts.filter((p) => p.inset).map((p) => p.key)).toEqual(['door-b1-1-panel']);
    expect(doorParts('shaker').some((p) => p.inset)).toBe(false);
    expect(doorParts('flat').some((p) => p.inset)).toBe(false);
  });
  it('shaker drawer fronts use a narrower frame on a low front', () => {
    const parts = layoutOf(one([{ kind: 'DRAWERS', n: 3, front: 'OPEN' }]), { size: { width: 0.6, height: 0.7, depth: 0.5 }, options: { frontStyle: 'shaker' } });
    const stile = parts.find((p) => p.key === 'drawer-b1z1-1-stile-l')!;
    expect(stile.sizeMm[1]).toBeLessThan(700);
    expect(parts.filter((p) => p.key.endsWith('-panel'))).toHaveLength(3);
  });
});

describe('top box', () => {
  const size = { width: 1.2, height: 2.6, depth: 0.6 };
  const interior = { bays: [{ zones: [DOOR()] }, { zones: [DOOR()] }] } satisfies StorageInterior;
  it('a second compartment with its own floor and one door set per bay (zone top, group top-b<bay>-<n>)', () => {
    const parts = layoutOf(interior, { size, options: { topBox: 400 } });
    expect(parts.find((p) => p.key === 'bottom-top-box')).toMatchObject({ role: 'BOTTOM', slot: 'carcass', zone: 'top' });
    const top = parts.filter((p) => p.zone === 'top' && p.role === 'DOOR');
    expect(top.map((p) => p.key)).toEqual(['top-b1-1', 'top-b2-1']);
    expect(top.every((p) => p.group === p.key)).toBe(true);
    // 0.4 m clear plus the panels' share: the door is about 0.4 m high, never taller than the box zone allows.
    expect(top[0]!.sizeMm[0]).toBeGreaterThan(4000);
    expect(top[0]!.sizeMm[0]).toBeLessThan(4400);
    // The lower doors end under it, below the top box door (one edge gap apart).
    const lower = role(parts, 'DOOR').filter((p) => p.zone === 'b1z1');
    const lowerTop = lower[0]!.positionMm[1] + lower[0]!.sizeMm[0] / 2;
    const upperBottom = top[0]!.positionMm[1] - top[0]!.sizeMm[0] / 2;
    expect(upperBottom - lowerTop).toBeGreaterThanOrEqual(15); // one edge gap (an odd unit goes to the high side)
    expect(upperBottom - lowerTop).toBeLessThanOrEqual(16);
    expect(role(parts, 'HANDLE').filter((p) => p.group?.startsWith('top-'))).toHaveLength(2);
  });
  it('a top box that leaves less than 1.20 m below it is `top-box`', () => {
    const layout = storageLayout('STORAGE', one([{ kind: 'SHELVES', n: 1, front: 'DOOR' }]), { size: { width: 0.6, height: 1.7, depth: 0.5 }, options: { topBox: 600 } });
    expect(layout.issues.map((i) => i.reason)).toContain('top-box');
  });
});

describe('LED strips (CV3-09r-6, option interior.led)', () => {
  const zones: StorageZone[] = [{ kind: 'DRAWERS', n: 2, h: 500, front: 'OPEN' }, { kind: 'SHELVES', n: 1, h: 400, front: 'OPEN' }, DOOR()];
  it('off by default: no LED part, the Part list is the one without the option', () => {
    expect(role(layoutOf(one(zones), narrow), 'LED_STRIP')).toHaveLength(0);
  });
  it('one thin metal strip under the ceiling of every shelf cell and hanging zone, none in a drawer zone', () => {
    const base = layoutOf(one(zones), narrow);
    const parts = layoutOf({ ...one(zones), led: true }, narrow);
    const leds = role(parts, 'LED_STRIP');
    expect(leds.map((p) => [p.key, p.zone])).toEqual([['led-b1z2', 'b1z2'], ['led-b1z2-c2', 'b1z2'], ['led-b1z3', 'b1z3']]);
    for (const led of leds) expect(led).toMatchObject({ kind: 'HARDWARE', slot: 'metal', thicknessAxis: 'y', visible: true, sizeMm: [5440, 160, 80] });
    // Every other part is unchanged.
    expect(parts.filter((p) => p.role !== 'LED_STRIP')).toEqual(base);
    // Its top touches the divider above its zone (the shelf zone), or the top panel (the hanging zone).
    const top = (p: Part) => extent(p)[1]![1];
    const bottomOf = (p: Part) => extent(p)[1]![0];
    expect(top(leds[0]!)).toBe(bottomOf(parts.find((p) => p.key === 'divider-b1-2')!));
    expect(top(leds[1]!)).toBe(bottomOf(parts.find((p) => p.key === 'shelf-b1z2-1')!));
    expect(top(leds[2]!)).toBe(bottomOf(parts.find((p) => p.role === 'TOP')!));
    // Behind the shelf front edge, in front of the hanging rail.
    const shelf = parts.find((p) => p.key === 'shelf-b1z2-1')!;
    expect(extent(leds[0]!)[2]![1]).toBeLessThan(extent(shelf)[2]![1]);
    const rail = role(parts, 'HANGING_RAIL')[0]!;
    expect(extent(leds[2]!)[2]![0]).toBeGreaterThan(extent(rail)[2]![1]);
  });
  it('is interior: culled behind a closed door, kept in an open zone', () => {
    const parts = layoutOf({ ...one(zones), led: true }, narrow);
    const kept = parts.filter(closedStorageFilter(storageInput('STORAGE', { ...one(zones), led: true }, narrow).interior!));
    expect(role(kept, 'LED_STRIP').map((p) => p.key)).toEqual(['led-b1z2', 'led-b1z2-c2']);
    expect(role(parts, 'LED_STRIP')).toHaveLength(3);
  });
  it('a zone switched off on its own draws none; the other strips and parts are unchanged', () => {
    const all = layoutOf({ ...one(zones), led: true }, narrow);
    const off = layoutOf({ ...one([zones[0]!, { ...zones[1]!, led: false }, zones[2]!]), led: true }, narrow);
    expect(off).toEqual(all.filter((p) => !p.key.startsWith('led-b1z2')));
    // Without the master the zone flag changes nothing.
    expect(layoutOf(one([zones[0]!, { ...zones[1]!, led: false }, zones[2]!]), narrow)).toEqual(layoutOf(one(zones), narrow));
  });
  it('single cells switch off by a mask counted from the top; bits past the shelf count are ignored', () => {
    const shelves: StorageZone = { kind: 'SHELVES', n: 3, front: 'OPEN' };
    const keys = (ledOff?: number) => role(layoutOf({ ...one([{ ...shelves, ...(ledOff ? { ledOff } : {}) }]), led: true }, narrow), 'LED_STRIP').map((p) => p.key);
    expect(keys()).toEqual(['led-b1z1', 'led-b1z1-c2', 'led-b1z1-c3', 'led-b1z1-c4']);
    expect(keys(0b0101)).toEqual(['led-b1z1-c2', 'led-b1z1-c4']);
    expect(keys(0b110000)).toEqual(keys());
    expect(role(layoutOf({ ...one([{ kind: 'SHELVES', n: 0, front: 'OPEN' }]), led: true }, narrow), 'LED_STRIP')).toHaveLength(1);
  });
  it('sliding modules draw them too', () => {
    const layout = storageLayout('STORAGE_SLIDING', { bays: [{ zones: [{ kind: 'HANG', front: 'OPEN' }] }], led: true }, {});
    expect(layout.issues).toEqual([]);
    expect(role(layout.parts, 'LED_STRIP')).toHaveLength(1);
  });
});

describe('door height limit', () => {
  it('a hinged door set over 2.40 m is front-height; a top box brings it back', () => {
    const interior = one([{ kind: 'SHELVES', n: 3, front: 'DOOR' }]);
    const size = { width: 0.6, height: 2.6, depth: 0.5 };
    expect(storageLayout('STORAGE', interior, { size }).issues.map((i) => i.reason)).toContain('front-height');
    expect(storageLayout('STORAGE', interior, { size, options: { topBox: 300 } }).issues).toEqual([]);
  });
});

describe('filler, end panel, envelope', () => {
  const env = (moduleType: CarcassInput['moduleType']) => carcassEnvelope({ moduleType, width: 0.1, height: 2.4, depth: 0.6, line: STORAGE_LINE });
  it('every storage type has a plinth zone and no worktop zone', () => {
    for (const t of ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER', 'STORAGE_FILLER', 'STORAGE_END_PANEL'] as const) {
      expect(env(t)).toMatchObject({ plinth: [0, 1000], worktop: null, min: [-500, 0, -3000], max: [500, 24_000, 3000] });
    }
    // The kitchen rule is unchanged: a low base-family filler keeps its worktop zone.
    expect(carcassEnvelope({ moduleType: 'FILLER', width: 0.1, height: 0.86, depth: 0.6, line: STORAGE_LINE }).worktop).not.toBeNull();
  });
  it('filler: a front strip plinth to top with a return; the run draws the plinth, standalone draws its own', () => {
    const input = { moduleType: 'STORAGE_FILLER', width: 0.08, height: 2.4, depth: 0.6, options: {}, line: STORAGE_LINE, handle: 'bar', inRun: true } as const;
    const inRun = carcassLayout(input);
    expect(inRun.issues).toEqual([]);
    expect(inRun.parts.map((p) => [p.key, p.role, p.slot])).toEqual([['filler-return', 'FILLER', 'carcass'], ['filler-front', 'FILLER', 'front']]);
    expect(inRun.parts[1]!.sizeMm).toEqual([23_000, 800, 180]);
    const alone = carcassLayout({ ...input, inRun: false });
    expect(alone.parts.map((p) => p.key)).toEqual(['filler-return', 'plinth', 'filler-front']);
    expect(alone.parts.some((p) => p.key === 'worktop')).toBe(false);
  });
  it('end panel: one panel floor to top, in the carcass or the front finish', () => {
    const input = { moduleType: 'STORAGE_END_PANEL', width: 0.018, height: 2.4, depth: 0.6, options: {}, line: STORAGE_LINE, handle: 'bar', inRun: true } as const;
    const [p] = carcassLayout(input).parts;
    expect(p).toMatchObject({ key: 'end-panel', role: 'END_PANEL', slot: 'carcass', sizeMm: [24_000, 6000, 180], positionMm: [0, 12_000, 0] });
    expect(carcassLayout({ ...input, frontPanel: true }).parts[0]!.slot).toBe('front');
  });
  it('a storage module without its interior is not drawn (interior-shape)', () => {
    const input = { ...storageInput('STORAGE', STORAGE_PRESETS.wardrobe.interior), interior: undefined };
    expect(carcassLayout(input).issues.map((i) => i.reason)).toEqual(['interior-shape']);
  });
  it('a stale interior (another width) is refused, never drawn out of place', () => {
    const input = storageInput('STORAGE', STORAGE_PRESETS.wardrobe.interior);
    expect(carcassLayout({ ...input, width: 1.4 }).issues.map((i) => i.reason)).toContain('interior-shape');
  });
});

describe('feasibility through the revision', () => {
  it('the default interior is feasible over the declared sizes, and an infeasible size is named', () => {
    const wide = storagePayload();
    const payload = { ...wide, params: { ...wide.params, width: { min: 0.8, max: 1.2 }, height: { min: 2.0, max: 2.4 } } };
    expect(carcassFeasibility('STORAGE', payload, STORAGE_LINE)).toBeNull();
    // 2.6 m without a top box: the door set is taller than 2.40 m.
    expect(carcassFeasibility('STORAGE', { ...wide, params: { ...wide.params, width: { min: 0.8, max: 1.2 } } }, STORAGE_LINE)).toMatchObject({ reason: 'front-height' });
    // A fixed 1.5 m wide bay at 0.8 m width does not resolve: the combination is reported.
    const bad = storagePayload({ ...wide.interior!, default: { bays: [{ w: 1500, zones: [DOOR()] }] } });
    expect(carcassFeasibility('STORAGE', bad, STORAGE_LINE)).toMatchObject({ reason: 'interior-shape' });
  });
  it('a bay that makes a leaf wider than 0.60 m is door-width', () => {
    const issues = carcassConfigIssues({ ...storageInput('STORAGE', one([DOOR()]), { size: { width: 1.5, height: 2.2, depth: 0.6 } }) }).map((i) => i.reason);
    expect(issues).toContain('door-width');
  });
});

describe('golden Part lists of the default presets', () => {
  const line = (p: Part) =>
    [
      p.key,
      p.role,
      p.slot,
      p.thicknessAxis,
      p.sizeMm.join('x'),
      `@${p.positionMm.join(',')}`,
      p.grainAlongLength === null ? 'g-' : p.grainAlongLength ? 'gL' : 'gW',
      p.edges ? `e:${(['lengthA', 'lengthB', 'widthA', 'widthB'] as const).filter((e) => p.edges![e]).join('+')}` : 'e-',
      ...(p.kind === 'HARDWARE' ? ['hw'] : []),
      ...(p.visible ? [] : ['hidden']),
      ...(p.zone ? [`zone=${p.zone}`] : []),
      ...(p.group ? [`group=${p.group}`] : []),
      ...(p.inset ? ['inset'] : []),
      ...(p.motion ? [p.motion.kind === 'hinge' ? `hinge=${p.motion.side}` : `slide=${p.motion.travel}`] : []),
    ].join(' ');
  const cases: [string, Partial<CarcassInput['options']>][] = [
    ['flat', { frontStyle: 'flat' }],
    ['shaker', { frontStyle: 'shaker' }],
  ];
  for (const [name, preset] of Object.entries(STORAGE_PRESETS))
    it(`${name}`, async () => {
      const text = cases
        .map(([label, options]) => {
          const layout = storageLayout('STORAGE', preset.interior, { size: preset.size, options });
          expect(layout.issues, `${name} ${label}`).toEqual([]);
          return [`## ${label}`, ...layout.parts.map(line)].join('\n');
        })
        .join('\n\n');
      await expect(`${text}\n`).toMatchFileSnapshot(`./__golden__/storage-${name}.txt`);
    });
});

describe('phone budgets (§10), triangles of the merged slot meshes', () => {
  const closed = (parts: Part[], l: CarcassLayout, input: CarcassInput) => meshTriangles(partsToMeshData(parts, closedStorageFilter(input.interior!)));
  it.each(Object.entries(STORAGE_PRESETS))('%s: closed <= 600 (<= 2 bays), static interior <= 1400', (_name, preset) => {
    for (const frontStyle of ['flat', 'shaker', 'cane'] as const) {
      const input = storageInput('STORAGE', preset.interior, { size: preset.size, options: { frontStyle } });
      const layout = carcassLayout(input);
      expect(closed(layout.parts, layout, input), `${_name} ${frontStyle} closed`).toBeLessThanOrEqual(600);
      // static part: everything visible that is not in a motion group
      expect(meshTriangles(partsToMeshData(layout.parts, (p) => p.visible && p.group === undefined)), `${_name} ${frontStyle} static`).toBeLessThanOrEqual(1400);
    }
  });
  it('the closed filter culls the contents of DOOR zones and keeps GLASS and OPEN ones', () => {
    const interior = { bays: [{ zones: [{ kind: 'SHELVES', n: 1, h: 500, front: 'GLASS' }, { kind: 'SHELVES', n: 1, h: 500, front: 'OPEN' }, DOOR({ kind: 'SHELVES', n: 1 })] }] } satisfies StorageInterior;
    const input = storageInput('STORAGE', interior, { size: { width: 0.6, height: 2.2, depth: 0.5 } });
    const layout = carcassLayout(input);
    expect(layout.issues).toEqual([]);
    const shown = layout.parts.filter(closedStorageFilter(input.interior!)).filter((p) => p.role === 'SHELF').map((p) => p.zone);
    expect(new Set(shown)).toEqual(new Set(['b1z1', 'b1z2']));
  });
});

describe('property: parts stay inside the envelope and do not overlap except at joints', () => {
  const randomInterior = (r: () => number): StorageInterior => {
    const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
    const bays = int(1, 3);
    const free = int(0, bays - 1);
    return {
      bays: Array.from({ length: bays }, (_, bi) => {
        const count = int(1, 3);
        const rest = int(0, count - 1);
        return {
          ...(bi === free ? {} : { w: int(320, 700) }),
          ...(r() < 0.3 ? { hinge: r() < 0.5 ? ('L' as const) : ('R' as const) } : {}),
          zones: Array.from({ length: count }, (_, zi): StorageZone => {
            const kind = (['SHELVES', 'HANG', 'DRAWERS'] as const)[int(0, 2)]!;
            const n = kind === 'SHELVES' ? int(0, 4) : kind === 'DRAWERS' ? int(1, 3) : undefined;
            const min = zoneMinUnits(kind, n ?? 0, 180) / 10;
            const max = zoneMaxUnits(kind, n ?? 0);
            const h = Math.min(Math.ceil(min) + int(0, 400), max === null ? 3000 : max / 10);
            return { kind, ...(n === undefined ? {} : { n }), front: (['OPEN', 'DOOR', 'GLASS'] as const)[int(0, 2)]!, ...(zi === rest ? {} : { h }) };
          }),
        };
      }),
    };
  };
  it('for any interior that resolves and builds (seeded, 1500 cases)', () => {
    const r = rng(0x09b2);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    const declared = { ...storagePayload().interior!, zonesMax: 4, bays: { min: 1, max: 4 } };
    let built = 0;
    const roles = new Set<string>();
    for (let n = 0; n < 1500; n++) {
      const interior = randomInterior(r);
      const size = { width: pick([1.0, 1.2, 1.8, 2.4]), height: pick([0.9, 1.6, 2.2, 2.6]), depth: pick([0.35, 0.6]) };
      const options = { frontStyle: pick(['flat', 'shaker', 'cane']), topBox: pick([0, 300, 450]) };
      const resolved = resolveStorageInteriorOf(storagePayload(declared), 'STORAGE', STORAGE_LINE, { ...size, options, interior });
      if (!resolved.ok) continue;
      const layout = carcassLayout({ moduleType: 'STORAGE', ...size, options, line: STORAGE_LINE, handle: 'bar', inRun: false, interior: resolved.interior });
      if (layout.issues.length) continue;
      built += 1;
      const env = carcassEnvelope({ moduleType: 'STORAGE', ...size, line: STORAGE_LINE });
      const keys = new Set<string>();
      for (const p of layout.parts) {
        roles.add(p.role);
        expect(keys.has(p.key), `case ${n}: duplicate key ${p.key}`).toBe(false);
        keys.add(p.key);
        extent(p).forEach(([lo, hi], i) => {
          expect(lo, `case ${n} ${p.key}`).toBeGreaterThanOrEqual(env.min[i]!);
          expect(hi, `case ${n} ${p.key}`).toBeLessThanOrEqual(env.max[i]! + (i === 2 && p.kind === 'HARDWARE' ? 350 : 0));
        });
        expect(p.sizeMm.every((v) => v > 0 && v % 2 === 0)).toBe(true);
      }
      for (let i = 0; i < layout.parts.length; i++)
        for (let j = i + 1; j < layout.parts.length; j++) {
          if (overlaps(layout.parts[i]!, layout.parts[j]!)) throw new Error(`case ${n}: ${layout.parts[i]!.key} overlaps ${layout.parts[j]!.key}`);
        }
      const groups = new Set(layout.parts.flatMap((p) => (p.group ? [p.group] : [])));
      for (const g of groups) expect(layout.parts.some((p) => p.group === g && (p.role === 'DOOR' || p.role === 'DRAWER_FRONT'))).toBe(true);
      layout.parts.filter((p) => p.group).forEach((p) => expect(p.group).toMatch(/^(door|top)-b\d+-\d+$|^drawer-b\dz\d-\d$/));
    }
    // The generator covers every role it draws (so the property is not vacuous).
    expect(built).toBeGreaterThan(150);
    for (const role of ['SIDE', 'SHELF', 'HANGING_RAIL', 'DOOR', 'GLASS_PANE', 'DRAWER_FRONT', 'DRAWER_BOX', 'HANDLE', 'DIVIDER']) expect(roles.has(role), role).toBe(true);
  });
});
