import { describe, expect, it } from 'vitest';
import { arcVisible } from './doorArc';

const idle = { activeOpeningId: null, draftOpeningId: null, hoveredShell: null, selectedShell: null };

describe('arcVisible (58-B)', () => {
  it('hides every arc when nothing points at the door', () => {
    expect(arcVisible('d', idle)).toBe(false);
    expect(arcVisible('d', { ...idle, hoveredShell: null, selectedShell: null })).toBe(false);
  });

  it('shows the arc of the active card or the draft door only', () => {
    expect(arcVisible('d', { ...idle, activeOpeningId: 'd' })).toBe(true);
    expect(arcVisible('d', { ...idle, activeOpeningId: 'other' })).toBe(false);
    expect(arcVisible('d', { ...idle, draftOpeningId: 'd' })).toBe(true);
    expect(arcVisible('d', { ...idle, draftOpeningId: 'other' })).toBe(false);
  });

  it('shows the arc of a hovered or selected door, not of another shell element', () => {
    expect(arcVisible('d', { ...idle, hoveredShell: { kind: 'opening', id: 'd' } })).toBe(true);
    expect(arcVisible('d', { ...idle, selectedShell: { kind: 'opening', id: 'd' } })).toBe(true);
    expect(arcVisible('d', { ...idle, selectedShell: { kind: 'opening', id: 'w' } })).toBe(false);
    expect(arcVisible('d', { ...idle, hoveredShell: { kind: 'wall', index: 0 } })).toBe(false);
    expect(arcVisible('d', { ...idle, selectedShell: { kind: 'floor' } })).toBe(false);
    expect(arcVisible('d', { ...idle, selectedShell: { kind: 'structure', id: 'd' } })).toBe(false);
  });
});
