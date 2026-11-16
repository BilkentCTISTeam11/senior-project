import { describe, expect, it } from 'vitest';
import { canRedoEdit, canUndoEdit, commitEdit, gestureKey, AREA_EDIT_HISTORY_LIMIT, newEditHistory, redoEdit, resetEditHistory, undoEdit } from './areaEditHistory';

describe('area edit history (spec §1.6)', () => {
  it('one commit per drag; a unique per-gesture key makes two drags of one zone two undo steps', () => {
    let h = newEditHistory('v0');
    h = commitEdit(h, 'v1', gestureKey('a', 1));
    h = commitEdit(h, 'v2', gestureKey('a', 2));
    expect(h.past).toEqual(['v0', 'v1']);
    // an equal key coalesces (typing in one field)
    h = commitEdit(h, 'v2b', gestureKey('a', 2));
    expect(h.past).toEqual(['v0', 'v1']);
    expect(h.draft).toBe('v2b');
    expect(gestureKey('a', 1)).not.toBe(gestureKey('a', 2));
  });

  it('undo pushes the present onto future, redo restores it, commit clears future', () => {
    let h = newEditHistory('v0');
    h = commitEdit(h, 'v1', 'k1');
    h = commitEdit(h, 'v2', 'k2');
    h = undoEdit(h);
    expect(h).toMatchObject({ draft: 'v1', past: ['v0'], future: ['v2'] });
    expect(canRedoEdit(h)).toBe(true);
    h = redoEdit(h);
    expect(h).toMatchObject({ draft: 'v2', past: ['v0', 'v1'], future: [] });
    h = undoEdit(undoEdit(h));
    expect(h.draft).toBe('v0');
    expect(h.future).toEqual(['v1', 'v2']);
    h = commitEdit(h, 'x', 'k9');
    expect(h.future).toEqual([]);
    expect(canRedoEdit(h)).toBe(false);
    // coalescing also clears the future
    h = undoEdit(h);
    h = commitEdit(h, 'y', 'k10');
    h = undoEdit(h);
    h = commitEdit(commitEdit(h, 'z', 'k11'), 'z2', 'k11');
    expect(h.future).toEqual([]);
  });

  it('the same draft object is no entry; empty past / future are no-ops; limit 20; reset has no undo', () => {
    const h0 = newEditHistory({ a: 1 });
    expect(commitEdit(h0, h0.draft)).toBe(h0);
    expect(undoEdit(h0)).toBe(h0);
    expect(redoEdit(h0)).toBe(h0);
    let h = newEditHistory(0);
    for (let i = 1; i <= AREA_EDIT_HISTORY_LIMIT + 5; i++) h = commitEdit(h, i, `k${i}`);
    expect(h.past).toHaveLength(AREA_EDIT_HISTORY_LIMIT);
    expect(canUndoEdit(h)).toBe(true);
    const fresh = resetEditHistory(7);
    expect(canUndoEdit(fresh)).toBe(false);
    expect(canRedoEdit(fresh)).toBe(false);
  });
});
