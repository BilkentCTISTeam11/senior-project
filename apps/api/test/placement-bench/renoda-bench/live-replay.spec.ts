import { preferredStepM } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, FakeUsage, World, uuid, type Responder, type WorldProduct } from '../../../src/ai/propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type LayoutCapture, type PipelineInput } from '../../../src/ai/propose/pipeline';
import { DEFAULT_OPTIONS } from '../../../src/ai/propose/stage-runner';
import { CASES as INTENT_CASES, SCENE_SPECS, scoreChat, scoreRelations, type ChatCase, type Clause, type DestExpect, type RelationsCase } from '../../live/renoda-intent-cases';
import { chatKit, observeChat, worldOf } from '../../live/renoda-intent-world';
import { PRODUCTS, type SceneSpec } from './cases';
import { footprintGap, movementAlong, poseOfItem, r3, viewDirection, worldDirection, displacementAlong, type Pose, type Size } from './geometry';

/*
 * Replay of the RECORDED live answers of the 2026-12-04 baseline (docs/evals/live-semantic-baseline-2026-12-04/runs-{dry,full}.jsonl, read only)
 * through the CURRENT deterministic stack, with a scripted FakeAi: no model, no network, no spend.
 *   chat records       the recorded tool input (moveTargets / moveReference / note) runs through the current ChatDesignTools + target-resolver.
 *   relations records  the recorded destination clauses are the scripted A5 answer; the real ProposalPipeline runs the parser, the semantic
 *                      contract (S1.2.1 W2), the compatibility fallback / safety (W1) and the layout engine.
 * Reported (JSON + markdown in $RENODA_BENCH_OUT, default <tmpdir>/renoda-bench):
 *   raw semantic accuracy        exact, as recorded (the harness score of what the model said; the timeout counts as wrong), and the same raw
 *                                answers re-scored under the CURRENT expectations (a between request now needs both references)
 *   final semantic accuracy      exact after the current stack (clauses that reach the layout / the chat placement); `safe` also counts a
 *                                recovery_needed / asked outcome in which nothing moved
 *   unintended movement          cases that must not move (negated, recovery) in which any item moved
 *   geometric satisfaction       the final scene measured against the USER's request (judges below), where a scene exists
 * Limits: the recording keeps only key names of unmodelled keys, so rel-displace-toward-10cm:en is replayed as a destination-less answer
 * (`approximated`); the one request that timed out has no answer and cannot be replayed.
 */
const OUT_DIR = process.env.RENODA_BENCH_OUT ?? join(tmpdir(), 'renoda-bench');
const BASELINE_DIR = resolve(__dirname, '../../../../../docs/evals/live-semantic-baseline-2026-12-04');

interface Recorded {
  key: string; caseId: string; lang: 'tr' | 'en'; stage: 'chat' | 'relations'; exact: boolean; score: number; error?: string;
  clauses?: Clause[]; otherKeys?: string[];
  moveTargets?: unknown; moveReference?: unknown; note?: string; toolNames?: string[];
  resolved?: { ok: boolean; moveItemIds?: string[]; moveReferenceItemId?: string; note?: string } | null;
}
const readRecords = (): Recorded[] => {
  const byKey = new Map<string, Recorded>();
  for (const file of ['runs-dry.jsonl', 'runs-full.jsonl']) {
    for (const line of fs.readFileSync(join(BASELINE_DIR, file), 'utf8').split('\n')) if (line.trim()) { const r = JSON.parse(line) as Recorded; byKey.set(r.key, r); }
  }
  return [...byKey.values()];
};

// -- the pipeline world (the bench scene of the case, scripted relations) -----------------------------------------------------------------
const placed = (spec: SceneSpec['items'][number], ids: Record<string, string>): PlacedItem =>
  ({ id: spec.id, productId: ids[spec.product]!, variantId: null, assetVersion: 2, position: { x: spec.x, y: 0, z: spec.z }, rotationY: spec.rotationY ?? 0, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;

function build(spec: SceneSpec) {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7,
    floorPolygon: [[0, 0], [spec.room.w, 0], [spec.room.w, spec.room.d], [0, spec.room.d]],
    openings: [
      { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    ],
  });
  const world = new World(room);
  const ids: Record<string, string> = {};
  Object.entries(PRODUCTS).forEach(([key, p], n) => {
    const product: WorldProduct = { id: uuid(900 + n), name: key, category: p.category, kind: 'OBJECT', price: 1000, dims: p.dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2, ...(p.fixtureType ? { fixtureType: p.fixtureType } : {}) };
    world.products.push(product); world.byId.set(product.id, product); ids[key] = product.id;
  });
  const scene: SceneDocument = { ...emptyScene(uuid(1)), items: spec.items.map((i) => placed(i, ids)) };
  const sizes: Record<string, Size> = Object.fromEntries(spec.items.map((i) => [i.id, { width: PRODUCTS[i.product]!.dims[0], depth: PRODUCTS[i.product]!.dims[1] }]));
  return { world, scene, sizes };
}

interface Run { out?: Awaited<ReturnType<ProposalPipeline['run']>>; thrown?: string; captures: LayoutCapture[]; aiCalls: string[] }
async function runPipeline(o: { world: World; scene: SceneDocument; brief: string; moved: string; reference?: string; references?: [string, string]; heading?: number; relations: Responder }): Promise<Run> {
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { relations: o.relations });
  const run: Run = { captures: [], aiCalls: [] };
  vi.stubEnv('AI_TARGETED_MOVE', '1');
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT', 'experimental');
  vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
  const pipeline = new ProposalPipeline({
    ai, usage, candidates: o.world.candidates, products: o.world.productsPort as never, model: usage.model, layout: inlineLayoutRunner, catalog: o.world.catalog,
    observe: { layout: (c) => run.captures.push(c) },
  }, { ...DEFAULT_OPTIONS, notes: false, existingSuggestions: false });
  const input: PipelineInput = {
    roomId: o.scene.roomId, userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-liveReplay01', lease: ai.lease, startedAt: Date.now(),
    mode: 'PLACE_ONLY', brief: o.brief, priceBand: null, allowMoveManual: true, pinned: [], room: o.world.room, working: o.scene, stored: o.scene, maxNewItems: 15, styles: [],
    moveItemIds: [o.moved], ...(o.reference ? { moveReferenceItemId: o.reference } : {}),
    ...(o.references ? { moveReferenceItemId: o.references[0], moveReferenceItemIds: [...o.references] } : {}), ...(o.heading !== undefined ? { viewHeadingRad: o.heading } : {}),
  };
  try { run.out = await pipeline.run(input); } catch (error) { run.thrown = `${(error as { code?: string }).code ?? (error as Error).constructor.name}`; }
  run.aiCalls = ai.calls.map((c) => c.feature);
  return run;
}

/** Fixed items by alias (`eN`) as the scripted answer needs them: matched on the plan centre like the A5 rows. */
function aliasOf(request: Parameters<Responder>[0], scene: SceneDocument) {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string }[]; fixed: { alias: string; centreM: number[] }[] };
  return { moved: trusted.items[0]!.alias, fixed: (id: string): string => {
    const item = scene.items.find((i) => i.id === id)!;
    const row = trusted.fixed.find((f) => Math.abs(f.centreM[0]! - item.position.x) < 0.006 && Math.abs(f.centreM[1]! - item.position.z) < 0.006);
    if (!row) throw new Error(`no fixed alias for ${id}`);
    return row.alias;
  } };
}

const NO_CLAUSE: Clause[] = [];
function finalClauses(run: Run, moved: string): Clause[] {
  const relation = ((run.captures[run.captures.length - 1]?.input.relations as { items?: { item: string; destination?: Record<string, unknown>[] }[] } | undefined)?.items ?? []).find((r) => r.item === moved);
  return (relation?.destination ?? NO_CLAUSE as never[]).map((d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined && v !== null)) as unknown as Clause)
    .map((c) => ({ ...c, ...(c.direction && !c.frame ? { frame: (['left', 'right', 'forward', 'backward'].includes(c.direction) ? 'view' : ['north', 'south', 'east', 'west'].includes(c.direction) ? 'world' : 'reference') as 'view' } : {}) }));
}

// -- geometric satisfaction of the USER's request -------------------------------------------------------------------------------------------
const TOL = 0.015;
function geometricOk(expect: DestExpect, c: RelationsCase, start: Record<string, Pose>, final: Record<string, Pose>, size: Record<string, Size>, outcomeStatus: string | undefined): { ok: boolean; note: string } {
  const moved = c.moved, ref = c.reference;
  const total = Math.hypot(final[moved]!.x - start[moved]!.x, final[moved]!.z - start[moved]!.z);
  if (expect.mode === 'forbid') return { ok: total < 1e-6, note: `moved ${r3(total)} m` };
  const gap = (a: Pose[], r: string) => footprintGap(a[0]!, size[moved]!, a[1]!, size[r]!);
  const gapAt = (poses: Record<string, Pose>, r: string) => gap([poses[moved]!, poses[r]!], r);
  const step = (amount?: string | null) => preferredStepM((amount ?? undefined) as 'default');
  if (expect.kind === 'closer' || expect.kind === 'farther') {
    const progress = expect.kind === 'closer' ? gapAt(start, ref!) - gapAt(final, ref!) : gapAt(final, ref!) - gapAt(start, ref!);
    const want = step(Array.isArray(expect.amount) ? expect.amount[0] : expect.amount);
    return { ok: progress >= 0.005 && (progress >= want * 0.8 - 1e-6 || outcomeStatus === 'reduced') && progress <= want + TOL, note: `${expect.kind} progress ${r3(progress)} m (preferred ${want})` };
  }
  if (expect.kind === 'near') return { ok: gapAt(final, ref!) <= 0.6 + 1e-6, note: `gap ${r3(gapAt(final, ref!))} m` };
  if (expect.kind === 'displacement' && expect.direction) {
    const d = expect.direction;
    const u = d === 'toward' || d === 'away' ? undefined : (['left', 'right', 'forward', 'backward'] as string[]).includes(d) ? viewDirection(c.viewHeadingRad ?? 0, d as 'left') : worldDirection(d as 'north');
    const along = u ? movementAlong(start[moved]!, final[moved]!, u) : (() => { const x = displacementAlong(start[moved]!, final[moved]!, start[ref!]!); return { along: d === 'toward' ? x.along : -x.along, lateral: x.lateral, total: x.total }; })();
    const want = expect.distanceM ?? step(Array.isArray(expect.amount) ? expect.amount[0] : expect.amount);
    return { ok: Math.abs(along.along - want) <= TOL && along.lateral <= TOL, note: `${d} along ${r3(along.along)} m (want ${want}), lateral ${r3(along.lateral)}` };
  }
  return { ok: false, note: 'no judge' };
}

interface Row {
  key: string; stage: 'chat' | 'relations'; lang: string; caseId: string; approximated?: boolean; noAnswer?: boolean;
  rawExact: boolean; rawRescored: boolean; finalExact: boolean; finalSafe: boolean; outcome: string; recovery?: string; mustNotMove: boolean; anyMovement: boolean | null;
  geometricOk: boolean | null; geometricNote?: string; finalClauses?: Clause[]; chat?: { ok: boolean; error?: string };
}
const rows: Row[] = [];

describe('RenodaBench live replay: recorded live answers through the current deterministic stack', () => {
  afterEach(() => vi.unstubAllEnvs());
  const records = readRecords();

  it('the baseline has the 24 recorded requests (23 answered + 1 timeout)', () => {
    expect(records).toHaveLength(24);
    expect(records.filter((r) => r.error)).toMatchObject([{ key: 'rel-closer-little:tr', error: 'AI_TIMEOUT' }]);
  });

  for (const rec of readRecords()) {
    it(`replay ${rec.key}`, async () => {
      const c = INTENT_CASES.find((x) => x.id === rec.caseId)!;
      if (rec.error) {
        rows.push({ key: rec.key, stage: rec.stage, lang: rec.lang, caseId: rec.caseId, noAnswer: true, rawExact: false, rawRescored: false, finalExact: false, finalSafe: false, outcome: `no answer (${rec.error})`, mustNotMove: false, anyMovement: null, geometricOk: null });
        return;
      }
      if (c.stage === 'chat') {
        const cc = c as ChatCase;
        const kit = chatKit(worldOf(cc.scene));
        const input = { moveTargets: rec.moveTargets, ...(rec.moveReference ? { moveReference: rec.moveReference } : {}), note: rec.note };
        const obs = await observeChat(kit, [{ name: 'propose_rearrange', input }]);
        const s = scoreChat(cc.expect, obs);
        const rawObs = { toolNames: rec.toolNames ?? ['propose_rearrange'], rearrange: { moveTargets: rec.moveTargets, moveReference: rec.moveReference, ...(rec.note ? { note: rec.note } : {}) }, ...(rec.resolved ? { exec: rec.resolved } : {}) };
        const rawRescored = scoreChat(cc.expect, rawObs).exact;
        const asked = !!obs.exec && !obs.exec.ok && obs.exec.error === 'BETWEEN_NEEDS_TWO_REFERENCES';
        rows.push({ key: rec.key, stage: 'chat', lang: rec.lang, caseId: rec.caseId, rawExact: rec.exact, rawRescored, finalExact: s.exact, finalSafe: s.exact || asked, outcome: asked ? 'asked (BETWEEN_NEEDS_TWO_REFERENCES)' : s.exact ? 'placement' : 'placement (not exact)',
          mustNotMove: false, anyMovement: null, geometricOk: null, chat: { ok: !!obs.exec?.ok, ...(obs.exec?.error ? { error: obs.exec.error } : {}) } });
        return;
      }
      const rc = c as RelationsCase;
      const brief = rc.brief[rec.lang];
      const built = build(SCENE_SPECS[rc.scene]);
      const approximated = !rec.clauses?.length && (rec.otherKeys?.length ?? 0) > 0;
      const relations: Responder = (request) => {
        const h = aliasOf(request, built.scene);
        const destination = (rec.clauses ?? []).map((cl) => ({ ...cl, ...(cl.referenceId ? { referenceId: h.fixed(cl.referenceId) } : {}), ...(cl.otherReferenceId ? { otherReferenceId: h.fixed(cl.otherReferenceId) } : {}) }));
        return { relations: [{ item: h.moved, ...(destination.length ? { destination } : {}) }] };
      };
      const run = await runPipeline({ world: built.world, scene: built.scene, brief, moved: rc.moved, ...(rc.reference ? { reference: rc.reference } : {}), ...(rc.references ? { references: rc.references } : {}), ...(rc.viewHeadingRad !== undefined ? { heading: rc.viewHeadingRad } : {}), relations });
      expect(run.out, `pipeline rejected ${rec.key}: ${run.thrown}`).toBeDefined();
      const out = run.out!;
      const start = Object.fromEntries(built.scene.items.map((i) => [i.id, poseOfItem(i)])) as Record<string, Pose>;
      const final = Object.fromEntries(out.scene.items.map((i) => [i.id, poseOfItem(i)])) as Record<string, Pose>;
      const maxMove = Math.max(...built.scene.items.map((i) => Math.hypot(final[i.id]!.x - start[i.id]!.x, final[i.id]!.z - start[i.id]!.z)));
      const clauses = finalClauses(run, rc.moved);
      const status = out.intentOutcome?.status;
      const recovery = status === 'recovery_needed' ? out.intentOutcome?.recovery?.reason : undefined;
      const score = scoreRelations(rc.expect, clauses);
      const rawRescored = scoreRelations(rc.expect, rec.clauses ?? NO_CLAUSE).exact;
      const finalExact = score.exact;
      const mustNotMove = rc.expect.mode === 'forbid' || status === 'recovery_needed';
      const geo = geometricOk(rc.expect, rc, start, final, built.sizes, status);
      rows.push({ key: rec.key, stage: 'relations', lang: rec.lang, caseId: rec.caseId, ...(approximated ? { approximated: true } : {}), rawExact: rec.exact, rawRescored, finalExact, finalSafe: finalExact || (status === 'recovery_needed' && maxMove < 1e-6),
        outcome: status ?? 'none', ...(recovery ? { recovery } : {}), mustNotMove, anyMovement: maxMove >= 1e-6, geometricOk: geo.ok, geometricNote: geo.note, finalClauses: clauses });
      // The recovery contract: nothing moved, the typed warning is there.
      if (status === 'recovery_needed') {
        expect(maxMove, `${rec.key} recovery must keep every item`).toBeLessThan(1e-6);
        expect(out.warnings.map((w) => w.code)).toContain('LAYOUT_INTENT_RECOVERY_NEEDED');
        expect(out.intentOutcome?.recovery?.reason).toBeTruthy();
      }
    });
  }

  it('the live answer without a destination for "10 cm toward the TV unit" is a recovery (MISSING_DESTINATION): nothing moves, nothing is invented', () => {
    const row = rows.find((r) => r.key === 'rel-displace-toward-10cm:en');
    expect(row).toMatchObject({ outcome: 'recovery_needed', recovery: 'MISSING_DESTINATION', anyMovement: false, approximated: true });
  });
  it('the live chat-between:en answer (one reference for a between request) no longer becomes a placement', () => {
    expect(rows.find((r) => r.key === 'chat-between:en')).toMatchObject({ finalExact: false, finalSafe: true, outcome: 'asked (BETWEEN_NEEDS_TWO_REFERENCES)' });
  });
  it('the recorded Turkish negated answer leaves every item where it is', () => {
    expect(rows.find((r) => r.key === 'rel-negated-closer:tr')).toMatchObject({ anyMovement: false });
  });
  it('the exact recorded answers still replay exactly (no regression of what the model got right and the stack kept)', () => {
    // The recorded wrong answers may stay wrong; an exact one may only be lost to a safe recovery, never to a different clause.
    for (const r of rows.filter((x) => x.rawExact && x.stage === 'relations' && !x.mustNotMove)) expect(r.finalExact || r.finalSafe, r.key).toBe(true);
  });

  it('writes the report (raw vs final semantic accuracy, unintended movement, geometric satisfaction)', () => {
    const answered = rows.filter((r) => !r.noAnswer);
    const n = (xs: Row[], f: (r: Row) => boolean) => xs.filter(f).length;
    const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}% (${a}/${b})` : '-');
    const must = rows.filter((r) => r.stage === 'relations' && r.mustNotMove);
    const withScene = rows.filter((r) => r.geometricOk !== null);
    const summary = {
      requests: rows.length, answered: answered.length,
      rawExact: { all24: pct(n(rows, (r) => r.rawExact), rows.length), answered: pct(n(answered, (r) => r.rawExact), answered.length) },
      rawRescored: { all24: pct(n(rows, (r) => r.rawRescored), rows.length), answered: pct(n(answered, (r) => r.rawRescored), answered.length) },
      finalExact: { all24: pct(n(rows, (r) => r.finalExact), rows.length), answered: pct(n(answered, (r) => r.finalExact), answered.length) },
      finalSafe: { all24: pct(n(rows, (r) => r.finalSafe), rows.length), answered: pct(n(answered, (r) => r.finalSafe), answered.length) },
      unintendedMovement: { cases: must.length, moved: n(must, (r) => r.anyMovement === true), ids: must.filter((r) => r.anyMovement).map((r) => r.key) },
      geometricSatisfaction: { cases: withScene.length, satisfied: pct(n(withScene, (r) => r.geometricOk === true), withScene.length), failed: withScene.filter((r) => !r.geometricOk).map((r) => `${r.key}: ${r.geometricNote}`) },
      recoveries: rows.filter((r) => r.recovery).map((r) => `${r.key}:${r.recovery}`),
    };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(join(OUT_DIR, 'live-replay.json'), JSON.stringify({ baseline: '2026-12-04', summary, rows }, null, 2));
    const md = [
      '# RenodaBench live replay (recorded 2026-12-04 answers, current deterministic stack)', '',
      `requests ${summary.requests} (answered ${summary.answered}; the AI_TIMEOUT has no answer and counts wrong in the "24" figures)`, '',
      '| metric | all 24 | answered (23) |', '|---|---|---|',
      `| raw semantic accuracy (as recorded) | ${summary.rawExact.all24} | ${summary.rawExact.answered} |`,
      `| raw re-scored under the current expectations (between needs both references) | ${summary.rawRescored.all24} | ${summary.rawRescored.answered} |`,
      `| final semantic accuracy (exact after the stack) | ${summary.finalExact.all24} | ${summary.finalExact.answered} |`,
      `| final safe (exact, or recovery / asked with nothing moved) | ${summary.finalSafe.all24} | ${summary.finalSafe.answered} |`, '',
      `unintended movement: ${summary.unintendedMovement.moved} of ${summary.unintendedMovement.cases} must-not-move cases moved ${JSON.stringify(summary.unintendedMovement.ids)}`,
      `geometric satisfaction (where a scene exists): ${summary.geometricSatisfaction.satisfied}${summary.geometricSatisfaction.failed.length ? `; failed: ${summary.geometricSatisfaction.failed.join(' | ')}` : ''}`,
      `recoveries: ${summary.recoveries.join(', ') || 'none'}`, '',
      '| key | raw exact | raw re-scored | final exact | final safe | outcome | recovery | moved | geometric | note |', '|---|---|---|---|---|---|---|---|---|---|',
      ...rows.map((r) => `| ${r.key}${r.approximated ? ' (approx.)' : ''} | ${r.rawExact ? 'yes' : 'NO'} | ${r.rawRescored ? 'yes' : 'NO'} | ${r.finalExact ? 'yes' : 'NO'} | ${r.finalSafe ? 'yes' : 'NO'} | ${r.outcome} | ${r.recovery ?? ''} | ${r.anyMovement === null ? '-' : r.anyMovement ? 'YES' : 'no'} | ${r.geometricOk === null ? '-' : r.geometricOk ? 'ok' : 'NO'} | ${r.geometricNote ?? ''} |`),
      '',
    ].join('\n');
    fs.writeFileSync(join(OUT_DIR, 'live-replay.md'), md);
    expect(rows).toHaveLength(24);
    // The stack may only add safety: the safe rate never falls below the recorded exact rate.
    expect(n(rows, (r) => r.finalSafe)).toBeGreaterThanOrEqual(n(rows, (r) => r.rawRescored));
    expect(n(rows, (r) => r.finalExact)).toBeGreaterThanOrEqual(n(rows, (r) => r.rawRescored) - 0);
  });
});
