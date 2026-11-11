import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../geometry';
import { pointInPolygon } from '../polygon';
import { footprintOf, validateScene, type ProductDims } from '../validation';
import { seatingArchetypes, type SeatingCandidate } from './seatingArchetypes';
import { layoutUnreachableOpenings } from './solve';
import type { LayoutInput } from './types';

const fixture = JSON.parse(readFileSync(join(__dirname, '__fixtures__/ai-rearrange-living.json'), 'utf8'));
function inputOf(ids?: string[]): LayoutInput {
  const scene = SceneDocumentSchema.parse(fixture.scene);
  if (ids) scene.items = scene.items.filter((i) => ids.includes(i.id));
  return {
    room: RoomDocumentSchema.parse(fixture.room), scene,
    products: new Map((fixture.products as ProductDims[]).map((d) => [d.productId, d])), fixtures: new Map(),
    requests: scene.items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor })),
    relations: { items: scene.items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })) },
    allowMoveManual: true,
  };
}

const sceneOf = (input: LayoutInput, candidate: SeatingCandidate) => ({
  ...input.scene, items: [...input.scene.items.filter((i) => !input.requests.some((r) => r.itemId === i.id)), ...candidate.items],
});

describe('AI-27b deterministic seating archetypes', () => {
  it('golden: a U around the table, on the TV axis, front legs on the actual rug, a clear door/window path', () => {
    const input = inputOf(), before = JSON.stringify(input.scene);
    const candidates = seatingArchetypes(input);
    const candidate = candidates[0];
    expect(candidates.length).toBeGreaterThanOrEqual(5);
    expect(candidates.length).toBeLessThanOrEqual(16);
    for (const c of candidates.slice(0, 5)) {
      expect(validateScene(input.room, sceneOf(input, c), input.products).ok).toBe(true);
      expect(c.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    }
    expect(candidate).toBeDefined();
    expect(candidate!.archetype).toBe('U-open');
    expect(candidate!.wallIndex).toBe(0);
    const items = new Map(candidate!.items.map((i) => [i.id, i]));
    const tv = items.get('tvstand')!, coffee = items.get('coffee')!, rug = items.get('rug')!;
    expect(items.get('sofa')!.rotationY).toBeCloseTo(Math.PI / 2);
    expect(items.get('wing')!.rotationY).toBeCloseTo(-Math.PI / 2);
    expect(items.get('loveseat')!.rotationY).toBeCloseTo(Math.PI);
    const wall = input.room.floorPolygon[candidate!.wallIndex]!;
    const normal = [Math.sin(tv.rotationY), Math.cos(tv.rotationY)];
    const tangent = [normal[1]!, -normal[0]!];
    expect(Math.abs((tv.position.x - wall[0]) * normal[0]! + (tv.position.z - wall[1]) * normal[1]!)).toBeCloseTo(0.24);
    for (const item of [coffee, rug]) expect(Math.abs((item.position.x - tv.position.x) * tangent[0]! + (item.position.z - tv.position.z) * tangent[1]!)).toBeLessThanOrEqual(0.1);
    const shape = (id: string) => footprintCorners(footprintOf(items.get(id)!, input.products.get(id)!, input.room.floorPolygon));
    for (const id of ['sofa', 'loveseat', 'wing']) {
      const seat = items.get(id)!, angle = placedItemRotationY(seat, input.room.floorPolygon);
      const dx = coffee.position.x - seat.position.x, dz = coffee.position.z - seat.position.z;
      expect((dx * Math.sin(angle) + dz * Math.cos(angle)) / Math.hypot(dx, dz)).toBeGreaterThan(0.99);
      expect(polygonDistance(shape(id), shape('coffee'))).toBeGreaterThanOrEqual(0.4 - 1e-6);
      expect(polygonDistance(shape(id), shape('coffee'))).toBeLessThanOrEqual(0.45 + 1e-6);
      const dims = input.products.get(id)!;
      for (const arm of [-0.35, 0.35]) expect(pointInPolygon([
        seat.position.x + Math.sin(angle) * (dims.depth / 2 - 0.1) + Math.cos(angle) * dims.width * arm,
        seat.position.z + Math.cos(angle) * (dims.depth / 2 - 0.1) - Math.sin(angle) * dims.width * arm,
      ], shape('rug'))).toBe(true);
    }
    for (const item of candidate!.items) expect(Math.sin(item.rotationY * 2)).toBeCloseTo(0, 7);
    const scene = sceneOf(input, candidate!);
    expect(validateScene(input.room, scene, input.products).ok).toBe(true);
    expect(layoutUnreachableOpenings(input, scene)).toEqual([]);
    expect(candidate!.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    expect(JSON.stringify(input.scene)).toBe(before);
    expect(seatingArchetypes(input)[0]).toEqual(candidate);
    // Enumeration order cannot depend on catalogue or request insertion order.
    expect(seatingArchetypes({ ...input, requests: [...input.requests].reverse(), scene: { ...input.scene, items: [...input.scene.items].reverse() } })[0]).toEqual(candidate);
  });

  it.each([
    { ids: ['sofa', 'coffee', 'tvstand'], types: ['single'] },
    { ids: ['sofa', 'wing', 'coffee', 'tvstand'], types: ['L'] },
    { ids: ['sofa', 'loveseat', 'coffee', 'tvstand'], types: ['facing', 'L'] },
  ])('$ids: applicable smaller formation', ({ ids, types }) => {
    const candidate = seatingArchetypes(inputOf(ids))[0];
    expect(candidate).toBeDefined();
    expect(types).toContain(candidate!.archetype);
  });

  it('narrow 2.8 × 6 room: keep the single group and circulation within the room', () => {
    const input = inputOf(['sofa', 'coffee', 'tvstand']);
    input.room.floorPolygon = [[0, 0], [2.8, 0], [2.8, 6], [0, 6]];
    const candidate = seatingArchetypes(input)[0];
    expect(candidate?.archetype).toBe('single');
    expect(candidate!.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    expect(validateScene(input.room, sceneOf(input, candidate!), input.products).ok).toBe(true);
  });

  it('a fixed focal is preserved by the pure generator', () => {
    const input = inputOf(['sofa', 'coffee', 'tvstand']);
    input.requests = input.requests.filter((r) => r.itemId !== 'tvstand');
    input.relations = { items: [{ item: 'sofa' }, { item: 'coffee' }] };
    const candidate = seatingArchetypes(input)[0]!;
    const scene = sceneOf(input, candidate);
    expect(scene.items.find((i) => i.id === 'tvstand')).toEqual(input.scene.items.find((i) => i.id === 'tvstand'));
    expect(validateScene(input.room, scene, input.products).ok).toBe(true);
  });

  it('no focal: pure generator can use a wall/view; the proposal gate requires a real focal', () => {
    const input = inputOf(['sofa', 'coffee']);
    expect(seatingArchetypes(input).length).toBeGreaterThan(0);
    expect(seatingArchetypes(input, { requireFocal: true })).toEqual([]);
  });

  it('supports a wall-mounted TV as the focal without changing its anchor or screen height', () => {
    const input = inputOf(['sofa', 'coffee', 'tv']);
    const tv = input.scene.items.find((i) => i.id === 'tv')!;
    tv.anchor = 'WALL';
    tv.wallIndex = 0;
    tv.position.y = 1;
    delete tv.parentItemId;
    input.products = new Map([...input.products, ['tv', { ...input.products.get('tv')!, anchorType: 'WALL', allowedAnchors: ['WALL'] }]]);
    input.requests = input.requests.map((r) => r.itemId === 'tv' ? { ...r, anchor: 'WALL' } : r);
    input.relations = { items: input.requests.map((r) => ({ item: r.itemId })) };
    const candidate = seatingArchetypes(input, { requireFocal: true })[0]!;
    expect(candidate).toBeDefined();
    expect(candidate.items.find((i) => i.id === 'tv')).toMatchObject({ anchor: 'WALL', wallIndex: candidate.wallIndex, position: { y: 1 } });
  });

  it('places an end table at a sofa arm and keeps the catalogue rug dimensions unchanged', () => {
    const input = inputOf(['sofa', 'coffee', 'tvstand']);
    input.products = new Map([...input.products, ['side', { productId: 'side', width: 0.35, depth: 0.4, height: 0.45, anchorType: 'FLOOR', categorySlug: 'yan-sehpa' }]]);
    input.requests.push({ itemId: 'side', productId: 'side', variantId: null, assetVersion: 1, anchor: 'FLOOR' });
    const before = JSON.stringify([...input.products]);
    const candidate = seatingArchetypes(input)[0]!;
    const sofa = candidate.items.find((i) => i.id === 'sofa')!, side = candidate.items.find((i) => i.id === 'side')!;
    const shape = (item: typeof sofa) => footprintCorners(footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon));
    expect(polygonDistance(shape(sofa), shape(side))).toBeCloseTo(0.05);
    expect(JSON.stringify([...input.products])).toBe(before);
  });

  it('rejects a barrier cutting off the entry even when the room has no other opening', () => {
    const input = inputOf(['sofa', 'coffee', 'tvstand']);
    input.room.openings = input.room.openings.filter((o) => o.type === 'DOOR');
    input.products = new Map([...input.products, ['barrier', { productId: 'barrier', width: 4.8, depth: 0.2, height: 0.5, anchorType: 'FLOOR' }]]);
    input.scene.items.push({ id: 'barrier', productId: 'barrier', anchor: 'FLOOR', origin: 'MANUAL', position: { x: 2.4, y: 0, z: 1.1 }, rotationY: 0, variantId: null, assetVersion: 1 });
    expect(seatingArchetypes(input)).toEqual([]);
  });

  it('falls back for impossible geometry, locked seats, locked surface guests, and invalid relations', () => {
    const input = inputOf();
    const tiny = { ...input, room: { ...input.room, floorPolygon: [[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][] } };
    expect(seatingArchetypes(tiny)).toEqual([]);
    expect(seatingArchetypes({ ...input, requests: input.requests.filter((r) => r.itemId !== 'sofa') })).toEqual([]);
    expect(seatingArchetypes({ ...input, requests: input.requests.filter((r) => r.itemId !== 'tv') }, { requireFocal: true })).toEqual([]);
    expect(seatingArchetypes({ ...input, relations: { wrong: true } })).toEqual([]);
  });
});
