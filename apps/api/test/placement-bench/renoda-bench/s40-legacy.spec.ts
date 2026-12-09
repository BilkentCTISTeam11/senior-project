import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import { groupCueFor, mentionsCategory } from '../../../src/ai/propose/target-resolver';
import { executorEligibility } from '../../../src/ai/propose/targeted-executor';
import { S34_CASES } from '../../live/renoda-s34-cases';
import { BASE_VERSION, DESIGN_ID, productDimsOf, roomDocumentOf, sceneOf } from './plan-cases';
import { chatRow, chatMessages, CONV_ID, issueFixturePlan, MSG_ID, type FakeChatRow } from './s31-chat-fixture';
import { chatTools, d, decode, disp, OWNER, ON, planOf, proposeCard, restoreEnv, setEnv } from './s31-wiring';
import { samePoseExactly } from './geometry';
import type { PlanProposal } from '../../../src/ai/propose/plan-proposal';

/*
 * S4.0 W1: the LEGACY MOVEMENT GAP of the S3.4 evaluation. No provider call anywhere. Evidence kinds in the test names:
 *   [archived-response replay]  the recorded S3.4 first attempt (docs/evals-plans/S3_4_results/first-attempts-s34.jsonl, frozen) goes through the REAL
 *                               ChatDesignTools, then (for a card) the REAL AiProposeService plan path with a server-issued (sealed) card
 *   [scripted / constructed]    a new call written here for an unseen paraphrase or a control
 * Geometry is measured independently from the scene the service returns (positions and poses against the baseline scene), never from executor output.
 */
const FIRST = resolve(__dirname, '../../../../../docs/evals-plans/S3_4_results/first-attempts-s34.jsonl');
const archived = new Map(readFileSync(FIRST, 'utf8').split('\n').filter(Boolean).map((line) => { const r = JSON.parse(line) as { key: string; reply: { calls: { input: Record<string, unknown> }[]; text: string } }; return [r.key, r.reply] as const; }));
const caseOf = (id: string) => S34_CASES.find((c) => c.id === id)!;
const S18 = caseOf('S18'), S24 = caseOf('S24');
const recorded = (key: string) => structuredClone(archived.get(key)!.calls[0]!.input);

afterEach(restoreEnv);

const call = (c: { items: never; room: never } | typeof S18, request: string, input: Record<string, unknown>, env: Parameters<typeof setEnv>[0] = ON, source?: { conversationId: string; messageId: string }) => {
  setEnv(env);
  return chatTools(c as never).execute('propose_rearrange', { designId: DESIGN_ID, note: request.slice(0, 190), ...input }, OWNER, undefined, { userRequest: request, ...(source ? { source } : {}) });
};
const baselinePose = (c: typeof S18, id: string) => sceneOf(c).items.find((i) => i.id === id)!;
type Sc = { items: { id: string; position: { x: number; y: number; z: number }; rotationY: number; anchor?: unknown; parentItemId?: unknown }[] };
const delta = (c: typeof S18, scene: Sc, id: string) => {
  const before = baselinePose(c, id), after = scene.items.find((i) => i.id === id)!;
  return { dx: after.position.x - before.position.x, dz: after.position.z - before.position.z };
};
/** Every target moved by (dx, dz) within 1 cm, every other item pose-exact, and the targets' pairwise offsets unchanged (rigid group translation). */
function expectGroupTranslation(c: typeof S18, scene: Sc, targets: string[], dx: number, dz: number) {
  for (const id of targets) { const m = delta(c, scene, id); expect(m.dx, `${id} dx`).toBeCloseTo(dx, 2); expect(m.dz, `${id} dz`).toBeCloseTo(dz, 2); }
  for (const item of sceneOf(c).items.filter((i) => !targets.includes(i.id))) {
    expect(samePoseExactly(item as never, scene.items.find((i) => i.id === item.id) as never), `${item.id} untouched`).toBe(true);
  }
  for (const a of targets) for (const b of targets) {
    const before = [baselinePose(c, b).position.x - baselinePose(c, a).position.x, baselinePose(c, b).position.z - baselinePose(c, a).position.z];
    const after = [scene.items.find((i) => i.id === b)!.position.x - scene.items.find((i) => i.id === a)!.position.x, scene.items.find((i) => i.id === b)!.position.z - scene.items.find((i) => i.id === a)!.position.z];
    expect(after[0]).toBeCloseTo(before[0]!, 2); expect(after[1]).toBeCloseTo(before[1]!, 2);
  }
}

/**
 * Today's attribution rule (quantity-attribution.ts, S3.1): ONE stated number used by several actions ("both 30 cm") is `model_attributed`, so a group
 * plan is at best 'partial' with required approval: every action is satisfied and measured, but the user presses the button. That is the honest state
 * (a preview waits for the user); it is reported, not changed here.
 */
function expectApprovalGatedGroup(plan: unknown) {
  const p = plan as { outcome: string; applicable: boolean; requiresApproval: boolean; actions: { status: string; effect: string }[]; failures: { code: string }[] };
  expect(p).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
  expect(p.actions.every((a) => a.status === 'satisfied' && a.effect === 'moved')).toBe(true);
  expect(new Set(p.failures.map((f) => f.code))).toEqual(new Set(['QUANTITY_MODEL_ATTRIBUTED']));
}

describe('[archived-response replay] S3.4 false successes', () => {
  it('S18:tr "Berjeri biraz sağa al." (two armchairs, model sent selector all): ITEM_AMBIGUOUS with both candidates, no card', async () => {
    const input = recorded('S18:tr');
    expect(input.moveTargets).toEqual([{ category: 'berjer', selector: 'all' }]);
    const result = await call(S18, S18.brief.tr!, input);
    expect(result.is_error).toBe(true);
    expect(result.placement).toBeUndefined();
    const body = decode(result.content);
    expect(body).toMatchObject({ error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category: 'berjer', selector: 'all' });
    expect((body.candidates as { itemId: string }[]).map((c) => c.itemId).sort()).toEqual(['chair-1', 'chair-2']);
    expect(String(body.hint)).toContain('Do not guess');
  });
  it('S18:tr holds with every plan flag setting (the guard is not an experiment flag)', async () => {
    for (const env of [ON, { AI_TARGETED_MOVE: '1' }, { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'shadow' }] as const) {
      const result = await call(S18, S18.brief.tr!, recorded('S18:tr'), env);
      expect(decode(result.content).error, JSON.stringify(env)).toBe('ITEM_AMBIGUOUS');
    }
  });
  it('S24:tr "Kanepeyi, sehpayı, berjeri ve TV ünitesini hep birlikte 40 cm güneye kaydır." becomes a plan card, executed by the real service: all four at dz=+0.4, rest pose-exact, relative geometry kept', async () => {
    const input = recorded('S24:tr');
    const result = await call(S24, S24.brief.tr!, input);
    expect(result.is_error, result.content).toBeUndefined();
    expect(decode(result.content).normalized).toEqual(['LEGACY_GROUP_TO_ACTIONS']);
    const plan = planOf(result);
    expect(plan.actions.map((a) => a.targetId)).toEqual(['sofa-1', 'table-1', 'chair-1', 'tv-1']);
    expect(plan.actions.every((a) => a.mode === 'move' && a.destination.length === 1 && a.destination[0]!.kind === 'displacement')).toBe(true);
    expect(plan.userRequest).toBe(S24.brief.tr);
    const { out, error, details } = await proposeCard(S24, plan);
    expect(error, JSON.stringify(details)).toBeUndefined();
    expectApprovalGatedGroup(out!.plan);
    expectGroupTranslation(S24, out!.scene as unknown as Sc, ['sofa-1', 'table-1', 'chair-1', 'tv-1'], 0, 0.4);
  });
  it('S24:tr with the plan path off or in shadow stays the unchanged legacy card (production behaviour of the flags-off route)', async () => {
    for (const env of [{ AI_TARGETED_MOVE: '1' }, { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'shadow' }] as const) {
      const result = await call(S24, S24.brief.tr!, recorded('S24:tr'), env);
      const placement = result.placement as { moveItemIds?: string[]; planProposal?: unknown; canonicalDestination?: unknown[] };
      expect(placement.planProposal, JSON.stringify(env)).toBeUndefined();
      expect(placement.moveItemIds).toEqual(['sofa-1', 'table-1', 'chair-1', 'tv-1']);
      expect(placement.canonicalDestination).toHaveLength(1);
    }
  });
});

describe('[scripted / constructed] group cue: singular `all` clarifies, an explicit group executes', () => {
  const both = (selector = 'all') => ({ moveTargets: [{ category: 'berjer', selector }], destination: [{ kind: 'displacement', direction: 'east', distanceM: 0.3, frame: 'world' }] });
  it.each([
    'Move the armchair 30 cm east.', 'Push the armchair a bit east, 30 cm.', 'Berjeri 30 cm doğuya al.', 'Berjeri doğuya 30 cm kaydır.',
    'Put the armchair east by 30 cm and leave it each other', // "each other" is not a quantifier
    'Move the armchair all the way east, 30 cm.', // "all the way" is not a quantifier
    // M1 (review): a quantifier elsewhere in the sentence is not attached to the armchair noun
    'Move the armchair 30 cm east, next to the sofa, all good.', 'Put the armchair 30 cm east near all windows.', 'Move the armchair 30 cm east each time.', 'Move the armchair the two metres east.',
    // FIX-01 R3 (architect-approved): an explicit Turkish plural on the noun is now a group cue ('Berjerleri birlikte ...' moved to the group list)
    // round 2 (review): a quantifier in ANOTHER clause or on ANOTHER noun
    'Move the armchair 30 cm east, both lamps stay.', 'Move the armchair 30 cm east, both of the lamps.', 'Move the armchair 30 cm east and both sofas.', 'Move the armchair 30 cm east near both windows.',
    'Move the armchair 30 cm east; both', "That's all, move the armchair 30 cm east.", 'Okay all, move the armchair 30 cm east.', 'Move the armchair 30 cm east both lamps stay.',
    'Move 30 cm east.', // no mention of the category at all: fail closed
  ])('singular + all -> ITEM_AMBIGUOUS: %s', async (request) => {
    const result = await call(S18, request, both());
    expect(decode(result.content).error).toBe('ITEM_AMBIGUOUS');
    expect(result.placement).toBeUndefined();
  });
  it.each([
    'Move both armchairs 30 cm east.', 'Move all the armchairs 30 cm east.', 'Shift every armchair 30 cm east.', 'Move each armchair 30 cm east.', 'Move the two armchairs 30 cm east.',
    'Berjerlerin ikisini de 30 cm doğuya kaydır.', 'Tüm berjerleri 30 cm doğuya al.', 'BÜTÜN BERJERLERİ 30 cm doğuya al.', 'Berjerlerin hepsini 30 cm doğuya kaydır.', 'Berjerlerin İKİSİNİ de 30 cm doğuya al.', 'Berjerleri birlikte 30 cm doğuya al.',
  ])('explicit group (EN/TR) -> a two-action plan, executed and measured: %s', async (request) => {
    const result = await call(S18, request, both());
    expect(result.is_error, result.content).toBeUndefined();
    const plan = planOf(result);
    expect(plan.actions.map((a) => a.targetId).sort()).toEqual(['chair-1', 'chair-2']);
    const { out, error, details } = await proposeCard(S18, plan);
    expect(error, JSON.stringify(details)).toBeUndefined();
    expectApprovalGatedGroup(out!.plan);
    expectGroupTranslation(S18, out!.scene as unknown as Sc, ['chair-1', 'chair-2'], 0.3, 0);
  });
  it('the cue is read from the USER message, never from the model note', async () => {
    const result = await call(S18, 'Move the armchair 30 cm east.', { ...both(), note: 'move both armchairs, all of them, together' });
    expect(decode(result.content).error).toBe('ITEM_AMBIGUOUS');
  });
  it('a request without any user message cannot show a cue: ask', async () => {
    setEnv(ON);
    const result = await chatTools(S18 as never).execute('propose_rearrange', { designId: DESIGN_ID, note: 'move both', ...both() }, OWNER, undefined, {});
    expect(decode(result.content).error).toBe('ITEM_AMBIGUOUS');
  });
  it('groupCueFor: bound to the category mention, closed set, no numerals / partitives / adverbs (FIX-01: explicit Turkish plural is a cue)', () => {
    const yes: [string, string][] = [['Move both armchairs east', 'berjer'], ['all of the armchairs', 'berjer'], ['every armchair', 'berjer'], ['the two armchairs', 'berjer'], ['berjerlerin ikisini de', 'berjer'],
      ['her iki berjeri', 'berjer'], ['berjerlerin hepsini', 'berjer'], ['tüm berjerler', 'berjer'], ['both of the armchairs', 'berjer'], ['TÜM BERJERLERİ', 'berjer'], ['bütün kanepeleri', 'kanepe'], ['both the lamps', 'lambader'], ['berjerleri sağa al', 'berjer']];
    const no: [string, string][] = [['the armchair next to the sofa, all good', 'berjer'], ['armchair near all windows', 'berjer'], ['the armchair each time', 'berjer'], ['the armchair the two metres east', 'berjer'],
      ['all the way', 'berjer'], ['next to each other', 'berjer'], ['berjerlerden birini sağa al', 'berjer'], ['berjerlerin birini al', 'berjer'], ['move both', 'berjer'], ['both sofas', 'berjer'], ['', 'berjer'],
      ['move the armchair left, both lamps stay', 'berjer'], ['move the armchair, both of the lamps', 'berjer'], ['move the armchair and both sofas', 'berjer'], ['move the armchair near both windows', 'berjer'],
      ['armchair; both', 'berjer'], ["that's all, move the armchair left", 'berjer'], ['okay all, move the armchair', 'berjer'], ['move the sofa next to both armchairs', 'berjer'],
      ['sandalyeyi sağa al, ikisini de', 'sandalye'], ['kanepeyi berjerin yanına al, hepsini', 'berjer']];
    expect(yes.map(([t, c]) => groupCueFor(t, c))).toEqual(yes.map(() => true));
    expect(no.map(([t, c]) => groupCueFor(t, c))).toEqual(no.map(() => false));
    expect(groupCueFor(undefined, 'berjer')).toBe(false);
    // EN aliases are whole words / phrases, never prefixes
    const falseHits: [string, string][] = [['tabletop', 'sehpa'], ['move the tablet', 'sehpa'], ['the doorbell', 'kapi'], ['the windowsill', 'pencere'], ['the chairman', 'sandalye'], ['the deskjet', 'calisma-masasi'],
      ['the bedroom lamp', 'yatak'], ['bedside', 'yatak'], ['the unit', 'tv-unitesi'], ['the coffee', 'sehpa']];
    expect(falseHits.map(([t, c]) => mentionsCategory(t, c))).toEqual(falseHits.map(() => false));
    expect(['the coffee tables', 'the tv unit', 'the armchairs', 'the beds', 'the bedroom lamp'].map((t, n) => mentionsCategory(t, ['sehpa', 'tv-unitesi', 'berjer', 'yatak', 'lambader'][n]!))).toEqual([true, true, true, true, true]);
    expect(mentionsCategory('Dolabı yerinde bırak', 'dolap')).toBe(true);
    expect(mentionsCategory('Move the sofa next to the coffee table', 'sehpa')).toBe(false); // a reference is not a move object
    expect(mentionsCategory('Kanepeyi sehpanın yanına al', 'sehpa')).toBe(false);
    expect(mentionsCategory('Move it', 'dolap')).toBe(false);
  });
  it('flag off (plan path off): the guard still holds, an explicit group keeps the unchanged legacy card', async () => {
    const off = { AI_TARGETED_MOVE: '1' } as const;
    expect(decode((await call(S18, 'Move the armchair 30 cm east.', both(), off)).content).error).toBe('ITEM_AMBIGUOUS');
    const group = await call(S18, 'Move both armchairs 30 cm east.', both(), off);
    const placement = group.placement as { moveItemIds?: string[]; planProposal?: unknown };
    expect(placement.planProposal).toBeUndefined();
    expect(placement.moveItemIds?.sort()).toEqual(['chair-1', 'chair-2']);
  });
});

describe('[scripted / constructed] moveItemIds without descriptors (M2) and carried children (L1)', () => {
  const ids = (list: string[]) => ({ moveItemIds: list, destination: [{ kind: 'displacement', direction: 'east', distanceM: 0.3, frame: 'world' }] });
  it('several ids of one category: no cue in the user text -> ITEM_AMBIGUOUS; a bound cue -> a two-action plan', async () => {
    const ask = await call(S18, 'Move the armchair 30 cm east.', ids(['chair-1', 'chair-2']));
    expect(decode(ask.content)).toMatchObject({ error: 'ITEM_AMBIGUOUS', selector: 'moveItemIds', category: 'berjer' });
    expect(ask.placement).toBeUndefined();
    const group = await call(S18, 'Move both armchairs 30 cm east.', ids(['chair-1', 'chair-2']));
    expect(planOf(group).actions.map((a) => a.targetId)).toEqual(['chair-1', 'chair-2']);
  });
  it('ids of different categories (an enumeration): allowed only when every category is named by the user', async () => {
    const named = await call(S24, 'Kanepeyi ve sehpayı 40 cm güneye kaydır.', { moveItemIds: ['sofa-1', 'table-1'], destination: [disp('south', 0.4)] });
    expect(named.is_error, named.content).toBeUndefined();
    expect(planOf(named).actions).toHaveLength(2);
    const unnamed = await call(S24, 'Kanepeyi 40 cm güneye kaydır.', { moveItemIds: ['sofa-1', 'table-1'], destination: [disp('south', 0.4)] });
    expect(decode(unnamed.content)).toMatchObject({ error: 'ITEM_AMBIGUOUS', category: 'sehpa' });
  });
  it('an enumeration category that is only a REFERENCE is not named: clarify', async () => {
    for (const request of ['Move the sofa next to the coffee table, 40 cm south.', 'Kanepeyi sehpanın yanına 40 cm güneye al.']) {
      const r = await call(S24, request, { moveItemIds: ['sofa-1', 'table-1'], destination: [disp('south', 0.4)] });
      expect(decode(r.content), request).toMatchObject({ error: 'ITEM_AMBIGUOUS', category: 'sehpa' });
    }
  });
  it('one id keeps its behaviour (legacy card, no mention required)', async () => {
    const one = await call(S24, 'Move it 40 cm south.', { moveItemIds: ['sofa-1'], destination: [disp('south', 0.4)] });
    expect((one.placement as { moveItemIds?: string[]; planProposal?: unknown }).moveItemIds).toEqual(['sofa-1']);
  });
  it('L1: a target that rests on another target is not a second action (it is carried); with one parent left the card stays legacy', async () => {
    const parented = { ...S24, items: S24.items.map((i) => (i.id === 'chair-1' ? { ...i, parent: 'table-1' } : i)) } as typeof S24; // (the carried-by check also reads slot.hostItemId)
    const carried = await call(parented, 'Kanepeyi, sehpayı ve berjeri 40 cm güneye kaydır.', { moveTargets: [d('sofa'), d('table'), d('chair')], destination: [disp('south', 0.4)] });
    expect(carried.is_error, carried.content).toBeUndefined();
    expect(planOf(carried).actions.map((a) => a.targetId)).toEqual(['sofa-1', 'table-1']);
    const lone = await call(parented, 'Sehpayı ve berjeri 40 cm güneye kaydır.', { moveTargets: [d('table'), d('chair')], destination: [disp('south', 0.4)] });
    expect((lone.placement as { planProposal?: unknown; moveItemIds?: string[] }).planProposal).toBeUndefined();
    expect((lone.placement as { moveItemIds?: string[] }).moveItemIds).toEqual(['table-1', 'chair-1']);
  });
});

describe('[scripted / constructed] controls: what must not change', () => {
  const SA = S34_CASES.find((c) => c.id === 'S21')!; // one armchair, sofa, table, cabinet ...
  it('an `only` single target stays a legacy card (no plan, same ids)', async () => {
    const result = await call(SA, 'Dolabı 40 cm batıya al.', { moveTargets: [d('cabinet')], destination: [disp('west', 0.4)] });
    const placement = result.placement as { moveItemIds?: string[]; planProposal?: unknown };
    expect(placement.planProposal).toBeUndefined();
    expect(placement.moveItemIds).toEqual(['cabinet-1']);
  });
  it('keepTargets survive the conversion as keepItemIds of the plan, and the kept items stay pose-exact', async () => {
    const result = await call(SA, 'Kanepeyi ve sehpayı birlikte 40 cm kuzeye al; dolap yerinde kalsın.', { moveTargets: [d('sofa'), d('table')], destination: [disp('north', 0.4)], keepTargets: [d('cabinet')] });
    expect(result.is_error, result.content).toBeUndefined();
    const plan = planOf(result);
    expect(plan.keepItemIds).toEqual(['cabinet-1']);
    expect(plan.actions.map((a) => a.targetId)).toEqual(['sofa-1', 'table-1']);
  });
  it('a group request with free text (extraConstraints) is refused without the plan executor, and with it becomes a PLAN whose `unsupported` names the phrase (FIX-01 Part 8)', async () => {
    // FIX-01 Part 8 (intended behaviour, replaces the old "legacy card keeps the free text"): a residual phrase is never verified, so it never rides a legacy card.
    // Plan executor off (this bench's default): refused with the phrase named. Plan executor on: one plan card, structured part executes, the phrase is `unsupported` (partial).
    const input = { moveTargets: [d('sofa'), d('table')], destination: [disp('north', 0.4)], extraConstraints: ['köşeye yakın'] };
    const off = await call(SA, 'Kanepeyi ve sehpayı birlikte 40 cm kuzeye al, köşeye yakın.', input, { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'off' });
    expect(off.is_error).toBe(true);
    expect(decode(off.content)).toMatchObject({ error: 'DESTINATION_UNSUPPORTED', reason: 'EXTRA_CONSTRAINTS_UNVERIFIED', unsupportedPhrases: ['köşeye yakın'] });
    const on = await call(SA, 'Kanepeyi ve sehpayı birlikte 40 cm kuzeye al, köşeye yakın.', input);
    expect(on.is_error, on.content).toBeUndefined();
    const plan = planOf(on);
    expect(plan.unsupported).toEqual(['köşeye yakın']);
    expect(plan.actions.map((a) => a.targetId)).toEqual(['sofa-1', 'table-1']);
    expect(executorEligibility({ canonicalDestination: [{ kind: 'displacement', direction: 'north', distanceM: 0.4 } as never], extraConstraints: ['köşeye yakın'], moveItemIds: ['sofa-1', 'table-1'], working: sceneOf(SA) }).reason).toBe('EXTRA_CONSTRAINTS');
  });
  it('a unit check of the cue words used by the group rule never reads the quantity in the request as a group', async () => {
    const result = await call(S18, 'Move the armchair two metres east.', { moveTargets: [{ category: 'berjer', selector: 'all' }], destination: [{ kind: 'displacement', direction: 'east', distanceM: 2, frame: 'world' }] });
    expect(decode(result.content).error).toBe('ITEM_AMBIGUOUS');
  });
});

describe('[scripted / constructed] a group that cannot move as a whole is never reported as a full success', () => {
  it('sofa and cabinet 1 m east: the cabinet would leave the room -> not satisfied, not applicable', async () => {
    const result = await call(S24, 'Kanepeyi ve dolabı birlikte 1 metre doğuya kaydır.', { moveTargets: [d('sofa'), d('cabinet')], destination: [{ kind: 'displacement', direction: 'east', distanceM: 1, frame: 'world' }] });
    expect(result.is_error, result.content).toBeUndefined();
    const { out, error } = await proposeCard(S24, planOf(result));
    const plan = (out?.plan ?? null) as { outcome: string; applicable: boolean } | null;
    expect(Boolean(error) || (plan !== null && plan.outcome !== 'satisfied' && plan.applicable === false), JSON.stringify(plan ?? error)).toBe(true);
    if (out) {
      // Independent measurement: nothing a refused / partial group reports as moved may be missing from the scene, and the cabinet must not leave the room.
      const cabinet = (out.scene as unknown as Sc).items.find((i) => i.id === 'cabinet-1')!;
      expect(cabinet.position.x).toBeLessThanOrEqual(6);
    }
  });
});

describe('[scripted / constructed] card sealing covers the converted plan card (server-issued card bound to the stored original request)', () => {
  const request = S24.brief.tr!;
  const SOURCE = { conversationId: CONV_ID, messageId: MSG_ID };
  // The same fake ports as s31-wiring.apiWorld, but with OUR chat rows, so the stored text and the sealed assistant message are ours to vary.
  function world(rows: FakeChatRow[]) {
    const scene = sceneOf(S24);
    const design = { id: DESIGN_ID, roomId: scene.roomId, version: BASE_VERSION, scene };
    const ok = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
    const consume = vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => ({ id: 'receipt-1', proposalJson: snapshot }));
    const service = new AiProposeService(
      { owned: vi.fn(async () => design), roomDocument: vi.fn(async () => roomDocumentOf(S24.room)), evaluate: vi.fn(ok), assertProductRules: vi.fn(async () => undefined) } as never,
      { aiProposalReceipt: vi.fn(async () => null), assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(), forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })), consumeAiProposal: consume } as never,
      { pinnedFor: vi.fn(async () => []) } as never, { acquire: vi.fn(async () => ({ subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) })) } as never,
      { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) } as never,
      { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) } as never,
      { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, { run: vi.fn(async () => { throw new Error('plan path must not run the S1 pipeline'); }) } as never,
      { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn() }, aiChatMessage: chatMessages(rows) } as never, { get: () => false } as never, { contextForRoom: vi.fn(async () => null) } as never,
    );
    return { service, consume };
  }
  const send = async (w: ReturnType<typeof world>, plan: PlanProposal, baseVersion = BASE_VERSION) =>
    w.service.propose(OWNER, DESIGN_ID, { requestKey: 'k-' + Math.random().toString(36).slice(2), baseVersion, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan } as never)
      .then(() => 'RESOLVED', (e: { response?: { code?: string; details?: { rule?: string } } }) => e.response?.details?.rule ?? e.response?.code ?? String(e));
  const issued = async (rows: FakeChatRow[]) => {
    const converted = planOf(await call(S24, request, recorded('S24:tr'), ON, SOURCE));
    expect(converted.source).toEqual(SOURCE); // the tool attached the chat-turn source of the stored user message
    return issueFixturePlan(converted, rows, OWNER);
  };

  it('control: the issued converted card executes through the service', async () => {
    const rows = [chatRow(request)];
    const w = world(rows);
    expect(await send(w, await issued(rows))).toBe('RESOLVED');
    expect(w.consume).toHaveBeenCalledTimes(1);
  });
  it('a card the server did not issue (no assistant seal) is refused', async () => {
    const rows = [chatRow(request)];
    const w = world(rows);
    const unsealed = planOf(await call(S24, request, recorded('S24:tr'), ON, SOURCE));
    expect(await send(w, unsealed)).toBe('PLAN_CARD_UNBOUND');
    expect(w.consume).not.toHaveBeenCalled();
  });
  it('an issued card whose action destination was altered by the client is refused', async () => {
    const rows = [chatRow(request)];
    const w = world(rows);
    const card = await issued(rows);
    const tampered = { ...card, actions: card.actions.map((a, i) => (i === 0 ? { ...a, destination: [{ kind: 'displacement', direction: 'south', distanceM: 0.9, frame: 'world' } as never] } : a)) };
    expect(await send(w, tampered)).toBe('PLAN_CARD_MISMATCH');
    expect(w.consume).not.toHaveBeenCalled();
  });
  it('an issued card whose user request text no longer matches the stored message is USER_REQUEST_MISMATCH', async () => {
    const rows = [chatRow(request)];
    const w = world(rows);
    const card = await issued(rows);
    expect(await send(w, { ...card, userRequest: 'Hepsini 90 cm güneye kaydır.' })).not.toBe('RESOLVED');
    const other = world([chatRow('Sadece kanepeyi 40 cm güneye kaydır.'), ...rows.slice(1)]);
    expect(await send(other, card)).toBe('USER_REQUEST_MISMATCH');
    expect(other.consume).not.toHaveBeenCalled();
  });
  it('revision: a card for another saved version is refused', async () => {
    const rows = [chatRow(request)];
    const w = world(rows);
    expect(await send(w, await issued(rows), BASE_VERSION + 1)).toBe('VERSION_CONFLICT');
    expect(w.consume).not.toHaveBeenCalled();
  });
});
