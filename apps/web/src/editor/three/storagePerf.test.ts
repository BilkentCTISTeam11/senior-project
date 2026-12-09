import { describe, expect, it } from 'vitest';
import { BoxGeometry, DataTexture, Group, Mesh, MeshStandardMaterial } from 'three';
import { MIP_FACTOR, textureBytesOf } from './storagePerf';

describe('CV3-09r-9 textureBytes', () => {
  it('sums each visible texture source once at w x h x 4 with the mip share; hidden meshes do not count', () => {
    const grain = new DataTexture(new Uint8Array(256 * 256 * 4), 256, 256);
    const normal = new DataTexture(new Uint8Array(128 * 128 * 4), 128, 128);
    const shared = grain.clone(); // same source: one upload
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: grain, normalMap: normal })));
    root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: shared })));
    const hidden = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: new DataTexture(new Uint8Array(64 * 64 * 4), 64, 64) }));
    hidden.visible = false;
    root.add(hidden);
    expect(textureBytesOf(root)).toBe(Math.round((256 * 256 + 128 * 128) * 4 * MIP_FACTOR));
  });
});
