import { describe, expect, it } from 'vitest';
import { footprintCorners, convexPolygonsOverlap, itemDims, productDimsOf } from '@keyif/scene-engine';
import { acceptedBy, canCarry, cardAcceptedBy, carriesAnything, guestsOf, isHostItem, onTopSpot, showsGuestList } from './guests';
import {
  cushionProduct, guestOf, guestProducts, guestRoom, guestScene, placed, sofaProduct, tableProduct, vase2Product, vaseProduct,
  wardrobeProduct, worldItems,
} from './guests.fixtures';

describe('guestsOf (task 66-A G1)', () => {
  it('lists the SURFACE guests of a host in placement order, recessed guests included', () => {
    const scene = guestScene([
      placed('table', tableProduct.id),
      guestOf('b', vaseProduct.id, 'table', 3, 0.75, 3),
      placed('other', tableProduct.id, { position: { x: 5, y: 0, z: 5 } }),
      guestOf('x', vaseProduct.id, 'other', 5, 0.75, 5),
      guestOf('a', vase2Product.id, 'table', 3.3, 0.75, 3),
      // A recessed guest (a sink) also has a parentItemId.
      guestOf('sink', vaseProduct.id, 'table', 2.8, 0.7, 3),
    ]);
    expect(guestsOf(scene, 'table').map((i) => i.id)).toEqual(['b', 'a', 'sink']);
    expect(guestsOf(scene, 'other').map((i) => i.id)).toEqual(['x']);
    expect(guestsOf(scene, 'nothing')).toEqual([]);
  });

  it('leaves out kitchen slot guests, run members and modular members', () => {
    const scene = guestScene([
      placed('host', tableProduct.id),
      guestOf('plain', vaseProduct.id, 'host', 3, 0.75, 3),
      guestOf('slotted', vaseProduct.id, 'host', 3, 0.75, 3, { slot: { hostItemId: 'host', key: 'sink' } }),
      guestOf('runner', vaseProduct.id, 'host', 3, 0.75, 3, { runId: 'run-1' }),
      guestOf('modular', vaseProduct.id, 'host', 3, 0.75, 3, { compositionId: 'comp-1' }),
      // Not a SURFACE guest at all: a floor item that merely names a parent.
      placed('floorish', vaseProduct.id, { parentItemId: 'host' }),
    ]);
    expect(guestsOf(scene, 'host').map((i) => i.id)).toEqual(['plain']);
  });
});

describe('canCarry and friends', () => {
  const sofa = placed('sofa', sofaProduct.id);
  const table = placed('table', tableProduct.id);
  const wardrobe = placed('wardrobe', wardrobeProduct.id);

  it('a table carries objects, a sofa only cushions, a wardrobe nothing', () => {
    expect(canCarry(table, tableProduct, vaseProduct)).toBe(true);
    expect(canCarry(table, tableProduct, cushionProduct)).toBe(true);
    expect(canCarry(sofa, sofaProduct, cushionProduct)).toBe(true);
    expect(canCarry(sofa, sofaProduct, vaseProduct)).toBe(false);
    expect(canCarry(wardrobe, wardrobeProduct, vaseProduct)).toBe(false);
    expect(canCarry(wardrobe, wardrobeProduct, cushionProduct)).toBe(false);
    expect(canCarry(table, undefined, vaseProduct)).toBe(false);
    // A soft host only works on the floor.
    expect(canCarry({ anchor: 'WALL' }, sofaProduct, cushionProduct)).toBe(false);
  });

  it('acceptedBy filters hydrated products through the shared rule', () => {
    expect(acceptedBy(sofa, sofaProduct, guestProducts).map((p) => p.id)).toEqual(['cushion-p']);
    expect(acceptedBy(wardrobe, wardrobeProduct, guestProducts)).toEqual([]);
    expect(acceptedBy(table, tableProduct, [vaseProduct, cushionProduct]).map((p) => p.id)).toEqual(['vase-p', 'cushion-p']);
  });

  it('cardAcceptedBy prefilters catalogue cards: carriesItems keeps all, a soft host its guest categories', () => {
    const card = (slug: string) => ({ category: { slug } });
    expect(cardAcceptedBy(tableProduct, card('vazo-obje'))).toBe(true);
    expect(cardAcceptedBy(sofaProduct, card('kirlent'))).toBe(true);
    expect(cardAcceptedBy(sofaProduct, card('vazo-obje'))).toBe(false);
    expect(cardAcceptedBy(wardrobeProduct, card('kirlent'))).toBe(false);
    expect(cardAcceptedBy(undefined, card('kirlent'))).toBe(false);
  });

  it('the button shows on a host with guests or one that can carry, never on a wardrobe or a guest', () => {
    const scene = guestScene(worldItems());
    expect(carriesAnything(tableProduct)).toBe(true);
    expect(carriesAnything(sofaProduct)).toBe(true);
    expect(carriesAnything(wardrobeProduct)).toBe(false);
    expect(showsGuestList(scene, scene.items.find((i) => i.id === 'table'), tableProduct)).toBe(true);
    expect(showsGuestList(scene, scene.items.find((i) => i.id === 'wardrobe'), wardrobeProduct)).toBe(false);
    // A host that carried guests once keeps the list even when its product no longer says it can carry.
    const odd = guestScene([placed('w', wardrobeProduct.id), guestOf('g', vaseProduct.id, 'w', 3, 1, 3)]);
    expect(showsGuestList(odd, odd.items[0], wardrobeProduct)).toBe(true);
    expect(showsGuestList(scene, scene.items.find((i) => i.id === 'vase1'), vaseProduct)).toBe(false);
    expect(isHostItem(placed('c', 'x', { compositionId: 'k' }))).toBe(false);
    expect(isHostItem(placed('c', 'x', { anchor: 'CEILING' }))).toBe(false);
  });
});

describe('onTopSpot', () => {
  const dims = new Map([tableProduct, vaseProduct, vase2Product].map((p) => [p.id, productDimsOf(p)] as const));
  const table = placed('table', tableProduct.id);
  const polygon = guestRoom.floorPolygon;
  const next = (siblings: ReturnType<typeof guestOf>[]) =>
    onTopSpot(table, dims.get(tableProduct.id)!, guestOf('new', vaseProduct.id, 'table', 0, 0, 0), dims.get(vaseProduct.id)!,
      siblings.map((item) => ({ item, dims: itemDims(item, dims)! })), polygon);

  it('takes the centre first, then spots clear of every sibling, at the table-top height', () => {
    const first = next([])!;
    expect(first.position).toMatchObject({ x: 3, z: 3 });
    expect(first.position.y).toBeCloseTo(0.75);
    const siblings = [guestOf('s1', vaseProduct.id, 'table', first.position.x, first.position.y, first.position.z)];
    const second = next(siblings)!;
    const box = (x: number, z: number) => footprintCorners({ cx: x, cz: z, width: 0.2, depth: 0.2, rotationY: 0 });
    expect(convexPolygonsOverlap(box(second.position.x, second.position.z), box(first.position.x, first.position.z))).toBe(false);
  });

  it('is null when the top is full', () => {
    const siblings: ReturnType<typeof guestOf>[] = [];
    for (let i = 0; i < 100; i++) {
      const spot = next(siblings);
      if (!spot) break;
      siblings.push(guestOf(`s${i}`, vaseProduct.id, 'table', spot.position.x, spot.position.y, spot.position.z));
    }
    // 1.2 x 0.8 m with 0.2 m vases and a 1 cm gap: a handful, never a hundred.
    expect(siblings.length).toBeGreaterThanOrEqual(10);
    expect(siblings.length).toBeLessThan(40);
    expect(next(siblings)).toBeNull();
  });
});
