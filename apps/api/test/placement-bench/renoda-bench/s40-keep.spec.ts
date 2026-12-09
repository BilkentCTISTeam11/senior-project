import 'reflect-metadata';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { afterEach, describe, expect, it } from 'vitest';
import { observedIntentFromPlacement, compareSemanticIntent, validateSemanticExtraction } from '../../../src/ai/chat/semantic-verifier';
import { restOfScene, semanticSceneOf } from '../../../src/ai/chat/semantic-chat';
import type { Placement } from '../../../src/ai/chat/chat.events';
import { verifyAuthoritativeIntentComplete } from '../../../src/ai/propose/authoritative-intent';
import { analyseBrief, assessTargetedIntent } from '../../../src/ai/propose/intent-safety';
import { buildServerPlan } from '../../../src/ai/propose/plan-proposal';
import { S34_CASES } from '../../live/renoda-s34-cases';
import { DESIGN_ID, BASE_VERSION, productDimsOf, roomDocumentOf, sceneOf } from './plan-cases';
import { samePoseExactly } from './geometry';
import { OWNER, chatTools, decode, disp, d, planOf, proposeCard, restoreEnv, setEnv, ON } from './s31-wiring';

/*
 * S4.0 W2 (B): a GENERIC keep ("leave the rest of the room alone") protects every item that is not a requested target; it is not a prohibition of
 * the targets. Evidence labels: [archived-response replay] = S3.4 live first reply S22:en through the real tool + service plan path (no provider);
 * [constructed] = hand-written briefs / calls (paraphrases, controls), never presented as model output.
 */
afterEach(restoreEnv);
const OUT = '/tmp/renoda-s4-0';
const record = (key: string, value: unknown) => { mkdirSync(OUT, { recursive: true }); appendFileSync(`${OUT}/w2-keep-evidence.jsonl`, JSON.stringify({ key, value }) + '\n'); };
const ATTEMPTS = resolve(__dirname, '../../../../../docs/evals-plans/S3_4_results/first-attempts-s34.jsonl');
const s22 = (JSON.parse(readFileSync(ATTEMPTS, 'utf8').split('\n').filter(Boolean).find(l => JSON.parse(l).key === 'S22:en')!) as { reply: { calls: { input: Record<string, unknown> }[] } }).reply.calls[0]!.input;
const S22 = S34_CASES.find(c => c.id === 'S22')!;
const ROOM = { room: S22.room, items: S22.items };
const MOVE_EN = 'Move the floor lamp 30 cm south and the cabinet 20 cm north';
type Rearrange = Extract<Placement, { kind: 'rearrange' }>;

const call = async (userRequest: string, input: Record<string, unknown> = s22) => {
  setEnv(ON);
  return chatTools(ROOM).execute('propose_rearrange', { ...input }, OWNER, undefined, { userRequest });
};

describe('[constructed] the scope of a keep cue: the remainder protects, the named item prohibits', () => {
  it.each([
    'Move the floor lamp 30 cm south and the cabinet 20 cm north; leave the rest of the room alone.',
    'Move the floor lamp 30 cm south and the cabinet 20 cm north. Keep everything else where it is.',
    "Move the floor lamp 30 cm south, the cabinet 20 cm north, and don't touch anything else.",
    "Move the floor lamp 30 cm south and the cabinet 20 cm north, don't move anything else in the room.",
    'Move the floor lamp 30 cm south and the cabinet 20 cm north; all the other furniture stays as it is.',
    'Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı; geri kalan her şey olduğu yerde kalsın.',
    'Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı. Diğer her şey yerinde kalsın.',
    'Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı, başka hiçbir şeye dokunma.',
    'Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı; gerisine dokunma.',
    'Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı; geri kalanı yerinde bırak.',
  ])('generic keep: %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keepRest, 'remainder scope').toBe(true);
    expect(a.keep, 'no keep of a named item').toBe(false);
    expect(a.prohibitions.filter(p => p.kind === 'noMove'), 'no noMove on the targets').toEqual([]);
    expect(a.unscoped).toEqual([]);
    // the requested directions are still read as positive requests (the cue did not turn "geri kalan" into "backward")
    expect(a.positives.map(p => p.kind === 'direction' ? p.direction : p.kind).sort()).toEqual(expect.arrayContaining(['north', 'south']));
    expect(a.positives.some(p => p.kind === 'direction' && p.direction === 'backward')).toBe(false);
  });

  it.each([
    "Don't move the sofa.",
    'Move the floor lamp 30 cm south; leave the lamp where it is.',
    'Leave it where it is.',
    'Lambayı 30 cm güneye taşı ama lamba olduğu yerde kalsın.',
    'Lambayı taşıma.',
    'Leave everything alone, move the lamp 30 cm south.',
    'Keep the other armchair where it is.',
    'Diğer berjer olduğu yerde kalsın.',
  ])('object-specific keep stays a keep / prohibition (control): %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keepRest).toBe(false);
    expect(a.keep || a.prohibitions.some(p => p.kind === 'noMove')).toBe(true);
  });

  it('a generic keep next to an object-specific one keeps the object-specific prohibition', () => {
    const a = analyseBrief('Move the cabinet 20 cm north, do not move the lamp, and leave the rest of the room alone.');
    expect(a.keepRest).toBe(true);
    expect(a.prohibitions).toEqual([{ kind: 'noMove' }]);
    expect(a.keep).toBe(true);
  });

  it.each([
    ['Move the cabinet 20 cm north, keep the sofa and the rest where they are.'],
    ['Move the cabinet 20 cm north. Leave the sofa and the rest where they are.'],
    ["Move the cabinet 20 cm north, don't touch the sofa and the rest."],
    ['Dolabı 20 cm kuzeye taşı, kanepe ve geri kalan her şey olduğu yerde kalsın.'],
  ])('compound keep (named item + the rest) keeps BOTH: %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keepRest, 'rest scope').toBe(true);
    expect(a.prohibitions, 'the named item keeps its noMove').toEqual([{ kind: 'noMove' }]);
    expect(a.keep).toBe(true);
    expect(a.positives.map(p => (p.kind === 'direction' ? p.direction : p.kind))).toContain('north');
  });

  // S4.0 round-2 review: a named item in the same clause or list as "the rest" keeps its own noMove (before: prohibitions [] and/or keepRest false).
  it.each([
    ['Move the lamp 30 cm south, keep the sofa where it is along with the rest.'],
    ['Leave the rest and the sofa alone, move the lamp 30 cm south.'],
    ['Keep everything else and the sofa where they are, move the lamp 30 cm south.'],
    ['Move the lamp 30 cm south, keep the sofa, the table and the rest where they are.'],
    ["Don't touch the rest and the sofa, move the lamp 30 cm south."],
    ['Lambayı 30 cm güneye taşı, kanepe, masa ve geri kalan her şey yerinde kalsın.'],
  ])('round-2 compound keep keeps the named noMove and the rest scope: %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keepRest, 'rest scope').toBe(true);
    expect(a.prohibitions, 'the named item keeps its noMove').toEqual([{ kind: 'noMove' }]);
    expect(a.positives.map(p => (p.kind === 'direction' ? p.direction : p.kind))).toContain('south');
  });

  it('a move clause that lists a second target is not turned into a keep', () => {
    const a = analyseBrief('Move the lamp 30 cm south and the sofa, leave the rest alone.');
    expect(a.keepRest).toBe(true);
    expect(a.prohibitions).toEqual([]);
    expect(a.keep).toBe(false);
  });

  it('a contradiction in the same brief is still a contradiction (CONTRADICTORY, legacy relation path)', () => {
    const r = assessTargetedIntent({ brief: "Move the table closer to the sofa, but don't move it closer. Leave the rest of the room alone.", modelRelation: { item: 'table-1', destination: [{ kind: 'closer', ref: 'ref1' }] } as never });
    expect(r.recovery?.reason).toBe('CONTRADICTORY');
  });
});

describe('[archived-response replay] S22:en "...and leave the rest of the room alone"', () => {
  it('the recorded two-action call is no longer refused: a valid plan card (tool boundary)', async () => {
    const result = await call(S22.brief.en!);
    expect(result.is_error, result.content).toBeUndefined();
    const plan = planOf(result);
    expect(plan.actions.map(a => a.targetId).sort()).toEqual(['cabinet-1', 'lamp-1']);
    expect(plan.keepItemIds).toBeUndefined();
  });

  it('the service plan path executes it: both targets measured independently, EVERY other item pose-exact (response boundary)', async () => {
    const result = await call(S22.brief.en!);
    const out = await proposeCard(ROOM, planOf(result));
    expect(out.error, JSON.stringify(out.details)).toBeUndefined();
    const report = out.out!.plan!;
    // Both actions satisfied. `partial` + approval is the S3.1 model-attribution gate (two different numbers, the server cannot check the pairing); it is not a residual.
    expect(report.actions.map(a => [a.targetId, a.status])).toEqual([['lamp-1', 'satisfied'], ['cabinet-1', 'satisfied']]);
    expect(report.residual).toBeUndefined();
    const start = sceneOf(ROOM), final = out.out!.scene;
    const delta = (id: string) => { const a = start.items.find(i => i.id === id)!, b = final.items.find(i => i.id === id)!; return [b.position.x - a.position.x, b.position.z - a.position.z]; };
    expect(delta('lamp-1')[0]).toBeCloseTo(0, 2); expect(delta('lamp-1')[1]).toBeCloseTo(0.3, 1);
    expect(delta('cabinet-1')[0]).toBeCloseTo(0, 2); expect(delta('cabinet-1')[1]).toBeCloseTo(-0.2, 1);
    expect(Math.abs(delta('lamp-1')[1]! - 0.3)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(delta('cabinet-1')[1]! + 0.2)).toBeLessThanOrEqual(0.02);
    const others = start.items.filter(i => !['lamp-1', 'cabinet-1'].includes(i.id));
    expect(others.length).toBeGreaterThanOrEqual(5);
    for (const item of others) expect(samePoseExactly(item as never, final.items.find(i => i.id === item.id) as never), item.id).toBe(true);
    record('S22:en:response', { outcome: report.outcome, requiresApproval: report.requiresApproval, actions: report.actions.map(a => [a.targetId, a.status, a.movedM]), othersExact: others.map(i => i.id) });
  });

  it('LEDGER: the server derives one keep row per NON-target item for every action, none for a target; a later move of a bystander is unmet on the final scene', async () => {
    const result = await call(S22.brief.en!);
    const room = RoomDocumentSchema.parse(roomDocumentOf(ROOM.room));
    const scene = sceneOf(ROOM);
    const built = buildServerPlan({ proposal: planOf(result), design: { id: DESIGN_ID, version: BASE_VERSION, scene }, room, products: productDimsOf() });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const nonTargets = scene.items.filter(i => !['lamp-1', 'cabinet-1'].includes(i.id)).map(i => i.id).sort();
    for (const entry of built.built.context.authority) {
      const keeps = entry.intent.requirements.flatMap(r => ('itemId' in r ? [r.itemId] : [])).sort();
      expect(keeps, entry.id).toEqual(nonTargets);
      expect(entry.intent.requirements.filter(r => r.source === 'prohibition'), 'no noMove prohibition on a target').toEqual([]);
    }
    // The final-scene check reads those rows: a bystander that ends up elsewhere is an unmet keep (reuse of the existing ledger verification).
    const moved = { ...scene, items: scene.items.map(i => (i.id === 'sofa-1' ? { ...i, position: { ...i.position, x: i.position.x + 0.5 } } : i)) };
    const verdict = verifyAuthoritativeIntentComplete({ intent: built.built.context.authority[0]!.intent, baseline: scene, scene: moved, room, products: productDimsOf() });
    expect(verdict.requirements.filter(r => r.source === 'keep' && r.status === 'unmet').map(r => r.itemId)).toEqual(['sofa-1']);
    expect(verifyAuthoritativeIntentComplete({ intent: built.built.context.authority[0]!.intent, baseline: scene, scene, room, products: productDimsOf() }).requirements.filter(r => r.source === 'keep' && r.status !== 'satisfied')).toEqual([]);
  });

  it('without the generic keep sentence the ledger holds no extra rows (the derivation is driven by the user\'s words only)', async () => {
    const result = await call(MOVE_EN + '.');
    expect(result.is_error, result.content).toBeUndefined();
    const built = buildServerPlan({ proposal: planOf(result), design: { id: DESIGN_ID, version: BASE_VERSION, scene: sceneOf(ROOM) }, room: RoomDocumentSchema.parse(roomDocumentOf(ROOM.room)), products: productDimsOf() });
    expect(built.ok && built.built.context.authority.every(e => e.intent.requirements.every(r => !('itemId' in r)))).toBe(true);
  });
});

describe('[constructed] EN / TR paraphrases of the generic keep run through the real tool and service path', () => {
  it.each([
    [MOVE_EN + '. Keep everything else where it is.'],
    ["Move the floor lamp 30 cm south and the cabinet 20 cm north, and don't touch anything else."],
    ['Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı; geri kalan her şey olduğu yerde kalsın.'],
    ['Lambayı 30 cm güneye, dolabı 20 cm kuzeye taşı, başka hiçbir şeye dokunma.'],
  ])('%s', async (brief) => {
    const result = await call(brief);
    expect(result.is_error, result.content).toBeUndefined();
    const out = await proposeCard(ROOM, planOf(result));
    expect(out.error, JSON.stringify(out.details)).toBeUndefined();
    expect(out.out!.plan!.actions.map(a => a.status)).toEqual(['satisfied', 'satisfied']);
    const start = sceneOf(ROOM);
    for (const item of start.items.filter(i => !['lamp-1', 'cabinet-1'].includes(i.id))) expect(samePoseExactly(item as never, out.out!.scene.items.find(i => i.id === item.id) as never)).toBe(true);
  });
});

describe('[constructed] controls: the object-specific rules are exactly as before', () => {
  const refused = async (brief: string, input: Record<string, unknown> = s22) => { const r = await call(brief, input); return r.is_error ? decode(r.content).error : undefined; };
  it('"leave the lamp where it is" while the lamp is a target stays PROHIBITED_BY_USER', async () => {
    expect(await refused('Move the floor lamp 30 cm south and the cabinet 20 cm north; leave the lamp where it is.')).toBe('PROHIBITED_BY_USER');
  });
  it('an object-specific prohibition next to a generic keep stays PROHIBITED_BY_USER', async () => {
    expect(await refused('Move the floor lamp 30 cm south and the cabinet 20 cm north; do not move the cabinet, and leave the rest of the room alone.')).toBe('PROHIBITED_BY_USER');
  });
  it('a direction prohibition next to a generic keep stays PROHIBITED_BY_USER', async () => {
    expect(await refused("Move the floor lamp 30 cm south and the cabinet 20 cm north; don't move the lamp south, and leave the rest of the room alone.")).toBe('PROHIBITED_BY_USER');
  });
  it('a bare "leave everything alone" (no remainder word) is still a keep of whatever it names: refused as before', async () => {
    expect(await refused('Move the floor lamp 30 cm south and the cabinet 20 cm north; leave everything alone.')).toBe('PROHIBITED_BY_USER');
  });
  it('with the model\'s own keepTargets the explicit keep list still protects those items (S1.3 path unchanged)', async () => {
    const withKeep = { ...s22, keepTargets: [d('sofa')] };
    const result = await call('Move the floor lamp 30 cm south and the cabinet 20 cm north; do not move the sofa.', withKeep);
    expect(result.is_error, result.content).toBeUndefined();
    expect(planOf(result).keepItemIds).toEqual(['sofa-1']);
  });
  it('a genuine partial (movement + a residual) still requires approval and is never applicable (control for the S09 / S10 family)', async () => {
    const input = { designId: DESIGN_ID, note: 'lamp south', moveTargets: [d('lamp')], destination: [disp('south', 0.3)], deferred: ['repaint the wall green'] };
    process.env.AI_TOOL_RECOVERY = 'off'; // the kill switch (unset now means ON)
    const result = await call('Move the floor lamp 30 cm south and repaint the wall green; leave the rest of the room alone.', input);
    process.env.AI_TOOL_RECOVERY = 'on';
    const again = await call('Move the floor lamp 30 cm south and repaint the wall green; leave the rest of the room alone.', input);
    process.env.AI_TOOL_RECOVERY = 'off';
    expect(decode(result.content).error, 'flag off keeps the old UNSUPPORTED_NEEDS_ACTIONS shape').toBe('UNSUPPORTED_NEEDS_ACTIONS');
    expect(again.is_error, again.content).toBeUndefined();
    const out = await proposeCard(ROOM, planOf(again));
    expect(out.out!.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true, residual: [{ text: 'repaint the wall green', status: 'deferred' }] });
  });
});

describe('[constructed] verifier: server-derived keep rows are the ledger, not a novel guard', () => {
  const brief = S22.brief.en!;
  async function setup() {
    const result = await call(brief);
    const placement = result.placement as Rearrange;
    const view = await chatTools(ROOM).execute('get_my_design', { designId: DESIGN_ID }, OWNER, undefined, { semanticRead: true });
    const scene = semanticSceneOf(view.content)!;
    return { placement, scene };
  }
  const extraction = (scene: NonNullable<ReturnType<typeof semanticSceneOf>>, keep: string[]) => validateSemanticExtraction({ userText: brief, scene }, {
    moves: [
      { targetId: 'lamp-1', mode: 'move', quote: 'Move the floor lamp 30 cm south', clauses: [{ destination: { kind: 'displacement', direction: 'south', distanceM: 0.3 }, quote: 'Move the floor lamp 30 cm south' }] },
      { targetId: 'cabinet-1', mode: 'move', quote: 'the cabinet 20 cm north', clauses: [{ destination: { kind: 'displacement', direction: 'north', distanceM: 0.2 }, quote: 'the cabinet 20 cm north' }] }],
    keep: keep.map(targetId => ({ targetId, quote: 'leave the rest of the room alone' })), prohibitions: [], residuals: [], unknowns: [],
  });

  it('restOfScene: every item no target is or rides on', async () => {
    const { scene } = await setup();
    expect(restOfScene(scene, ['lamp-1', 'cabinet-1']).sort()).toEqual(scene.items.map(i => i.itemId).filter(id => !['lamp-1', 'cabinet-1'].includes(id)).sort());
  });
  it('an extraction that lists a keep row per other item matches the card only when the server derived the same rows', async () => {
    const { placement, scene } = await setup();
    const rest = restOfScene(scene, ['lamp-1', 'cabinet-1']);
    const withRest = { ...observedIntentFromPlacement(placement), restKeepItemIds: rest };
    expect(compareSemanticIntent(extraction(scene, rest), withRest)).toMatchObject({ status: 'match', issues: [] });
    expect(compareSemanticIntent(extraction(scene, rest), observedIntentFromPlacement(placement)).issues.map(i => i.code)).toContain('SEMANTIC_KEEP_MISSING');
  });
  it('an extraction that lists no keep rows is not contradicted by the derived rows (no SEMANTIC_NOVEL_GUARD)', async () => {
    const { placement, scene } = await setup();
    const withRest = { ...observedIntentFromPlacement(placement), restKeepItemIds: restOfScene(scene, ['lamp-1', 'cabinet-1']) };
    expect(compareSemanticIntent(extraction(scene, []), withRest)).toMatchObject({ status: 'match', issues: [] });
  });
});
