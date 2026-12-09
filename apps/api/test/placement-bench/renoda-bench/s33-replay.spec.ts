import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatDesignTools } from '../../../src/ai/chat/design-tools';
import type { RecoverySink } from '../../../src/ai/chat/recovery-turn';
import { s32Cases } from '../../live/renoda-s32-cases';
import { OWNER, ON, chatTools, d, decode, disp, planOf, proposeCard, restoreEnv, setEnv } from './s31-wiring';

/*
 * S3.3 REPLAY of the S3.2 live first attempts (s33-recorded-first-attempts.json, frozen), through the REAL ChatDesignTools. No provider call.
 * Test labels:
 *   [archived-response replay]   the recorded model output is fed to the real tool unchanged (flag off must reproduce the recorded error)
 *   [deterministic normalisation] AI_TOOL_RECOVERY=on rewrites an unambiguous call shape inside the tool; nothing is invented
 *   [scripted model correction]  see s33-recovery.spec.ts (a scripted provider, never here)
 */
interface Recorded { key: string; rawInput: Record<string, unknown>; refusalCode: string; observed: string }
const FILE = resolve(__dirname, 's33-recorded-first-attempts.json');
const records = (JSON.parse(readFileSync(FILE, 'utf8')) as { records: Recorded[] }).records;
const recordOf = (key: string) => records.find((r) => r.key === key)!;
const itemOf = (key: string) => s32Cases.find((c) => c.key === key)!;
const run = (key: string, over: Partial<Recorded['rawInput']> = {}, sink?: RecoverySink) => {
  const item = itemOf(key), c = item.case;
  setEnv(ON);
  const input = { ...recordOf(key).rawInput, ...over };
  return chatTools({ room: c.room, items: c.items }).execute('propose_rearrange', input, OWNER, undefined, { userRequest: c.brief[item.lang]!, ...(sink ? { recovery: sink } : {}) });
};
const withRecovery = async <T>(on: boolean, fn: () => Promise<T>): Promise<T> => {
  const saved = process.env.AI_TOOL_RECOVERY;
  process.env.AI_TOOL_RECOVERY = on ? 'on' : 'off'; // unset now means ON (owner decision 2026-12-09): off is the kill switch
  try { return await fn(); } finally { if (saved === undefined) delete process.env.AI_TOOL_RECOVERY; else process.env.AI_TOOL_RECOVERY = saved; }
};
afterEach(restoreEnv);

describe('S3.3 recorded first attempts: the file is the S3.2 evidence', () => {
  it('has the 8 first attempts, the four failures with their recorded refusals and the four correct controls', () => {
    expect(records.map((r) => r.key).sort()).toEqual(['C04:tr', 'C05:en', 'C05:tr', 'C14:en', 'C14:tr', 'N01:en', 'N02:tr', 'N03:en']);
    expect(Object.fromEntries(records.filter((r) => r.observed === 'tool-error').map((r) => [r.key, r.refusalCode]))).toEqual({
      'C04:tr': 'EXCHANGE_INVALID', 'C14:tr': 'UNSUPPORTED_NEEDS_ACTIONS', 'C14:en': 'UNSUPPORTED_NEEDS_ACTIONS', 'N02:tr': 'CONTRADICTORY' });
  });
});

describe('[archived-response replay] flag OFF: the recorded errors are reproduced unchanged', () => {
  it.each(['C04:tr', 'C14:tr', 'C14:en', 'N02:tr'])('%s', async (key) => {
    await withRecovery(false, async () => {
      const sink: RecoverySink = {};
      const result = await run(key, {}, sink);
      expect(result.is_error).toBe(true);
      expect(decode(result.content).error).toBe(recordOf(key).refusalCode);
      expect(sink, 'flag off: the sink stays untouched').toEqual({});
      expect(decode(result.content)).not.toHaveProperty('normalized');
    });
  });
  it.each(['C05:tr', 'C05:en', 'N01:en', 'N03:en'])('%s (a correct first attempt) is a card', async (key) => {
    await withRecovery(false, async () => {
      const result = await run(key);
      expect(result.is_error, result.content).toBeUndefined();
      expect(decode(result.content)).not.toHaveProperty('normalized');
    });
  });
});

describe('[deterministic normalisation] flag ON: the unambiguous shapes become valid cards, with provenance', () => {
  it('C04:tr: two reciprocal original_pose_of actions with empty references -> a valid exchange card (each reference is the OTHER item)', async () => {
    await withRecovery(true, async () => {
      const sink: RecoverySink = {};
      const result = await run('C04:tr', {}, sink);
      expect(result.is_error, result.content).toBeUndefined();
      expect(decode(result.content).normalized).toEqual(['EXCHANGE_REFERENCES_FILLED']);
      expect(sink.normalized).toEqual(['EXCHANGE_REFERENCES_FILLED']);
      const plan = planOf(result);
      expect(plan.actions.map((a) => [a.targetId, a.destination])).toEqual([
        ['table-1', [{ kind: 'original_pose_of', referenceId: 'chair-1' }]], ['chair-1', [{ kind: 'original_pose_of', referenceId: 'table-1' }]]]);
      expect(plan.actions.map((a) => a.jointWith)).toEqual([['a2'], ['a1']]);
    });
  });
  it.each(['C14:tr', 'C14:en'])('%s: moveTargets + destination + deferred -> ONE action with the deferred painting kept verbatim', async (key) => {
    await withRecovery(true, async () => {
      const result = await run(key);
      expect(result.is_error, result.content).toBeUndefined();
      expect(decode(result.content).normalized).toEqual(['LEGACY_MOVE_TO_ACTION']);
      const plan = planOf(result);
      expect(plan.actions).toHaveLength(1);
      expect(plan.actions[0]).toMatchObject({ targetId: 'table-1', mode: 'move' });
      expect(plan.actions[0]!.destination).toMatchObject([{ kind: 'displacement', direction: 'north', distanceM: 0.3 }]);
      expect(plan.deferred).toEqual(recordOf(key).rawInput.deferred);
      expect(plan.unsupported).toBeUndefined();
    });
  });
  it('N02:tr: "yarım metre" is 0.5 m (the fraction lexicon), so the recorded 0.5 / 0.3 plan is accepted as the model sent it', async () => {
    await withRecovery(true, async () => {
      const result = await run('N02:tr');
      expect(result.is_error, result.content).toBeUndefined();
      expect(decode(result.content)).not.toHaveProperty('normalized');
      expect(planOf(result).actions.map((a) => (a.destination[0] as { distanceM: number }).distanceM)).toEqual([0.5, 0.3]);
    });
  });
  it.each(['C05:tr', 'C05:en', 'N01:en', 'N03:en'])('%s: a correct first attempt is byte-identical with the flag on (no rewrite, no retry)', async (key) => {
    const off = await withRecovery(false, () => run(key));
    const sink: RecoverySink = {};
    const on = await withRecovery(true, () => run(key, {}, sink));
    expect(on.content).toBe(off.content);
    expect(on.placement).toEqual(off.placement);
    expect(sink).toEqual({});
  });
  it('the normalised cards pass the service plan path (the same authoritative validation): the exchange is satisfied, the paint stays a residual', async () => {
    await withRecovery(true, async () => {
      const exchange = itemOf('C04:tr').case;
      const swap = await proposeCard({ room: exchange.room, items: exchange.items }, planOf(await run('C04:tr')));
      expect(swap.error, JSON.stringify(swap.details)).toBeUndefined();
      expect(swap.out!.plan).toMatchObject({ outcome: 'satisfied' });
      const paint = itemOf('C14:tr').case;
      const partial = await proposeCard({ room: paint.room, items: paint.items }, planOf(await run('C14:tr')));
      expect(partial.error, JSON.stringify(partial.details)).toBeUndefined();
      expect(partial.out!.plan).toMatchObject({ outcome: 'partial', requiresApproval: true });
      expect(partial.out!.plan!.residual).toEqual([{ text: 'Duvarı maviye boyama', status: 'deferred' }]);
    });
  });
});

describe('[deterministic normalisation] what is NOT rewritten (never guessed): the error stays, the hint is precise', () => {
  const exchangeAction = (target: string, over: Record<string, unknown> = {}) => ({ target: d(target), mode: 'move', destination: [{ kind: 'original_pose_of', ref: 'ref1' }], ...over });
  const attempt = async (input: Record<string, unknown>, key = 'C04:tr') => {
    const sink: RecoverySink = {};
    const result = await withRecovery(true, () => run(key, { actions: undefined, moveTargets: undefined, destination: undefined, deferred: undefined, unsupported: undefined, ...input }, sink));
    return { body: result.is_error ? decode(result.content) : undefined, sink, result };
  };
  it('one exchange action alone', async () => {
    const { body, sink } = await attempt({ actions: [exchangeAction('table')] });
    expect(body).toMatchObject({ error: 'EXCHANGE_INVALID' });
    expect(String(body!.hint)).toContain('references: [the OTHER item]');
    expect(sink.normalized).toBeUndefined();
    expect(sink.errorCode).toBe('EXCHANGE_INVALID');
    expect(sink.scope).toMatchObject({ moveIds: ['table-1'], modes: { 'table-1': 'move' } });
  });
  it('three actions, a mixed pair (one with references, one without) and two actions that name the same item', async () => {
    for (const actions of [
      [exchangeAction('table'), exchangeAction('chair'), exchangeAction('cabinet')],
      [exchangeAction('table', { references: [d('chair')] }), exchangeAction('chair')],
      [exchangeAction('table'), exchangeAction('table')],
      [exchangeAction('table', { jointWith: [3] }), exchangeAction('chair')],
    ]) {
      const { body, sink } = await attempt({ actions });
      expect(body?.error, JSON.stringify(actions)).toBeDefined();
      expect(sink.normalized).toBeUndefined();
    }
  });
  it('legacy move + deferred stays an error with a specific hint when several targets, followUp-like fields, extraConstraints, addProductIds or no destination', async () => {
    const base = { moveTargets: [d('table')], destination: [disp('north', 0.3)], deferred: ['paint the wall'] };
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ moveTargets: [d('table'), d('chair')] }, /EACH one its own action/],
      [{ extraConstraints: ['near the window'] }, /extraConstraints or addProductIds/],
      [{ destination: undefined }, /with a destination/],
    ];
    for (const [over, hint] of cases) {
      const { body, sink } = await attempt({ ...base, ...over }, 'C14:en');
      expect(body, JSON.stringify(over)).toMatchObject({ error: 'UNSUPPORTED_NEEDS_ACTIONS' });
      expect(String(body!.hint)).toMatch(hint);
      expect(sink.normalized).toBeUndefined();
    }
    const two = await attempt({ ...base, moveTargets: [d('table'), d('chair')] }, 'C14:en');
    expect(two.sink.scope?.moveIds).toEqual(['table-1', 'chair-1']);
    expect(two.sink.scope?.residuals).toEqual(['deferred:paint the wall']);
  });
  it('an unresolvable target leaves no scope (the failure can only be a clarification)', async () => {
    const { sink } = await attempt({ actions: [exchangeAction('table')], keepTargets: [{ category: 'no-such-category', selector: 'only' }] });
    expect(sink.errorCode).toBe('EXCHANGE_INVALID');
    expect(sink.scope).toBeUndefined();
  });
});

describe('flag OFF is byte-identical: tool schema, description and behaviour', () => {
  const definitionOf = (on: boolean) => withRecovery(on, async () => {
    setEnv(ON);
    const tools = chatTools({ room: itemOf('C04:tr').case.room, items: itemOf('C04:tr').case.items }) as ChatDesignTools;
    return tools.definitions.find((tool) => tool.name === 'propose_rearrange')!;
  });
  it('the input schema never changes; the description only gains the recovery suffix with the flag on', async () => {
    const off = await definitionOf(false), on = await definitionOf(true);
    expect(JSON.stringify(on.input_schema)).toBe(JSON.stringify(off.input_schema));
    expect(off.description).not.toContain('CALL SHAPE');
    expect(on.description!.startsWith(off.description!.slice(0, off.description!.indexOf(' If the user asks to move an existing item and add products')))).toBe(true);
    expect(on.description).toContain('CALL SHAPE');
    expect(on.description).toContain('"yarım metre" = 0.5');
  });
  it('a flag-off call with the C14 legacy shape does not touch the sink and keeps the old hint text', async () => {
    const result = await withRecovery(false, () => run('C14:en'));
    expect(decode(result.content).hint).toBe('unsupported / deferred list what a plan card does not do and need at least one action. For a single movement put the requirement in extraConstraints; with nothing to move, tell the user in text.');
  });
});
