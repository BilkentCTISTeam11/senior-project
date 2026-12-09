/**
 * CV3-09s-2 — `shelfCells` (the cells the fill and shelf hosting share), `shelfCellsWorld`, `shelfFit` and `shelfSupport`.
 */
import { describe, expect, it } from 'vitest';
import { type StorageInterior } from '@keyif/scene-schema';
import { carcassLayout } from '../carcass/parts';
import { type CarcassInput } from '../carcass/partFormat';
import { type Footprint } from '../geometry';
import { LED_STRIP, SLIDING_TRACK_ZONE } from './constants';
import { SHELF_HEADROOM, SHELF_SIDE_GAP, shelfCells, shelfCellsWorld, shelfCellKey, shelfFit, shelfHostOf, shelfSupport, type ShelfHostPose } from './cells';
import { fillExtent, storageFill, type FillInstance } from './fill';
import { type ResolvedInterior } from './interior';
import { CORNER_PRESET, SLIDING_PRESET, STORAGE_PRESETS, extent, storageInput } from './storageLine.testkit';

const GAP = 100;
const layoutOf = (input: CarcassInput) => {
  const layout = carcassLayout(input);
  expect(layout.issues).toEqual([]);
  return { layout, interior: input.interior as ResolvedInterior };
};
const preset = (name: keyof typeof STORAGE_PRESETS, interior: StorageInterior = STORAGE_PRESETS[name].interior) =>
  layoutOf(storageInput('STORAGE', interior, { size: STORAGE_PRESETS[name].size }));
const sliding = () => layoutOf(storageInput('STORAGE_SLIDING', SLIDING_PRESET.interior, { size: SLIDING_PRESET.size, options: { panels: 3 } }));
const corner = () => layoutOf(storageInput('STORAGE_CORNER', CORNER_PRESET.open, { size: CORNER_PRESET.size, options: CORNER_PRESET.options }));

const CASES = { bookcase: () => preset('bookcase'), tv: () => preset('tv'), wardrobe: () => preset('wardrobe'), vestiyer: () => preset('vestiyer'), sliding };

describe('shelfCells: geometry', () => {
  it('one cell per shelf plus one in every SHELVES zone, bays left to right, cells bottom up; none in HANG or DRAWERS zones', () => {
    for (const [name, make] of Object.entries(CASES)) {
      const { layout, interior } = make();
      const cells = shelfCells(layout.parts, interior);
      const expected = interior.bays.flatMap((bay) => bay.zones.filter((z) => z.kind === 'SHELVES').flatMap((z) => Array.from({ length: z.n + 1 }, (_, k) => `${z.key}:${k}`)));
      expect(cells.map(shelfCellKey), name).toEqual(expected);
      expect(cells.length, name).toBeGreaterThan(0);
    }
  });

  it('floors are the tops of the shelves (or the zone floor), ceilings the shelf bottoms (or the zone top); u between the bay faces, w back face to shelf front', () => {
    for (const [name, make] of Object.entries(CASES)) {
      const { layout, interior } = make();
      const bottom = layout.parts.find((p) => p.role === 'BOTTOM' && p.zone === undefined && p.group === undefined)!;
      const back = layout.parts.find((p) => p.role === 'BACK' && p.zone === undefined && p.group === undefined)!;
      const oy = extent(bottom)[1]![1];
      const ox = extent(bottom)[0]![0];
      for (const c of shelfCells(layout.parts, interior)) {
        const bay = interior.bays.find((b) => b.index === c.bay)!;
        const zone = bay.zones.find((z) => z.key === c.zone)!;
        const shelves = layout.parts.filter((p) => p.role === 'SHELF' && p.zone === c.zone).map(extent).sort((a, b) => a[1]![0] - b[1]![0]);
        expect(c.y[0], `${name} ${shelfCellKey(c)}`).toBe(c.cell === 0 ? oy + zone.y0 : shelves[c.cell - 1]![1]![1]);
        expect(c.y[1], `${name} ${shelfCellKey(c)}`).toBe(c.cell === shelves.length ? oy + zone.y1 : shelves[c.cell]![1]![0]);
        expect(c.u).toEqual([ox + bay.x0, ox + bay.x1]);
        expect(c.w[0]).toBe(extent(back)[2]![1]);
        // The shelf front: every shelf of the zone ends there.
        for (const s of shelves) expect(s[2]![1]).toBe(c.w[1]);
        expect(c.y[1]).toBeGreaterThan(c.y[0]);
      }
    }
  });

  it('every shelf fill instance lies in exactly one cell of its zone, inside the fill clearance (the fill and the cells agree)', () => {
    for (const [name, make] of Object.entries(CASES)) {
      const { layout, interior } = make();
      const cells = shelfCells(layout.parts, interior);
      const shelfZones = new Set(cells.map((c) => c.zone));
      for (const seed of ['a', 'b', 'c']) {
        const fill = storageFill(layout, interior, seed).filter((i) => shelfZones.has(i.zone));
        for (const i of fill) {
          const [ex, ey, ez] = fillExtent(i);
          const bottom = i.positionMm[1] - ey / 2;
          const inside = cells.filter((c) => c.zone === i.zone && bottom >= c.y[0] && bottom + ey <= c.y[1] + (c.led ? 80 : 0));
          expect(inside, `${name} ${seed} ${i.zone}`).toHaveLength(1);
          const c = inside[0]!;
          expect(i.positionMm[0] - ex / 2).toBeGreaterThanOrEqual(c.u[0] + GAP);
          expect(i.positionMm[0] + ex / 2).toBeLessThanOrEqual(c.u[1] - GAP);
          expect(i.positionMm[2] - ez / 2).toBeGreaterThanOrEqual(c.w[0] + GAP);
          expect(i.positionMm[2] + ez / 2).toBeLessThanOrEqual(c.w[1] - GAP);
        }
      }
    }
  });

  it('facts for the callers: front, closed front, sliding, a wardrobe-like module (HANG zone)', () => {
    const book = preset('bookcase');
    const bc = shelfCells(book.layout.parts, book.interior);
    expect(bc.filter((c) => c.zone.endsWith('z1')).every((c) => c.front === 'DOOR' && c.closedFront)).toBe(true);
    expect(bc.filter((c) => c.zone.endsWith('z2')).every((c) => c.front === 'OPEN' && !c.closedFront)).toBe(true);
    expect(bc.every((c) => !c.sliding && !c.moduleHasHang && !c.led)).toBe(true);
    const ward = preset('wardrobe');
    expect(shelfCells(ward.layout.parts, ward.interior).every((c) => c.moduleHasHang && c.closedFront && c.bay === 2)).toBe(true);
    const sl = sliding();
    const sc = shelfCells(sl.layout.parts, sl.interior);
    expect(sc.every((c) => c.sliding && c.closedFront && c.front === 'OPEN' && c.moduleHasHang)).toBe(true);
  });

  it('sliding: the track zone and the shelf setback come off the front', () => {
    const { layout, interior } = sliding();
    const bottom = layout.parts.find((p) => p.role === 'BOTTOM' && p.zone === undefined && p.group === undefined)!;
    for (const c of shelfCells(layout.parts, interior)) expect(c.w[1]).toBe(extent(bottom)[2]![1] - SLIDING_TRACK_ZONE * 10_000 - 200);
  });

  it('LED lowers every ceiling by the strip height; floors unchanged', () => {
    const plain = preset('bookcase');
    const led = preset('bookcase', { ...STORAGE_PRESETS.bookcase.interior, led: true });
    const a = shelfCells(plain.layout.parts, plain.interior);
    const b = shelfCells(led.layout.parts, led.interior);
    expect(b.map((c) => c.y[0])).toEqual(a.map((c) => c.y[0]));
    expect(b.map((c) => c.y[1])).toEqual(a.map((c) => c.y[1] - LED_STRIP.height * 10_000));
    expect(b.every((c) => c.led)).toBe(true);
  });

  it('a corner, a filler and an end panel host nothing', () => {
    const c = corner();
    expect(shelfCells(c.layout.parts, c.interior)).toEqual([]);
    for (const moduleType of ['STORAGE_FILLER', 'STORAGE_END_PANEL'] as const) {
      const layout = carcassLayout({ moduleType, width: 0.08, height: 2.4, depth: 0.6, options: {}, line: storageInput('STORAGE', undefined).line, handle: 'bar', inRun: true });
      expect(shelfCells(layout.parts, { bays: [], topBox: null })).toEqual([]);
    }
  });
});

describe('storageFill: reserved cells', () => {
  const { layout, interior } = preset('bookcase');
  const cellOf = (i: FillInstance) => shelfCells(layout.parts, interior).find((c) => c.zone === i.zone && i.positionMm[1] - fillExtent(i)[1] / 2 >= c.y[0] && i.positionMm[1] + fillExtent(i)[1] / 2 <= c.y[1])!;
  it('reserving one cell removes only its instances; the rest is byte-identical; an empty set changes nothing', () => {
    const all = storageFill(layout, interior, 'item-1');
    expect(storageFill(layout, interior, 'item-1', { reserved: new Set() })).toEqual(all);
    const occupied = [...new Set(all.map((i) => shelfCellKey(cellOf(i))))];
    expect(occupied.length).toBeGreaterThan(2);
    for (const key of occupied) {
      const kept = storageFill(layout, interior, 'item-1', { reserved: new Set([key]) });
      expect(kept, key).toEqual(all.filter((i) => shelfCellKey(cellOf(i)) !== key));
      expect(kept.length).toBeLessThan(all.length);
    }
  });
});

describe('shelfFit / shelfSupport', () => {
  const pose: ShelfHostPose = { position: { x: 2, y: 0.1, z: 3 }, rotationY: 0 };
  const { layout, interior } = preset('bookcase');
  const host = shelfHostOf(pose, layout, interior);
  // b1z2:1 is an open cell of the bookcase's left bay; b1z1:0 is behind a door.
  const open = host.cells.find((c) => c.zone === 'b1z2' && c.cell === 1)!;
  const door = host.cells.find((c) => c.zone === 'b1z1' && c.cell === 0)!;
  /** A footprint centred in `cell` (host-local `dx`, `dz` offsets), for the host at `p`. */
  const at = (cell: typeof open, width: number, depth: number, dx = 0, dz = 0, p: ShelfHostPose = pose, rot = 0): Footprint => {
    const lx = (cell.x[0] + cell.x[1]) / 2 + dx;
    const lz = (cell.z[0] + cell.z[1]) / 2 + dz;
    const c = Math.cos(p.rotationY);
    const s = Math.sin(p.rotationY);
    return { cx: p.position.x + lx * c + lz * s, cz: p.position.z - lx * s + lz * c, width, depth, rotationY: p.rotationY + rot };
  };
  const clearH = (c: typeof open) => c.ceilingY - c.floorY;

  it('world cells: metres, floor and ceiling at the host height', () => {
    const [raw] = shelfCells(layout.parts, interior);
    const [w] = shelfCellsWorld(pose, [raw!]);
    expect(w!.floorY).toBeCloseTo(0.1 + raw!.y[0] / 10_000, 9);
    expect(w!.x[1] - w!.x[0]).toBeCloseTo((raw!.u[1] - raw!.u[0]) / 10_000, 9);
  });

  it('supported: a small vase in an open cell rests on its floor', () => {
    const r = shelfSupport(host, { zone: 'b1z2', cell: 1 }, at(open, 0.1, 0.1), 0.15);
    expect(r).toMatchObject({ supported: true, baseY: open.floorY });
    expect(shelfSupport(host, { zone: 'b1z2', cell: 1 }, at(open, 0.1, 0.1), 0.15, { baseY: open.floorY + 0.005 }).supported).toBe(true);
  });

  it('shelf-missing: no such zone, or no such cell', () => {
    expect(shelfSupport(host, { zone: 'b3z1', cell: 0 }, at(open, 0.1, 0.1), 0.1)).toEqual({ supported: false, reason: 'shelf-missing' });
    expect(shelfSupport(host, { zone: 'b1z2', cell: 8 }, at(open, 0.1, 0.1), 0.1)).toEqual({ supported: false, reason: 'shelf-missing' });
    expect(shelfSupport({ interior: null, cells: [] }, { zone: 'b1z1', cell: 0 }, at(open, 0.1, 0.1), 0.1)).toEqual({ supported: false, reason: 'shelf-missing' });
  });

  it('shelf-zone: a HANG or DRAWERS zone, or a SHELVES zone of a corner', () => {
    const w = preset('wardrobe');
    const wh = shelfHostOf(pose, w.layout, w.interior);
    expect(shelfSupport(wh, { zone: 'b1z1', cell: 0 }, at(open, 0.1, 0.1), 0.1)).toEqual({ supported: false, reason: 'shelf-zone' });
    expect(shelfSupport(wh, { zone: 'b1z2', cell: 0 }, at(open, 0.1, 0.1), 0.1)).toEqual({ supported: false, reason: 'shelf-zone' });
    const c = corner();
    expect(shelfSupport(shelfHostOf(pose, c.layout, c.interior), { zone: 'b2z1', cell: 0 }, at(open, 0.1, 0.1), 0.1)).toEqual({ supported: false, reason: 'shelf-zone' });
  });

  it('shelf-recess: a recessed guest is refused on a shelf', () => {
    expect(shelfSupport(host, { zone: 'b1z2', cell: 1 }, at(open, 0.1, 0.1), 0.1, { recessed: true })).toEqual({ supported: false, reason: 'shelf-recess' });
  });

  it('shelf-footprint: side gaps, back face, and the front overhang only for an open front', () => {
    const width = open.x[1] - open.x[0];
    const depth = open.z[1] - open.z[0];
    expect(shelfFit(open, at(open, width - 2 * SHELF_SIDE_GAP, 0.1), 0.1)).toEqual({ fits: true });
    expect(shelfFit(open, at(open, width - 2 * SHELF_SIDE_GAP + 0.002, 0.1), 0.1)).toEqual({ fits: false, reason: 'shelf-footprint' });
    expect(shelfFit(open, at(open, 0.1, 0.1, 0, -depth / 2 - 0.001 + 0.05), 0.1)).toEqual({ fits: false, reason: 'shelf-footprint' });
    // 1.5 cm over the shelf front: fine on an open cell, not behind a door.
    const over = (c: typeof open) => at(c, 0.1, 0.1, 0, (c.z[1] - c.z[0]) / 2 - 0.05 + 0.015);
    expect(shelfFit(open, over(open), 0.1)).toEqual({ fits: true });
    expect(shelfFit(door, over(door), 0.1)).toEqual({ fits: false, reason: 'shelf-footprint' });
    expect(shelfFit(open, at(open, 0.1, 0.1, 0, (open.z[1] - open.z[0]) / 2 - 0.05 + 0.025), 0.1)).toEqual({ fits: false, reason: 'shelf-footprint' });
    // A quarter turn swaps the footprint's axes: a long thin guest fits along the shelf, not across it.
    expect(shelfFit(open, at(open, depth + 0.05, 0.05), 0.1)).toEqual({ fits: true });
    expect(shelfFit(open, at(open, depth + 0.05, 0.05, 0, 0, pose, Math.PI / 2), 0.1)).toEqual({ fits: false, reason: 'shelf-footprint' });
  });

  it('shelf-height: the guest must clear the shelf above less the headroom', () => {
    expect(shelfFit(open, at(open, 0.1, 0.1), clearH(open) - SHELF_HEADROOM)).toEqual({ fits: true });
    expect(shelfFit(open, at(open, 0.1, 0.1), clearH(open) - SHELF_HEADROOM + 0.001)).toEqual({ fits: false, reason: 'shelf-height' });
    expect(shelfSupport(host, { zone: 'b1z2', cell: 1 }, at(open, 0.1, 0.1), clearH(open))).toEqual({ supported: false, reason: 'shelf-height' });
  });

  it('base-height: a stored base off the cell floor by more than the tolerance', () => {
    expect(shelfSupport(host, { zone: 'b1z2', cell: 1 }, at(open, 0.1, 0.1), 0.1, { baseY: open.floorY + 0.02 })).toEqual({ supported: false, reason: 'base-height' });
  });

  it('a rotated host: the same local placement fits, footprints are judged in the host frame', () => {
    const turned: ShelfHostPose = { position: { x: -1, y: 0.2, z: 4 }, rotationY: Math.PI / 2 };
    const th = shelfHostOf(turned, layout, interior);
    const cell = th.cells.find((c) => c.zone === 'b1z2' && c.cell === 1)!;
    expect(shelfSupport(th, { zone: 'b1z2', cell: 1 }, at(cell, 0.2, 0.15, 0, 0, turned), 0.1)).toMatchObject({ supported: true, baseY: cell.floorY });
    expect(cell.floorY).toBeCloseTo(open.floorY + 0.1, 9);
    // Unturned footprint at the same world centre is too deep for the cell once seen in the host frame.
    const wide = cell.x[1] - cell.x[0] - 0.02;
    expect(shelfSupport(th, { zone: 'b1z2', cell: 1 }, at(cell, wide, 0.1, 0, 0, turned), 0.1).supported).toBe(true);
    expect(shelfSupport(th, { zone: 'b1z2', cell: 1 }, { ...at(cell, wide, 0.1, 0, 0, turned), rotationY: 0 }, 0.1)).toEqual({ supported: false, reason: 'shelf-footprint' });
  });
});
