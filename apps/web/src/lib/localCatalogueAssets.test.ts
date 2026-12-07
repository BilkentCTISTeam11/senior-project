import { describe, expect, it } from 'vitest';
import { localCatalogueAssetPath, localCatalogueProxyPattern } from './localCatalogueAssets';

describe('public catalogue asset bridge', () => {
  it.each(['abc.glb', 'abc.mobile.glb', 'textures_1.png'])('recognizes only the public catalogue object path for %s', (file) => {
    const path = localCatalogueAssetPath(`https://assets.renoda.app/products/test-id/assets/${file}`);
    expect(path).toBe(`/__renoda_catalogue/products/test-id/assets/${file}`);
    expect(new RegExp(localCatalogueProxyPattern).test(path!)).toBe(true);
  });
  it.each([
    'https://assets.renoda.app.evil.example/products/p/assets/a.glb',
    'http://assets.renoda.app/products/p/assets/a.glb',
    'https://assets.renoda.app/products/p/assets/a.glb?token=signed',
    'https://name:secret@assets.renoda.app/products/p/assets/a.glb',
    'https://assets.renoda.app/products/p/assets/%2fsecrets.glb',
    'https://assets.renoda.app/private/users/a.glb',
    'https://assets.renoda.app/products/p/assets/script.html',
  ])('leaves unsupported or credential-bearing URLs outside the bridge', (url) => {
    expect(localCatalogueAssetPath(url)).toBeNull();
  });
});
