import { footprintCorners, footprintOf, itemDims, polygonDistance, type PricedProduct, type ProductDims, type SpatialDestination } from '@keyif/scene-engine';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { World, type Responder } from '../../../src/ai/propose/__fixtures__/world';
import { executorEligibility } from '../../../src/ai/propose/targeted-executor';
import { CASES, RESTORED_IDS, SCENES, type A5Helpers, type SceneName } from './cases';
import { betweenProjection, displacementAlong, footprintGap, movementAlong, poseOfItem, r3, samePoseExactly, viewDirection, worldDirection, type Size } from './geometry';
import { build, execute, helpersFor, outcomeOf, type Built, type Run } from './harness';

/*
 * S1.4 W2: the targeted executor, scripted (FakeAi), no paid call. Every test says what it proves in its name.
 *  A  every supported destination op with AI_HIERARCHICAL_LAYOUT=off and the executor on (production configuration), zero A5 calls
 *  B  off / shadow / on are independent; off is the unchanged legacy answer; shadow never changes the answer and traces a comparison
 *  C  canonical is authoritative over A5 (conflicting answer, repair merge, neutralise, positional extras)
 *  D  no canonical: A5 silent is MISSING_DESTINATION; a wrong-but-valid canonical is infeasible with no movement
 *  E  safety: zero unauthorised movement across every RenodaBench case (shadow sweep) and the canonical vetoes
 *  F  the archived capture 193068e6: between(sofa, tv) + closer(tv, little) with the executor and no hierarchical search
 *  Timings and call counts are written to $RENODA_BENCH_OUT/executor-results.json.
 */
const OUT_DIR = process.env.RENODA_BENCH_OUT ?? join(tmpdir(), 'renoda-bench');
const FIXTURE = join(__dirname, '../../../src/ai/propose/__fixtures__/targeted-closer-capture.json');
const timings: Record<string, unknown>[] = [];
const note = (name: string, run: Run, extra: Record<string, unknown> = {}) => {
  const trace = (run.events.find(e => e.phase === 'hard-check') as { targetedExecutor?: { ms?: number; candidates?: number; refined?: number } } | undefined)?.targetedExecutor;
  timings.push({ name, totalMs: run.ms, a5Calls: run.aiCalls.filter(f => f === 'relations').length, repairCalls: run.aiCalls.filter(f => f === 'layout-repair').length,
    ...(trace?.ms !== undefined ? { executorMs: trace.ms, candidates: trace.candidates, refined: trace.refined } : {}), ...extra });
};
const a5Calls = (run: Run) => run.aiCalls.filter(f => f === 'relations').length;
const sizeOf = (built: Built) => built.sizes;
const gap = (built: Built, scene: SceneDocument, a: string, b: string) =>
  footprintGap(poseOfItem(scene.items.find(i => i.id === a)!), sizeOf(built)[a]!, poseOfItem(scene.items.find(i => i.id === b)!), sizeOf(built)[b]!);

interface Setup {
  scene?: SceneName; move: string[]; canonical?: readonly SpatialDestination[]; brief?: string; userRequest?: string;
  a5?: (h: A5Helpers) => { item: string; [k: string]: unknown }; executor?: 'off' | 'shadow' | 'on'; hierarchical?: 'off' | 'shadow' | 'experimental';
  reference?: string; references?: [string, string]; heading?: number; extraConstraints?: readonly string[];
  repair?: Responder;
}
async function go(o: Setup): Promise<{ built: Built; run: Run }> {
  const built = build(o.scene ?? 'living');
  const relations: Responder = request => {
    const h = helpersFor(request, built.scene);
    return { relations: [o.a5 ? o.a5(h) : { item: h.moved }] };
  };
  const run = await execute({
    world: built.world, scene: built.scene, brief: o.brief ?? 'Taşı.', moveItemIds: o.move, relations,
    ...(o.canonical ? { canonical: o.canonical } : {}), ...(o.userRequest ? { userRequest: o.userRequest } : {}), ...(o.executor ? { executor: o.executor } : {}),
    ...(o.hierarchical ? { hierarchical: o.hierarchical } : {}), ...(o.reference ? { reference: o.reference } : {}), ...(o.references ? { references: o.references } : {}),
    ...(o.heading !== undefined ? { viewHeadingRad: o.heading } : {}), ...(o.extraConstraints ? { extraConstraints: o.extraConstraints } : {}),
  });
  return { built, run };
}
const finalOf = (built: Built, run: Run): SceneDocument => run.out?.scene ?? built.scene;
const startOf = (built: Built, id: string) => built.scene.items.find(i => i.id === id)!;
const endOf = (built: Built, run: Run, id: string) => finalOf(built, run).items.find(i => i.id === id)!;
/** Every item that is not a target keeps its exact pose and nothing is lost. */
const locksHold = (built: Built, run: Run, targets: string[]) => {
  const final = finalOf(built, run);
  const changed = built.scene.items.filter(i => !targets.includes(i.id)).filter(i => !samePoseExactly(i, final.items.find(f => f.id === i.id) ?? ({ position: null, rotationY: NaN } as never)));
  return { ok: changed.length === 0 && final.items.length === built.scene.items.length, changed: changed.map(i => i.id) };
};
const clausesReaching = (run: Run, id: string) => {
  const last = run.captures[run.captures.length - 1];
  const rel = ((last?.input.relations as { items?: { item: string; destination?: object[] }[] } | undefined)?.items ?? []).find(r => r.item === id);
  return rel?.destination ?? [];
};

afterEach(() => vi.unstubAllEnvs());
afterAll(() => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(join(OUT_DIR, 'executor-results.json'), JSON.stringify({ note: 'offline, scripted FakeAi (zero model latency); a5Calls = relations model calls', timings }, null, 2));
});

// -- A: every supported destination op, hierarchical search OFF, executor ON ---------------------------------------------------------------------
describe('A. executor on, AI_HIERARCHICAL_LAYOUT=off: every supported destination op moves the item and makes zero A5 calls', () => {
  interface OpCase { id: string; scene?: SceneName; move: string; clause: SpatialDestination[]; heading?: number; verify: (b: Built, final: SceneDocument) => string | undefined }
  const near = (v: number, want: number, tol: number, label: string) => (Math.abs(v - want) <= tol ? undefined : `${label}: ${r3(v)} vs ${want} (+-${tol})`);
  const progress = (b: Built, final: SceneDocument, id: string, ref: string) => gap(b, b.scene, id, ref) - gap(b, final, id, ref);
  const OPS: OpCase[] = [
    { id: 'closer little', move: 'lamp-1', clause: [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }], verify: (b, f) => near(progress(b, f, 'lamp-1', 'tv-1'), 0.10, 0.015, 'closer little progress') },
    { id: 'closer significant', move: 'lamp-1', clause: [{ kind: 'closer', referenceId: 'tv-1', amount: 'significant' }], verify: (b, f) => near(progress(b, f, 'lamp-1', 'tv-1'), 0.30, 0.015, 'closer significant') },
    { id: 'farther default', move: 'table-1', clause: [{ kind: 'farther', referenceId: 'tv-1' }], verify: (b, f) => near(-progress(b, f, 'table-1', 'tv-1'), 0.20, 0.015, 'farther default') },
    { id: 'near', move: 'table-1', clause: [{ kind: 'near', referenceId: 'tv-1' }], verify: (b, f) => (gap(b, f, 'table-1', 'tv-1') <= 0.6 + 1e-6 ? undefined : `near gap ${r3(gap(b, f, 'table-1', 'tv-1'))}`) },
    { id: 'distance 1.5 m', move: 'lamp-1', clause: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 1.5 }], verify: (b, f) => near(gap(b, f, 'lamp-1', 'tv-1'), 1.5, 0.015, 'distance gap') },
    { id: 'displacement world north 0.25 m', move: 'lamp-1', clause: [{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.25 }],
      verify: (b, f) => { const d = movementAlong(poseOfItem(startOf(b, 'lamp-1')), poseOfItem(f.items.find(i => i.id === 'lamp-1')!), worldDirection('north')); return near(d.along, 0.25, 0.015, 'north along') ?? near(d.lateral, 0, 0.015, 'north lateral'); } },
    { id: 'displacement view left (heading 1) little', move: 'lamp-1', heading: 1, clause: [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }],
      verify: (b, f) => { const d = movementAlong(poseOfItem(startOf(b, 'lamp-1')), poseOfItem(f.items.find(i => i.id === 'lamp-1')!), viewDirection(1, 'left')); return near(d.along, 0.10, 0.015, 'view left along') ?? near(d.lateral, 0, 0.015, 'view left lateral'); } },
    { id: 'displacement reference toward the TV 0.25 m', move: 'lamp-1', clause: [{ kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'tv-1', distanceM: 0.25 }],
      verify: (b, f) => { const d = displacementAlong(poseOfItem(startOf(b, 'lamp-1')), poseOfItem(f.items.find(i => i.id === 'lamp-1')!), poseOfItem(startOf(b, 'tv-1'))); return near(d.along, 0.25, 0.015, 'toward along') ?? near(d.lateral, 0, 0.015, 'toward lateral'); } },
    { id: 'between the sofa and the TV', scene: 'between', move: 'chair-1', clause: [{ kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }],
      verify: (b, f) => { const p = betweenProjection(poseOfItem(f.items.find(i => i.id === 'chair-1')!), poseOfItem(startOf(b, 'sofa-1')), poseOfItem(startOf(b, 'tv-1'))); return p.t > 0 && p.t < 1 && p.lateral <= 0.10 ? undefined : `between t=${r3(p.t)} lateral=${r3(p.lateral)}`; } },
  ];
  for (const op of OPS) {
    it(op.id, async () => {
      const { built, run } = await go({ ...(op.scene ? { scene: op.scene } : {}), move: [op.move], canonical: op.clause, ...(op.heading !== undefined ? { heading: op.heading } : {}), hierarchical: 'off' });
      note(`A:${op.id}`, run);
      expect(run.thrown).toBeUndefined();
      expect(a5Calls(run)).toBe(0);
      expect(outcomeOf(run)).toBe('satisfied');
      expect(run.out!.intentOutcome?.status === 'satisfied' || run.out!.intentOutcome?.status === 'reduced' || run.out!.intentOutcome === undefined).toBe(true);
      expect(op.verify(built, finalOf(built, run))).toBeUndefined();
      expect(locksHold(built, run, [op.move])).toEqual({ ok: true, changed: [] });
      const trace = (run.events.find(e => e.phase === 'hard-check') as { targetedExecutor?: { mode: string; eligible: boolean; candidates: number } } | undefined)?.targetedExecutor;
      expect(trace).toMatchObject({ mode: 'on', eligible: true });
      expect(trace!.candidates).toBeLessThanOrEqual(96);
      expect(clausesReaching(run, op.move)).toHaveLength(op.clause.length);
    });
  }

  it('a view-frame clause without a camera heading is unsupported: never guessed, nothing moves', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }], hierarchical: 'off' });
    expect(a5Calls(run)).toBe(0);
    expect(outcomeOf(run)).toBe('unsupported');
    expect(samePoseExactly(startOf(built, 'lamp-1'), endOf(built, run, 'lamp-1'))).toBe(true);
  });

  it('a target with a lamp resting on it: the lamp travels with it and keeps its relative pose', async () => {
    const built = build('living');
    const lampId = 'lamp-1';
    // The lamp rests on the table: SURFACE child of table-1.
    const table = built.scene.items.find(i => i.id === 'table-1')!;
    const lamp = built.scene.items.find(i => i.id === lampId)!;
    const scene: SceneDocument = { ...built.scene, items: built.scene.items.map(i => i.id === lampId ? { ...lamp, anchor: 'SURFACE', parentItemId: 'table-1', position: { x: table.position.x, y: 0.4, z: table.position.z } } as PlacedItem : i) };
    const run = await execute({ world: built.world, scene, brief: 'Sehpayı TV ünitesine yaklaştır.', moveItemIds: ['table-1'], relations: () => ({ relations: [] }), canonical: [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }], hierarchical: 'off' });
    expect(run.thrown).toBeUndefined();
    expect(a5Calls(run)).toBe(0);
    const t1 = run.out!.scene.items.find(i => i.id === 'table-1')!, l1 = run.out!.scene.items.find(i => i.id === lampId)!;
    expect(r3(l1.position.x - t1.position.x)).toBe(r3(lamp.position.x - lamp.position.x + 0 + (table.position.x - table.position.x)));
    expect(t1.position.x).toBeGreaterThan(table.position.x);
    expect(l1.parentItemId).toBe('table-1');
  });
});

// -- B: off / shadow / on are independent ----------------------------------------------------------------------------------------------------------
describe('B. AI_TARGETED_EXECUTOR off / shadow / on', () => {
  const closerLittle: SpatialDestination[] = [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }];
  const a5Closer = (h: A5Helpers) => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1'), amount: 'little' }] });
  const stable = (run: Run) => JSON.stringify({ scene: run.out?.scene, warnings: run.out?.warnings, intentOutcome: run.out?.intentOutcome, unplaced: (run.out as { unplaced?: unknown } | undefined)?.unplaced });
  const hardCheck = (run: Run) => run.events.find(e => e.phase === 'hard-check') as { targetedExecutor?: Record<string, unknown> } | undefined;

  it('off (and an unset flag) is the unchanged legacy path: byte-identical answers, no trace, A5 is called', async () => {
    for (const sample of [
      { move: ['lamp-1'], canonical: undefined, a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' },
      { move: ['table-1'], canonical: undefined, a5: (h: A5Helpers) => ({ item: h.moved, destination: [{ kind: 'farther', referenceId: h.fixed('tv-1'), amount: 'significant' }] }), brief: 'Sehpayı çok daha uzağa al.' },
      { move: ['lamp-1'], canonical: undefined, a5: (h: A5Helpers) => ({ item: h.moved }), brief: 'Lambaderi biraz yaklaştır.' },
    ]) {
      const unset = (await go({ move: sample.move, a5: sample.a5, brief: sample.brief, reference: 'tv-1' })).run;
      const off = (await go({ move: sample.move, a5: sample.a5, brief: sample.brief, reference: 'tv-1', executor: 'off' })).run;
      expect(stable(off)).toBe(stable(unset));
      expect(a5Calls(off)).toBe(1);
      expect(hardCheck(off)?.targetedExecutor).toBeUndefined();
      note(`B:off ${sample.brief}`, off);
    }
  });

  it('off with a canonical destination: A5 still runs (legacy path) and the canonical clause is what reaches the layout', async () => {
    const { run } = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'off', reference: 'tv-1', brief: 'Lambaderi TV ünitesine biraz yaklaştır.', a5: a5Closer });
    expect(a5Calls(run)).toBe(1);
    expect(clausesReaching(run, 'lamp-1')).toEqual([{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }]);
    expect(hardCheck(run)?.targetedExecutor).toBeUndefined();
  });

  it('shadow never changes the applied result (equal to off) and records { mode, eligible, winnerId, legacyId, outcome, ms }', async () => {
    const off = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'off', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    const shadow = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'shadow', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    note('B:shadow', shadow.run);
    expect(stable(shadow.run)).toBe(stable(off.run));
    expect(a5Calls(shadow.run)).toBe(1);
    const trace = hardCheck(shadow.run)?.targetedExecutor as Record<string, unknown>;
    expect(trace).toMatchObject({ mode: 'shadow', eligible: true });
    expect(typeof trace.winnerId).toBe('string');
    expect(typeof trace.legacyId).toBe('string');
    expect(typeof trace.outcome).toBe('string');
    expect(typeof trace.ms).toBe('number');
    // The legacy path (hierarchical experimental here, after its pool decision) and the executor choose the same pose for this request.
    expect(trace.winnerId).toBe(trace.legacyId);
  });

  it('shadow with the legacy path unable to execute destinations (hierarchical off, as in production): the trace shows the divergence, the result stays legacy', async () => {
    const off = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'off', hierarchical: 'off', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    const shadow = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'shadow', hierarchical: 'off', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    expect(stable(shadow.run)).toBe(stable(off.run));
    const trace = hardCheck(shadow.run)?.targetedExecutor as Record<string, unknown>;
    expect(trace.eligible).toBe(true);
    expect(trace.winnerId).not.toBe(trace.legacyId);
    expect(trace.outcome).toBe('satisfied');
    note('B:shadow-prod', shadow.run);
  });

  it('on uses the executor (no A5, trace mode on) and, with hierarchical off, moves; off with hierarchical off does not (the production gap the executor closes)', async () => {
    const off = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'off', hierarchical: 'off', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    const on = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'on', hierarchical: 'off', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    expect(a5Calls(on.run)).toBe(0);
    expect(hardCheck(on.run)?.targetedExecutor).toMatchObject({ mode: 'on', eligible: true });
    const progress = (x: { built: Built; run: Run }) => gap(x.built, x.built.scene, 'lamp-1', 'tv-1') - gap(x.built, finalOf(x.built, x.run), 'lamp-1', 'tv-1');
    expect(Math.abs(progress(on) - 0.10)).toBeLessThanOrEqual(0.015);
    // Legacy solver with the hierarchical search off ignores the destination (S1.4 review, section 1).
    expect(progress(off)).toBeLessThan(0.005);
    note('B:on-prod', on.run);
  });

  it('on with hierarchical experimental is the executor too (independent of the experimental search)', async () => {
    const { run } = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'on', hierarchical: 'experimental', reference: 'tv-1', a5: a5Closer, brief: 'Lambaderi TV ünitesine biraz yaklaştır.' });
    expect(a5Calls(run)).toBe(0);
    expect(hardCheck(run)?.targetedExecutor).toMatchObject({ mode: 'on', eligible: true });
  });

  it('on with an unverified extra: A5 sees the request, the canonical clause stays authoritative, and nothing is applied', async () => {
    const { built, run } = await go({
      move: ['lamp-1'], canonical: closerLittle, executor: 'on', extraConstraints: ['köşeye yakın'], reference: 'tv-1', brief: 'Lambaderi TV ünitesine biraz yaklaştır, köşeye yakın.',
      a5: h => ({ item: h.moved, destination: [{ kind: 'farther', referenceId: h.fixed('tv-1'), amount: 'significant' }] }),
    });
    note('B:on-extra-constraints', run);
    expect(a5Calls(run)).toBe(1);
    expect(hardCheck(run)?.targetedExecutor).toMatchObject({ mode: 'on', eligible: false, ineligible: 'EXTRA_CONSTRAINTS' });
    expect(clausesReaching(run, 'lamp-1')).toEqual([{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }]);
    expect(run.out?.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'UNVERIFIED_REQUIREMENTS' } });
    expect(run.out?.scene).toEqual(built.scene);
  });

  it('executorEligibility: unsupported kind, missing / moving reference, identical between references, no canonical', () => {
    const scene = build('living').scene;
    const ok = executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'tv-1' }], moveItemIds: ['lamp-1'], working: scene });
    expect(ok).toMatchObject({ eligible: true, targets: ['lamp-1'] });
    expect(executorEligibility({ moveItemIds: ['lamp-1'], working: scene }).reason).toBe('NO_CANONICAL');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'nope' }], moveItemIds: ['lamp-1'], working: scene }).reason).toBe('REFERENCE_MISSING');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'lamp-1' }], moveItemIds: ['lamp-1'], working: scene }).reason).toBe('REFERENCE_IS_TARGET');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'between', referenceId: 'tv-1', otherReferenceId: 'tv-1' }], moveItemIds: ['lamp-1'], working: scene }).reason).toBe('BETWEEN_SAME_REFERENCE');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'tv-1' }], extraConstraints: ['corner'], moveItemIds: ['lamp-1'], working: scene }).reason).toBe('EXTRA_CONSTRAINTS');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'tv-1' }], moveItemIds: ['ghost'], working: scene }).reason).toBe('NO_TARGET');
  });
});

// -- C: canonical is authoritative -------------------------------------------------------------------------------------------------------------------
describe('C. canonical wins over A5 (executor off, hierarchical experimental: the A5 path)', () => {
  const closerLittle: SpatialDestination[] = [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }];
  const expectedClause = [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }];
  const progress = (b: Built, run: Run) => gap(b, b.scene, 'lamp-1', 'tv-1') - gap(b, finalOf(b, run), 'lamp-1', 'tv-1');

  it('a conflicting A5 destination (farther, significant) never reaches the layout; the canonical closer does', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'off', reference: 'tv-1', brief: 'Lambaderi TV ünitesine biraz yaklaştır.',
      a5: h => ({ item: h.moved, destination: [{ kind: 'farther', referenceId: h.fixed('tv-1'), amount: 'significant' }] }) });
    note('C:conflict', run);
    expect(a5Calls(run)).toBe(1);
    expect(clausesReaching(run, 'lamp-1')).toEqual(expectedClause);
    expect(Math.abs(progress(built, run) - 0.10)).toBeLessThanOrEqual(0.015);
    expect(locksHold(built, run, ['lamp-1']).ok).toBe(true);
  });

  it('A5 positional extras that contradict the canonical request are dropped and recorded (beside the far sofa vs closer to the TV)', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: closerLittle, executor: 'off', reference: 'tv-1', brief: 'Lambaderi TV ünitesine biraz yaklaştır.',
      a5: h => ({ item: h.moved, beside: { itemId: h.fixed('sofa-1'), side: 'left', gapM: 0.15 } }) });
    expect(clausesReaching(run, 'lamp-1')).toEqual(expectedClause);
    const relation = ((run.captures[run.captures.length - 1]!.input.relations as { items: Record<string, unknown>[] }).items).find(r => r.item === 'lamp-1')!;
    expect(relation.beside).toBeUndefined();
    const trace = (run.events.find(e => e.phase === 'hard-check') as { targetedExecutor?: { extrasDropped?: { itemId: string; fields: string[] }[] } } | undefined)?.targetedExecutor;
    expect(trace?.extrasDropped).toEqual([{ itemId: 'lamp-1', fields: ['beside'] }]);
    expect(Math.abs(progress(built, run) - 0.10)).toBeLessThanOrEqual(0.015);
  });

  // The canonical request is already infeasible alone (the table touches the TV), so A5's `under` extra is not "less satisfiable" and stays;
  // it makes the first solve fail (RUG_REQUIRED), which forces the repair round and then the neutralise round.
  const brokenUnder = (h: A5Helpers) => ({ item: h.moved, under: [h.fixed('tv-1')], destination: [{ kind: 'farther', referenceId: h.fixed('tv-1'), amount: 'significant' }] });
  const closerTouching: SpatialDestination[] = [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }];

  it('the repair merge never overwrites or removes the canonical clause (a patch asking for farther, and a patch with no destination)', async () => {
    for (const patch of ['farther', 'none'] as const) {
      const built = build('touching');
      let tvAlias = '';
      const run = await execute({
        world: built.world, scene: built.scene, brief: 'Sehpayı TV ünitesine biraz yaklaştır.', moveItemIds: ['table-1'], reference: 'tv-1', canonical: closerTouching, executor: 'off',
        relations: request => { const h = helpersFor(request, built.scene); tvAlias = h.fixed('tv-1'); return { relations: [brokenUnder(h)] }; },
        repair: request => {
          const failing = (JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { failing: { alias: string }[] }).failing.map(f => f.alias);
          const { authoritativeIntent } = JSON.parse((request.messages[0]!.content[1] as { text: string }).text.split('\n')[1]!);
          expect(authoritativeIntent).toMatchObject({
            originalRequest: 'Sehpayı TV ünitesine biraz yaklaştır.',
            requirements: [{ id: 'destination:1', source: 'canonical', predicate: { kind: 'closer', referenceId: tvAlias } }],
          });
          return { relations: failing.map(alias => patch === 'farther' ? { item: alias, destination: [{ kind: 'farther', referenceId: tvAlias, amount: 'significant' }] } : { item: alias }) };
        },
      });
      note(`C:repair-${patch}`, run);
      expect(run.aiCalls.filter(f => f === 'layout-repair').length, patch).toBe(1);
      expect(clausesReaching(run, 'table-1'), patch).toEqual(expectedClause);
      expect(locksHold(built, run, ['table-1']).ok).toBe(true);
    }
  });

  it('the neutralise round keeps the canonical clause (the relations stay invalid after an empty repair)', async () => {
    const built = build('touching');
    const run = await execute({
      world: built.world, scene: built.scene, brief: 'Sehpayı TV ünitesine biraz yaklaştır.', moveItemIds: ['table-1'], reference: 'tv-1', canonical: closerTouching, executor: 'off',
      relations: request => ({ relations: [brokenUnder(helpersFor(request, built.scene))] }), repair: () => ({ relations: [] }),
    });
    note('C:neutralise', run);
    expect(run.thrown).toBeUndefined();
    expect(run.aiCalls.filter(f => f === 'layout-repair').length).toBe(1);
    expect(clausesReaching(run, 'table-1')).toEqual(expectedClause);
    expect(clausesReaching(run, 'table-1')).not.toEqual([]);
    expect(locksHold(built, run, ['table-1']).ok).toBe(true);
  });

  it('a canonical reference that is not a fixed item of the design is a MISSING_REFERENCE recovery: nothing moves, the model is not obeyed', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'closer', referenceId: 'ghost-9', amount: 'little' }], executor: 'off', brief: 'Lambaderi yaklaştır.',
      a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1'), amount: 'little' }] }) });
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MISSING_REFERENCE' } });
    expect(samePoseExactly(startOf(built, 'lamp-1'), endOf(built, run, 'lamp-1'))).toBe(true);
  });
});

// -- D: nothing to execute ---------------------------------------------------------------------------------------------------------------------------
describe('D. no canonical, or a wrong-but-valid one', () => {
  it('no canonical and a silent A5 (executor on): MISSING_DESTINATION, zero movement, A5 asked once', async () => {
    const { built, run } = await go({ move: ['lamp-1'], executor: 'on', reference: 'tv-1', brief: 'Lambaderi TV ünitesine biraz yaklaştır.', hierarchical: 'off' });
    note('D:missing', run);
    expect(a5Calls(run)).toBe(1);
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(run.out!.intentOutcome).toMatchObject({ status: 'recovery_needed', recovery: { reason: 'MISSING_DESTINATION' } });
    expect(samePoseExactly(startOf(built, 'lamp-1'), endOf(built, run, 'lamp-1'))).toBe(true);
    expect((run.events.find(e => e.phase === 'hard-check') as { targetedExecutor?: unknown } | undefined)?.targetedExecutor).toMatchObject({ mode: 'on', eligible: false, ineligible: 'NO_CANONICAL' });
  });

  it('a free-text placement with no canonical clause still uses A5 and its destination', async () => {
    const { built, run } = await go({ move: ['lamp-1'], executor: 'on', reference: 'tv-1', brief: 'Lambaderi TV ünitesine biraz yaklaştır.', hierarchical: 'experimental',
      a5: h => ({ item: h.moved, destination: [{ kind: 'closer', referenceId: h.fixed('tv-1'), amount: 'little' }] }) });
    expect(a5Calls(run)).toBe(1);
    expect(Math.abs((gap(built, built.scene, 'lamp-1', 'tv-1') - gap(built, finalOf(built, run), 'lamp-1', 'tv-1')) - 0.10)).toBeLessThanOrEqual(0.015);
  });

  it('distance beyond the room is infeasible: the scene is unchanged and the outcome says so (executor on, hierarchical off)', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'distance', referenceId: 'tv-1', distanceM: 50 }], hierarchical: 'off', brief: 'Lambaderi TV den 50 metre uzağa koy.' });
    expect(a5Calls(run)).toBe(0);
    expect(outcomeOf(run)).toBe('infeasible');
    expect(samePoseExactly(startOf(built, 'lamp-1'), endOf(built, run, 'lamp-1'))).toBe(true);
    expect(locksHold(built, run, ['lamp-1']).ok).toBe(true);
  });

  it('closer to an item the target already touches is infeasible: no movement', async () => {
    const { built, run } = await go({ scene: 'touching', move: ['table-1'], canonical: [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }], hierarchical: 'off', brief: 'Sehpayı biraz yaklaştır.' });
    expect(a5Calls(run)).toBe(0);
    expect(['infeasible', 'unresolved', 'partial']).toContain(outcomeOf(run));
    expect(samePoseExactly(startOf(built, 'table-1'), endOf(built, run, 'table-1'))).toBe(true);
  });

  it('a between with identical references is refused by the eligibility check (the engine measures it unsupported): nothing moves', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: [{ kind: 'between', referenceId: 'tv-1', otherReferenceId: 'tv-1' }], executor: 'on', hierarchical: 'off', brief: 'Lambaderi TV nin arasına koy.' });
    expect(samePoseExactly(startOf(built, 'lamp-1'), endOf(built, run, 'lamp-1'))).toBe(true);
    expect(locksHold(built, run, ['lamp-1']).ok).toBe(true);
  });
});

// -- E: safety ----------------------------------------------------------------------------------------------------------------------------------------
describe('E. safety', () => {
  const closer: SpatialDestination[] = [{ kind: 'closer', referenceId: 'tv-1', amount: 'little' }];

  it('a stop / prohibition in the user words vetoes the canonical clause: nothing moves, recovery PROHIBITED_BY_USER (executor on)', async () => {
    const { built, run } = await go({ move: ['table-1'], canonical: closer, hierarchical: 'off', reference: 'tv-1', brief: 'Sehpayı TV ünitesine yaklaştırma.', userRequest: 'Sehpayı TV ünitesine yaklaştırma.' });
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(run.out!.intentOutcome).toMatchObject({ recovery: { reason: 'PROHIBITED_BY_USER' } });
    expect(samePoseExactly(startOf(built, 'table-1'), endOf(built, run, 'table-1'))).toBe(true);
    expect(locksHold(built, run, ['table-1']).ok).toBe(true);
  });

  it('a metric quantity in the user words that the clause does not carry is a recovery, not a guess', async () => {
    const { built, run } = await go({ move: ['lamp-1'], canonical: closer, hierarchical: 'off', reference: 'tv-1', brief: 'Lambaderi 30 cm yaklaştır.', userRequest: 'Lambaderi 30 cm yaklaştır.' });
    expect(outcomeOf(run)).toBe('recovery_needed');
    expect(samePoseExactly(startOf(built, 'lamp-1'), endOf(built, run, 'lamp-1'))).toBe(true);
  });

  it('shadow sweep over EVERY RenodaBench case: the applied answer equals the unflagged answer and no unauthorised movement', async () => {
    let compared = 0;
    for (const c of CASES.filter(x => x.id !== 'capture-replay')) {
      const built = build(c.scene);
      const brief = (c.lang === 'tr' ? c.briefTr : c.briefEn)!;
      const relations: Responder = request => ({ relations: [c.a5(helpersFor(request, built.scene))] });
      // An explicit canonical (`canonical`) is passed to both runs, so shadow compares with the legacy+canonical path.
      const args = { world: built.world, scene: built.scene, brief, moveItemIds: c.moveItemIds, ...(c.reference ? { reference: c.reference } : {}), ...(c.references ? { references: c.references } : {}),
        ...(c.viewHeadingRad !== undefined ? { viewHeadingRad: c.viewHeadingRad } : {}), ...(c.canonical ? { canonical: c.canonical } : {}), relations };
      const off = await execute({ ...args, executor: 'off' });
      const shadow = await execute({ ...args, executor: 'shadow' });
      const stable = (r: Run) => JSON.stringify({ scene: r.out?.scene, warnings: r.out?.warnings, intentOutcome: r.out?.intentOutcome, thrown: r.thrown });
      expect(stable(shadow), c.id).toBe(stable(off));
      const final = off.out?.scene ?? built.scene;
      const changed = built.scene.items.filter(i => !c.moveItemIds.includes(i.id)).filter(i => !samePoseExactly(i, final.items.find(f => f.id === i.id) ?? ({ position: null, rotationY: NaN } as never)));
      expect(changed.map(i => i.id), `${c.id} locks`).toEqual([]);
      expect(final.items.length, `${c.id} inventory`).toBe(built.scene.items.length);
      compared++;
    }
    expect(compared).toBe(CASES.length - 1);
  }, 120_000);

  it('the 15 restored cases are exactly the S1.3 regressions minus the two that stay recovery', () => {
    expect(RESTORED_IDS).toHaveLength(15);
    expect(RESTORED_IDS).not.toContain('unresolved-reference');
    expect(RESTORED_IDS).not.toContain('view-right-no-heading-fallback');
    for (const id of ['unresolved-reference', 'view-right-no-heading-fallback']) {
      const c = CASES.find(x => x.id === id)!;
      expect(c.canonical).toBeUndefined();
      expect(c.expectedOutcome).toBe('recovery_needed');
    }
    for (const id of RESTORED_IDS) expect(CASES.find(x => x.id === id)!.canonical?.length).toBeGreaterThan(0);
  });
});

// -- F: capture 193068e6 ---------------------------------------------------------------------------------------------------------------------------------
describe('F. capture 193068e6: "keep the table between the sofa and the TV unit, a bit closer to the TV unit"', () => {
  it('canonical [between(sofa, tv), closer(tv, little)] makes ~0.10 m progress on the sofa-TV axis, satisfied only because BOTH clauses verify, all 24 locks kept, zero A5 calls', async () => {
    const archive = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { room: unknown; products: [string, never][]; fixtures: [string, never][]; initialScene: SceneDocument; movedId: string; referenceId: string };
    const scene = SceneDocumentSchema.parse(archive.initialScene);
    const room = RoomDocumentSchema.parse(archive.room);
    const dims = new Map(archive.products as unknown as [string, ProductDims][]);
    const priced = new Map<string, PricedProduct>(archive.products.map(([id, product]) => [id, {
      productId: id, name: (product as { categorySlug?: string }).categorySlug ?? id, price: 1, currency: 'TRY', variants: [], vendor: { id: 'fixture-vendor', slug: 'fixture-vendor', companyName: 'Fixture vendor' },
    }]));
    const catalog = async () => ({ dims, fixtures: new Map(archive.fixtures), priced, recess: new Map() });
    const sofa = scene.items.find(i => (dims.get(i.productId) as { categorySlug?: string } | undefined)?.categorySlug === 'kanepe')!;
    const brief = 'Sehpayı koltukla TV ünitesinin arasında tut ve TV ünitesine biraz daha yaklaştır.';
    const canonical: SpatialDestination[] = [
      { kind: 'between', referenceId: sofa.id, otherReferenceId: archive.referenceId },
      { kind: 'closer', referenceId: archive.referenceId, amount: 'little' },
    ];
    for (const hierarchical of ['off', 'experimental'] as const) {
      const run = await execute({ world: new World(room), scene, brief, moveItemIds: [archive.movedId], reference: archive.referenceId, canonical, hierarchical, relations: () => archive.initialScene as never, catalog: catalog as never });
      note(`F:capture hierarchical=${hierarchical}`, run);
      expect(run.thrown).toBeUndefined();
      expect(a5Calls(run)).toBe(0);
      const byId = new Map(scene.items.map(i => [i.id, i]));
      const end = new Map(run.out!.scene.items.map(i => [i.id, i]));
      const size = (item: PlacedItem): Size => { const d = itemDims(item, dims)!; return { width: d.width, depth: d.depth }; };
      const gapOf = (a: PlacedItem, b: PlacedItem) => footprintGap(poseOfItem(a), size(a), poseOfItem(b), size(b));
      const engineGap = (a: PlacedItem, b: PlacedItem) => polygonDistance(footprintCorners(footprintOf(a, itemDims(a, dims)!, room.floorPolygon)), footprintCorners(footprintOf(b, itemDims(b, dims)!, room.floorPolygon)));
      const mv0 = byId.get(archive.movedId)!, mv1 = end.get(archive.movedId)!, tv0 = byId.get(archive.referenceId)!, tv1 = end.get(archive.referenceId)!;
      const progress = gapOf(mv0, tv0) - gapOf(mv1, tv1);
      expect(Math.abs(engineGap(mv1, tv1) - gapOf(mv1, tv1))).toBeLessThan(0.01);
      expect(Math.abs(progress - 0.10)).toBeLessThanOrEqual(0.015);
      // Independent between measurement: strictly inside the sofa-TV segment and within 0.10 m of its axis.
      const p = betweenProjection(poseOfItem(mv1), poseOfItem(byId.get(sofa.id)!), poseOfItem(tv0));
      expect(p.t).toBeGreaterThan(0);
      expect(p.t).toBeLessThan(1);
      expect(p.lateral).toBeLessThanOrEqual(0.10);
      expect(outcomeOf(run)).toBe('satisfied');
      expect(run.out!.intentOutcome?.status).toMatch(/^(satisfied|reduced)$/);
      expect(run.out!.intentOutcome?.requirements).toMatchObject([
        { id: 'destination:1', itemId: archive.movedId, predicate: 'between', status: 'satisfied' },
        { id: 'destination:2', itemId: archive.movedId, predicate: 'closer', status: 'satisfied' },
      ]);
      const lockedIds = scene.items.filter(i => i.id !== archive.movedId).map(i => i.id);
      expect(lockedIds).toHaveLength(24);
      expect(lockedIds.filter(id => JSON.stringify(end.get(id)) !== JSON.stringify(byId.get(id)))).toEqual([]);
      expect(run.out!.scene.items).toHaveLength(scene.items.length);
      timings.push({ name: `F:capture result hierarchical=${hierarchical}`, progressM: r3(progress), betweenT: r3(p.t), lateralM: r3(p.lateral), gapBefore: r3(gapOf(mv0, tv0)), gapAfter: r3(gapOf(mv1, tv1)) });
    }
  });

  it('the compound is satisfied only when BOTH clauses verify: between alone met, closer unmet (infeasible amount from the axis) is partial / not satisfied', async () => {
    // The table already touches the TV: "closer" cannot progress, so a compound request must not report satisfied.
    const built = build('touching');
    const run = await execute({ world: built.world, scene: built.scene, brief: 'Sehpayı koltukla TV nin arasında tut ve biraz daha yaklaştır.', moveItemIds: ['table-1'], reference: 'tv-1',
      canonical: [{ kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }, { kind: 'closer', referenceId: 'tv-1', amount: 'little' }], hierarchical: 'off', relations: () => ({ relations: [] }) });
    expect(a5Calls(run)).toBe(0);
    expect(outcomeOf(run)).not.toBe('satisfied');
    expect(samePoseExactly(startOf(built, 'table-1'), endOf(built, run, 'table-1'))).toBe(true);
  });
});

void SCENES;
