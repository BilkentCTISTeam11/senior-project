// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { type Group, PointLight, SpotLight, WebGLRenderTarget } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { RenderLight } from '@keyif/scene-engine';
import { PreviewRig } from './PreviewRig';

/**
 * A lamp switch changes only the light inventory. A shadow-casting light with no map at draw time makes the draw invalid (bare
 * background), so on the first frame after the switch every caster must have a map or be flagged to draw one (three draws flagged
 * maps before the main pass of the same frame).
 */
const mocks = vi.hoisted(() => ({ frame: null as null | (() => void), root: null as unknown }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frame = callback;
  },
  useThree: (selector: (state: unknown) => unknown) => selector({ scene: { getObjectByName: () => undefined }, invalidate: () => {} }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lamp = (id: string, kind: 'POINT' | 'SPOT', x: number): RenderLight => ({
  id, kind, lumens: 800, cctK: 3000, position: [x, 2.4, 1], direction: [0, -1, 0], axis: [1, 0, 0], size: { width: 0.1, height: 0.1 },
  beamDeg: 90, penumbra: 0.3,
} as unknown as RenderLight);
const a = lamp('a', 'POINT', 1);
const b = lamp('b', 'SPOT', 2);

describe.each(['touch', 'desktop'] as const)('%s: first frame after a lamp switch', (tier) => {
  it('every casting light has its map or draws it in that frame', () => {
    // `<primitive>` is an unknown DOM tag here; the rig's group is read from the prop React hands it.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = document.createElement('div');
    const root = createRoot(host);
    const show = (inventory: RenderLight[]) => act(() => root.render(<PreviewRig inventory={inventory} tier={tier} area={16} night />));
    const lights = () => {
      const element = host.querySelector('primitive') as unknown as Record<string, unknown>;
      const key = Object.keys(element).find((k) => k.startsWith('__reactProps'))!;
      const group = (element[key] as { object: Group }).object;
      return group.children.filter((c): c is PointLight | SpotLight => c instanceof PointLight || c instanceof SpotLight);
    };
    /** One frame: the rig's sync, then what three's shadow pass does before it draws the scene. */
    const frame = () => {
      mocks.frame!();
      for (const light of lights()) {
        if (!light.castShadow) continue;
        expect(light.shadow.map !== null || light.shadow.needsUpdate, `${light.type} of ${String(light.userData.fixture)}`).toBe(true);
        if (light.shadow.needsUpdate) light.shadow.map ??= new WebGLRenderTarget(1, 1);
        light.shadow.needsUpdate = false;
      }
      return lights().filter((l) => l.intensity > 0).map((l) => l.userData.fixture as string).sort();
    };
    const switches: [RenderLight[], string[]][] = [
      [[], []], [[a], ['a']], [[a, b], ['a', 'b']], [[b], ['b']], [[], []], [[a], ['a']], [[a, b], ['a', 'b']],
    ];
    for (const [inventory, lit] of switches) {
      show(inventory);
      expect(frame()).toEqual(lit);
    }
    act(() => root.unmount());
    vi.restoreAllMocks();
  });
});
