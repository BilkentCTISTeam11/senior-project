import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { ceilingElevationAt, minCeilingOverFootprint, footprintCorners } from '@keyif/scene-engine';
import { buildPlacedItem } from './buildPlacedItem';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { maxHeightUnder, rodCeiling } from './three/PlacedItemMesh';

// A 4 x 3 room, 2.7 m high, with a 2 x 1.5 dropped area at (1, 0.5): the drop is 0.30 m, the chamfer 0.30 m wide
// (45 degrees), so the ceiling falls linearly from 2.70 at x = 1 to 2.40 at x = 1.3.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [
    { id: 'a', x: 1, z: 0.5, width: 2, depth: 1.5, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.3 } },
  ],
};
const lamp: EditorProduct = {
  displayOnly: false,
  id: 'lamp',
  slug: 'lamp',
  name: 'Lamp',
  price: 0,
  currency: 'TRY',
  width: 0.4,
  depth: 0.4,
  height: 0.1,
  anchorType: 'CEILING',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/lamp.glb' },
  assetVersions: [],
};
// The footprint (0.75..1.15 in x) straddles the slope's foot: its centre (0.95) is outside the area, a corner is not.
const AT = { x: 0.95, z: 1.25 };

describe('LV-5e-m2: ceiling items are held to the footprint minimum over a slope', () => {
  it('the engine minimum is lower than the centre reading', () => {
    const corners = footprintCorners({ cx: AT.x, cz: AT.z, width: 0.4, depth: 0.4, rotationY: 0 });
    expect(minCeilingOverFootprint(room, corners)).toBeCloseTo(2.55, 6);
  });

  it('buildPlacedItem hangs a ceiling item from the lowest point under its footprint', () => {
    const item = buildPlacedItem(room, emptyScene('r'), lamp, { position: AT, rotationY: 0 });
    expect(item.position.y).toBeCloseTo(2.55 - 0.1, 6);
  });

  it('addItem and setItemHeight use the same footprint minimum', () => {
    useEditorStore.setState({
      scene: emptyScene('r'),
      room,
      products: { lamp },
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const result = useEditorStore.getState().addItem(lamp, AT);
    expect(result.ok).toBe(true);
    const placed = useEditorStore.getState().scene!.items[0]!;
    expect(placed.position.y).toBeCloseTo(2.45, 6);
    useEditorStore.getState().setItemHeight(placed.id, 5);
    expect(useEditorStore.getState().scene!.items[0]!.position.y).toBeCloseTo(2.45, 6);
  });
});

describe('LV-5e-m2: rod versus height limit, and a replaced wall item keeps its wall rotation', () => {
  it('the suspension rod reaches the ceiling above the centre; the height limit uses the footprint minimum', () => {
    const item = { anchor: 'CEILING' as const, rotationY: 0, position: AT };
    expect(rodCeiling(room, { ...item, position: { ...AT, y: 0 } } as never)).toBeCloseTo(ceilingElevationAt(room, AT.x, AT.z), 9);
    expect(rodCeiling(room, { ...item, position: { ...AT, y: 0 } } as never)).toBeCloseTo(2.7, 9);
    expect(maxHeightUnder(room, item, { width: 0.4, depth: 0.4, height: 0.1 })).toBeCloseTo(2.45, 6);
  });

  it('replaceItem measures a wall item with its wall rotation, not an unrotated footprint', () => {
    // A 1 m wide mirror on the right wall (x = 4), 2.20 m up. Turned along the wall it spans z only, clear of the
    // dropped area (x 2.5..3.5 plus its slope); an unrotated footprint would reach x 3.4 and clamp the height lower.
    const roomWithArea: RoomDocument = {
      ...room,
      ceilingAreas: [{ id: 'a', x: 2.5, z: 0.5, width: 1, depth: 1.5, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.5 } }],
    };
    const mirror: EditorProduct = { ...lamp, id: 'mirror', slug: 'mirror', anchorType: 'WALL', width: 1, depth: 0.2, height: 0.5 };
    useEditorStore.setState({
      scene: {
        ...emptyScene('r'),
        items: [{
          id: 'm', productId: 'mirror', variantId: null, assetVersion: 1,
          position: { x: 3.9, y: 2.2, z: 1.25 }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', // no stored wall: re-attached to the nearest one
        }],
      },
      room: roomWithArea,
      products: { mirror },
      past: [],
      future: [],
      dragging: false,
      dragStartScene: null,
    });
    const result = useEditorStore.getState().replaceItem('m', mirror);
    expect(result.ok).toBe(true);
    expect(useEditorStore.getState().scene!.items[0]!.position.y).toBeCloseTo(2.2, 6);
  });
});
