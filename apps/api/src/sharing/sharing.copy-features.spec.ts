import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { SharingService } from './sharing.service';

/** CV2-16e0a: a copy of a design with params/host is refused while ITEM_PARAMS_ENABLED is off. */
const item: PlacedItem = {
  id: 'i1', productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL',
};
const scene = (extra: Partial<PlacedItem>): SceneDocument => ({ ...emptyScene('room'), items: [{ ...item, ...extra }] });
const service = (itemParams: boolean) =>
  new SharingService(
    {} as never,
    { get: (key: string) => (key === 'ITEM_PARAMS_ENABLED' ? itemParams : true) } as never,
    {} as never, {} as never, {} as never, {} as never, {} as never,
  ) as unknown as { assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void> };
const tx = { productConfigTemplate: { count: async () => 0 } } as unknown as Prisma.TransactionClient;
const refusal = (p: Promise<unknown>) =>
  p.then(() => null, (e: { getStatus: () => number; getResponse: () => { code: string; details: unknown } }) => [e.getStatus(), e.getResponse().code, e.getResponse().details]);

describe('copy refusal for item params and host (CV2-16e0a)', () => {
  it('flag off: params and host are 422 FEATURE_DISABLED with their key', async () => {
    expect(await refusal(service(false).assertCopyFeatures(tx, scene({ params: { width: 1 } })))).toEqual([422, 'FEATURE_DISABLED', { feature: 'item-params-v1' }]);
    expect(await refusal(service(false).assertCopyFeatures(tx, scene({ host: { kind: 'RAIL', railId: 'r' } })))).toEqual([422, 'FEATURE_DISABLED', { feature: 'item-host-v1' }]);
  });

  it('flag off: an ordinary scene copies; flag on: params copy', async () => {
    expect(await refusal(service(false).assertCopyFeatures(tx, scene({})))).toBeNull();
    expect(await refusal(service(true).assertCopyFeatures(tx, scene({ params: { width: 1 } })))).toBeNull();
  });
});
