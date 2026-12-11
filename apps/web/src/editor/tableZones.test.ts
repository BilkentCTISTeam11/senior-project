import { beforeEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh } from 'three';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { clearTableZones, modelTableZones, noteTableModel } from './tableZones';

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
const URL_TABLE = 'https://example.test/table.glb';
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
const box = (w: number, h: number, d: number, x: number, y: number) => {
  const mesh = new Mesh(new BoxGeometry(w, h, d));
  mesh.position.set(x, y, 0);
  return mesh;
};
/** A pedestal table: a top, one central column (offset through its parent group) and a 50 cm base plate. */
const pedestalModel = () => {
  const root = new Group();
  const column = new Group();
  column.position.y = 0.36;
  column.add(box(0.2, 0.72, 0.2, 0, 0));
  root.add(column, box(1.6, 0.04, 0.9, 0, 0.74), box(0.5, 0.03, 0.5, 0, 0.015));
  return root;
};

/** Table x 1.2..2.8, z 1.35..2.25. */
const open = (chairX: number, chairZ: number) =>
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'D',
    version: 1,
    room,
    scene: { ...emptyScene('r'), items: [item('t', 2, 1.8), item('c', chairX, chairZ)] },
    products: [product('t', 'yemek-masasi', 1.6, 0.9, 0.76, URL_TABLE), product('c', 'sandalye', 0.45, 0.5, 0.85, null)],
  });
const overlapKind = () =>
  useEditorStore.getState().validation!.issues.find((i) => i.code === 'ITEM_OVERLAP')?.details?.kind;

describe('table model zones in the editor validation', () => {
  beforeEach(clearTableZones);

  const reaches = (zones: ReturnType<typeof modelTableZones>, x: number, z: number) =>
    zones!.sandalye.some((r) => x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ);

  it('reads the zones in the placed frame, parents included', () => {
    const zones = modelTableZones(pedestalModel());
    expect(reaches(zones, 0.24, 0.001)).toBe(true);
    expect(reaches(zones, 0.7, 0.35)).toBe(false);
  });

  it('places every instance of an instanced mesh', () => {
    const legs = new InstancedMesh(new BoxGeometry(0.06, 0.72, 0.06), undefined, 2);
    legs.setMatrixAt(0, new Matrix4().makeTranslation(-0.7, 0.36, 0));
    legs.setMatrixAt(1, new Matrix4().makeTranslation(0.7, 0.36, 0));
    const root = new Group();
    root.position.z = 0.2;
    root.add(legs);
    const zones = modelTableZones(root);
    expect(reaches(zones, -0.729, 0.201)).toBe(true);
    expect(reaches(zones, 0.729, 0.201)).toBe(true);
    expect(reaches(zones, 0, 0.201)).toBe(false);
  });

  it('ignores what a hidden group holds', () => {
    const root = pedestalModel();
    const hidden = new Group();
    hidden.visible = false;
    hidden.add(box(0.1, 0.4, 0.1, 0.7, 0.2));
    root.add(hidden);
    expect(reaches(modelTableZones(root), 0.7, 0.001)).toBe(false);
  });

  it('never takes the zones of another asset version than the one shown', () => {
    const URL_NEXT = 'https://example.test/table-v2.glb';
    noteTableModel(URL_NEXT, pedestalModel());
    open(1.15, 1.4);
    const { products } = useEditorStore.getState();
    useEditorStore.setState({
      products: { ...products, t: { ...products.t!, currentValidatedAsset: { id: 't-2', version: 2, tier: 'ORIGINAL', glbUrl: URL_NEXT } } },
    });
    useEditorStore.getState().refreshTableZones();
    expect(overlapKind()).toBe('chair-table-leg');
  });

  it('keeps the corner fallback until the model arrives, then revalidates with its pedestal', () => {
    open(1.15, 1.4);
    expect(overlapKind()).toBe('chair-table-leg');
    expect(noteTableModel(URL_TABLE, pedestalModel())).toBe(true);
    expect(noteTableModel(URL_TABLE, pedestalModel())).toBe(false);
    useEditorStore.getState().refreshTableZones();
    expect(overlapKind()).toBeUndefined();
  });

  it('warns when the chair reaches the pedestal and clears when it backs off', () => {
    noteTableModel(URL_TABLE, pedestalModel());
    open(2, 1.2);
    expect(overlapKind()).toBeUndefined();
    useEditorStore.getState().moveItem('c', { x: 2, y: 0, z: 1.34 }, undefined);
    expect(overlapKind()).toBe('chair-table-leg');
    useEditorStore.getState().moveItem('c', { x: 2, y: 0, z: 1.1 }, undefined);
    expect(overlapKind()).toBeUndefined();
  });
});
