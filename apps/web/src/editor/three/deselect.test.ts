import { describe, expect, it } from 'vitest';
import { type CameraMode } from '../editor.store';
import { clickClearsSelection, CLICK_SLOP_PX } from './deselect';

const click = { button: 0, altKey: false, delta: 0 };
const ctx = { wallPick: false, cameraMode: 'ORBIT' as CameraMode };

describe('clickClearsSelection', () => {
  it('clears on a plain left click', () => {
    expect(clickClearsSelection(click, ctx)).toBe(true);
  });

  it('clears when R3F already filtered drags (no delta, onPointerMissed)', () => {
    expect(clickClearsSelection({ button: 0, altKey: false }, ctx)).toBe(true);
  });

  it('keeps the selection after an orbit/pan drag', () => {
    expect(clickClearsSelection({ ...click, delta: CLICK_SLOP_PX }, ctx)).toBe(true);
    expect(clickClearsSelection({ ...click, delta: CLICK_SLOP_PX + 1 }, ctx)).toBe(false);
    expect(clickClearsSelection({ ...click, delta: 120 }, ctx)).toBe(false);
  });

  it('ignores right/middle clicks and Alt+click', () => {
    expect(clickClearsSelection({ ...click, button: 1 }, ctx)).toBe(false);
    expect(clickClearsSelection({ ...click, button: 2 }, ctx)).toBe(false);
    expect(clickClearsSelection({ ...click, altKey: true }, ctx)).toBe(false);
  });

  it('never clears in wall-pick mode or the walkthrough', () => {
    expect(clickClearsSelection(click, { ...ctx, wallPick: true })).toBe(false);
    expect(clickClearsSelection(click, { ...ctx, cameraMode: 'WALKTHROUGH' })).toBe(false);
  });

  it('clears in every other camera mode', () => {
    for (const cameraMode of ['DOLLHOUSE', 'TOP_DOWN', 'TOP_3D', 'ELEVATION'] as CameraMode[]) {
      expect(clickClearsSelection(click, { ...ctx, cameraMode })).toBe(true);
    }
  });
});
