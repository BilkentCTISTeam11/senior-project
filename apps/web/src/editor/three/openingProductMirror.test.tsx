import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import type * as GlazedOpeningsModule from './glazedOpenings';
import { describe, expect, it, vi } from 'vitest';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import * as glazed from './glazedOpenings';
import { OpeningProduct, openingProductPose, openingProductWallCentreZ } from './RoomShell';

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
vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: { position: {} }, gl: {} }),
  useFrame: vi.fn(),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

vi.mock('./glazedOpenings', async (original) => {
  const actual = await original<typeof GlazedOpeningsModule>();
  return { ...actual, registerOpeningGlass: vi.fn(() => () => {}) };
});

type Props = Record<string, unknown> & { children?: ReactNode };
function find(
  node: ReactNode,
  match: (el: ReactElement<Props>) => boolean,
): ReactElement<Props> | null {
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Props>;
  if (match(el)) return el;
  for (const child of Children.toArray(el.props.children)) {
    const hit = find(child, match);
    if (hit) return hit;
  }
  return null;
}

function render(swing: string, open = false, type: 'DOOR' | 'WINDOW' = 'DOOR') {
  const opening = { id: 'o', type, width: 1, height: 2.1, sillHeight: 0 };
  const finish = {} as never;
  const tree = (OpeningProduct as unknown as (p: object) => ReactElement)({
    opening,
    finish,
    url: 'x.glb',
    depth: 0.15,
    leaf: { swing, open },
  });
  const pivot = find(
    tree,
    (el) => el.type === 'group' && Array.isArray(el.props.position) && 'rotation' in el.props,
  )!;
  const mirror = find(tree, (el) => el.type === 'group' && Array.isArray(el.props.scale))!;
  return { tree, pivot, mirror };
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
  it('is bit-identical for every hinged case: all swings, open and shut, mirrored or not, door and window (golden from main, CV2-16g1b-0)', async () => {
    const table: Record<string, unknown> = {};
    for (const swing of [undefined, 'NONE', 'INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'])
      for (const open of [undefined, false, true])
        for (const width of [0.8, 0.9, 1.6])
          for (const type of ['DOOR', 'WINDOW'])
            table[`${swing}/${open}/${width}/${type}`] = openingProductPose(swing, open, width, type);
    await expect(JSON.stringify(table, null, 1) + '\n').toMatchFileSnapshot('__golden__/opening-product-pose.json');
  });
  it('never mirrors a window product, even with a RIGHT swing (the hinge stays at +width/2)', () => {
    const { pivot, mirror } = render('INWARD_RIGHT', false, 'WINDOW');
    expect(mirror.props.scale).toEqual([1, 1, 1]);
    expect((pivot.props.position as number[])[0]).toBe(0.5);
    expect(openingProductPose('INWARD_RIGHT', false, 1, 'WINDOW').mirror).toBe(false);
  });
  it('reports the glass bounds flipped about x = 0 for a mirrored door and unchanged otherwise', () => {
    const register = vi.mocked(glazed.registerOpeningGlass);
    const bounds = { minX: 0.1, maxX: 0.3, minY: 0.5, maxY: 1.5 };
    const report = (swing: string, type: 'DOOR' | 'WINDOW' = 'DOOR') => {
      register.mockClear();
      const { tree } = render(swing, false, type);
      const model = find(tree, (el) => typeof el.props.onGlass === 'function')!;
      (model.props.onGlass as (g: unknown) => void)({ bounds });
      const arg = register.mock.calls[0]![1] as { bounds: { minX: number; maxX: number } };
      return arg.bounds;
    };
    expect(report('INWARD_RIGHT')).toMatchObject({ minX: -0.3, maxX: -0.1 });
    expect(report('INWARD_LEFT')).toMatchObject({ minX: 0.1, maxX: 0.3 });
    expect(report('INWARD_RIGHT', 'WINDOW')).toMatchObject({ minX: 0.1, maxX: 0.3 });
  });

  it('puts a z-centred GLB (g1a doors: z in [-0.0768, 0.0768]; seed fixtures: [-d/2, d/2]) on the wall centre', () => {
    const { tree, pivot } = render('INWARD_LEFT');
    const inner = find(tree, (el) => el.type === 'group' && Array.isArray(el.props.position) && !('rotation' in el.props) && !Array.isArray(el.props.scale))!;
    // Default wall thickness 0.1: the pivot (and so the model origin) sits at z = -0.05, the wall centre.
    expect(openingProductWallCentreZ(0.1)).toBeCloseTo(-0.05);
    expect((pivot.props.position as number[])[2]).toBeCloseTo(-0.05);
    expect((inner.props.position as number[])[2]).toBe(0);
    // The g1a door body then spans -0.05 +/- 0.0768, symmetric about the wall centre; a seed door (depth 0.045) likewise.
    for (const half of [0.0768, 0.0225]) {
      const zMin = -0.05 - half;
      const zMax = -0.05 + half;
      expect((zMin + zMax) / 2).toBeCloseTo(-0.05);
    }
    // A thicker host wall (structure opening) centres on its own thickness.
    expect(openingProductWallCentreZ(0.2)).toBeCloseTo(-0.1);
  });
});
