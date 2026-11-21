import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';

// CV2-16g1b-0: the 3D floor arc of a door is not drawn when its fitted product slides. Same renderer-less approach as shellPointer.test.tsx.
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => compute(),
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
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) => selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: { position: {} }, gl: {} }), useFrame: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'other', wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_RIGHT' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 2, depth: 0.1, rotationY: 0 }],
  structureOpenings: [{ id: 'inner', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' }],
};
const product = (id: string, operation: 'SINGLE_LEAF' | 'SLIDING', openingType: 'DOOR' | 'WINDOW' = 'DOOR', slideDepth: number | null = operation === 'SLIDING' ? 0.1 : null, slideMode: string | null = null): EditorProduct =>
  ({
    id, slug: id, name: id, price: 0, currency: 'TRY', width: 0.9, depth: 0.1, height: 2.1, anchorType: 'WALL', allowedAnchors: ['WALL'],
    categorySlug: 'kapi', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
    asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: `https://example.test/${id}.glb`, boundsWidth: 0.9, boundsDepth: 0.1, boundsHeight: 2.1 },
    assetVersions: [],
    opening: { productId: id, openingType, operation, slideDepth, slideMode, stackHint: operation === 'SLIDING' ? 'LEFT' : null },
  }) as unknown as EditorProduct;
const products = { slider: product('slider', 'SLIDING'), modeSlider: product('modeSlider', 'SLIDING', 'DOOR', 0.1, 'IN_FRAME'), hinged: product('hinged', 'SINGLE_LEAF'), windowSlider: product('windowSlider', 'SLIDING', 'WINDOW'), noDepth: product('noDepth', 'SLIDING', 'DOOR', null) };
const sceneWith = (openings: SceneDocument['openings']): SceneDocument => ({ ...emptyScene('r'), openings });

function findAll(node: ReactNode, predicate: (element: ReactElement) => boolean, out: ReactElement[] = []) {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
}
/** The ids of the doors whose floor arc RoomShell draws (each arc is an `ArcOverlay` with an `openingId`). */
const arcIds = (scene: SceneDocument) =>
  findAll(RoomShell({ room, scene }), (e) => typeof (e.props as { openingId?: unknown }).openingId === 'string' && 'points' in (e.props as object))
    .map((e) => (e.props as { openingId: string }).openingId)
    .sort();

beforeEach(() => {
  useEditorStore.setState({
    readOnly: false, room, scene: emptyScene('r'), products, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null,
  });
});

describe('RoomShell floor arcs (CV2-16g1b-0)', () => {
  it('draws the arc of every swinging door when no product is fitted or the product is hinged', () => {
    expect(arcIds(sceneWith([]))).toEqual(['door', 'inner', 'other']);
    expect(arcIds(sceneWith([{ openingId: 'door', productId: 'hinged' }, { openingId: 'inner', productId: 'hinged' }]))).toEqual(['door', 'inner', 'other']);
  });

  it('draws no arc for an outer-wall door whose fitted product slides, and keeps the others', () => {
    expect(arcIds(sceneWith([{ openingId: 'door', productId: 'slider' }]))).toEqual(['inner', 'other']);
  });

  it('draws no arc for a sliding door with a slide mode in an interior wall, and keeps a hinged or NULL-mode one (CV2-16g1b-1a-ii)', () => {
    expect(arcIds(sceneWith([{ openingId: 'door', productId: 'slider' }, { openingId: 'inner', productId: 'modeSlider' }]))).toEqual(['other']);
    expect(arcIds(sceneWith([{ openingId: 'inner', productId: 'modeSlider' }]))).toEqual(['door', 'other']);
    expect(arcIds(sceneWith([{ openingId: 'inner', productId: 'hinged' }]))).toEqual(['door', 'inner', 'other']);
    // a vendor's NULL-mode sliding product keeps the legacy interior arc (the outer one is dropped since G1b-0)
    expect(arcIds(sceneWith([{ openingId: 'inner', productId: 'slider' }]))).toEqual(['door', 'inner', 'other']);
  });

  it('keeps the arc of a sliding product with no slide depth', () => {
    expect(arcIds(sceneWith([{ openingId: 'door', productId: 'noDepth' }]))).toEqual(['door', 'inner', 'other']);
  });

  it('keeps the arc when the product is for the other opening type', () => {
    expect(arcIds(sceneWith([{ openingId: 'door', productId: 'windowSlider' }]))).toEqual(['door', 'inner', 'other']);
  });
});
