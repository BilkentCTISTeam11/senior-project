/** CV3-09s-6: a storage module's in-run pick box yields a ray that meets one of its shelf guests (select / drag the guest). */
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { Ray, Vector3 } from 'three';
import { useEditorStore } from '../editor.store';
import { product } from '../recessTestKit';
import { type StorageDraft } from '../storage';
import { PERF_RUNS_ROOM } from './cabinetTestKit';
import { shelfGuestUnderRay } from './shelfGuestRay';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProducts, storageProductId } from './storageTestKit';

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const templates = storageCatalog();
const s = () => useEditorStore.getState();
const vase = product('vase', { anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], width: 0.12, depth: 0.1, height: 0.08, asset: { id: 'vase-asset', version: 1, tier: 'TIER_1', glbUrl: '/vase.glb' } } as never);
const draft: StorageDraft = { preset: 'bookcase', picks: [{ wallId: 'w0' }], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' } };

beforeEach(() => {
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'),
    products: [...storageProducts().map((p) => ({ ...p, carriesItems: true })), vase], templates, customFurnitureEnabled: true, customStorageEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
});

describe('shelfGuestUnderRay', () => {
  it('meets the guest on its shelf, not the host elsewhere or a top guest', () => {
    expect(s().createStorage(draft).ok).toBe(true);
    expect(s().addItem(vase as never).ok).toBe(true);
    const pick = s().surfacePick!;
    s().cycleSurfaceHost(pick.spots.findIndex((spot) => spot.shelf?.cell === 1) - pick.index);
    expect(s().placeSurface()).toBe(true);
    const guest = s().scene!.items.find((i) => i.productId === 'vase')!;
    expect(guest.shelf).toBeDefined();
    const host = guest.parentItemId!;
    const centre = new Vector3(guest.position.x, guest.position.y + 0.04, guest.position.z);
    const from = (dx: number, dy: number) => {
      const origin = new Vector3(guest.position.x + Math.sin(guest.rotationY) * 3 + dx, centre.y + 0.5 + dy, guest.position.z + Math.cos(guest.rotationY) * 3);
      return new Ray(origin, centre.clone().add(new Vector3(dx, dy, 0)).sub(origin).normalize());
    };
    expect(shelfGuestUnderRay(host, from(0, 0))).toBe(true);
    expect(shelfGuestUnderRay(host, from(0, 0.6))).toBe(false); // the shelf above
    expect(shelfGuestUnderRay('another-host', from(0, 0))).toBe(false);
    // The same guest on the top (no `shelf`) never makes the box yield: the top is outside the envelope's front face.
    useEditorStore.setState({ scene: { ...s().scene!, items: s().scene!.items.map((i) => (i.id === guest.id ? { ...i, shelf: undefined } : i)) } });
    expect(shelfGuestUnderRay(host, from(0, 0))).toBe(false);
  });
});
