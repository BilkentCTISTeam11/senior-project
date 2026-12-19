// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import { emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { fixtureGlowBase } from './fixtureEmission';
import { LED_LOOK } from './ledLook';
import { LightLines } from './LightLines';
import { LIP, ZONES, lineRoom, lit } from './lightLineTestKit';

// Renderer-less, as DesignWallZones.render.test.tsx: the component is called as a function.
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useEffect: vi.fn(),
  useLayoutEffect: (effect: () => void) => void effect(),
}));
vi.mock('../editor.store', async (original) => {
  const actual = await original<typeof EditorStoreModule>();
  return {
    ...actual,
    useEditorStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) => selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn() }));
// The S7-07d glow gate and the bake-view hooks: no renderer, no context here.
const gate = vi.hoisted(() => ({ shown: true }));
vi.mock('./lampGlowGate', () => ({ useLampGlowShown: () => gate.shown }));
vi.mock('./liveCamera', () => ({ useBakedOverlayScale: () => 1 }));
vi.mock('../lightingView', () => ({ useExteriorMode: () => 'SUN' }));
vi.mock('../bake/bake.store', () => ({ useBakeStore: (selector: (state: { viewMode: null }) => unknown) => selector({ viewMode: null }) }));

const framed = lit([ZONES.cove, ZONES.slot], lineRoom({ ceilingFrame: LIP })).room;
type Props = { name?: string; userData?: Record<string, unknown>; material?: { emissiveIntensity?: number } };
const meshes = (node: ReactNode, out: Props[] = []): Props[] => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if ((child as ReactElement).type === 'mesh') out.push(child.props as Props);
    meshes((child.props as { children?: ReactNode }).children, out);
  });
  return out;
};
const draw = (r: typeof framed, on: boolean) => {
  const scene = emptyScene('r');
  useEditorStore.setState({ scene: { ...scene, lighting: { ...scene.lighting, builtInLedOn: on } } });
  return meshes(LightLines({ room: r }));
};

describe('CV3-11 LightLines', () => {
  beforeEach(() => {
    gate.shown = true;
    useEditorStore.setState({ scene: emptyScene('r') });
  });

  it('one merged mesh per material, tagged for the Render view', () => {
    const lit4 = draw(framed, true);
    expect(lit4.map((m) => m.name)).toEqual(['light-line-strips', 'light-line-profile', 'light-line-faces', 'light-line-emitters', 'light-line-wash']);
    const by = (n: string) => lit4.find((m) => m.name === n)!;
    expect(by('light-line-strips').userData).toEqual({ render: 'keep', ledStrip: true });
    // The bake numbers shell receivers in scene order: a part the shell fade hides must stay counted.
    expect(by('light-line-profile').userData).toEqual({ render: 'keep' });
    expect(by('light-line-faces').userData).toMatchObject({ render: 'keep', ledDiffuser: true });
    expect(by('light-line-wash').userData).toEqual({ ledWash: true });
  });

  it('"Gizli LED" off: no wash, no emitter, nothing glows', () => {
    const off = draw(framed, false);
    expect(off.map((m) => m.name)).toEqual(['light-line-strips', 'light-line-profile', 'light-line-faces']);
    for (const m of off) if (m.name !== 'light-line-profile') expect(m.material!.emissiveIntensity).toBe(0);
    expect(off.find((m) => m.name === 'light-line-faces')!.userData).toEqual({ render: 'keep' });
  });

  it('a closed glow gate darkens the strips; the render still reads the switch', () => {
    gate.shown = false;
    const strips = draw(framed, true).find((m) => m.name === 'light-line-strips')!;
    expect(strips.material!.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(strips.material)).toBe(LED_LOOK.intensity);
  });

  it('draws nothing without a light line', () => {
    expect(LightLines({ room: lineRoom() })).toBeNull();
  });
});
