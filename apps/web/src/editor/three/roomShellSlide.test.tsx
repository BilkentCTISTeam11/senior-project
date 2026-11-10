import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { OpeningProduct, RoomShell } from './RoomShell';
import { registerOpeningGlass } from './glazedOpenings';

// CV2-16g1b-1b-render: RoomShell hands a slide product to OpeningProduct (`slide`) and its sun caster is bare while an open barn or pocket leaf stands aside.
// Same renderer-less approach as slidingDoorArc.test.tsx.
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
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 2, depth: 0.3, rotationY: 0 }],
  structureOpenings: [{ id: 'inner', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' }],
};
const product = (id: string, operation: 'SINGLE_LEAF' | 'SLIDING', slideMode: string | null): EditorProduct =>
  ({
    id, slug: id, name: id, price: 0, currency: 'TRY', width: 1.0, depth: 0.1, height: 2.2, anchorType: 'WALL', allowedAnchors: ['WALL'],
    categorySlug: 'kapi', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
    asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: `https://example.test/${id}.glb`, boundsWidth: 1, boundsDepth: 0.1, boundsHeight: 2.2 },
    assetVersions: [],
    opening: {
      productId: id, openingType: 'DOOR', operation, slideMode, slideDepth: operation === 'SLIDING' ? 0.095 : null,
      stackHint: operation === 'SLIDING' ? 'LEFT' : null, clearWidth: slideMode === 'SURFACE' ? 0.9 : null, clearHeight: slideMode === 'SURFACE' ? 2.1 : null,
    },
  }) as unknown as EditorProduct;
const products = {
  hinged: product('hinged', 'SINGLE_LEAF', null),
  nullMode: product('nullMode', 'SLIDING', null),
  barn: product('barn', 'SLIDING', 'SURFACE'),
  pocket: product('pocket', 'SLIDING', 'POCKET'),
  surme: product('surme', 'SLIDING', 'IN_FRAME'),
};
const sceneWith = (openings: SceneDocument['openings']): SceneDocument => ({ ...emptyScene('r'), openings });

function findAll(node: ReactNode, predicate: (element: ReactElement) => boolean, out: ReactElement[] = []) {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
}
type ProductProps = { opening: { id: string }; slide: { mode: string } | null; wallThickness?: number; leaf: { swing?: string; open?: boolean } };
const productProps = (scene: SceneDocument): Record<string, ProductProps> =>
  Object.fromEntries(findAll(RoomShell({ room, scene }), (e) => e.type === OpeningProduct).map((e) => [(e.props as ProductProps).opening.id, e.props as ProductProps]));
type CasterProps = { opening: { id: string }; fullLeaf: boolean; bare?: boolean };
const casters = (scene: SceneDocument, r: RoomDocument = room): Record<string, CasterProps> =>
  Object.fromEntries(
    findAll(RoomShell({ room: r, scene }), (e) => typeof e.type === 'function' && e.type.name === 'FittedOpeningCaster').map((e) => [(e.props as CasterProps).opening.id, e.props as CasterProps]),
  );

beforeEach(() => {
  useEditorStore.setState({
    readOnly: false, room, scene: emptyScene('r'), products, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});

describe('RoomShell hands a slide product to OpeningProduct', () => {
  it('passes the slide spec for a SLIDING product with a mode, outer and interior wall, and none for hinged and NULL-mode products', () => {
    const scene = sceneWith([{ openingId: 'door', productId: 'barn' }, { openingId: 'inner', productId: 'pocket' }]);
    const props = productProps(scene);
    expect(props.door!.slide).toMatchObject({ mode: 'SURFACE', outerWidth: 1.0, holeWidth: 0.9, slideDepth: 0.095 });
    expect(props.inner!.slide).toMatchObject({ mode: 'POCKET', outerWidth: 1.0, holeWidth: 1.0 });
    // The interior wall's own thickness goes along (SURFACE ignores it for the anchor; POCKET centres on it).
    expect(props.inner!.wallThickness).toBe(0.3);
    for (const productId of ['hinged', 'nullMode']) {
      const hinged = productProps(sceneWith([{ openingId: 'door', productId }, { openingId: 'inner', productId }]));
      expect(hinged.door!.slide).toBeNull();
      expect(hinged.inner!.slide).toBeNull();
    }
  });

  it('an interior-wall barn (face 0) is posed on the wall face, whatever the wall depth', () => {
    const props = productProps(sceneWith([{ openingId: 'inner', productId: 'barn' }]));
    expect(props.inner!.slide).toMatchObject({ mode: 'SURFACE' });
    expect(props.inner!.wallThickness).toBe(0.3);
  });
});

describe('RoomShell sun caster of a sliding door', () => {
  const loaded = () => registerOpeningGlass('door', { bounds: { minX: -0.3, maxX: 0.3, minY: -0.5, maxY: 0.5 } }, null);
  it('a shut door casts its leaf; an open barn or pocket leaf casts nothing (bare), an open sürme and an open hinged door keep their frame ring', () => {
    const off = loaded();
    for (const [productId, bareWhenOpen] of [['barn', true], ['pocket', true], ['surme', false], ['hinged', false], ['nullMode', false]] as const) {
      const scene = sceneWith([{ openingId: 'door', productId }]);
      useEditorStore.setState({ openDoors: {} });
      expect(casters(scene).door).toMatchObject({ fullLeaf: true, bare: false });
      useEditorStore.setState({ openDoors: { door: true } });
      expect(casters(scene).door, productId).toMatchObject({ fullLeaf: false, bare: bareWhenOpen });
    }
    off();
  });
});

describe('RoomShell caster: interior walls and a stale open flag (CV2-16g1b-1b-render review)', () => {
  const withSwing = (swing: 'NONE' | 'INWARD_LEFT'): RoomDocument => ({
    ...room,
    openings: room.openings.map((o) => ({ ...o, swing })),
    structureOpenings: room.structureOpenings!.map((o) => ({ ...o, swing })),
  });
  const glass = { bounds: { minX: -0.3, maxX: 0.3, minY: -0.5, maxY: 0.5 } };

  it('an open interior-wall barn or pocket is bare too, a sürme and a hinged door are not', () => {
    const offs = [registerOpeningGlass('inner', glass, null)];
    for (const [productId, bare] of [['barn', true], ['pocket', true], ['surme', false], ['hinged', false]] as const) {
      const scene = sceneWith([{ openingId: 'inner', productId }]);
      useEditorStore.setState({ openDoors: {} });
      expect(casters(scene).inner).toMatchObject({ fullLeaf: true, bare: false });
      useEditorStore.setState({ openDoors: { inner: true } });
      expect(casters(scene).inner, productId).toMatchObject({ fullLeaf: false, bare });
    }
    offs.forEach((off) => off());
  });

  it('a stale openDoors flag on a slide door with swing NONE keeps the leaf shut (full leaf, not bare), as its pose; a hinged door keeps the raw flag', () => {
    const offs = [registerOpeningGlass('door', glass, null), registerOpeningGlass('inner', glass, null)];
    useEditorStore.setState({ openDoors: { door: true, inner: true } });
    for (const productId of ['barn', 'pocket', 'surme']) {
      const scene = sceneWith([{ openingId: 'door', productId }, { openingId: 'inner', productId }]);
      const none = casters(scene, withSwing('NONE'));
      expect(none.door, productId).toMatchObject({ fullLeaf: true, bare: false });
      expect(none.inner, productId).toMatchObject({ fullLeaf: true, bare: false });
      // With a side set the same flag opens it.
      expect(casters(scene, withSwing('INWARD_LEFT')).door, productId).toMatchObject({ fullLeaf: false });
    }
    // Unchanged for a hinged door: the raw flag decides.
    const hinged = casters(sceneWith([{ openingId: 'door', productId: 'hinged' }]), withSwing('NONE'));
    expect(hinged.door).toMatchObject({ fullLeaf: false, bare: false });
    offs.forEach((off) => off());
  });
});
