import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { World, uuid } from './__fixtures__/world';
import { toCandidate } from './__fixtures__/world';
import type { Pick } from './budget';
import { baseboardKey, composeFinishes } from './compose';
import type { PlanSlot } from './slots';

const w = new World();
const roomId = uuid(1);
const pick = (category: string, slot: Partial<PlanSlot>, index = 0, variantIndex: number | null = null): Pick => {
  const p = w.product(category, index);
  return {
    slot: { slotId: 's1', category, kind: p.kind, layer: 'FLOOR', count: 1, priority: 3, mustHave: false, ...slot } as PlanSlot,
    candidates: [toCandidate(p)], candidateIndex: 0, variantIndex, pinned: false,
  };
};
const brief = { baseboard: true, lighting: 'DIM' as const, tone: 'DARK' as const };
const compose = (scene = emptyScene(roomId), picks: Pick[] = [], b = brief) => composeFinishes({ scene, picks, brief: b, fixtures: new Map() });

describe('composeFinishes', () => {
  it('floor and ceiling refs keep the existing key and add product and variant; the ceiling key defaults to ceiling/white', () => {
    const floor = pick('parke', { surfaceTarget: 'FLOOR' });
    const ceiling = pick('boya', { slotId: 's2', surfaceTarget: 'CEILING', layer: 'CEILING' }, 0);
    const scene = { ...emptyScene(roomId), floor: { key: 'floor/walnut' } };
    const out = compose(scene, [floor, ceiling]);
    expect(out.floor).toEqual({ key: 'floor/walnut', productId: floor.candidates[0]!.id });
    expect(out.ceiling).toEqual({ key: 'ceiling/white', productId: ceiling.candidates[0]!.id });
    expect(compose({ ...scene, ceiling: { key: 'ceiling/oak' } }, [ceiling]).ceiling?.key).toBe('ceiling/oak');
  });
  it('writes variants, the whole-wall paint and an accent wall; other explicit walls are replaced only by a whole-wall slot', () => {
    const wall = pick('boya', { slotId: 's3', surfaceTarget: 'WALL', layer: 'WALL' }, 1, 0);
    const accent = pick('boya', { slotId: 's4', surfaceTarget: 'WALL', accentWallIndex: 3, layer: 'WALL' }, 0);
    const scene = { ...emptyScene(roomId), walls: [{ wallIndex: 1, material: { key: 'wall/brick' } }] };
    const both = compose(scene, [wall, accent]);
    expect(both.defaultWall.productId).toBe(wall.candidates[0]!.id);
    expect(both.defaultWall.key).toBe('wall/paint-white');
    expect(both.walls).toEqual([{ wallIndex: 3, material: { key: 'wall/paint-white', productId: accent.candidates[0]!.id } }]);
    const onlyAccent = compose(scene, [accent]);
    expect(onlyAccent.walls.map((x) => x.wallIndex).sort()).toEqual([1, 3]);
  });
  it('LV-8 ADR-1 guard: a colorHex floor, ceiling, default wall and wall are the user\'s own and survive; plain refs are replaced as before', () => {
    const floor = pick('parke', { surfaceTarget: 'FLOOR' });
    const ceiling = pick('boya', { slotId: 's2', surfaceTarget: 'CEILING', layer: 'CEILING' }, 0);
    const wall = pick('boya', { slotId: 's3', surfaceTarget: 'WALL', layer: 'WALL' }, 1);
    const accent = pick('boya', { slotId: 's4', surfaceTarget: 'WALL', accentWallIndex: 1, layer: 'WALL' }, 0);
    const coloured = {
      ...emptyScene(roomId),
      floor: { key: 'floor/oak-light', colorHex: '#aa0000' },
      ceiling: { key: 'ceiling/white', colorHex: '#ffffff' },
      defaultWall: { key: 'wall/paint-white', colorHex: '#00aa00' },
      walls: [{ wallIndex: 1, material: { key: 'wall/paint-beige', colorHex: '#123456' } }, { wallIndex: 2, material: { key: 'wall/brick' } }],
    };
    const out = compose(coloured, [floor, ceiling, wall, accent]);
    expect(out.floor).toEqual(coloured.floor);
    expect(out.ceiling).toEqual(coloured.ceiling);
    expect(out.defaultWall).toEqual(coloured.defaultWall);
    expect(out.walls).toEqual([coloured.walls[0]]);
    expect(compose(emptyScene(roomId), [floor]).floor.productId).toBe(floor.candidates[0]!.id);
  });
  it('opening finishes carry product and variant and keep the style/colour the user chose', () => {
    const door = { ...pick('kapi', { slotId: 's5-o1', layer: 'DOOR', openingId: 'door-main', openingKind: 'DOOR' }, 0), };
    const scene = { ...emptyScene(roomId), openings: [{ openingId: 'door-main', style: 'PANEL' as const, color: 'oak' }] };
    const out = compose(scene, [door]);
    expect(out.openings).toEqual([{ openingId: 'door-main', style: 'PANEL', color: 'oak', productId: door.candidates[0]!.id }]);
  });
  it('baseboard: keeps an existing plain-paint key, never copies a wallpaper/tile defaultWall key, follows the tone, repairs bad keys', () => {
    const scene = emptyScene(roomId);
    expect(baseboardKey({ ...scene, baseboard: { key: 'wall/paint-sage', height: 0.08 } }, 'DARK')).toBe('wall/paint-sage');
    expect(baseboardKey({ ...scene, defaultWall: { key: 'wall/wallpaper-stripe', productId: uuid(5) } }, 'LIGHT')).toBe('wall/paint-white');
    expect(baseboardKey(scene, 'LIGHT')).toBe('wall/paint-white');
    expect(baseboardKey(scene, 'MID')).toBe('wall/paint-beige');
    expect(baseboardKey(scene, 'DARK')).toBe('wall/paint-charcoal');
    const out = compose({ ...scene, baseboard: { key: 'wall/tile-x', height: 0.06 } }, [], { ...brief, baseboard: false });
    expect(out.baseboard).toEqual({ key: 'wall/paint-white', height: 0.06 });
    const fresh = compose(scene);
    expect(fresh.baseboard).toEqual({ key: 'wall/paint-charcoal', height: 0.1 });
  });
  it('CV2-25 guard: a baseboard with any skirting-v1 field or a skirting/* key survives untouched, brief or not', () => {
    const scene = emptyScene(roomId);
    for (const baseboard of [
      { key: 'skirting/oak', height: 0.08 },
      { key: 'wall/paint-sage', height: 0.08, matchFloor: true as const },
      { key: 'wall/tile-x', height: 0.06, profile: 'bullnose' },
      { key: 'wall/paint-sage', height: 0.08, wallOverrides: [{ wallIndex: 0, at: [0, 0] as [number, number], enabled: false }] },
    ])
      for (const wanted of [true, false]) expect(compose({ ...scene, baseboard }, [], { ...brief, baseboard: wanted }).baseboard).toEqual(baseboard);
    // A legacy baseboard behaves exactly as before.
    expect(compose({ ...scene, baseboard: { key: 'wall/tile-x', height: 0.06 } }, [], { ...brief, baseboard: false }).baseboard).toEqual({ key: 'wall/paint-white', height: 0.06 });
  });
  it('sets the lighting preset and the first placed fixture (ceiling first); layers without a slot stay untouched', () => {
    const lamp = w.product('lambader');
    const pendant = w.product('avize-sarkit');
    const item = (id: string, productId: string, anchor: 'FLOOR' | 'CEILING'): PlacedItem => ({ id, productId, variantId: null, assetVersion: 2, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor, origin: 'AI' });
    const scene = { ...emptyScene(roomId), items: [item('l', lamp.id, 'FLOOR'), item('p', pendant.id, 'CEILING')], floor: { key: 'floor/x' } };
    const fixtures = new Map([
      [lamp.id, { productId: lamp.id, fixtureType: 'FLOOR_LAMP' as const, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' as const }],
      [pendant.id, { productId: pendant.id, fixtureType: 'PENDANT' as const, width: 1, depth: 1, height: 1, anchorType: 'CEILING' as const }],
    ]);
    const out = composeFinishes({ scene, picks: [], brief, fixtures });
    expect(out.lighting.preset).toBe('DIM');
    expect(out.lighting.fixtureItemId).toBe('p');
    expect(out.floor).toEqual({ key: 'floor/x' });
    expect(composeFinishes({ scene, picks: [], brief, fixtures: new Map() }).lighting.fixtureItemId).toBeNull();
  });
  it('PLACE_ONLY (no brief) writes nothing', () => {
    const scene = { ...emptyScene(roomId), baseboard: { key: 'wall/tile-x', height: 0.06 } };
    const floor = pick('parke', { surfaceTarget: 'FLOOR' });
    expect(composeFinishes({ scene, picks: [floor], brief: null, fixtures: new Map() })).toBe(scene);
  });
});
