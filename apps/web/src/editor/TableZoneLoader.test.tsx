// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BoxGeometry, Group, Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { resetR3f, setGltfLoaded } from '../test-r3f-viewer';
import { useAiStore } from './ai/ai.store';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { emptyNotices, syncNotices } from './issueFreshness';
import { TableZoneLoader } from './TableZoneLoader';
import { clearTableZones } from './tableZones';

vi.mock('@react-three/drei', async () => (await import('../test-r3f-viewer')).dreiMock);

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3.6),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const URL_TABLE = 'https://example.test/loader-table.glb';
const product = (id: string, categorySlug: string, width: number, depth: number, height: number, glbUrl: string | null): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 0,
  currency: 'TRY',
  width,
  depth,
  height,
  categorySlug,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: glbUrl ? { id: `${id}-asset`, version: 1, tier: 'ORIGINAL', glbUrl } : null,
  assetVersions: [],
});
const item = (id: string, x: number, z: number): PlacedItem => ({
  id,
  productId: id,
  variantId: null,
  origin: 'MANUAL',
  assetVersion: 1,
  position: { x, y: 0, z },
  rotationY: 0,
  anchor: 'FLOOR',
});
/** A top and a 90 cm square base plate. */
const model = () => {
  const root = new Group();
  const top = new Mesh(new BoxGeometry(1.6, 0.04, 0.9));
  top.position.y = 0.74;
  const plate = new Mesh(new BoxGeometry(0.9, 0.03, 0.9));
  plate.position.y = 0.015;
  root.add(top, plate);
  return root;
};
/** Chair beside the long side: no corner leg there, the plate reaches it. */
const open = () =>
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'D',
    version: 1,
    room,
    scene: { ...emptyScene('r'), items: [item('t', 2, 1.8), item('c', 2, 1.15)] },
    products: [product('t', 'yemek-masasi', 1.6, 0.9, 0.76, URL_TABLE), product('c', 'sandalye', 0.45, 0.5, 0.85, null)],
  });
const kind = () => useEditorStore.getState().validation!.issues.find((i) => i.code === 'ITEM_OVERLAP')?.details?.kind;
const initialAi = useAiStore.getState();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
const mount = () =>
  act(async () => {
    root = createRoot(document.createElement('div'));
    root.render(<TableZoneLoader />);
  });

describe('TableZoneLoader', () => {
  beforeEach(() => {
    clearTableZones();
    resetR3f();
  });
  afterEach(() => {
    act(() => root.unmount());
    useAiStore.setState(initialAi, true);
  });

  it('loads the table models in the plan view and takes what they show as the notices baseline', async () => {
    setGltfLoaded(URL_TABLE, { scene: model() });
    const revalidatePreview = vi.fn();
    useAiStore.setState({ revalidatePreview });
    open();
    useEditorStore.getState().setCameraMode('FLOOR_PLAN');
    expect(kind()).toBeUndefined();
    const before = useEditorStore.getState();
    const known = syncNotices(emptyNotices(), before.validation!.issues, { loadSeq: before.loadSeq, baselineSeq: before.issueBaselineSeq, dragging: false }, 0);

    await mount();

    expect(kind()).toBe('chair-table-leg');
    expect(revalidatePreview).toHaveBeenCalledTimes(1);
    const after = useEditorStore.getState();
    const notices = syncNotices(known, after.validation!.issues, { loadSeq: after.loadSeq, baselineSeq: after.issueBaselineSeq, dragging: false }, 1);
    expect(notices.announcement).toBeNull();
    expect(notices.fresh).toEqual({});
  });

  it('revalidates in a read-only view and during an AI review', async () => {
    setGltfLoaded(URL_TABLE, { scene: model() });
    open();
    useEditorStore.setState({ readOnly: true, aiPhase: 'review' });
    await mount();
    expect(kind()).toBe('chair-table-leg');
  });

  it('waits for the drop when the model arrives mid-drag', async () => {
    setGltfLoaded(URL_TABLE, { scene: model() });
    open();
    useEditorStore.setState({ dragging: true });
    await mount();
    expect(kind()).toBeUndefined();
    await act(async () => useEditorStore.setState({ dragging: false }));
    expect(kind()).toBe('chair-table-leg');
  });
});
