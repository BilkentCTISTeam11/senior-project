import { describe, expect, it } from 'vitest';
import {
  followUpHintOf, InteractionContextSchema, interactionDigest, interactionViewOf, lastAppliedOperation, pendingOperations, type InteractionContext, type InteractionOperation,
} from './interaction-context';

const op = (over: Partial<InteractionOperation> & { id: string }): InteractionOperation => ({ status: 'applied', targetIds: ['lamp'], referenceIds: ['tv'], ...over });
const ctx = (operations: InteractionOperation[], over: Partial<InteractionContext> = {}): InteractionContext => ({ designId: 'd1', designVersion: 4, selectedItemIds: [], operations, ...over });
const scene = [{ id: 'lamp', position: { x: 1, z: 2 }, rotationY: 0 }, { id: 'tv', position: { x: 3, z: 2 }, rotationY: 0 }];

describe('InteractionContextSchema (strict)', () => {
  it('accepts the frozen contract and nothing else', () => {
    const full = ctx([op({ id: 'o1', kind: 'closer', direction: 'toward', amount: 'little', frame: 'reference', achievedM: 0.1, appliedAtVersion: 4, afterPoses: { lamp: { x: 1, z: 2, rotationY: 0 } } })], { selectedItemIds: ['lamp'] });
    expect(InteractionContextSchema.safeParse(full).success).toBe(true);
    expect(InteractionContextSchema.safeParse({ ...full, extra: 1 }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, operations: [{ ...full.operations[0], note: 'x' }] }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, operations: [{ ...full.operations[0], status: 'done' }] }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, operations: [{ ...full.operations[0], frame: 'camera' }] }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, operations: Array.from({ length: 6 }, (_, n) => op({ id: `o${n}` })) }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, designVersion: -1 }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, selectedItemIds: Array.from({ length: 21 }, (_, n) => `i${n}`) }).success).toBe(false);
    expect(InteractionContextSchema.safeParse({ ...full, operations: [{ ...full.operations[0], afterPoses: { lamp: { x: NaN, z: 0, rotationY: 0 } } }] }).success).toBe(false);
  });
});

describe('only an APPLIED operation is a previous movement', () => {
  it('proposed, previewing, rejected and undone never count; the newest applied one wins', () => {
    for (const status of ['proposed', 'previewing', 'rejected', 'undone'] as const) expect(lastAppliedOperation(ctx([op({ id: 'o1', status })])), status).toBeUndefined();
    expect(lastAppliedOperation(ctx([op({ id: 'a', targetIds: ['x'] }), op({ id: 'b', status: 'rejected' })]))?.id).toBe('a');
    expect(lastAppliedOperation(ctx([op({ id: 'a' }), op({ id: 'b', targetIds: ['y'] }), op({ id: 'c', status: 'previewing' })]))?.id).toBe('b');
    // an operation later undone (same id, newest entry wins) is no longer applied; the earlier applied one is the previous movement again
    expect(lastAppliedOperation(ctx([op({ id: 'a' }), op({ id: 'b' }), op({ id: 'b', status: 'undone' })]))?.id).toBe('a');
    // redo makes it applied again
    expect(lastAppliedOperation(ctx([op({ id: 'a' }), op({ id: 'b', status: 'undone' }), op({ id: 'b' })]))?.id).toBe('b');
  });
  it('lists open operations separately, newest first', () => {
    const c = ctx([op({ id: 'a', status: 'proposed' }), op({ id: 'b' }), op({ id: 'c', status: 'previewing' }), op({ id: 'd', status: 'rejected' })]);
    expect(pendingOperations(c).map((o) => o.id)).toEqual(['c', 'a']);
  });
});

describe('interactionViewOf: staleness against the CURRENT design', () => {
  const applied = op({ id: 'a', afterPoses: { lamp: { x: 1, z: 2, rotationY: 0 } } });
  it('the same version: a missing id is not stale (ITEM_NOT_FOUND at resolve time), but a pose that differs from afterPoses IS stale whatever the version', () => {
    expect(interactionViewOf(ctx([applied]), 4, [])).toMatchObject({ versionMatches: true, lastMoved: ['lamp'], lastReference: ['tv'] });
    expect(interactionViewOf(ctx([applied]), 4, [])).not.toHaveProperty('stale');
    expect(interactionViewOf(ctx([applied]), 4, scene).stale).toBeUndefined();
    // the user dragged the lamp after the apply (same saved version)
    expect(interactionViewOf(ctx([applied]), 4, [{ ...scene[0]!, position: { x: 1.5, z: 2 } }, scene[1]!]).stale).toEqual({ reason: 'POSE_CHANGED', itemId: 'lamp' });
    expect(interactionViewOf(ctx([applied]), 4, [{ ...scene[0]!, rotationY: 0.5 }, scene[1]!]).stale).toEqual({ reason: 'POSE_CHANGED', itemId: 'lamp' });
    // unrelated changes stay non-stale, and an operation without afterPoses has nothing to compare
    expect(interactionViewOf(ctx([applied]), 4, [scene[0]!, { ...scene[1]!, position: { x: 9, z: 9 } }]).stale).toBeUndefined();
    expect(interactionViewOf(ctx([op({ id: 'z' })]), 4, [{ ...scene[0]!, position: { x: 7, z: 7 } }, scene[1]!]).stale).toBeUndefined();
  });
  it('another version: unrelated changes are fine; a deleted item or a pose beyond 1 cm / 1 degree is stale', () => {
    expect(interactionViewOf(ctx([applied]), 5, scene).stale).toBeUndefined();
    expect(interactionViewOf(ctx([applied]), 5, [scene[0]!, { ...scene[1]!, position: { x: 9, z: 9 } }]).stale).toBeUndefined();
    expect(interactionViewOf(ctx([applied]), 5, [scene[1]!]).stale).toEqual({ reason: 'ITEM_DELETED', itemId: 'lamp' });
    expect(interactionViewOf(ctx([applied]), 5, [scene[0]!]).stale).toEqual({ reason: 'ITEM_DELETED', itemId: 'tv' });
    expect(interactionViewOf(ctx([applied]), 5, [{ ...scene[0]!, position: { x: 1.02, z: 2 } }, scene[1]!]).stale).toEqual({ reason: 'POSE_CHANGED', itemId: 'lamp' });
    expect(interactionViewOf(ctx([applied]), 5, [{ ...scene[0]!, position: { x: 1.009, z: 2 } }, scene[1]!]).stale).toBeUndefined();
    expect(interactionViewOf(ctx([applied]), 5, [{ ...scene[0]!, rotationY: 0.03 }, scene[1]!]).stale).toEqual({ reason: 'POSE_CHANGED', itemId: 'lamp' });
    expect(interactionViewOf(ctx([applied]), 5, [{ ...scene[0]!, rotationY: 0.01 }, scene[1]!]).stale).toBeUndefined();
    // the angle wraps around
    const turned = op({ id: 'a', afterPoses: { lamp: { x: 1, z: 2, rotationY: Math.PI } } });
    expect(interactionViewOf(ctx([turned]), 5, [{ ...scene[0]!, rotationY: -Math.PI + 0.005 }, scene[1]!]).stale).toBeUndefined();
  });
  it('a proposed or undone operation cannot make the context stale (it is not the previous movement)', () => {
    expect(interactionViewOf(ctx([op({ id: 'a', status: 'proposed', afterPoses: { lamp: { x: 7, z: 7, rotationY: 0 } } })]), 5, scene).stale).toBeUndefined();
  });
});

describe('interactionDigest (what the chat model reads inside get_my_design)', () => {
  const label = (itemId: string) => ({ itemId, name: itemId.toUpperCase(), category: 'x' });
  it('lists the selection, the last applied movement and the open operations; non-applied ones are never lastApplied', () => {
    const c = ctx([op({ id: 'a', kind: 'closer', amount: 'little', achievedM: 0.1 }), op({ id: 'b', status: 'proposed', targetIds: ['tv'], referenceIds: [] }), op({ id: 'c', status: 'rejected' })], { selectedItemIds: ['tv', 'ghost'] });
    const digest = interactionDigest(c, 4, scene, (id) => (scene.some((s) => s.id === id) ? label(id) : undefined));
    expect(digest.selected).toEqual([label('tv')]);
    expect(digest.lastApplied).toEqual({ operationId: 'a', target: [label('lamp')], reference: [label('tv')], kind: 'closer', amount: 'little', achievedM: 0.1 });
    expect(digest.pending).toEqual([{ operationId: 'b', status: 'proposed', target: [label('tv')], reference: [] }]);
    expect(digest).not.toHaveProperty('stale');
    expect(interactionDigest(ctx([op({ id: 'a', status: 'undone' })]), 4, scene, label).lastApplied).toBeNull();
  });
  it('reports staleness', () => {
    const c = ctx([op({ id: 'a', afterPoses: { lamp: { x: 5, z: 5, rotationY: 0 } } })], { designVersion: 3 });
    expect(interactionDigest(c, 4, scene, label)).toMatchObject({ designVersion: 3, currentVersion: 4, stale: { reason: 'POSE_CHANGED', itemId: 'lamp' } });
  });
});

describe('followUpHintOf: derived only from the last applied operation and the mode', () => {
  const hint = (o: Partial<InteractionOperation>, mode: Parameters<typeof followUpHintOf>[1], amount?: Parameters<typeof followUpHintOf>[2]) => {
    const r = followUpHintOf(op({ id: 'a', ...o }), mode, amount);
    return r.ok ? r.hint : r;
  };
  it('closer: more = closer little (or the user amount), less = farther slight, reverse = farther same amount, repeat = same', () => {
    const closer = { kind: 'closer', amount: 'default' };
    expect(hint(closer, 'more')).toEqual({ kind: 'closer', referenceId: 'tv', amount: 'little' });
    expect(hint(closer, 'more', 'significant')).toEqual({ kind: 'closer', referenceId: 'tv', amount: 'significant' });
    expect(hint(closer, 'less')).toEqual({ kind: 'farther', referenceId: 'tv', amount: 'slight' });
    expect(hint(closer, 'reverse')).toEqual({ kind: 'farther', referenceId: 'tv', amount: 'default' });
    expect(hint({ kind: 'closer', amount: 'significant' }, 'reverse')).toEqual({ kind: 'farther', referenceId: 'tv', amount: 'significant' });
    expect(hint(closer, 'repeat')).toEqual({ kind: 'closer', referenceId: 'tv', amount: 'default' });
    expect(hint({ kind: 'farther', amount: 'little' }, 'reverse')).toEqual({ kind: 'closer', referenceId: 'tv', amount: 'little' });
  });
  it('view displacement keeps the frame; reverse flips the direction; numbers ride as distanceM on repeat / reverse only', () => {
    const left = { kind: 'displacement', direction: 'left', frame: 'view' as const, amount: 'little', referenceIds: [] };
    expect(hint(left, 'more')).toEqual({ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' });
    expect(hint(left, 'less')).toEqual({ kind: 'displacement', direction: 'right', frame: 'view', amount: 'slight' });
    expect(hint(left, 'reverse')).toEqual({ kind: 'displacement', direction: 'right', frame: 'view', amount: 'little' });
    expect(hint(left, 'repeat')).toEqual({ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' });
    // frame inferred from the direction when the operation has none; absent amount = default
    expect(hint({ direction: 'north', referenceIds: [] }, 'repeat')).toEqual({ kind: 'displacement', direction: 'north', frame: 'world', amount: 'default' });
    // no amount word: the distance is what the operation ACHIEVED; an amount string is never parsed ("10 cm" is not an amount)
    const achieved = { kind: 'displacement', direction: 'forward', referenceIds: [], achievedM: 0.1234 };
    expect(hint(achieved, 'repeat')).toEqual({ kind: 'displacement', direction: 'forward', frame: 'view', distanceM: 0.123 });
    expect(hint(achieved, 'reverse')).toEqual({ kind: 'displacement', direction: 'backward', frame: 'view', distanceM: 0.123 });
    expect(hint(achieved, 'more')).toEqual({ kind: 'displacement', direction: 'forward', frame: 'view', amount: 'little' });
    expect(hint(achieved, 'reverse', 'slight')).toEqual({ kind: 'displacement', direction: 'backward', frame: 'view', amount: 'slight' });
    expect(hint({ ...achieved, achievedM: 0 }, 'repeat')).toEqual({ kind: 'displacement', direction: 'forward', frame: 'view', amount: 'default' });
    expect(hint({ ...achieved, amount: '10 cm' }, 'reverse')).toEqual({ kind: 'displacement', direction: 'backward', frame: 'view', distanceM: 0.123 });
    expect(hint({ ...achieved, amount: 'huge', achievedM: undefined }, 'repeat')).toEqual({ kind: 'displacement', direction: 'forward', frame: 'view', amount: 'default' });
    // a known amount word wins over achievedM
    expect(hint({ ...achieved, amount: 'little' }, 'repeat')).toEqual({ kind: 'displacement', direction: 'forward', frame: 'view', amount: 'little' });
    // closer / farther have no distance form
    expect(hint({ kind: 'closer', achievedM: 0.2 }, 'repeat')).toEqual({ kind: 'closer', referenceId: 'tv' });
  });
  it('reference-frame displacement (toward / away) keeps the reference; near has no opposite direction word', () => {
    expect(hint({ kind: 'displacement', direction: 'toward', frame: 'reference', amount: 'little' }, 'reverse')).toEqual({ kind: 'displacement', direction: 'away', frame: 'reference', referenceId: 'tv', amount: 'little' });
    expect(hint({ kind: 'near' }, 'repeat')).toEqual({ kind: 'near', referenceId: 'tv' });
    expect(hint({ kind: 'near' }, 'more')).toEqual({ kind: 'closer', referenceId: 'tv', amount: 'little' });
    expect(hint({ kind: 'near' }, 'less')).toEqual({ kind: 'farther', referenceId: 'tv', amount: 'slight' });
  });
  it('refuses what a follow-up cannot carry, never approximates', () => {
    for (const bad of [{ kind: 'between', referenceIds: ['a', 'b'] }, { kind: 'distance' }, {}, { kind: 'closer', referenceIds: [] }, { kind: 'closer', referenceIds: ['a', 'b'] }, { kind: 'displacement', direction: 'left', frame: 'view' as const, referenceIds: ['tv'] }, { kind: 'displacement', direction: 'sideways', referenceIds: [] }]) {
      expect(hint(bad, 'repeat'), JSON.stringify(bad)).toMatchObject({ ok: false, error: 'FOLLOW_UP_UNSUPPORTED' });
    }
  });
});
