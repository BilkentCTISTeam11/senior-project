import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-three/drei', () => ({ Edges: () => null }));
const { itemOutlineState, outlinePasses, SELECTED_OUTLINE_COLOR, HOVERED_OUTLINE_COLOR, REFUSED_OUTLINE_COLOR, OUTLINE_UNDERLAY_COLOR } =
  await import('./ItemOutline');

const base = { surfaceCandidate: false, activeSurfaceHost: false, selected: false, hovered: false, groupSelected: false, editable: true };

describe('itemOutlineState (MOD-FIX-01 B: surface candidate > selected > hovered > group)', () => {
  it('the tapped member keeps the primary selected outline, the other members get the group outline', () => {
    expect(itemOutlineState({ ...base, selected: true })).toEqual({ selected: true, variant: 'primary' });
    expect(itemOutlineState({ ...base, groupSelected: true })).toEqual({ selected: true, variant: 'group' });
  });

  it('a hovered group member shows the hover outline, not the group one', () => {
    expect(itemOutlineState({ ...base, groupSelected: true, hovered: true })).toEqual({ selected: false, variant: 'primary' });
  });

  it('a surface candidate wins over everything; nothing is outlined when not editable or not involved', () => {
    expect(itemOutlineState({ ...base, surfaceCandidate: true, activeSurfaceHost: true, groupSelected: true })).toEqual({ selected: true, variant: 'primary' });
    expect(itemOutlineState({ ...base, groupSelected: true, editable: false })).toBeNull();
    expect(itemOutlineState({ ...base, selected: true, editable: false })).toBeNull();
    expect(itemOutlineState(base)).toBeNull();
  });
});

/** WCAG relative-luminance contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('outline style (calm, dashed; red only for "refused")', () => {
  const top = (tone: 'selected' | 'hovered' | 'refused', variant?: 'group') => outlinePasses(tone, variant).at(-1)!;

  it('selected and hover are dashed in calm tones over a light underlay, hover thinner', () => {
    for (const tone of ['selected', 'hovered'] as const) {
      const [under, line] = outlinePasses(tone);
      expect(under).toMatchObject({ color: OUTLINE_UNDERLAY_COLOR, dashed: false });
      expect(line).toMatchObject({ dashed: true, depthTest: false, transparent: true });
      expect(under!.renderOrder).toBeLessThan(line!.renderOrder);
      expect(under!.lineWidth).toBeGreaterThan(line!.lineWidth);
    }
    expect(top('selected').color).toBe(SELECTED_OUTLINE_COLOR);
    expect(top('hovered').color).toBe(HOVERED_OUTLINE_COLOR);
    expect(top('selected').color).not.toBe(REFUSED_OUTLINE_COLOR);
    expect(top('hovered').lineWidth).toBeLessThan(top('selected').lineWidth);
  });

  it('refused stays one solid red line', () => {
    expect(outlinePasses('refused')).toHaveLength(1);
    expect(top('refused')).toMatchObject({ color: REFUSED_OUTLINE_COLOR, dashed: false });
  });

  it('the group outline is lighter than the selected one', () => {
    expect(top('selected', 'group').lineWidth).toBeLessThan(top('selected').lineWidth);
    expect(top('selected', 'group').opacity).toBeLessThan(1);
  });

  it('reads on a white wall and on a dark wood floor (one of the two lines at 3:1 at least)', () => {
    for (const background of ['#f5f3ef', '#4a3626']) {
      const best = Math.max(contrast(SELECTED_OUTLINE_COLOR, background), contrast(OUTLINE_UNDERLAY_COLOR, background));
      expect(best).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(SELECTED_OUTLINE_COLOR, OUTLINE_UNDERLAY_COLOR)).toBeGreaterThanOrEqual(3);
  });
});
