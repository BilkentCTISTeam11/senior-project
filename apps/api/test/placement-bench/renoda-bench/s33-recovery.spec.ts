import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'vitest';
import type { Placement } from '../../../src/ai/chat/chat.events';
import type { RecoverySink } from '../../../src/ai/chat/recovery-turn';
import { SemanticCorrectionTurn } from '../../../src/ai/chat/semantic-correction';
import { s32Cases } from '../../live/renoda-s32-cases';
import { ON, OWNER, chatTools, d, disp, restoreEnv, setEnv } from './s31-wiring';

/*
 * S3.3 recovery chain with the REAL tool and NO provider: [scripted model correction] the "model" is a list of hand-written second attempts.
 * The first attempt fails inside the real propose_rearrange; the server derives the scope from the raw input; the second attempt goes through the
 * same real tool (authoritative validation) and then through the shared one-retry state machine and its repair integrity.
 */
const item = (key: string) => s32Cases.find((c) => c.key === key)!;
const SOURCE = { conversationId: '00000000-0000-4000-8000-0000000000c1', messageId: '00000000-0000-4000-8000-0000000000e1' };
async function call(key: string, input: Record<string, unknown>, sink: RecoverySink = {}) {
  const { case: c, lang } = item(key);
  setEnv(ON);
  process.env.AI_TOOL_RECOVERY = 'on';
  return chatTools({ room: c.room, items: c.items }).execute('propose_rearrange', { designId: '00000000-0000-4000-8000-000000000002', note: 'x', ...input }, OWNER, undefined,
    { userRequest: c.brief[lang]!, source: SOURCE, recovery: sink });
}
afterEach(() => { restoreEnv(); delete process.env.AI_TOOL_RECOVERY; });
const verified = async () => ({ verified: true, failures: [], retryable: false });
type Rearrange = Extract<Placement, { kind: 'rearrange' }>;

describe('[scripted model correction] tool error -> server-derived scope -> ONE repair through the real tool', () => {
  const firstTwo = { moveTargets: [d('table'), d('chair')], destination: [disp('north', 0.3)], deferred: ['Paint the wall blue'] };
  it('C14-shaped call with two targets fails (not converted); the repair with TWO actions and the residual is accepted with the parent attempt', async () => {
    const sink: RecoverySink = {};
    const first = await call('C14:en', firstTwo, sink);
    expect(first.is_error).toBe(true);
    expect(sink.errorCode).toBe('UNSUPPORTED_NEEDS_ACTIONS');
    expect(sink.scope).toMatchObject({ moveIds: ['table-1', 'chair-1'], residuals: ['deferred:Paint the wall blue'] });
    const turn = new SemanticCorrectionTurn();
    expect(turn.failTool(sink.errorCode!, sink.scope, 'attempt-1')).toEqual({ kind: 'retry', category: 'tool_contract' });
    turn.startCorrection();
    const repaired = await call('C14:en', { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }, { target: d('chair'), mode: 'move', destination: [disp('north', 0.3)] }], deferred: ['Paint the wall blue'] });
    expect(repaired.is_error, repaired.content).toBeUndefined();
    expect(await turn.inspect(repaired.placement as Rearrange, 'attempt-2', verified)).toEqual({ kind: 'accept', parentAttemptId: 'attempt-1' });
  });
  it('a repair that moves only ONE of the two named items is refused: an omitted movement is not a full success', async () => {
    const sink: RecoverySink = {};
    await call('C14:en', firstTwo, sink);
    const turn = new SemanticCorrectionTurn();
    turn.failTool(sink.errorCode!, sink.scope, 'a1'); turn.startCorrection();
    const partial = await call('C14:en', { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }], deferred: ['Paint the wall blue'] });
    expect(partial.is_error, partial.content).toBeUndefined();
    expect(await turn.inspect(partial.placement as Rearrange, 'a2', verified)).toMatchObject({ kind: 'clarify', failures: [{ code: 'CORRECTION_TARGET_DROPPED' }] });
  });
  it('a repair that moves an item the user never named (lamp) or drops the painting residual is refused', async () => {
    const sink: RecoverySink = {};
    await call('C14:en', { moveTargets: [d('table'), d('chair')], destination: [disp('north', 0.3)], deferred: ['Paint the wall blue'] }, sink);
    for (const [actions, deferred, code] of [
      [[{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }, { target: d('chair'), mode: 'move', destination: [disp('north', 0.3)] }, { target: d('lamp'), mode: 'move', destination: [disp('north', 0.3)] }], ['Paint the wall blue'], 'CORRECTION_AUTHORIZATION_CHANGED'],
      [[{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }, { target: d('chair'), mode: 'move', destination: [disp('north', 0.3)] }], ['Paint it'], 'CORRECTION_RESIDUAL_DROPPED'],
    ] as const) {
      const turn = new SemanticCorrectionTurn();
      turn.failTool(sink.errorCode!, sink.scope, 'a1'); turn.startCorrection();
      const repaired = await call('C14:en', { actions, deferred });
      expect(repaired.is_error, repaired.content).toBeUndefined();
      expect(await turn.inspect(repaired.placement as Rearrange, 'a2', verified)).toMatchObject({ kind: 'clarify', failures: expect.arrayContaining([expect.objectContaining({ code })]) });
    }
  });
  it('an exchange written with ONE action: the hint is precise, the scope names that single item, the proper two-action repair is accepted', async () => {
    const sink: RecoverySink = {};
    const lone = { actions: [{ target: d('table'), mode: 'move', destination: [{ kind: 'original_pose_of', ref: 'ref1' }] }] };
    const first = await call('C04:tr', lone, sink);
    expect(first.is_error).toBe(true);
    expect(sink.scope).toMatchObject({ moveIds: ['table-1'] });
    const turn = new SemanticCorrectionTurn();
    expect(turn.failTool(sink.errorCode!, sink.scope, 'a1')).toMatchObject({ kind: 'retry' });
    turn.startCorrection();
    // the user asked to exchange the table with the armchair: the repair names the armchair, which the first attempt did not move -> widening, refused
    const repaired = await call('C04:tr', { actions: [
      { target: d('table'), mode: 'move', references: [d('chair')], destination: [{ kind: 'original_pose_of', ref: 'ref1' }], jointWith: [2] },
      { target: d('chair'), mode: 'move', references: [d('table')], destination: [{ kind: 'original_pose_of', ref: 'ref1' }], jointWith: [1] }] });
    expect(repaired.is_error, repaired.content).toBeUndefined();
    expect(await turn.inspect(repaired.placement as Rearrange, 'a2', verified)).toMatchObject({ kind: 'clarify', failures: [{ code: 'CORRECTION_AUTHORIZATION_CHANGED' }] });
  });
  it('an ambiguous / unresolvable reference gives no scope and no retry', async () => {
    const sink: RecoverySink = {};
    const first = await call('C14:en', { moveTargets: [{ category: 'no-such-category', selector: 'only' }], destination: [disp('north', 0.3)], deferred: ['x'] }, sink);
    expect(first.is_error).toBe(true);
    expect(sink.scope).toBeUndefined();
    expect(new SemanticCorrectionTurn().failTool(sink.errorCode!, sink.scope, 'a1')).toMatchObject({ kind: expect.stringMatching(/clarify|answer/) });
  });
});
