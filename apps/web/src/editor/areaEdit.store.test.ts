// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RaisedArea } from '@keyif/scene-schema';
import { resetAreaEditForTests, SNAP_STORAGE_KEY, useAreaEdit } from './areaEdit.store';
import { useAreaHighlight } from './areaHighlight.store';
import { listDraftFromRoom, type ListDraft } from './sheets/areaListDraft';
import { replaceAreaRow } from './areaEdit/areaEditDraft';

const area = (id: string, w = 1): RaisedArea => ({ id, x: 0, z: 0, width: w, depth: 1, elevation: 0.1 });
const draft = (...a: RaisedArea[]): ListDraft => listDraftFromRoom({ raisedAreas: a, ceilingAreas: [] });
const widthOf = (d: ListDraft, id: string) => d.raised.find((r) => r.key === id)!.base.width;
const s = () => useAreaEdit.getState();

beforeEach(() => resetAreaEditForTests());
afterEach(() => vi.restoreAllMocks());

describe('areaEdit.store (LV-8b step 3)', () => {
  it('install / uninstall by owner: a stale unmount never clears a newer owner', () => {
    const a = Symbol('a');
    const b = Symbol('b');
    s().install(a, draft(area('x')));
    s().install(b, draft(area('y')));
    s().uninstall(a);
    expect(s().history?.draft.raised[0]!.key).toBe('y');
    s().uninstall(b);
    expect(s().history).toBeNull();
  });

  it('five edits undo and redo through the engine helpers; a new edit clears redo; same key coalesces, unique keys do not', () => {
    s().install(Symbol('o'), draft(area('x')));
    for (let i = 1; i <= 5; i++) s().commit((d) => replaceAreaRow(d, 'raised', 'x', area('x', 1 + i)), `drag:x:${i}`);
    expect(s().history!.past).toHaveLength(5);
    for (let i = 0; i < 5; i++) s().undo();
    expect(widthOf(s().history!.draft, 'x')).toBe(1);
    expect(s().history!.future).toHaveLength(5);
    for (let i = 0; i < 5; i++) s().redo();
    expect(widthOf(s().history!.draft, 'x')).toBe(6);
    s().undo();
    s().commit((d) => replaceAreaRow(d, 'raised', 'x', area('x', 9)), 'drag:x:6');
    expect(s().history!.future).toHaveLength(0);
    s().commit((d) => replaceAreaRow(d, 'raised', 'x', area('x', 10)), 'drag:x:6'); // an equal key coalesces
    expect(s().history!.past).toHaveLength(5);
  });

  it('the history keeps 20 snapshots; reset starts fresh (no undo across a save / conflict reload)', () => {
    s().install(Symbol('o'), draft(area('x')));
    for (let i = 1; i <= 25; i++) s().commit((d) => replaceAreaRow(d, 'raised', 'x', area('x', 1 + i)), `k${i}`);
    expect(s().history!.past).toHaveLength(20);
    s().reset(draft(area('x', 3)));
    expect(s().history!.past).toHaveLength(0);
    expect(s().history!.future).toHaveLength(0);
  });

  it('a gesture key is unique per gesture; cancelGesture drops the drag without a history entry', () => {
    s().install(Symbol('o'), draft(area('x')));
    const g1 = s().beginGesture({ kind: 'raised', areaId: 'x', handle: { type: 'corner', index: 0 } });
    s().cancelGesture();
    const g2 = s().beginGesture({ kind: 'raised', areaId: 'x', handle: { type: 'corner', index: 0 } });
    expect(g1.key).not.toBe(g2.key);
    expect(s().history!.past).toHaveLength(0);
    s().endGesture();
    expect(s().gesture).toBeNull();
  });

  it('snap defaults on, persists per viewer, and survives blocked storage (try / catch)', () => {
    expect(s().snapOn).toBe(true);
    s().toggleSnap();
    expect(window.localStorage.getItem(SNAP_STORAGE_KEY)).toBe('0');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => s().toggleSnap()).not.toThrow();
    expect(s().snapOn).toBe(true);
  });

  it('the highlight store gains selectedId; set / clear keep their 8a meaning', () => {
    const h = useAreaHighlight.getState();
    h.set(['a']);
    expect(useAreaHighlight.getState().selectedId).toBe('a');
    h.set(['a', 'b']);
    expect(useAreaHighlight.getState().selectedId).toBeNull();
    expect(useAreaHighlight.getState().ids).toEqual(['a', 'b']);
    h.select('c');
    expect(useAreaHighlight.getState().ids).toEqual(['c']);
    h.clear();
    expect(useAreaHighlight.getState()).toMatchObject({ ids: [], selectedId: null });
  });
});
