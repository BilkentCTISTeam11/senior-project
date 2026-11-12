import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { CORNER_GAP, FLOOR_LAMP_SLUG, placeAccents } from './accentPlacement';

const fixture = JSON.parse(readFileSync(join(__dirname, '__fixtures__/ai-rearrange-living.json'), 'utf8'));
const room = RoomDocumentSchema.parse(fixture.room);
const base = SceneDocumentSchema.parse(fixture.scene);
const products = new Map<string, ProductDims>((fixture.products as ProductDims[]).map((d) => [d.productId, d]));
products.set('lamp', { productId: 'lamp', categorySlug: FLOOR_LAMP_SLUG, width: 0.5, depth: 0.5, height: 1.6, anchorType: 'FLOOR' } as ProductDims);
products.set('spot', { productId: 'spot', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.05, anchorType: 'CEILING' } as ProductDims);

const item = (id: string, productId: string, anchor: PlacedItem['anchor'], x: number, y: number, z: number): PlacedItem =>
  ({ id, productId, anchor, origin: 'AI', position: { x, y, z }, rotationY: 0, variantId: null, assetVersion: 1 }) as PlacedItem;
const sceneWith = (...extra: PlacedItem[]) => ({ ...base, items: [...base.items, ...extra] });
const lamp = (x: number, z: number) => item('lamp1', 'lamp', 'FLOOR', x, 0, z);
const gaps = (r: { x: number; z: number }) => [r.x - 0.25, 4.8 - r.x - 0.25, r.z - 0.25, 5.6 - r.z - 0.25];

describe('AI-29 step 5 accent placement', () => {
  it('from scratch: a free-standing lamp moves into an admissible corner (both walls within the corner gap), not into the door or window front', () => {
    const out = placeAccents({ room, scene: sceneWith(lamp(2.4, 4.2)), products, placedIds: new Set(['lamp1']), movedIds: new Set() });
    const d = out.trace.lamps[0]!;
    expect(d.choice).toBe('CORNER');
    expect(d.proposed.cost!.terms.corner).toBeGreaterThan(3);
    expect(d.chosen.cost!.terms.corner).toBe(0);
    expect(d.chosen.admissible).toBe(true);
    const placed = out.scene.items.find((i) => i.id === 'lamp1')!.position;
    expect(gaps(placed).filter((g) => g <= CORNER_GAP + 1e-6).length).toBeGreaterThanOrEqual(2);
    // The door corner (x 0.3-1.25, z 0) and the window front (east wall z 1.7-3.7) are never chosen.
    expect(placed.z < 1 && placed.x < 1.5).toBe(false);
    expect(placed.x > 4.2 && placed.z > 1.5 && placed.z < 3.9).toBe(false);
    expect(Object.keys(d.chosen.cost!.terms)).toEqual(['corner', 'seatDist', 'tvUnit']);
    expect(out.changed).toEqual(['lamp1']);
  });

  it('rearrange: a valid input pose in a corner is kept over a mid-room proposal (also when the corner test passes by 1 cm)', () => {
    const input = sceneWith(item('lamp1', 'lamp', 'FLOOR', 4.54, 0, 5.34));
    const out = placeAccents({ room, scene: sceneWith(lamp(2.4, 4.2)), input, products, placedIds: new Set(['lamp1']), movedIds: new Set(['lamp1']) });
    const d = out.trace.lamps[0]!;
    expect(d.choice).toBe('INPUT');
    expect(d.input!.cost!.wallGaps).toEqual([0.01, 0.01]);
    expect(out.scene.items.find((i) => i.id === 'lamp1')!.position).toMatchObject({ x: 4.54, z: 5.34 });
  });

  it('rearrange: an input pose that is invalid (inside the door swing) is not kept; the corner rule decides', () => {
    const input = sceneWith(item('lamp1', 'lamp', 'FLOOR', 0.75, 0, 0.5));
    const out = placeAccents({ room, scene: sceneWith(lamp(2.4, 4.2)), input, products, placedIds: new Set(['lamp1']), movedIds: new Set(['lamp1']) });
    const d = out.trace.lamps[0]!;
    expect(d.input!.admissible).toBe(false);
    expect(d.choice).not.toBe('INPUT');
    expect(d.chosen.cost!.terms.corner).toBe(0);
  });

  it('a worse input pose than the best corner by more than the margin loses; a lamp is untouched when no seat is placed', () => {
    const input = sceneWith(item('lamp1', 'lamp', 'FLOOR', 2.4, 0, 4.2));
    const out = placeAccents({ room, scene: sceneWith(lamp(2.4, 4.2)), input, products, placedIds: new Set(['lamp1']), movedIds: new Set(['lamp1']) });
    expect(out.trace.lamps[0]!.choice).toBe('CORNER');
    const noSeats = { ...base, items: [lamp(2.4, 4.2)] };
    const none = placeAccents({ room, scene: noSeats, products, placedIds: new Set(['lamp1']), movedIds: new Set() });
    expect(none.changed).toEqual([]);
    expect(none.trace.lamps).toEqual([]);
  });

  it('ceiling spots return to their valid input pose; an invalid one keeps the solver pose', () => {
    const solved = sceneWith(item('s1', 'spot', 'CEILING', 1, 2.65, 1), item('s2', 'spot', 'CEILING', 3, 2.65, 4));
    const input = sceneWith(item('s1', 'spot', 'CEILING', 4, 2.65, 4.5), item('s2', 'spot', 'CEILING', 40, 2.65, 40));
    const out = placeAccents({ room, scene: solved, input, products, placedIds: new Set(['s1', 's2']), movedIds: new Set(['s1', 's2']) });
    expect(out.trace.spots).toEqual({ restored: ['s1'], kept: ['s2'] });
    expect(out.scene.items.find((i) => i.id === 's1')!.position).toMatchObject({ x: 4, z: 4.5 });
    expect(out.scene.items.find((i) => i.id === 's2')!.position).toMatchObject({ x: 3, z: 4 });
  });

  it('group members are never touched', () => {
    const out = placeAccents({ room, scene: sceneWith(lamp(2.4, 4.2)), products, placedIds: new Set(['lamp1']), movedIds: new Set(), groupIds: new Set(['lamp1']) });
    expect(out.changed).toEqual([]);
  });
});
