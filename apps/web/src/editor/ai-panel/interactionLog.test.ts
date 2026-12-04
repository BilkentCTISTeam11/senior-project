import { beforeEach, describe, expect, it } from 'vitest';
import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { buildInteractionContext, markApplied, markPreviewing, markProposed, markRejected, markUndone, MAX_OPERATIONS, posesOf, resetInteractionLog, useInteractionLog, type CardMove } from './interactionLog';

const designId = '019a1122-1234-7123-8123-123456789abc';
const item = (id: string, x: number, z: number, rotationY = 0) => ({ id, productId: 'p', position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 });
const sceneOf = (...items: ReturnType<typeof item>[]) => ({ ...emptyScene('room'), items }) as unknown as SceneDocument;
const move = (targets: string[] = ['sofa'], refs: string[] = ['tv'], hint?: CardMove['hint']): CardMove => ({ designId, targetIds: targets, referenceIds: refs, ...(hint ? { hint } : {}) });
const ctx = () => buildInteractionContext(designId)!;
const op = (id: string) => ctx().operations.find((o) => o.id === id);
const before = sceneOf(item('sofa', 0, 0), item('tv', 0, 4));
const after = sceneOf(item('sofa', 0, 1.2, 0.5), item('tv', 0, 4));
const outcome = { status: 'satisfied', items: [{ itemId: 'sofa', operation: 'closer', frame: 'reference', direction: 'toward', achievedM: 1.2 }] } as never;

beforeEach(() => {
  resetInteractionLog();
  useEditorStore.setState({ designId, version: 7, scene: before, past: [], future: [], dirty: false, selectedId: null });
});

describe('S1.3 interaction context (lifecycle of targeted moves)', () => {
  it('a card that is only shown is proposed, and never reported as applied', () => {
    markProposed('card:a1', move(['sofa'], ['tv'], { kind: 'closer', referenceId: 'tv', frame: 'reference', amount: 'little' }));
    expect(op('a1')).toMatchObject({ id: 'a1', status: 'proposed', targetIds: ['sofa'], referenceIds: ['tv'], kind: 'closer', frame: 'reference', amount: 'little' });
    expect(op('a1')?.afterPoses).toBeUndefined();
    expect(op('a1')?.appliedAtVersion).toBeUndefined();
  });
  it('only a comparative amount word is told as `amount`; a metric distance (and any other text) is not, and fields longer than the server bounds are left out', () => {
    markProposed('card:d1', move(['sofa'], [], { kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.1 }));
    expect(op('d1')).toMatchObject({ kind: 'displacement', direction: 'left', frame: 'view' });
    expect(op('d1')).not.toHaveProperty('amount');
    markProposed('card:d3', move(['sofa'], [], { kind: 'closer', amount: 'a little' }));
    expect(op('d3')).not.toHaveProperty('amount');
    markProposed('card:d2', move(['sofa'], [], { kind: 'x'.repeat(41), direction: 'y'.repeat(21), amount: 'z'.repeat(41), frame: 'sideways' }));
    expect(op('d2')).toMatchObject({ id: 'd2', status: 'proposed' });
    for (const key of ['kind', 'direction', 'amount', 'frame']) expect(op('d2')).not.toHaveProperty(key);
  });
  it('a displacement carries its metres only as achievedM (no cm text in `amount`)', () => {
    markApplied('card:m1', move(['table']), { before, after }, { status: 'satisfied', items: [{ itemId: 'table', operation: 'displacement', frame: 'view', direction: 'left', achievedM: 0.1 }] } as never);
    expect(op('m1')).toMatchObject({ kind: 'displacement', direction: 'left', frame: 'view', achievedM: 0.1 });
    expect(op('m1')).not.toHaveProperty('amount');
  });
  it('a partial result waiting for Approve / Reject is previewing, with what the engine reached', () => {
    markProposed('card:a1', move());
    markPreviewing('card:a1', move(), { status: 'partial', items: [{ itemId: 'sofa', operation: 'closer', achievedM: 0.08 }] } as never);
    expect(op('a1')).toMatchObject({ status: 'previewing', kind: 'closer', achievedM: 0.08 });
    expect(op('a1')?.afterPoses).toBeUndefined();
  });
  it('rejecting a partial preview marks it rejected; an applied card is not touched by a late reject', () => {
    markProposed('card:a1', move()); markPreviewing('card:a1', move());
    markRejected('card:a1', move());
    expect(op('a1')?.status).toBe('rejected');
    markApplied('card:a2', move(), { before, after }, outcome);
    markRejected('card:a2');
    expect(op('a2')?.status).toBe('applied');
  });
  it('applied: targets, references, engine facts and the poses the moved items ended in (from the applied scene)', () => {
    markProposed('card:a1', move(['sofa'], ['tv'], { kind: 'closer', direction: 'toward', amount: 'little', frame: 'reference' }));
    useEditorStore.setState({ scene: after });
    markApplied('card:a1', move(['sofa'], ['tv'], { kind: 'closer', direction: 'toward', amount: 'little', frame: 'reference' }), { before, after }, outcome);
    expect(op('a1')).toMatchObject({
      status: 'applied', kind: 'closer', direction: 'toward', amount: 'little', frame: 'reference', achievedM: 1.2,
      targetIds: ['sofa'], referenceIds: ['tv'], afterPoses: { sofa: { x: 0, z: 1.2, rotationY: 0.5 } },
    });
    expect(op('a1')?.afterPoses).not.toHaveProperty('tv'); // only the moved items
  });
  it('appliedAtVersion is the saved version that holds the apply: absent while the editor is dirty, set once it was saved', () => {
    useEditorStore.setState({ scene: after, dirty: true, version: 7 });
    markApplied('card:a1', move(), { before, after }, outcome);
    expect(ctx()).toMatchObject({ designVersion: 7 });
    expect(op('a1')?.appliedAtVersion).toBeUndefined();
    useEditorStore.setState({ dirty: false, version: 8 }); // saveOpenDesignBeforeChat flushed the save
    expect(ctx().designVersion).toBe(8);
    expect(op('a1')?.appliedAtVersion).toBe(8);
    useEditorStore.setState({ version: 9 }); // a later save does not move it
    expect(op('a1')?.appliedAtVersion).toBe(8);
  });
  it('undo of the apply (the global undo restoring the before scene) marks it undone; a redo marks it applied again', () => {
    useEditorStore.setState({ scene: after, past: [before], future: [] });
    markApplied('card:a1', move(), { before, after }, outcome);
    useEditorStore.setState({ scene: before, past: [], future: [after] }); // editor undo()
    expect(op('a1')?.status).toBe('undone');
    useEditorStore.setState({ scene: after, past: [before], future: [] }); // editor redo()
    expect(op('a1')?.status).toBe('applied');
  });
  it('undo is recognised from the history even when the restored scene object differs (a transient edit in between)', () => {
    const tweaked = { ...after } as SceneDocument;
    useEditorStore.setState({ scene: after, past: [before] });
    markApplied('card:a1', move(), { before, after }, outcome);
    useEditorStore.setState({ scene: tweaked, past: [], future: [after] });
    expect(op('a1')?.status).toBe('undone');
  });
  it('the card Undo button (markUndone) marks only an applied operation', () => {
    markProposed('card:p', move());
    markUndone('card:p');
    expect(op('p')?.status).toBe('proposed');
    markApplied('card:a1', move(), { before, after }, outcome);
    markUndone('card:a1');
    expect(op('a1')?.status).toBe('undone');
  });
  it('an unrelated edit after the apply keeps it applied', () => {
    useEditorStore.setState({ scene: after, past: [before] });
    markApplied('card:a1', move(), { before, after }, outcome);
    const later = sceneOf(item('sofa', 0, 1.2, 0.5), item('tv', 1, 4));
    useEditorStore.setState({ scene: later, past: [before, after] });
    expect(op('a1')?.status).toBe('applied');
  });
  it('lists the operations oldest first (newest last), at most 5, of the open design only', () => {
    for (let i = 1; i <= 7; i++) markProposed(`card:o${i}`, move([`i${i}`]));
    markProposed('card:other', { ...move(), designId: 'another-design' });
    const ops = ctx().operations;
    expect(ops).toHaveLength(MAX_OPERATIONS);
    expect(ops.map((o) => o.id)).toEqual(['o3', 'o4', 'o5', 'o6', 'o7']);
    expect(useInteractionLog.getState().entries.length).toBe(8);
  });
  it('sends the selection and the design version; nothing without an open design in the editor', () => {
    useEditorStore.setState({ selectedId: 'sofa', version: 12 });
    expect(ctx()).toMatchObject({ designId, designVersion: 12, selectedItemIds: ['sofa'], operations: [] });
    useEditorStore.setState({ selectedId: null });
    expect(ctx().selectedItemIds).toEqual([]);
    expect(buildInteractionContext(undefined)).toBeUndefined();
    expect(buildInteractionContext('not-the-open-design')).toBeUndefined();
  });
  it('poses of items the scene no longer holds are left out', () => {
    expect(posesOf(sceneOf(item('a', 1, 2, 3)), ['a', 'gone'])).toEqual({ a: { x: 1, z: 2, rotationY: 3 } });
    expect(posesOf(sceneOf(), ['gone'])).toBeUndefined();
  });
  it('a rejected then applied retry of the same card ends applied (the card can be confirmed again)', () => {
    markProposed('card:a1', move()); markRejected('card:a1', move());
    markApplied('card:a1', move(), { before, after }, outcome);
    expect(op('a1')?.status).toBe('applied');
    expect(ctx().operations).toHaveLength(1);
  });
});
