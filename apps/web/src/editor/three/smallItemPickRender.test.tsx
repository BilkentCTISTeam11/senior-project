// @vitest-environment jsdom
/** z8tj1hg56j: the pick area of a small item on the real `PlacedItemMesh` (R3F tree, stubbed renderer), hit with a real three.js raycast. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { type Group, type Object3D, Raycaster, Vector3 } from 'three';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { PlacedItemMesh } from './PlacedItemMesh';
import { mountElement, type Mounted } from './railRenderTestKit';
import { applyItemFade } from './shellFade';

const device = vi.hoisted(() => ({ touch: false }));
vi.mock('../../lib/device', () => ({ isTouchFirst: () => device.touch, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('../editor.api', async (original) => ({ ...(await original<Record<string, unknown>>()), useProxyTemplates: () => ({ data: [] }) }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Html: () => null, useGLTF: () => ({}) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
// No model url: the placeholder box stands for the model.
const bare = { asset: null, currentValidatedAsset: null, assetVersions: [], anchorType: 'CEILING' as const };
const spot = product('spot', { ...bare, width: 0.09, depth: 0.09, height: 0.06 });
const lamp = product('lamp', { ...bare, width: 0.4, depth: 0.4, height: 0.2 });
const placed = (productId: string): PlacedItem => ({
  id: productId,
  productId,
  assetVersion: 1,
  variantId: null,
  anchor: 'CEILING',
  origin: 'MANUAL',
  position: { x: 2, y: 2.64, z: 2 },
  rotationY: 0,
});

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  device.touch = false;
});

async function mount(productId: 'spot' | 'lamp', editable = true) {
  const item = placed(productId);
  loadScene({ ...emptyScene('r'), items: [item] }, [spot, lamp], room);
  mounted = await mountElement(
    <PlacedItemMesh
      item={item}
      product={useEditorStore.getState().products[productId]!}
      selected={false}
      blocked={false}
      warned={false}
      editable={editable}
    />,
  );
  mounted.scene.updateMatrixWorld(true);
  return mounted.scene.getObjectByName(`placed-item-${productId}`) as Group;
}

/** The names of what a ray straight up hits, `beside` metres from the item's centre. */
function hits(group: Object3D, beside: number): string[] {
  const ray = new Raycaster(new Vector3(2 + beside, 0, 2), new Vector3(0, 1, 0));
  return ray.intersectObject(group, true).map((hit) => hit.object.name);
}

describe('the pick area of a small item', () => {
  for (const touch of [false, true]) {
    it(`takes a ray 10 cm beside the spot and not one 25 cm beside it (${touch ? 'touch' : 'desktop'})`, async () => {
      device.touch = touch;
      const group = await mount('spot');
      expect(hits(group, 0.1)).toContain('small-item-pick');
      expect(hits(group, 0.25)).toEqual([]);
    });
  }

  it('is not there on a large item or a read-only one', async () => {
    expect((await mount('lamp')).getObjectByName('small-item-pick')).toBeUndefined();
    await mounted!.unmount();
    expect((await mount('spot', false)).getObjectByName('small-item-pick')).toBeUndefined();
  });

  it('stops taking clicks when the item fades out and comes back after', async () => {
    const group = await mount('spot');
    applyItemFade(group, 0);
    expect(hits(group, 0.1)).toEqual([]);
    applyItemFade(group, 1);
    group.visible = true;
    expect(hits(group, 0.1)).toContain('small-item-pick');
  });
});
