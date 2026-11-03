import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPOT_PRODUCT_ID,
  SPOT_ASSET_BY_PRODUCT_ID,
  SPOT_LUMEN_BY_PRODUCT_ID,
} from '@keyif/scene-engine';

/** RFC 4122 UUIDv5 in the catalogue's fixed seed namespace (as `@keyif/catalog-manifest`'s `uuid5`, D1). */
const SEED_NAMESPACE = '5b8e2c4a-7d31-4f96-a0c5-3e1b9d6f8a24';
function uuid5(name: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(SEED_NAMESPACE.replace(/-/g, ''), 'hex'))
    .update(name, 'utf8')
    .digest();
  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * CV2-16c2 §2.3: the web app cannot import `@keyif/catalog-manifest`, so `@keyif/scene-engine` mirrors the default spot's product id
 * as a literal. The API depends on both packages, so it pins the mirror against the importer's id.
 */
describe('DEFAULT_SPOT_PRODUCT_ID mirror', () => {
  it('equals the CV2-16c1 derivation uuid5("object:renoda-blender:spot-slim-100:product")', () => {
    expect(DEFAULT_SPOT_PRODUCT_ID).toBe(uuid5('object:renoda-blender:spot-slim-100:product'));
  });

  // TODO(CV2-16c2): enable after 16c1 merges (`@keyif/catalog-manifest/object-import` does not exist on this branch yet).
  it.skip('equals the canonical constant of @keyif/catalog-manifest/object-import', async () => {
    const specifier = '@keyif/catalog-manifest/object-import';
    const canonical = (await import(/* @vite-ignore */ specifier)) as {
      DEFAULT_SPOT_PRODUCT_ID: string;
    };
    expect(DEFAULT_SPOT_PRODUCT_ID).toBe(canonical.DEFAULT_SPOT_PRODUCT_ID);
  });

  // CV2-16c2 §11: the per-size lumen mirror. The ids are re-derived now; the lumens are checked against the canonical map below.
  it('keys every mirrored size by uuid5("object:renoda-blender:<assetId>:product")', () => {
    expect(Object.keys(SPOT_LUMEN_BY_PRODUCT_ID).sort()).toEqual(
      Object.keys(SPOT_ASSET_BY_PRODUCT_ID).sort(),
    );
    for (const [productId, assetId] of Object.entries(SPOT_ASSET_BY_PRODUCT_ID))
      expect(productId).toBe(uuid5(`object:renoda-blender:${assetId}:product`));
    expect(SPOT_LUMEN_BY_PRODUCT_ID[DEFAULT_SPOT_PRODUCT_ID]).toBe(1000);
  });

  // TODO(CV2-16c2): enable after 16c1 merges (`OBJECT_LUMEN_BY_ASSET` of `@keyif/catalog-manifest/object-import`).
  it.skip('equals the canonical per-size lumen map OBJECT_LUMEN_BY_ASSET', async () => {
    const specifier = '@keyif/catalog-manifest/object-import';
    const canonical = (await import(/* @vite-ignore */ specifier)) as {
      OBJECT_LUMEN_BY_ASSET: Record<string, number>;
    };
    const mirrored = Object.fromEntries(
      Object.entries(SPOT_ASSET_BY_PRODUCT_ID).map(([productId, assetId]) => [
        assetId,
        SPOT_LUMEN_BY_PRODUCT_ID[productId],
      ]),
    );
    expect(mirrored).toEqual(canonical.OBJECT_LUMEN_BY_ASSET);
  });
});
