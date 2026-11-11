import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-three/drei', () => ({ Edges: () => null }));
const { itemOutlineState } = await import('./ItemOutline');

const base = { surfaceCandidate: false, activeSurfaceHost: false, selected: false, hovered: false, groupSelected: false, editable: true };

describe('itemOutlineState (MOD-FIX-01 B: surface candidate > selected > hovered > group)', () => {
  it('the tapped member keeps the primary selected outline, the other members get the group outline', () => {
    expect(itemOutlineState({ ...base, selected: true })).toEqual({ selected: true, variant: 'primary' });
    expect(itemOutlineState({ ...base, groupSelected: true })).toEqual({ selected: true, variant: 'group' });
  });

  it('a hovered group member shows the yellow hover outline, not the group one', () => {
    expect(itemOutlineState({ ...base, groupSelected: true, hovered: true })).toEqual({ selected: false, variant: 'primary' });
  });

  it('a surface candidate wins over everything; nothing is outlined when not editable or not involved', () => {
    expect(itemOutlineState({ ...base, surfaceCandidate: true, activeSurfaceHost: true, groupSelected: true })).toEqual({ selected: true, variant: 'primary' });
    expect(itemOutlineState({ ...base, groupSelected: true, editable: false })).toBeNull();
    expect(itemOutlineState({ ...base, selected: true, editable: false })).toBeNull();
    expect(itemOutlineState(base)).toBeNull();
  });
});
