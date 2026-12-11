import { beforeEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh } from 'three';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { clearTableZones, modelTriangles, noteTableModel } from './tableZones';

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

  it('reads triangles in the placed frame, parents included', () => {
    const triangles = modelTriangles(pedestalModel());
    expect(triangles).toHaveLength(3 * 12 * 9);
    const ys = triangles.filter((_, i) => i % 3 === 1);
    expect(Math.min(...ys)).toBeCloseTo(0);
    expect(Math.max(...ys)).toBeCloseTo(0.76);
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
