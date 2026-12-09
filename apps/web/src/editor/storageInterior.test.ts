import { describe, expect, it } from 'vitest';
import { STORAGE_ZONES_TOTAL_MAX, type StorageInterior } from '@keyif/scene-schema';
import {
  setCellLed, setLed, setRunLed, setZoneLed, takesLed,
  addBay, addZoneAbove, allAlike, applyPreset, bayName, compatibleMembers, interiorShapeOf, sameShape, zoneTitle, applyPresetToAll, canAddZone, copyBayToAll, defaultInterior, equalizeBays, hitBox, interiorViewOf, moveBayDivider, moveSelection,
  moveZoneDivider, removeBay, zoneFrameOf, removeZone, setCount, setFront, setKind, setZoneHeight, splitBay, stepBayWidth, stepZoneHeight, type InteriorEdit,
} from './storageInterior';
import { storageCatalog, storageItem, storageProductId } from './three/storageTestKit';

const catalog = storageCatalog();
const view = (seed: string, extra?: Parameters<typeof storageItem>[3]) => {
  const item = storageItem(seed, 'i', undefined, extra);
  return interiorViewOf(item.config!, catalog.get(storageProductId(seed))!)!;
};
const must = (e: InteriorEdit): StorageInterior => {
  if (!e.ok) throw new Error(e.refusal);
  return e.interior;
};
const heights = (v: ReturnType<typeof view>, i: StorageInterior, bay = 0) => i.bays[bay]!.zones.map((z) => z.h);

describe('storageInterior edits', () => {
  it('resolves the default of a wardrobe', () => {
    const v = view('gardirop-kapakli');
    expect(v.resolved).not.toBeNull();
    expect(v.ctx.panelMm).toBe(18);
  });

  it('kind: drawers get a count and a height inside the drawer bounds; the front stays one the template offers', () => {
    const v = view('gardirop-kapakli');
    const next = must(setKind(v.interior, { bay: 0, zone: 2 }, 'DRAWERS', v.ctx));
    expect(next.bays[0]!.zones[2]).toMatchObject({ kind: 'DRAWERS', n: 1, h: 300 });
    expect(setKind(v.interior, { bay: 0, zone: 0 }, 'HANG', v.ctx)).toMatchObject({ ok: true });
    const kit = view('kitaplik');
    expect(setKind(kit.interior, { bay: 0, zone: 0 }, 'HANG', kit.ctx)).toEqual({ ok: false, refusal: 'kind-unavailable' });
  });

  it('count: ranges per kind', () => {
    const v = view('gardirop-kapakli');
    expect(setCount(v.interior, { bay: 0, zone: 2 }, 9, v.ctx)).toEqual({ ok: false, refusal: 'count-range' });
    expect(must(setCount(v.interior, { bay: 0, zone: 2 }, 3, v.ctx)).bays[0]!.zones[2]!.n).toBe(3);
    expect(setCount(v.interior, { bay: 0, zone: 1 }, 3, v.ctx)).toEqual({ ok: false, refusal: 'nothing' });
  });

  it('front: only declared; sliding is open only; a corner changes all fronts', () => {
    const v = view('gardirop-surgulu');
    expect(setFront(v.interior, { bay: 0, zone: 0 }, 'DOOR', v.ctx)).toEqual({ ok: false, refusal: 'front-unavailable' });
    const c = view('gardirop-kose');
    const next = must(setFront(c.interior, { bay: 0, zone: 0 }, 'OPEN', c.ctx));
    expect(next.bays.flatMap((b) => b.zones.map((z) => z.front))).toEqual(['OPEN', 'OPEN', 'OPEN', 'OPEN']);
  });

  it('height: a fixed zone takes it; the remainder zone moves its neighbour', () => {
    const v = view('gardirop-kapakli');
    expect(heights(v, must(setZoneHeight(v.interior, v.resolved!, { bay: 0, zone: 0 }, 350)))).toEqual([350, undefined, 300]);
    const hang = v.resolved!.bays[0]!.zones[1]!;
    const hangMm = (hang.y1 - hang.y0) / 10;
    const up = must(stepZoneHeight(v.interior, v.resolved!, { bay: 0, zone: 1 }, 10));
    // The zone above gives 10 mm, the remainder follows.
    expect(up.bays[0]!.zones[2]!.h).toBe(290);
    expect(up.bays[0]!.zones[1]!.h).toBeUndefined();
    expect(hangMm).toBeGreaterThan(800);
  });

  it('zone divider: both zones change, snaps, stops at drawer bounds, remainder absorbs', () => {
    const v = view('gardirop-kapakli');
    const moved = must(moveZoneDivider(v.interior, v.resolved!, 0, 0, 47, v.ctx, 10));
    expect(moved.bays[0]!.zones[0]!.h).toBe(350);
    // 2 drawers: at most 640 mm; a huge drag stops there.
    const far = must(moveZoneDivider(v.interior, v.resolved!, 0, 0, 5000, v.ctx, 10));
    expect(far.bays[0]!.zones[0]!.h).toBe(640);
    const low = must(moveZoneDivider(v.interior, v.resolved!, 0, 0, -5000, v.ctx, 10));
    expect(low.bays[0]!.zones[0]!.h).toBe(240);
  });

  it('bay divider: free bays are fixed except the last, the pair keeps its sum, bounds hold', () => {
    const v = view('gardirop-surgulu-genis');
    const total = v.resolved!.bays.map((b) => (b.x1 - b.x0) / 10);
    const moved = must(moveBayDivider(v.interior, v.resolved!, 0, 100, v.ctx, 10));
    expect(moved.bays[0]!.w).toBe(Math.round((Math.round(total[0]!) + 100) / 10) * 10);
    expect(moved.bays[2]!.w).toBeUndefined();
    expect(moved.bays[0]!.w! + moved.bays[1]!.w!).toBe(Math.round(total[0]!) + Math.round(total[1]!));
    const huge = must(moveBayDivider(v.interior, v.resolved!, 0, 99999, v.ctx));
    expect(huge.bays[0]!.w).toBe(1500);
    expect(huge.bays[1]!.w).toBe(Math.round(total[0]!) + Math.round(total[1]!) - 1500);
    expect(moveBayDivider(view('gardirop-kose').interior, view('gardirop-kose').resolved!, 0, 10, view('gardirop-kose').ctx)).toEqual({ ok: false, refusal: 'fixed-bays' });
  });

  it('bay width stepper moves the divider right of the bay, the last bay the one on its left', () => {
    const v = view('gardirop-kapakli', { interior: { bays: [{ zones: [{ kind: 'SHELVES', front: 'OPEN', n: 2 }] }, { zones: [{ kind: 'SHELVES', front: 'OPEN', n: 2 }] }] } });
    const w0 = Math.round((v.resolved!.bays[0]!.x1 - v.resolved!.bays[0]!.x0) / 10);
    expect(must(stepBayWidth(v.interior, v.resolved!, 0, 10, v.ctx)).bays[0]!.w).toBe(w0 + 10);
    expect(must(stepBayWidth(v.interior, v.resolved!, 1, 10, v.ctx)).bays[0]!.w).toBe(w0 - 10);
    expect(stepBayWidth(defaultInterior(v.ctx), v.resolved!, 0, 10, v.ctx)).toEqual({ ok: false, refusal: 'nothing' });
  });

  it('bays: add within the template limit, remove down to its minimum, split shares the width, equalise, copy', () => {
    const v = view('gardirop-kapakli');
    const two = must(addBay(v.interior, v.ctx));
    expect(two.bays).toHaveLength(2);
    expect(addBay(two, v.ctx)).toEqual({ ok: false, refusal: 'bays-cap' });
    expect(removeBay(v.interior, 0, v.ctx)).toEqual({ ok: false, refusal: 'last-bay' });
    expect(must(removeBay(two, 1, v.ctx)).bays).toHaveLength(1);
    const fixed: StorageInterior = { bays: [{ w: 600, zones: two.bays[0]!.zones }, { zones: two.bays[0]!.zones }] };
    const split = must(splitBay({ bays: [{ w: 601, zones: fixed.bays[0]!.zones }] }, 0, { ...v.ctx, declared: { ...v.ctx.declared, bays: { min: 1, max: 4 } } }));
    expect(split.bays.map((b) => b.w)).toEqual([291, 292]);
    expect(equalizeBays(fixed, v.ctx)).toMatchObject({ ok: true });
    expect(must(equalizeBays(fixed, v.ctx)).bays.every((b) => b.w === undefined)).toBe(true);
    const copied = must(copyBayToAll({ bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }, { zones: fixed.bays[1]!.zones }] }, 0));
    expect(copied.bays[1]!.zones).toEqual([{ kind: 'HANG', front: 'DOOR' }]);
    // Removing the free bay frees its neighbour.
    expect(must(removeBay({ bays: [{ w: 400, zones: fixed.bays[0]!.zones }, { zones: fixed.bays[1]!.zones }] }, 1, { ...v.ctx, declared: { ...v.ctx.declared, bays: { min: 1, max: 2 } } })).bays[0]!.w).toBeUndefined();
  });

  it('zones: split halves the height (the remainder moves up), remove hands the remainder on, the per-bay limit holds', () => {
    const v = view('gardirop-kapakli');
    const split = must(addZoneAbove(v.interior, v.resolved!, { bay: 0, zone: 0 }, v.ctx));
    expect(split.bays[0]!.zones.map((z) => z.h)).toEqual([141, 141, undefined, 300].map((x, i) => (i === 2 ? undefined : x)).slice(0, 4));
    const removed = must(removeZone(v.interior, { bay: 0, zone: 1 }));
    expect(removed.bays[0]!.zones.map((z) => z.h)).toEqual([undefined, 300]);
    expect(removeZone({ bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] }, { bay: 0, zone: 0 })).toEqual({ ok: false, refusal: 'last-zone' });
    const i: StorageInterior = { bays: [{ zones: [...Array.from({ length: 4 }, () => ({ kind: 'SHELVES' as const, n: 1, h: 300, front: 'OPEN' as const })), { kind: 'SHELVES' as const, n: 1, front: 'OPEN' as const }] }] };
    expect(canAddZone(i, 0, v.ctx)).toBe('bay-zones-cap');
  });

  it('the R5 total cap refuses the 25th zone', () => {
    const v = view('gardirop-kapakli');
    const zones = Array.from({ length: 4 }, () => ({ kind: 'SHELVES' as const, front: 'OPEN' as const, n: 1, h: 200 }));
    const bays = Array.from({ length: 6 }, () => ({ zones: [...zones.slice(0, 3), { kind: 'SHELVES' as const, front: 'OPEN' as const, n: 1 }] }));
    const ctx = { ...v.ctx, declared: { ...v.ctx.declared, bays: { min: 1, max: 6 }, zonesMax: 8 } };
    expect(zones.length * bays.length).toBe(24);
    expect(canAddZone({ bays }, 0, ctx)).toBe('zones-cap');
    expect(STORAGE_ZONES_TOTAL_MAX).toBe(24);
  });

  it('presets replace the bay zones within the offered kinds and fronts; reset is the template default', () => {
    const v = view('gardirop-kapakli');
    expect(must(applyPreset(v.interior, 0, 'doubleHang', v.ctx)).bays[0]!.zones.map((z) => z.kind)).toEqual(['HANG', 'HANG']);
    const kit = view('kitaplik');
    expect(applyPreset(kit.interior, 0, 'longHang', kit.ctx)).toEqual({ ok: false, refusal: 'kind-unavailable' });
    const sl = view('gardirop-surgulu');
    expect(must(applyPreset(sl.interior, 0, 'shelves', sl.ctx)).bays[0]!.zones[0]!.front).toBe('OPEN');
    expect(defaultInterior(v.ctx)).toEqual(v.ctx.declared.default);
  });

  it('applyPresetToAll puts the preset in every bay; a bay that refuses refuses the whole edit (09m1)', () => {
    const v = view('gardirop-kapakli');
    const two = must(splitBay(v.interior, 0, v.ctx));
    const bays = two.bays.length;
    expect(bays).toBe(2);
    const all = must(applyPresetToAll(two, 'longHang', v.ctx));
    expect(all.bays).toHaveLength(bays);
    expect(all.bays.every((b) => b.zones.length === 1 && b.zones[0]!.kind === 'HANG')).toBe(true);
    const kit = view('kitaplik');
    expect(applyPresetToAll(kit.interior, 'longHang', kit.ctx)).toEqual({ ok: false, refusal: 'kind-unavailable' });
    expect(two.bays[0]!.zones.length).toBeGreaterThan(1); // the input is not mutated
  });

  it('hitBox enlarges a small zone to 44 px and keeps it inside the frame; selection moves by arrows', () => {
    const b = hitBox({ x: 0, y: 100, w: 20, h: 10 }, { w: 300, h: 300 });
    expect(b.w).toBe(44);
    expect(b.h).toBe(44);
    expect(b.x).toBe(0);
    expect(b.y).toBe(83);
    const v = view('gardirop-kapakli');
    expect(moveSelection(v.interior, { bay: 0, zone: 0 }, 'up')).toEqual({ bay: 0, zone: 1 });
    expect(moveSelection(v.interior, { bay: 0, zone: 2 }, 'up')).toEqual({ bay: 0, zone: 2 });
    expect(moveSelection(v.interior, { bay: 0, zone: 1 }, 'right')).toEqual({ bay: 0, zone: 1 });
  });

  it('zoneFrameOf: the zone centre on the front, turned with the module; the span holds the bay', () => {
    const v = view('gardirop-kapakli');
    const item = storageItem('gardirop-kapakli', 'i', { x: 1, z: 0.4 });
    const f = zoneFrameOf(item, item.config!, v, { bay: 0, zone: 1 })!;
    expect(f.normal).toEqual([0, 1]);
    expect(f.target[2]).toBeCloseTo(0.4 + item.config!.depth / 2, 6);
    expect(f.target[0]).toBeCloseTo(1, 2);
    const zone = v.resolved!.bays[0]!.zones[1]!;
    expect(f.target[1]).toBeCloseTo(0.08 + 0.018 + (zone.y0 + zone.y1) / 20000, 6);
    const turned = zoneFrameOf({ ...item, rotationY: Math.PI / 2 }, item.config!, v, { bay: 0, zone: 1 })!;
    expect(turned.normal[0]).toBeCloseTo(1, 6);
    expect(turned.target[0]).toBeCloseTo(1 + item.config!.depth / 2, 6);
    expect(zoneFrameOf(item, item.config!, v, { bay: 3, zone: 0 })).toBeNull();
  });
});

describe('several modules at once (09m2)', () => {
  const wardrobe = (id: string, width?: number) => storageItem('gardirop-kapakli', id, undefined, width === undefined ? undefined : { width });
  it('compatibleMembers: the shape of the reference decides; a filler or a bookcase-less member is in neither list', () => {
    const v = view('gardirop-kapakli');
    const split = must(splitBay(v.interior, 0, v.ctx));
    const a = wardrobe('a');
    const b = { ...wardrobe('b'), config: { ...wardrobe('b').config!, interior: split } };
    const c = wardrobe('c');
    const r = compatibleMembers([a, b, c], catalog, 'a');
    expect(r).toEqual({ compatible: ['a', 'c'], skipped: ['b'] });
    expect(compatibleMembers([a, b, c], catalog, 'b')).toEqual({ compatible: ['b'], skipped: ['a', 'c'] });
    expect(sameShape(split, v.interior)).toBe(false);
    expect(interiorShapeOf(v.interior)).toEqual([v.interior.bays.length, ...v.interior.bays.map((x) => x.zones.length)]);
  });

  it('allAlike: the same interior and size', () => {
    const v = view('gardirop-kapakli');
    const base = { interior: v.interior, width: 1, height: 2.4 };
    expect(allAlike([base, { ...base }])).toBe(true);
    expect(allAlike([base, { ...base, width: 0.8 }])).toBe(false);
    expect(allAlike([base, { ...base, interior: must(splitBay(v.interior, 0, v.ctx)) }])).toBe(false);
  });

  it('zoneTitle and bayName speak in words', () => {
    const t = (key: string, o?: Record<string, unknown>) => `${key}${o ? JSON.stringify(o) : ''}`;
    expect(zoneTitle(t, 'HANG', 152)).toContain('zoneTitleWords');
    expect(bayName(t, 0, 3)).toContain('bayPos.left');
    expect(bayName(t, 1, 3)).toContain('bayPos.middle');
    expect(bayName(t, 1, 2)).toContain('bayPos.right');
    expect(bayName(t, 1, 5)).toContain('bayNumber');
  });
});

describe('setLed (CV3-09r-6)', () => {
  const base = { bays: [{ zones: [{ kind: 'HANG' as const, front: 'DOOR' as const }] }] };
  it('turns the option on, and off by dropping the key; an unchanged value is the interior itself', () => {
    const on = setLed(base, true);
    expect(on).toEqual({ ok: true, interior: { ...base, led: true } });
    expect(setLed(base, false)).toEqual({ ok: true, interior: base });
    expect(setLed(base, false).ok && (setLed(base, false) as { interior: unknown }).interior).toBe(base);
    const off = setLed({ ...base, led: true }, false);
    expect(off.ok && off.interior).toEqual(base);
    expect(off.ok && off.interior).not.toHaveProperty('led');
  });

  it('single cells write a mask from the top; all off becomes `led: false`; a new shelf count keeps it sane', () => {
    const shelves: StorageInterior = { led: true, bays: [{ zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN' }] }] };
    const ref = { bay: 0, zone: 0 };
    const { ctx } = view('gardirop-kapakli');
    const zoneOf = (e: ReturnType<typeof setCellLed>) => (e.ok ? e.interior.bays[0]!.zones[0]! : undefined);
    const run = (cells: number[]) => cells.reduce<StorageInterior>((i, c) => { const e = setCellLed(i, ref, c, false); return e.ok ? e.interior : i; }, shelves);
    expect(run([1, 3]).bays[0]!.zones[0]!.ledOff).toBe(0b1010);
    expect(zoneOf(setCellLed(run([1]), ref, 1, true))).toEqual(shelves.bays[0]!.zones[0]);
    expect(run([0, 1, 2, 3]).bays[0]!.zones[0]).toEqual({ kind: 'SHELVES', n: 3, front: 'OPEN', led: false });
    expect(zoneOf(setCellLed(run([0, 1, 2, 3]), ref, 2, true))).toEqual({ kind: 'SHELVES', n: 3, front: 'OPEN', ledOff: 0b1011 });
    expect(zoneOf(setZoneLed(run([1]), ref, true))).toEqual(shelves.bays[0]!.zones[0]);
    expect(zoneOf(setCount(run([0, 3]), ref, 1, ctx))).toMatchObject({ n: 1, ledOff: 0b01 });
    expect(zoneOf(setCount(run([0, 1]), ref, 1, ctx))).toMatchObject({ n: 1, led: false });
    expect(zoneOf(setCount(run([3]), ref, 1, ctx))).not.toHaveProperty('ledOff');
    expect(zoneOf(setKind(run([1]), ref, 'HANG', ctx))).not.toHaveProperty('ledOff');
    expect(setCellLed(shelves, ref, 7, false)).toEqual({ ok: true, interior: shelves });
  });
  it('one zone off writes `led: false`, on drops the key; a new kind of drawers drops it; a drawer zone refuses', () => {
    const on = { ...base, led: true };
    const off = setZoneLed(on, { bay: 0, zone: 0 }, false);
    expect(off.ok && off.interior.bays[0]!.zones[0]).toEqual({ kind: 'HANG', front: 'DOOR', led: false });
    expect(off.ok && off.interior.led).toBe(true);
    const back = off.ok ? setZoneLed(off.interior, { bay: 0, zone: 0 }, true) : off;
    expect(back.ok && back.interior).toEqual(on);
    expect(setZoneLed({ bays: [{ zones: [{ kind: 'DRAWERS', n: 2, front: 'DOOR' }] }] }, { bay: 0, zone: 0 }, false).ok).toBe(false);
    // The master off and on again keeps the zone choice.
    const cycled = off.ok ? setLed(off.interior, false) : off;
    expect(cycled.ok && cycled.interior.bays[0]!.zones[0]!.led).toBe(false);
  });

  it('"Tümü" never switches a corner bölüm on (no strip, no price) but still clears a stale one', () => {
    expect(takesLed('STORAGE')).toBe(true);
    expect(takesLed('STORAGE_CORNER')).toBe(false);
    expect(setRunLed({ interior: base, moduleType: 'STORAGE' }, true)).toEqual({ ok: true, interior: { ...base, led: true } });
    expect(setRunLed({ interior: base, moduleType: 'STORAGE_CORNER' }, true)).toEqual({ ok: true, interior: base });
    const cleared = setRunLed({ interior: { ...base, led: true }, moduleType: 'STORAGE_CORNER' }, false);
    expect(cleared.ok && cleared.interior).not.toHaveProperty('led');
  });
});

