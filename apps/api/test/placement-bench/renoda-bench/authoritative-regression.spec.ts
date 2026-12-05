import type { LayoutInput, LayoutResult, SpatialDestination } from '@keyif/scene-engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toCandidate } from '../../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, type LayoutRunner } from '../../../src/ai/propose/pipeline';
import { build, execute, helpersFor, outcomeOf } from './harness';

/*
 * S1.5 review regressions (scripted FakeAi, no paid call).
 *  B1  the non-canonical A5 path reads the user's ORIGINAL request, not the model-written brief: a number or a second reference the brief lost
 *      cannot be dropped silently.
 *  B2  (second describe) a repair can neither re-open a canonical item's relation nor replace a verified-better best with a regressing solve.
 */
afterEach(() => vi.unstubAllEnvs());

const samePose = (a: { position: object; rotationY: number } | undefined, b: { position: object; rotationY: number } | undefined) =>
  JSON.stringify([a?.position, a?.rotationY]) === JSON.stringify([b?.position, b?.rotationY]);

describe('B1: the A5 prechecks read userRequest, not the brief', () => {
  it.each([
    ['EN "1.5 m"', 'Move the coffee table 1.5 m away from the TV unit', 'Move it away from the TV'],
    ['TR "1,5 metre"', 'Sehpayı TV ünitesinden 1,5 metre uzaklaştır', 'Sehpayı TV ünitesinden uzaklaştır'],
  ])('a vague farther answer for a numeric request is MISSING_QUANTITY with zero movement (%s)', async (_name, userRequest, brief) => {
    const { world, scene } = build('living');
    const run = await execute({
      world, scene, brief, userRequest, moveItemIds: ['table-1'], reference: 'tv-1', executor: 'off', hierarchical: 'off',
      relations: request => {
        const h = helpersFor(request, scene);
        return { relations: [{ item: h.moved, destination: [{ kind: 'farther', referenceId: h.fixed('tv-1') }] }] };
      },
    });
    expect(run.thrown).toBeUndefined();
    expect(run.aiCalls.filter(f => f === 'relations').length).toBe(1);
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MISSING_QUANTITY' } });
    expect(run.out!.intentOutcome?.status).not.toBe('satisfied');
    expect(samePose(run.out!.scene.items.find(i => i.id === 'table-1'), scene.items.find(i => i.id === 'table-1'))).toBe(true);
    expect(run.out!.scene).toEqual(scene);
  });

  it('control: the same request whose clause carries the user\'s 1.5 m is not a recovery', async () => {
    const { world, scene } = build('living');
    const run = await execute({
      world, scene, brief: 'Move it away from the TV', userRequest: 'Move the coffee table 1.5 m away from the TV unit', moveItemIds: ['table-1'],
      reference: 'tv-1', executor: 'off', hierarchical: 'off',
      relations: request => {
        const h = helpersFor(request, scene);
        return { relations: [{ item: h.moved, destination: [{ kind: 'displacement', distanceM: 1.5, direction: 'away', referenceId: h.fixed('tv-1') }] }] };
      },
    });
    expect(run.out?.intentOutcome?.status).not.toBe('recovery_needed');
  });

  it('a between request that only the user wording makes explicit: one reference in the answer is MISSING_REFERENCE with zero movement', async () => {
    const { world, scene } = build('between');
    const run = await execute({
      world, scene, brief: 'Put the floor lamp near the sofa', userRequest: 'Put the floor lamp between the sofa and the armchair',
      moveItemIds: ['lamp-1'], reference: 'sofa-1', executor: 'off', hierarchical: 'off',
      relations: request => {
        const h = helpersFor(request, scene);
        return { relations: [{ item: h.moved, destination: [{ kind: 'near', referenceId: h.fixed('sofa-1') }] }] };
      },
    });
    expect(run.thrown).toBeUndefined();
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MISSING_REFERENCE' } });
    expect(run.out!.scene).toEqual(scene);
  });
});

/*
 * B2: a move-plus-add request. The lamp has a canonical `closer(tv, little)`; a shelf is added with it. The scripted layout makes the FIRST
 * solve leave the shelf unsolved (repair path: an unplaced repairable item; neutralise path: a relation error) while the lamp's canonical move
 * is satisfied. The LATER solve places the shelf (so `keepLayoutSolve` alone would take it) but REGRESSES the canonical move (lamp farther).
 */
const closerLittle: SpatialDestination = { kind: 'closer', referenceId: 'tv-1', amount: 'little' };
type Seen = { phase: 'first' | 'later'; relations: { items: Record<string, unknown>[] } };

async function moveAndAdd(mode: 'repair' | 'neutralise') {
  const built = build('living');
  const { world, scene } = built;
  const shelf = world.products.find(p => p.name === 'shelf')!;
  const baseLamp = scene.items.find(i => i.id === 'lamp-1')!;
  let later = false;
  const seen: Seen[] = [];
  const layout: LayoutRunner = {
    optimize: inlineLayoutRunner.optimize,
    run: async (input: LayoutInput): Promise<LayoutResult> => {
      const real = await inlineLayoutRunner.run(input);
      seen.push({ phase: later ? 'later' : 'first', relations: input.relations as never });
      const shelfId = input.requests.find(r => r.productId === shelf.id)!.itemId;
      const withoutShelf = (items: LayoutResult['scene']['items']) => items.filter(i => i.id !== shelfId);
      const swap = (items: LayoutResult['scene']['items'], lamp: typeof baseLamp) => items.map(i => i.id === 'lamp-1' ? lamp : i);
      if (!later) {
        // First solve: the canonical move is done (lamp 0.1 m along the line to the TV unit), the shelf is not (repairable unplaced / relation error).
        const tvAt = scene.items.find(i => i.id === 'tv-1')!.position;
        const len = Math.hypot(tvAt.x - baseLamp.position.x, tvAt.z - baseLamp.position.z);
        const closer = { ...baseLamp, position: { ...baseLamp.position, x: baseLamp.position.x + 0.1 * (tvAt.x - baseLamp.position.x) / len, z: baseLamp.position.z + 0.1 * (tvAt.z - baseLamp.position.z) / len } };
        return {
          ...real, status: mode === 'repair' ? 'PARTIAL' : 'INVALID_INPUT',
          scene: { ...real.scene, items: swap(withoutShelf(real.scene.items), closer) }, placed: swap(withoutShelf(real.placed), closer),
          unplaced: [...real.unplaced.filter(u => u.itemId !== shelfId), ...(mode === 'repair' ? [{ itemId: shelfId, reason: 'NO_FIT' as const, issueCodes: [] }] : [])],
          relationErrors: mode === 'neutralise' ? [{ code: 'RUG_REQUIRED', itemId: shelfId, requestIndex: null, relationIndex: null }] : [],
        };
      }
      // Later solve: the shelf is placed, but the lamp ends FARTHER from the TV unit than it started.
      const farther = { ...baseLamp, position: { ...baseLamp.position, x: baseLamp.position.x - 2.4 } };
      expect(real.placed.some(i => i.id === shelfId), 'the real later solve must place the shelf').toBe(true);
      return { ...real, status: 'COMPLETE', scene: { ...real.scene, items: swap(real.scene.items, farther) }, placed: swap(real.placed, farther), unplaced: [], relationErrors: [] };
    },
  };
  let lampAlias = '', tvAlias = '', sofaAlias = '';
  const run = await execute({
    world, scene, brief: 'Move the floor lamp a little closer to the TV unit and add a bookshelf.', userRequest: 'Move the floor lamp a little closer to the TV unit and add a bookshelf.',
    moveItemIds: ['lamp-1'], reference: 'tv-1', canonical: [closerLittle], executor: 'on', hierarchical: 'off', layout,
    pinned: [{ id: shelf.id, categorySlug: shelf.category, candidate: toCandidate(shelf) }],
    relations: request => {
      const h = helpersFor(request, scene);
      const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[] };
      lampAlias = trusted.items.find(i => i.category === 'lambader')!.alias; tvAlias = h.fixed('tv-1'); sofaAlias = h.fixed('sofa-1');
      return { relations: trusted.items.map(i => ({ item: i.alias })) };
    },
    repair: request => {
      later = true;
      const failing = (JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { failing: { alias: string }[] }).failing.map(f => f.alias);
      if (mode === 'neutralise') return { relations: [] };
      // The patch tries to re-open the canonical item (positional field + a conflicting clause) next to the legitimate fix for the shelf.
      return { relations: [
        { item: lampAlias, beside: { itemId: sofaAlias, side: 'left', gapM: 0.15 }, destination: [{ kind: 'farther', referenceId: tvAlias, amount: 'significant' }] },
        ...failing.map(alias => ({ item: alias })),
      ] };
    },
  });
  return { built, run, seen, shelf };
}

const lampRelation = (s: Seen) => s.relations.items.find(r => r.item === 'lamp-1') as { destination?: object[]; beside?: unknown } | undefined;

describe('B2: a repair / neutralise solve never regresses the canonical move', () => {
  for (const mode of ['repair', 'neutralise'] as const) {
    it(`${mode}: the canonical relation is untouched and the best solve (move satisfied) is not replaced by the regressing one`, async () => {
      const { built, run, seen, shelf } = await moveAndAdd(mode);
      expect(run.thrown).toBeUndefined();
      expect(run.aiCalls.filter(f => f === 'layout-repair').length).toBe(1);
      // the later (repair / neutralise) solve did run, and a canonical item's relation is exactly the first one's in every solve
      const later = seen.filter(s => s.phase === 'later'), first = seen.filter(s => s.phase === 'first');
      expect(later.length).toBeGreaterThan(0);
      for (const s of seen) {
        expect(lampRelation(s)?.destination, s.phase).toEqual([closerLittle]);
        expect(lampRelation(s)?.beside, s.phase).toBeUndefined();
      }
      expect(JSON.stringify(lampRelation(later[0]!))).toBe(JSON.stringify(lampRelation(first[0]!)));
      // what is applied / captured is the first solve: lamp closer to the TV unit, not the regressing one
      const final = run.out!.scene.items.find(i => i.id === 'lamp-1')!, start = built.scene.items.find(i => i.id === 'lamp-1')!, tv = built.scene.items.find(i => i.id === 'tv-1')!;
      const dist = (i: { position: { x: number; z: number } }) => Math.hypot(i.position.x - tv.position.x, i.position.z - tv.position.z);
      expect(dist(final)).toBeLessThan(dist(start));
      const lastCapture = run.captures[run.captures.length - 1]!;
      expect(lastCapture.result.scene.items.some(i => i.productId === shelf.id)).toBe(false);
      expect(run.out!.intentOutcome?.requirements?.find(r => r.id === 'destination:1')).toMatchObject({ itemId: 'lamp-1', status: 'satisfied' });
      expect(run.out!.intentOutcome).toMatchObject({
        status: 'partial', requirements: expect.arrayContaining([expect.objectContaining({ source: 'pinned', status: 'unmet' })]),
      });
      expect(run.out!.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['LAYOUT_INTENT_PARTIAL', 'LAYOUT_REQUIRED_MISSING']));
    });
  }
});
