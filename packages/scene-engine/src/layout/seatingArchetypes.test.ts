import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../geometry';
import { footprintOf, validateScene, type ProductDims } from '../validation';
import { evaluateSeatingLayout, seatingArchetypes, seatingArchetypesWithReasons, seatingFamilyContains, type SeatingCandidate } from './seatingArchetypes';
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
  it('golden: the best group is valid, every seat faces the table or the TV, table and rug sit on the TV axis, quarter turns, a clear path', () => {
    const input = inputOf(), before = JSON.stringify(input.scene);
    const generation = seatingArchetypesWithReasons(input);
    const candidates = generation.candidates, candidate = candidates[0]!;
    expect(candidates.length).toBeGreaterThanOrEqual(5);
    expect(candidates.length).toBeLessThanOrEqual(16);
    for (const c of candidates.slice(0, 5)) {
      expect(validateScene(input.room, sceneOf(input, c), input.products).ok).toBe(true);
      expect(c.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    }
    expect(['U', 'U-open']).toContain(candidate.archetype);
    const items = new Map(candidate.items.map((i) => [i.id, i]));
    const tv = items.get('tvstand')!, coffee = items.get('coffee')!, rug = items.get('rug')!;
    const normal = [Math.sin(tv.rotationY), Math.cos(tv.rotationY)], tangent = [normal[1]!, -normal[0]!];
    for (const item of [coffee, rug]) expect(Math.abs((item.position.x - tv.position.x) * tangent[0]! + (item.position.z - tv.position.z) * tangent[1]!)).toBeLessThanOrEqual(0.1);
    for (const id of ['sofa', 'loveseat', 'wing']) {
      const seat = items.get(id)!, angle = placedItemRotationY(seat, input.room.floorPolygon);
      const toward = (target: { position: { x: number; z: number } }) => {
        const dx = target.position.x - seat.position.x, dz = target.position.z - seat.position.z;
        return (dx * Math.sin(angle) + dz * Math.cos(angle)) / Math.hypot(dx, dz);
      };
      expect(Math.max(toward(coffee), toward(tv))).toBeGreaterThan(Math.cos(Math.PI / 3));
      const gap = polygonDistance(footprintCorners(footprintOf(seat, input.products.get(id)!, input.room.floorPolygon)),
        footprintCorners(footprintOf(coffee, input.products.get('coffee')!, input.room.floorPolygon)));
      expect(gap).toBeGreaterThanOrEqual(0.3 - 1e-6);
    }
    for (const item of candidate.items) expect(Math.sin(item.rotationY * 2)).toBeCloseTo(0, 7);
    const scene = sceneOf(input, candidate);
    expect(layoutUnreachableOpenings(input, scene)).toEqual([]);
    expect(candidate.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    expect(generation.reasons).not.toContain('NO_FEASIBLE_CANDIDATE');
    expect(JSON.stringify(input.scene)).toBe(before);
    for (const c of candidates) {
      expect(Object.values(c.costs).every(Number.isFinite)).toBe(true);
      expect(Object.values(c.costs).reduce((sum, value) => sum + value, 0)).toBeCloseTo(c.score, 8);
    }
    // Enumeration order cannot depend on catalogue or request insertion order.
    expect(seatingArchetypes({ ...input, requests: [...input.requests].reverse(), scene: { ...input.scene, items: [...input.scene.items].reverse() } })[0]).toEqual(candidate);
  });

  it('a-owner: the feasible owner variant (wing 0.7 m off the window wall) is inside the candidate family; rank and cost are reported', () => {
    const input = inputOf();
    // Owner reference poses (apps/api placement-bench a-owner expectedReference): sofa on the west wall, loveseat at the far
    // wall facing the TV, wing chair 0.7 m off the window wall, coffee table and rug on the TV axis.
    const poses: Record<string, [number, number, number]> = {
      loveseat: [2.4, 5.12, Math.PI], coffee: [2.4, 2.8, Math.PI / 2], wing: [4.31 - 0.7, 2.8, -Math.PI / 2],
      tvstand: [2.4, 0.21, 0], tv: [2.4, 0.21, 0], sofa: [0.48, 2.8, Math.PI / 2], rug: [2.4, 2.8, 0],
    };
    const variant = input.scene.items.map((i) => ({ ...i, origin: 'AI' as const,
      position: { ...i.position, x: poses[i.id]![0], z: poses[i.id]![1] }, rotationY: poses[i.id]![2] }));
    expect(seatingFamilyContains(input, variant)).toBe(true);
    const evaluation = evaluateSeatingLayout(input, variant);
    expect(evaluation).not.toBeNull();
    expect(evaluation!.valid).toBe(true);
    expect(Object.values(evaluation!.costs).every(Number.isFinite)).toBe(true);
    expect(Object.values(evaluation!.costs).reduce((a, b) => a + b, 0)).toBeCloseTo(evaluation!.score, 8);
    // Reported, not gated: no rank requirement (the sketch sheet prints rank and breakdown next to the top 3).
    expect(evaluation!.rank === null || evaluation!.rank >= 1).toBe(true);
  });

  it('candidates are compact AND wide: seat-to-table gaps and group widths vary across the family (no rug in the inventory)', () => {
    // With the a-owner rug in the inventory the hard rug rule (never larger than the group + 0.3 m) rules the tight groups out; without it the family spans both.
    const candidates = seatingArchetypesWithReasons(inputOf(['sofa', 'loveseat', 'wing', 'coffee', 'tvstand', 'tv']), { limit: 24 }).candidates;
    const gaps = candidates.map((c) => c.metrics!.coffeeGapMaxM!), widths = candidates.map((c) => c.metrics!.groupWidthM!);
    expect(Math.min(...gaps)).toBeLessThan(0.5);
    expect(Math.max(...widths) - Math.min(...widths)).toBeGreaterThan(0.3);
  });

  it('rug rule: with the rug in the inventory no candidate has a rug larger than the group + 0.3 m or lying on a seat beyond its front legs', () => {
    const input = inputOf();
    for (const c of seatingArchetypesWithReasons(input, { limit: 16 }).candidates) {
      const rug = c.items.find((i) => i.id === 'rug')!, dims = input.products.get(rug.productId)!;
      const quarter = Math.abs(Math.sin(rug.rotationY)) > 0.5;
      const rw = quarter ? dims.depth : dims.width, rd = quarter ? dims.width : dims.depth;
      const solid = c.items.filter((i) => ['sofa', 'loveseat', 'wing', 'coffee'].includes(i.id));
      const corners = solid.flatMap((i) => footprintCorners(footprintOf(i, input.products.get(i.id)!, input.room.floorPolygon)));
      const xs = corners.map((p) => p[0]), zs = corners.map((p) => p[1]);
      expect(rw).toBeLessThanOrEqual(Math.max(...xs) - Math.min(...xs) + 0.3 + 1e-6);
      expect(rd).toBeLessThanOrEqual(Math.max(...zs) - Math.min(...zs) + 0.3 + 1e-6);
    }
  });

  it('existing rug geometry is judged at its actual pose, without a free rotation or recentering', () => {
    const input = inputOf();
    const candidate = seatingArchetypes(input)[0]!;
    // A small rug beneath the table has neither oversize nor seat-body overlap.
    input.products = new Map(input.products);
    input.products.set('rug', { ...input.products.get('rug')!, width: 0.6, depth: 0.6 });
    const evaluate = (items: typeof candidate.items) => evaluateSeatingLayout(input, items, {}, [])!;
    expect(evaluate(candidate.items).costs.rugRule).toBe(0);
    const enlarged = { ...input, products: new Map(input.products) };
    enlarged.products.set('rug', { ...input.products.get('rug')!, width: 12, depth: 12 });
    const oversized = evaluateSeatingLayout(enlarged, candidate.items, {}, [])!;
    expect(oversized).not.toBeNull(); // Still scored; the physical validator independently rejects an out-of-room rug.
    expect(oversized.costs.rugRule).toBe(3);
    const sofa = candidate.items.find(i => i.id === 'sofa')!;
    const displaced = candidate.items.map(i => i.id === 'rug' ? { ...i, position: { ...i.position, x: sofa.position.x, z: sofa.position.z } } : i);
    expect(evaluate(displaced).costs.rugRule).toBe(3);
    expect(evaluate(displaced).score).toBeGreaterThan(evaluate(candidate.items).score);
  });

  it('TV present: no candidate leaves every seat looking away from the TV (30 deg), the sofa across a narrow room faces it', () => {
    const input = inputOf(['sofa', 'wing', 'coffee', 'tvstand']);
    input.room.floorPolygon = [[0, 0], [2.8, 0], [2.8, 6], [0, 6]];
    input.room.openings = [];
    // TV unit on the west wall (its current wall): the sofa goes on the east wall facing it across the width.
    const unit = input.scene.items.find((i) => i.id === 'tvstand')!;
    unit.position = { ...unit.position, x: 0.21, z: 3 };
    unit.rotationY = Math.PI / 2;
    const candidates = seatingArchetypes(input);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c) => c.wallIndex === 3 && !c.moved)).toBe(true);
    const angleToTv = (c: SeatingCandidate, id: string) => {
      const tv = c.items.find((i) => i.id === 'tvstand')!, seat = c.items.find((i) => i.id === id)!;
      const wanted = Math.atan2(tv.position.x - seat.position.x, tv.position.z - seat.position.z);
      return Math.abs(Math.atan2(Math.sin(wanted - seat.rotationY), Math.cos(wanted - seat.rotationY)));
    };
    for (const c of candidates) expect(Math.min(angleToTv(c, 'sofa'), angleToTv(c, 'wing'))).toBeLessThanOrEqual(Math.PI / 5);
    // The designer layout (sofa on the wall opposite the TV, armchair beside) is in the family and preferred over a sideways sofa.
    expect(angleToTv(candidates[0]!, 'sofa')).toBeLessThanOrEqual(Math.PI / 5);
  });

  it('huge room: reports NEEDS_SECOND_ZONE instead of stretching one group', () => {
    const input = inputOf(['sofa', 'coffee', 'tvstand']);
    input.room.floorPolygon = [[0, 0], [13, 0], [13, 9], [0, 9]];
    input.room.openings = [];
    const generation = seatingArchetypesWithReasons(input);
    expect(generation.reasons).toContain('NEEDS_SECOND_ZONE');
    expect(generation.candidates.length).toBeGreaterThan(0);
    expect(generation.candidates[0]!.metrics!.groupDiameterM!).toBeLessThanOrEqual(3.6);
    // A normal living room does not report it.
    expect(seatingArchetypesWithReasons(inputOf()).reasons).not.toContain('NEEDS_SECOND_ZONE');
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

  it('new groups in shallow rooms can shift the TV towards a wall end without blocking a window', () => {
    const input = inputOf(['sofa', 'wing', 'coffee', 'tvstand']);
    input.room.floorPolygon = [[0, 0], [2.8, 0], [2.8, 6], [0, 6]];
    input.room.openings = [];
    // Virtual, uncommitted TV: no current wall to preserve.
    const tv = input.scene.items.find(i => i.id === 'tvstand')!;
    tv.position = { x: 1.4, y: 0, z: 3 };
    const candidates = seatingArchetypesWithReasons(input, { limit: 32 }).candidates;
    const endInset = input.products.get('tvstand')!.width / 2 + 0.35;
    const shifted = candidates.filter(c => c.items.some(i => i.id === 'tvstand'
      && (Math.abs(i.position.z - endInset) < 1e-6 || Math.abs(i.position.z - (6 - endInset)) < 1e-6)));
    expect(shifted.length).toBeGreaterThan(0);
    expect(shifted.every(c => (c.costs.windowBlock ?? 0) === 0)).toBe(true);
    expect(shifted.every(c => c.walkwayWidthM >= 0.6)).toBe(true);
    expect(shifted.every(c => validateScene(input.room, sceneOf(input, c), input.products).ok)).toBe(true);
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

  it('window front: a seat blocking the window costs a clear defect, a clear window and a below-sill item cost nothing (evaluateSeatingLayout sees it too)', () => {
    // fixture window: east wall (x = 4.8), z 1.7..3.7, sill 0.9 m. Base = the owner variant (wing chair 0.7 m off the wall, z 2.8).
    const input = inputOf();
    const poses: Record<string, [number, number, number]> = {
      loveseat: [2.4, 5.12, Math.PI], coffee: [2.4, 2.8, Math.PI / 2], wing: [3.61, 2.8, -Math.PI / 2],
      tvstand: [2.4, 0.21, 0], tv: [2.4, 0.21, 0], sofa: [0.48, 2.8, Math.PI / 2], rug: [2.4, 2.8, 0],
    };
    const base = input.scene.items.map((i) => ({ ...i, origin: 'AI' as const, position: { ...i.position, x: poses[i.id]![0], z: poses[i.id]![1] }, rotationY: poses[i.id]![2] }));
    const move = (x: number, z: number) => base.map((i) => (i.id === 'wing' ? { ...i, position: { ...i.position, x, z } } : i));
    // wing chair (1.06 m high, 0.98 m deep) at 0.7 m off the wall: its back ends 0.2 m from the wall, but the 0.5 m strip is open -> clear
    const clear = evaluateSeatingLayout(input, base, {}, [])!;
    expect(clear.costs.windowBlock).toBe(0);
    const blocked = evaluateSeatingLayout(input, move(4.2, 2.8), {}, []);
    expect(blocked!.costs.windowBlock).toBeGreaterThanOrEqual(3);
    // clipping the window edge by < 15% of its width: small cost, not a serious defect
    const edge = evaluateSeatingLayout(input, move(4.2, 4.0), {}, []);
    expect(edge!.costs.windowBlock).toBeGreaterThan(0);
    expect(edge!.costs.windowBlock).toBeLessThan(3);
    // the same chair below the sill (0.5 m high): no cost
    const low = inputOf();
    low.products = new Map([...low.products, ['wing', { ...low.products.get('wing')!, height: 0.5 }]]);
    expect(evaluateSeatingLayout(low, move(4.2, 2.8), {}, [])!.costs.windowBlock).toBe(0);
    // generated candidates carry the per-term value
    expect(seatingArchetypes(input).every((c) => typeof c.costs.windowBlock === 'number')).toBe(true);
  });

  it('never returns an empty result silently: every failure carries reason codes', () => {
    const input = inputOf();
    const reasons = (i: LayoutInput, options = {}) => seatingArchetypesWithReasons(i, options);
    const tiny = { ...input, room: { ...input.room, floorPolygon: [[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][] } };
    expect(reasons(tiny)).toMatchObject({ candidates: [], reasons: ['NO_FEASIBLE_CANDIDATE'] });
    expect(reasons({ ...input, requests: input.requests.filter((r) => r.itemId !== 'sofa') }).reasons).toEqual(['LOCKED_OR_UNSUPPORTED']);
    expect(reasons({ ...input, requests: input.requests.filter((r) => r.itemId !== 'tv') }, { requireFocal: true }).reasons).toEqual(['NO_FOCAL']);
    expect(reasons({ ...input, relations: { wrong: true } }).reasons).toEqual(['INVALID_RELATIONS']);
    expect(reasons(inputOf(['coffee', 'tvstand'])).reasons).toEqual(['NO_SEATING']);
    expect(reasons(inputOf(['sofa', 'coffee']), { requireFocal: true }).reasons).toEqual(['NO_FOCAL']);
    const four = inputOf(['sofa', 'loveseat', 'wing', 'coffee', 'tvstand']);
    const extra = { ...four.scene.items.find((i) => i.id === 'wing')!, id: 'wing2' };
    four.scene.items.push(extra);
    four.requests.push({ itemId: 'wing2', productId: extra.productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' });
    four.relations = { items: four.scene.items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })) };
    expect(reasons(four).reasons).toEqual(['TOO_MANY_SEATS']);
    const barrier = inputOf(['sofa', 'coffee', 'tvstand']);
    barrier.room.openings = barrier.room.openings.filter((o) => o.type === 'DOOR');
    barrier.products = new Map([...barrier.products, ['barrier', { productId: 'barrier', width: 4.8, depth: 0.2, height: 0.5, anchorType: 'FLOOR' }]]);
    barrier.scene.items.push({ id: 'barrier', productId: 'barrier', anchor: 'FLOOR', origin: 'MANUAL', position: { x: 2.4, y: 0, z: 1.1 }, rotationY: 0, variantId: null, assetVersion: 1 });
    const blocked = reasons(barrier);
    expect(blocked.reasons).toEqual(['NO_FEASIBLE_CANDIDATE']);
    expect(Object.keys(blocked.rejected).length).toBeGreaterThan(0);
    expect(seatingArchetypes(tiny)).toEqual([]);
    expect(seatingArchetypes(barrier)).toEqual([]);
  });
});

describe('AI-31 T7: seat-to-table gap of an existing layout', () => {
  const ids = ['sofa', 'coffee', 'tvstand', 'tv'];
  const gapOf = (input: LayoutInput, items: SeatingCandidate['items']) => {
    const dims = (i: SeatingCandidate['items'][number]) => footprintCorners(footprintOf(i, input.products.get(i.productId)!, input.room.floorPolygon));
    return polygonDistance(dims(items.find((i) => i.id === 'sofa')!), dims(items.find((i) => i.id === 'coffee')!));
  };
  /** The best candidate with the coffee table slid along the sofa axis until the seat-to-table gap is `target`. */
  const withGap = (input: LayoutInput, best: SeatingCandidate, target: number) => {
    const sofa = best.items.find((i) => i.id === 'sofa')!, coffee = best.items.find((i) => i.id === 'coffee')!;
    const dx = coffee.position.x - sofa.position.x, dz = coffee.position.z - sofa.position.z;
    const horizontal = Math.abs(dx) > Math.abs(dz), sign = Math.sign(horizontal ? dx : dz);
    const shift = (target - gapOf(input, best.items)) * sign;
    return best.items.map((i) => i.id === 'coffee' ? { ...i, position: { ...i.position, x: i.position.x + (horizontal ? shift : 0), z: i.position.z + (horizontal ? 0 : shift) } } : i);
  };

  it('0.289 m is valid with a soft seatTableTight cost, 0.24 m is not scorable, 0.30 m has no such cost', () => {
    const input = inputOf(ids), best = seatingArchetypes(input)[0]!;
    const at = (gap: number) => { const items = withGap(input, best, gap); return { items, ev: evaluateSeatingLayout(input, items, {}, []), gap: gapOf(input, items) }; };
    const tight = at(0.289);
    expect(tight.gap).toBeCloseTo(0.289, 3);
    expect(tight.ev).not.toBeNull();
    expect(tight.ev!.costs.seatTableTight).toBeGreaterThanOrEqual(1);
    expect(tight.ev!.costs.seatTableTight).toBeLessThanOrEqual(2);
    expect(tight.ev!.valid).toBe(true);
    expect(at(0.24).ev).toBeNull();
    expect(at(0.31).ev!.costs.seatTableTight).toBeUndefined();
  });

  it('generator output is unchanged: no candidate has a seat closer than 0.30 m to the table or a seatTableTight cost', () => {
    const generation = seatingArchetypesWithReasons(inputOf(ids));
    expect(generation.candidates.length).toBeGreaterThan(0);
    for (const c of generation.candidates) {
      expect(c.metrics.coffeeGapMinM).toBeGreaterThanOrEqual(0.3 - 1e-9);
      expect(c.costs.seatTableTight).toBeUndefined();
    }
  });
});
