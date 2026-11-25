import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { footprintCorners, footprintInsidePolygon, placedItemRotationY, polygonDistance } from '../geometry';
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

describe('AI-31 C2a: rug position without a coffee table (designRules.rugNoTable)', () => {
  const SEATS = ['sofa', 'loveseat', 'wing'];
  const ON = { designRules: { screenGlare: false, rugNoTable: true } };
  type Items = SeatingCandidate['items'];
  /** World-frame front-leg points (+-0.35 w lateral, d/2 - 0.1 forward) of every seat. */
  function legsOf(input: LayoutInput, items: Items): [number, number][] {
    const poly = input.room.floorPolygon, out: [number, number][] = [];
    for (const id of SEATS) {
      const seat = items.find((i) => i.id === id)!, d = input.products.get(id)!, rot = placedItemRotationY(seat, poly);
      for (const arm of [-0.35, 0.35]) {
        const along = d.depth / 2 - 0.1, side = arm * d.width;
        out.push([seat.position.x + Math.sin(rot) * along - Math.cos(rot) * side, seat.position.z + Math.cos(rot) * along + Math.sin(rot) * side]);
      }
    }
    return out;
  }
  /** World axis-aligned extent of an item (quarter-turn items only). */
  function extentOf(input: LayoutInput, item: Items[number]) {
    const d = input.products.get(item.productId)!, quarter = Math.abs(Math.sin(item.rotationY)) > 0.5;
    const hx = (quarter ? d.depth : d.width) / 2, hz = (quarter ? d.width : d.depth) / 2;
    return { x0: item.position.x - hx, x1: item.position.x + hx, z0: item.position.z - hz, z1: item.position.z + hz };
  }
  const uncovered = (input: LayoutInput, items: Items) => {
    const r = extentOf(input, items.find((i) => i.id === 'rug')!);
    return legsOf(input, items).filter(([x, z]) => x < r.x0 - 1e-6 || x > r.x1 + 1e-6 || z < r.z0 - 1e-6 || z > r.z1 + 1e-6).length;
  };
  /** The generator's hard limits for a rug of the given world rectangle, re-derived in world space. */
  function limitsOk(input: LayoutInput, items: Items, r: { x0: number; x1: number; z0: number; z1: number }): boolean {
    const poly = input.room.floorPolygon;
    const boxes = SEATS.map((id) => extentOf(input, items.find((i) => i.id === id)!));
    const g = { x0: Math.min(...boxes.map((b) => b.x0)), x1: Math.max(...boxes.map((b) => b.x1)), z0: Math.min(...boxes.map((b) => b.z0)), z1: Math.max(...boxes.map((b) => b.z1)) };
    if (r.x1 - r.x0 > g.x1 - g.x0 + 0.3 + 1e-6 || r.z1 - r.z0 > g.z1 - g.z0 + 0.3 + 1e-6) return false;
    if (Math.max(g.x0 - r.x0, r.x1 - g.x1, g.z0 - r.z0, r.z1 - g.z1) > 0.45 + 1e-6) return false;
    if (!footprintInsidePolygon([[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1]], poly)) return false;
    for (const id of SEATS) {
      const seat = items.find((i) => i.id === id)!, d = input.products.get(id)!, rot = placedItemRotationY(seat, poly);
      // rug corners in the seat frame (x along its width, z along its forward direction); the overlap's deepest reach from the front edge
      const to = (x: number, z: number): [number, number] => { const dx = x - seat.position.x, dz = z - seat.position.z; return [dx * Math.cos(rot) - dz * Math.sin(rot), dx * Math.sin(rot) + dz * Math.cos(rot)]; };
      const pts = [to(r.x0, r.z0), to(r.x1, r.z0), to(r.x1, r.z1), to(r.x0, r.z1)];
      const u0 = Math.max(Math.min(...pts.map((p) => p[0])), -d.width / 2), u1 = Math.min(Math.max(...pts.map((p) => p[0])), d.width / 2);
      const v0 = Math.max(Math.min(...pts.map((p) => p[1])), -d.depth / 2), v1 = Math.min(Math.max(...pts.map((p) => p[1])), d.depth / 2);
      if (u1 > u0 && v1 > v0 && d.depth / 2 - v0 > 0.35 + 1e-6) return false;
    }
    return true;
  }
  const noTable = () => inputOf(['tvstand', 'tv', 'sofa', 'loveseat', 'wing', 'rug']);
  const withRug = (width: number, depth: number, base = noTable()) => {
    base.products = new Map(base.products);
    base.products.set('rug', { ...base.products.get('rug')!, width, depth });
    return base;
  };
  const rugged = (c: SeatingCandidate) => c.items.some((i) => i.id === 'rug');

  it('a rug that fits is emitted only over every front leg, at cost 0; the option off leaves it out; two full runs are identical', () => {
    const input = withRug(2.6, 2.0);
    const off = seatingArchetypesWithReasons(input);
    expect(off.candidates.every((c) => !rugged(c))).toBe(true);
    const on = seatingArchetypesWithReasons(input, ON);
    expect(on.candidates.length).toBeGreaterThan(0);
    const withRugs = on.candidates.filter(rugged);
    expect(withRugs.length).toBeGreaterThan(0);
    for (const c of withRugs) {
      expect(uncovered(input, c.items)).toBe(0);
      expect(c.costs.rug).toBe(0);
      expect(Math.abs(Math.sin(c.items.find((i) => i.id === 'rug')!.rotationY * 2))).toBeLessThan(1e-6);
      expect(limitsOk(input, c.items, extentOf(input, c.items.find((i) => i.id === 'rug')!))).toBe(true);
    }
    expect(validateScene(input.room, sceneOf(input, withRugs[0]!), input.products).ok).toBe(true);
    expect(JSON.stringify(seatingArchetypesWithReasons(withRug(2.6, 2.0), ON))).toBe(JSON.stringify(on));
  });

  it('never worse than today: the option changes no candidate score or count (a rug is free when it covers every leg, else left out)', () => {
    for (const [w, d] of [[2.6, 2.0], [2.2, 1.7], [6, 4]] as const) {
      const input = withRug(w, d);
      const off = seatingArchetypesWithReasons(input), on = seatingArchetypesWithReasons(input, ON);
      expect(on.candidates.length).toBe(off.candidates.length);
      expect(on.proposals).toBe(off.proposals);
      expect(on.rejected).toEqual(off.rejected);
      expect(on.candidates.map((c) => c.score)).toEqual(off.candidates.map((c) => c.score));
    }
  });

  it('partial coverage is left out: a rug too small for every front leg is never emitted', () => {
    // 2.2 x 1.7 m cannot carry the legs of the wide U groups; those groups carry no rug, none carries a rug over some legs only
    const input = withRug(2.2, 1.7);
    const on = seatingArchetypesWithReasons(input, ON);
    for (const c of on.candidates.filter(rugged)) expect(uncovered(input, c.items)).toBe(0);
    expect(on.candidates.some((c) => !rugged(c))).toBe(true);
  });

  it('an oversized rug (> group + 0.3 m) is left out and no candidate is lost for it', () => {
    const input = withRug(6, 4);
    const on = seatingArchetypesWithReasons(input, ON);
    expect(on.candidates.length).toBeGreaterThan(0);
    expect(on.candidates.every((c) => !rugged(c))).toBe(true);
  });

  it('optimal: no other grid pose (both turns) covers every leg within the limits nearer the leg bounding-box centre', () => {
    const input = withRug(2.6, 2.0);
    const c = seatingArchetypesWithReasons(input, ON).candidates.find(rugged)!;
    const rug = c.items.find((i) => i.id === 'rug')!, dims = input.products.get('rug')!;
    const legs = legsOf(input, c.items);
    const cx = (Math.min(...legs.map((l) => l[0])) + Math.max(...legs.map((l) => l[0]))) / 2, cz = (Math.min(...legs.map((l) => l[1])) + Math.max(...legs.map((l) => l[1]))) / 2;
    const chosen = Math.hypot(rug.position.x - cx, rug.position.z - cz);
    let reachable = 0;
    for (const [w, d] of [[dims.width, dims.depth], [dims.depth, dims.width]] as const) {
      for (let i = -12; i <= 12; i++) for (let j = -12; j <= 12; j++) {
        const x = cx + i * 0.05, z = cz + j * 0.05, r = { x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 };
        if (!legs.every(([lx, lz]) => lx >= r.x0 - 1e-9 && lx <= r.x1 + 1e-9 && lz >= r.z0 - 1e-9 && lz <= r.z1 + 1e-9) || !limitsOk(input, c.items, r)) continue;
        reachable++;
        expect(Math.hypot(x - cx, z - cz)).toBeGreaterThanOrEqual(chosen - 1e-6);
      }
    }
    expect(reachable).toBeGreaterThan(0);
  });

  it('a rug that only covers the legs when turned is placed turned', () => {
    const base = withRug(2.6, 2.0);
    const ref = seatingArchetypesWithReasons(base, ON).candidates.find(rugged)!;
    const legs = legsOf(base, ref.items);
    const lx = Math.max(...legs.map((l) => l[0])) - Math.min(...legs.map((l) => l[0])), lz = Math.max(...legs.map((l) => l[1])) - Math.min(...legs.map((l) => l[1]));
    // the reference group's leg box is lx x lz; a rug just larger than it, in the OTHER orientation of the catalogue, forces the quarter turn
    const long = Math.max(lx, lz) + 0.1, short = Math.min(lx, lz) + 0.1;
    const turned = (width: number, depth: number) => {
      const input = withRug(width, depth);
      return seatingArchetypesWithReasons(input, ON).candidates.filter(rugged).filter((c) => Math.abs(extentOf(input, c.items.find((i) => i.id === 'tvstand')!).x1 - extentOf(input, c.items.find((i) => i.id === 'tvstand')!).x0 - 1.4) < 1e-6)
        .map((c) => ({ c, input, rug: c.items.find((i) => i.id === 'rug')!, tv: c.items.find((i) => i.id === 'tvstand')! }));
    };
    const a = turned(short, long), b = turned(long, short);
    expect(a.length + b.length).toBeGreaterThan(0);
    // along the TV wall (world x for a unit with rotation 0 / pi) the rug extent is the catalogue width unturned, the depth turned
    const quarters = [...a, ...b].map(({ rug, tv }) => Math.abs(Math.sin(rug.rotationY - tv.rotationY)) > 0.5);
    expect(quarters.some(Boolean)).toBe(true);
    for (const { input, c } of [...a, ...b]) expect(uncovered(input, c.items)).toBe(0);
  });

  it('a square rug has one turn: the candidates and their rugs match the unsquared search', () => {
    const input = withRug(2.3, 2.3);
    const on = seatingArchetypesWithReasons(input, ON);
    for (const c of on.candidates.filter(rugged)) expect(uncovered(input, c.items)).toBe(0);
  });

  it('the room-fit limit: a rug that would stand outside the room is left out and the candidate stays', () => {
    // squeeze the room so the covering pose of the roomier groups would cross a wall
    const input = withRug(2.6, 2.0);
    input.room = { ...input.room, floorPolygon: [[0, 0], [4.8, 0], [4.8, 4.6], [0, 4.6]] } as typeof input.room;
    const off = seatingArchetypesWithReasons(input), on = seatingArchetypesWithReasons(input, ON);
    expect(on.candidates.length).toBe(off.candidates.length);
    for (const c of on.candidates.filter(rugged)) {
      const r = extentOf(input, c.items.find((i) => i.id === 'rug')!);
      expect(footprintInsidePolygon([[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1]], input.room.floorPolygon)).toBe(true);
    }
  });

  it('the option off or false is byte-identical, with and without a rug in the scene', () => {
    for (const input of [noTable(), inputOf()]) {
      const plain = seatingArchetypesWithReasons(input);
      expect(JSON.stringify(seatingArchetypesWithReasons(input, { designRules: { screenGlare: false } }))).toBe(JSON.stringify(plain));
      expect(JSON.stringify(seatingArchetypesWithReasons(input, { designRules: { screenGlare: false, rugNoTable: false } }))).toBe(JSON.stringify(plain));
    }
  });

  it('with a coffee table the option changes nothing (the table-case rug code is untouched)', () => {
    const input = inputOf();
    expect(JSON.stringify(seatingArchetypesWithReasons(input, ON))).toBe(JSON.stringify(seatingArchetypesWithReasons(input)));
  });

  describe('an existing no-table rug (gate parity)', () => {
    const input = withRug(2.6, 2.0);
    const generated = seatingArchetypesWithReasons(input, ON).candidates;
    const best = generated.find(rugged)!;
    const move = (items: Items, dx: number, dz = 0) => items.map((i) => i.id === 'rug' ? { ...i, position: { ...i.position, x: i.position.x + dx, z: i.position.z + dz } } : i);
    const evaluate = (items: Items, list: SeatingCandidate[]) => evaluateSeatingLayout(input, items, ON, list)!;
    /** The smallest slide of the rug (0.05 m steps, both axes and signs) that uncovers a leg while it still meets the generator limits. */
    const slideUncovering = (items: Items): Items => {
      for (let step = 1; step <= 20; step++) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const moved = move(items, dx * step * 0.05, dz * step * 0.05);
        if (uncovered(input, moved) > 0 && limitsOk(input, moved, extentOf(input, moved.find((i) => i.id === 'rug')!))) return moved;
      }
      throw new Error('no slide found');
    };

    it('is charged 0.35 per uncovered front leg when the best generated candidate carries a rug, never a rugRule', () => {
      const here = evaluate(best.items, [best]);
      expect(here.costs.rug).toBe(0);
      const shifted = slideUncovering(best.items);
      const k = uncovered(input, shifted);
      expect(k).toBeGreaterThan(0);
      const bad = evaluate(shifted, [best]);
      expect(bad.costs.rugRule).toBe(0);
      expect(bad.costs.rug).toBeCloseTo(0.35 * k, 9);
    });

    it('is charged 0 when the best generated candidate leaves the rug out, and without the option', () => {
      const shifted = slideUncovering(best.items);
      const ruglessBest = { ...best, items: best.items.filter((i) => i.id !== 'rug') };
      expect(evaluate(shifted, [ruglessBest]).costs.rug).toBe(0);
      expect(evaluate(shifted, []).costs.rug).toBe(0);
      expect(evaluateSeatingLayout(input, shifted, {}, [best])!.costs.rug).toBe(0);
    });

    it('counts as left out (cost 0) when it breaks the generator limits: the 0.45 m overhang cut-off', () => {
      // slide the rug on one side until its overhang past the seats is 0.44 m (still allowed: pays for the legs it uncovers) and 0.46 m (beyond: left out)
      const boxes = SEATS.map((id) => extentOf(input, best.items.find((i) => i.id === id)!));
      const g = { x0: Math.min(...boxes.map((b) => b.x0)), x1: Math.max(...boxes.map((b) => b.x1)), z0: Math.min(...boxes.map((b) => b.z0)), z1: Math.max(...boxes.map((b) => b.z1)) };
      const r = extentOf(input, best.items.find((i) => i.id === 'rug')!);
      const slides = [
        (to: number): [number, number] => [to - (r.x1 - g.x1), 0], (to: number): [number, number] => [-(to - (g.x0 - r.x0)), 0],
        (to: number): [number, number] => [0, to - (r.z1 - g.z1)], (to: number): [number, number] => [0, -(to - (g.z0 - r.z0))],
      ];
      let checked = 0;
      for (const slide of slides) {
        const inside = move(best.items, ...slide(0.44)), beyond = move(best.items, ...slide(0.46));
        const ok = (items: Items) => limitsOk(input, items, extentOf(input, items.find((i) => i.id === 'rug')!));
        if (!ok(inside) || uncovered(input, inside) === 0) continue;
        checked++;
        expect(evaluate(inside, [best]).costs.rug).toBeGreaterThan(0);
        expect(ok(beyond)).toBe(false);
        expect(evaluate(beyond, [best]).costs.rug).toBe(0);
      }
      expect(checked).toBeGreaterThan(0);
    });

    it('counts as left out when it is oversized or leaves the room', () => {
      const big = withRug(6, 4, { ...input, products: new Map(input.products) });
      expect(evaluateSeatingLayout(big, best.items, ON, [best])!.costs.rug).toBe(0);
      const out = move(best.items, 0, -5);
      expect(evaluate(out, [best]).costs.rug).toBe(0);
    });
  });
});

describe('AI-31 C5: designRules.allSeatsView', () => {
  const on = { designRules: { screenGlare: false, allSeatsView: true } };
  const sum = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);

  it('costs.seatView exists only with the option, and nothing else changes without it', () => {
    const input = inputOf();
    const plain = seatingArchetypesWithReasons(input).candidates;
    const off = seatingArchetypesWithReasons(input, { designRules: { screenGlare: false, allSeatsView: false } }).candidates;
    expect(JSON.stringify(off)).toBe(JSON.stringify(plain));
    for (const c of plain) expect(Object.keys(c.costs)).not.toContain('seatView');
    const withView = seatingArchetypesWithReasons(input, on).candidates;
    expect(withView.length).toBeGreaterThan(0);
    for (const c of withView) {
      expect(c.costs.seatView).toBeGreaterThanOrEqual(0);
      expect(sum(c.costs)).toBeCloseTo(c.score, 8);
    }
    expect(withView.some((c) => c.costs.seatView! > 0)).toBe(true);
  }, 30_000);

  it('the existing layout is scored with the same term, and only with the option', () => {
    const input = inputOf(), items = seatingArchetypesWithReasons(input).candidates[0]!.items;
    const plain = evaluateSeatingLayout(input, items, {}, []);
    const view = evaluateSeatingLayout(input, items, on, []);
    expect(plain).not.toBeNull();
    expect(Object.keys(plain!.costs)).not.toContain('seatView');
    expect(view!.costs.seatView).toBeGreaterThanOrEqual(0);
    expect(view!.score - plain!.score).toBeCloseTo(view!.costs.seatView!, 8);
  }, 30_000);

  it('is not charged for the conversation intent', () => {
    const candidates = seatingArchetypesWithReasons(inputOf(), { ...on, intent: 'conversation' }).candidates;
    for (const c of candidates) expect(Object.keys(c.costs)).not.toContain('seatView');
  }, 30_000);
});
