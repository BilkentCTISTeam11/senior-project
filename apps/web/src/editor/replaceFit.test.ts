import { beforeEach, describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { isReplaceableProduct, replaceFitFor } from './replaceFit';

const room: RoomDocument = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'chair', slug: 'chair', name: 'Chair', price: 100, currency: 'TRY', width: 0.6, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  categorySlug: 'sandalye', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/c.glb' }, assetVersions: [], ...overrides,
});
const item = (id: string, productId: string, x: number, z: number): PlacedItem => ({ id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
const scene = (items: PlacedItem[]): SceneDocument => ({ schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null } });
const chair = product({});
beforeEach(() => {
  useEditorStore.setState({ room, scene: scene([item('a', 'chair', 1, 1.5), item('b', 'chair', 2.2, 1.5)]), products: { chair }, validation: null, validationBaseline: new Map(), past: [], future: [], dragging: false });
});

describe('replaceFitFor', () => {
  it('says it fits, with the width change, when the swap causes no new issue and changes nothing', () => {
    const wider = product({ id: 'wider', width: 0.8 });
    const before = useEditorStore.getState().scene;
    expect(replaceFitFor(useEditorStore.getState(), 'a', wider)).toEqual({ kind: 'fits', widthDeltaCm: 20 });
    expect(useEditorStore.getState().scene).toBe(before); expect(useEditorStore.getState().past).toHaveLength(0);
  });
  it('reports a collision with the neighbour the bigger product would hit', () => {
    useEditorStore.setState({ scene: scene([item('a', 'chair', 1.2, 1.5), item('b', 'chair', 2.0, 1.5)]) });
    expect(replaceFitFor(useEditorStore.getState(), 'a', product({ id: 'wide', width: 1.8 }))).toEqual({ kind: 'collides' });
  });
  it('reports a product that would stick out of the room', () => {
    useEditorStore.setState({ scene: scene([item('a', 'chair', 0.4, 1.5)]) });
    expect(replaceFitFor(useEditorStore.getState(), 'a', product({ id: 'wide', width: 1.8 }))).toEqual({ kind: 'outside' });
  });
  it('passes the editor refusal reason through, and returns null for a missing item', () => {
    expect(replaceFitFor(useEditorStore.getState(), 'a', product({ id: 'wall-only', allowedAnchors: ['WALL'], anchorType: 'WALL' }))).toEqual({ kind: 'refused', reason: 'editor.replaceAnchorRefused' });
    expect(replaceFitFor(useEditorStore.getState(), 'gone', chair)).toBeNull();
  });
  it('applies the same placeability gate as the confirmed replace', () => {
    expect(isReplaceableProduct({ ...chair, kind: 'OBJECT', currentValidatedAsset: { glbUrl: 'x' } } as unknown as EditorProduct)).toBe(true);
    expect(isReplaceableProduct({ ...chair, kind: 'OBJECT', isBundle: true, currentValidatedAsset: { glbUrl: 'x' } } as unknown as EditorProduct)).toBe(false);
    expect(isReplaceableProduct({ ...chair, kind: 'OBJECT' } as unknown as EditorProduct)).toBe(false);
  });
});
