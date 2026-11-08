import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import { OpeningProduct, openingProductPose } from './RoomShell';

// CV2-16g1a: the product GLB is modelled hinge-left (INWARD_LEFT). A RIGHT swing mirrors it; the hinge pivot stays at hingeX.
// Same renderer-less approach as shellPointer.test.tsx: call the component and inspect the element tree it returns.
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useCallback: (fn: unknown) => fn,
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock('../editor.store', async (original) => {
  const actual = await original<typeof EditorStoreModule>();
  return {
    ...actual,
    useEditorStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) =>
        selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: { position: {} }, gl: {} }), useFrame: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

type Props = Record<string, unknown> & { children?: ReactNode };
function find(node: ReactNode, match: (el: ReactElement<Props>) => boolean): ReactElement<Props> | null {
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Props>;
  if (match(el)) return el;
  for (const child of Children.toArray(el.props.children)) {
    const hit = find(child, match);
    if (hit) return hit;
  }
  return null;
}

function render(swing: string, open = false) {
  const opening = { id: 'o', type: 'DOOR' as const, width: 1, height: 2.1, sillHeight: 0 };
  const finish = {} as never;
  const tree = (OpeningProduct as unknown as (p: object) => ReactElement)({
    opening,
    finish,
    url: 'x.glb',
    depth: 0.15,
    leaf: { swing, open },
  });
  const pivot = find(tree, (el) => el.type === 'group' && Array.isArray(el.props.position) && 'rotation' in el.props)!;
  const mirror = find(tree, (el) => el.type === 'group' && Array.isArray(el.props.scale))!;
  return { pivot, mirror };
}

describe('CV2-16g1a opening product mirroring', () => {
  it('RIGHT swings mirror the model on x and pivot at +width/2', () => {
    for (const swing of ['INWARD_RIGHT', 'OUTWARD_RIGHT']) {
      const { pivot, mirror } = render(swing);
      expect(mirror.props.scale).toEqual([-1, 1, 1]);
      expect((pivot.props.position as number[])[0]).toBe(0.5);
    }
  });
  it('LEFT and NONE swings are unchanged (no mirror, pivot at -width/2)', () => {
    for (const swing of ['INWARD_LEFT', 'OUTWARD_LEFT', 'NONE']) {
      const { pivot, mirror } = render(swing);
      expect(mirror.props.scale).toEqual([1, 1, 1]);
      expect((pivot.props.position as number[])[0]).toBe(-0.5);
    }
  });
  it('an open leaf still turns about the hinge with the pre-mirror angle rules', () => {
    expect(openingProductPose('INWARD_LEFT', true, 1).angle).toBeCloseTo(-Math.PI / 2);
    expect(openingProductPose('INWARD_RIGHT', true, 1).angle).toBeCloseTo(Math.PI / 2);
    expect(openingProductPose('OUTWARD_LEFT', true, 1).angle).toBeCloseTo(Math.PI / 2);
    expect(openingProductPose('NONE', true, 1).angle).toBe(0);
    const { pivot } = render('INWARD_RIGHT', true);
    expect((pivot.props.rotation as number[])[1]).toBeCloseTo(Math.PI / 2);
  });
});
