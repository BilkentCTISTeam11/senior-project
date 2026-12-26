// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ELECTRICAL_LIMITS } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useElectricalEdit } from './electrical.store';
import { addPoint, addToWall, changePoint, deletePoint, moveToWall, selectPoint, setExisting, undoDelete } from './electricalActions';
import { load, pointOf, points, roomOf, sceneWith, store } from './electricalTestKit';

const door = { id: 'd', wallIndex: 0, type: 'DOOR', width: 1, height: 2.1, offset: 2, sillHeight: 0, swing: 'INWARD_LEFT' };
beforeEach(() => load(roomOf({ openings: [door] }), sceneWith([pointOf()])));

describe('PRO-V2-12 the steps of the panel', () => {
  it('each is one step of undo, and undo gives back the very scene', () => {
    const steps: (() => unknown)[] = [
      () => addPoint('SWITCH', { on: { wallId: 'w1' }, along: 1 }),
      () => addToWall('TV', { wallId: 'w2' }),
      () => changePoint('p', { along: 1.205 }),
      () => changePoint('p', { height: 0.333 }),
      () => changePoint('p', { kind: 'SOCKET_DOUBLE' }),
      () => moveToWall('p', { wallId: 'w3' }),
      () => setExisting('p', true),
      () => deletePoint('p', 'Priz', 'panel'),
    ];
    for (const step of steps) {
      const before = store().scene, past = store().past.length;
      expect(step()).toBeNull();
      expect(store().scene).not.toBe(before);
      expect(store().past).toHaveLength(past + 1);
      store().undo();
      expect(store().scene).toEqual(before);
      store().redo();
      expect(store().scene).not.toEqual(before);
    }
  });
  it('a new point has the height of its kind, no mark, an id of its own, and is the chosen one', () => {
    useEditorStore.setState({ selectedId: 'item' });
    expect(addPoint('SWITCH', { on: { wallId: 'w1' }, along: 1.234 })).toBeNull();
    expect(points()[1]).toEqual({ id: expect.stringMatching(/^[0-9a-z]{8}$/), kind: 'SWITCH', on: { wallId: 'w1' }, along: 1.234, height: 1.1 });
    expect(useElectricalEdit.getState().selectedId).toBe(points()[1]!.id);
    expect(store().selectedId).toBeNull();
  });
  it('a refused step changes nothing', () => {
    const before = store().scene;
    expect(changePoint('p', { along: 2.5 })).toBe('IN_OPENING');
    expect(changePoint('p', { along: 5.1 })).toBe('PAST_END');
    expect(changePoint('p', { height: 2.8 })).toBe('OUT_OF_HEIGHT');
    expect(addPoint('SOCKET', { on: { wallId: 'w0' }, along: 2.5 })).toBe('IN_OPENING');
    expect(addPoint('SOCKET', { on: { wallId: 'gone' }, along: 1 })).toBe('NO_WALL');
    expect(addToWall('SOCKET', { wallId: 'gone' })).toBe('NO_FREE_PLACE');
    expect(store().scene).toBe(before);
  });
  it('a point that already stands in a doorway can be moved in it, out of it and changed', () => {
    load(roomOf({ openings: [door] }), sceneWith([pointOf({ along: 2.5 })]));
    expect(changePoint('p', { along: 2.4 })).toBeNull();
    expect(changePoint('p', { kind: 'DATA' })).toBeNull();
    expect(changePoint('p', { height: 2.8 })).toBe('OUT_OF_HEIGHT');
    expect(changePoint('p', { along: 1.5 })).toBeNull();
    expect(changePoint('p', { along: 2.4 })).toBe('IN_OPENING');
  });
  it('from a doorway into a window is refused, although both are openings', () => {
    load(roomOf({ openings: [door, { ...door, id: 'w', type: 'WINDOW', offset: 3.5 }] }), sceneWith([pointOf({ along: 2.5 })]));
    expect(changePoint('p', { along: 4 })).toBe('IN_OPENING');
    expect(changePoint('p', { along: 3.2 })).toBeNull();
  });
  it('a distance out of a subtraction is stored without its noise', () => {
    expect(changePoint('p', { along: 5 - 3.7 })).toBeNull();
    expect(points()[0]!.along).toBe(1.3);
    expect(changePoint('p', { height: 0.1 + 0.2 })).toBeNull();
    expect(points()[0]!.height).toBe(0.3);
    expect(addPoint('TV', { on: { wallId: 'w1' }, along: 1.23456789 })).toBeNull();
    expect(points()[1]!.along).toBe(1.234568);
  });
  it('a new id is none that a group or a lamp still names', () => {
    load(roomOf(), sceneWith([pointOf()], { controls: [{ id: 'c', switches: ['00000000'], lights: ['pt:11111111'] }] }));
    const digits = [...Array(8).fill(0), ...Array(8).fill(1), ...Array(8).fill(2)].map((n: number) => n / 36 + 1e-6);
    const random = vi.spyOn(Math, 'random').mockImplementation(() => digits.shift() ?? 0.5);
    addToWall('TV', { wallId: 'w2' });
    random.mockRestore();
    expect(points()[1]!.id).toBe('22222222');
  });
  it('a step that changes nothing is no step', () => {
    expect(changePoint('p', { along: 1.2 })).toBeNull();
    expect(store().past).toHaveLength(0);
  });
  it('"Zaten var" leaves no false behind', () => {
    setExisting('p', true);
    expect(points()[0]!.existing).toBe(true);
    setExisting('p', false);
    expect(points()[0]).toEqual(pointOf());
  });
  it('a deleted point leaves its groups, the last one takes the whole field along', () => {
    const lamp = pointOf({ id: 'l', kind: 'WALL_LIGHT', height: 1.9 });
    load(roomOf(), sceneWith([pointOf({ kind: 'SWITCH' }), lamp], { controls: [{ id: 'c', switches: ['p'], lights: ['pt:l', 'item:x'] }] }));
    deletePoint('l', 'Aplik', 'panel');
    expect(store().scene!.electrical!.controls).toEqual([{ id: 'c', switches: ['p'], lights: ['item:x'] }]);
    deletePoint('p', 'Anahtar', 'panel');
    expect(store().scene!.electrical!.controls).toEqual([{ id: 'c', switches: [], lights: ['item:x'] }]);
    load(roomOf(), sceneWith([pointOf()]));
    deletePoint('p', 'Priz', 'panel');
    expect(store().scene).not.toHaveProperty('electrical');
  });
  it('"Geri al" is over with the next change', () => {
    deletePoint('p', 'Priz', 'panel');
    expect(undoDelete()).toBe(true);
    expect(points()).toEqual([pointOf()]);
    deletePoint('p', 'Priz', 'panel');
    addToWall('TV', { wallId: 'w2' });
    expect(undoDelete()).toBe(false);
    expect(points().map((p) => p.kind)).toEqual(['TV']);
  });
  it('the 49th point is refused with the code of the server', () => {
    load(roomOf(), sceneWith(Array.from({ length: ELECTRICAL_LIMITS.points }, (_, i) => pointOf({ id: `p${i}`, along: i / 10 }))));
    expect(addPoint('TV', { on: { wallId: 'w1' }, along: 1 })).toBe('ELECTRICAL_LIMIT');
    expect(points()).toHaveLength(ELECTRICAL_LIMITS.points);
  });
  it.each([{ readOnly: true }, { electricalPlanEnabled: false }, { aiPhase: 'pending' as const }, { presenting: true }])('writes nothing with %o', (state) => {
    useEditorStore.setState(state);
    const before = store().scene;
    for (const refusal of [addToWall('TV', { wallId: 'w2' }), changePoint('p', { along: 1 }), moveToWall('p', { wallId: 'w1' }), setExisting('p', true), deletePoint('p', 'Priz', 'panel')]) expect(refusal).toBe('LOCKED');
    expect(store().scene).toBe(before);
    useEditorStore.setState({ readOnly: false, electricalPlanEnabled: true, aiPhase: 'idle', presenting: false });
  });
  it('a point and a product are not chosen together', () => {
    useEditorStore.setState({ selectedId: 'item' });
    selectPoint('p');
    expect(store().selectedId).toBeNull();
  });
});
