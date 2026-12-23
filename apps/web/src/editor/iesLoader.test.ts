import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DataTexture, RedFormat } from 'three';
import { IESLoader } from 'three/examples/jsm/loaders/IESLoader.js';
import { describe, expect, it } from 'vitest';

const IES_DIR = resolve(__dirname, '../../../api/prisma/seed/ies');
const manifest = JSON.parse(readFileSync(resolve(IES_DIR, 'profiles.json'), 'utf8')) as {
  profiles: { id: string; file: string; symmetric: boolean }[];
};

describe('S7-02 three.js 0.186.1 IESLoader compatibility', () => {
  it('parses all 24 Renoda-generated .ies profiles into valid 180x1 RedFormat DataTextures', () => {
    expect(manifest.profiles).toHaveLength(24);
    const loader = new IESLoader();

    for (const profile of manifest.profiles) {
      const text = readFileSync(resolve(IES_DIR, profile.file), 'utf8');
      const texture = loader.parse(text);
      expect(texture, profile.id).toBeInstanceOf(DataTexture);
      // Three.js 0.186.1 IESLoader outputs a 180x1 1D RedFormat DataTexture (vertical angles only;
      // Işık-3 will handle azimuthal variation separately for the 3 asymmetric profiles).
      expect(texture.image.width, profile.id).toBe(180);
      expect(texture.image.height, profile.id).toBe(1);
      expect(texture.format, profile.id).toBe(RedFormat);
      const data = texture.image.data as ArrayLike<number>;
      // Three.js IESLoader allocates the full 360x180 buffer (64800 floats) even though texture.image is 180x1.
      expect(data.length, profile.id).toBe(180 * 360);
      let maxVal = 0;
      for (let i = 0; i < data.length; i++) {
        const v = Number(data[i]);
        // One `expect` per value (1.5 million calls) took the test close to its 5 s limit.
        if (!Number.isFinite(v)) expect.fail(`${profile.id}[${i}] is ${v}`);
        if (v > maxVal) maxVal = v;
      }
      expect(maxVal, `${profile.id} peak`).toBeGreaterThan(0);
      texture.dispose();
    }
  });
});
