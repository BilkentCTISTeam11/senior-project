import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iesSpotIntensityCandela, parseIesToTexture } from './iesTexture';

const IES_DIR = resolve(__dirname, '../../../../api/prisma/seed/ies');
const manifest = JSON.parse(readFileSync(resolve(IES_DIR, 'profiles.json'), 'utf8')) as {
  profiles: { id: string; file: string; symmetric: boolean; lumens: number }[];
};

describe('S7-03 iesTexture (2D LM-63 parser + yaw rotation + candela calibration)', () => {
  it('parses all 24 Renoda profiles: symmetric -> 180x1, asymmetric -> 180x360 with non-uniform azimuth', () => {
    expect(manifest.profiles).toHaveLength(24);
    for (const entry of manifest.profiles) {
      const text = readFileSync(resolve(IES_DIR, entry.file), 'utf8');
      const parsed = parseIesToTexture(text);
      expect(parsed.symmetric, entry.id).toBe(entry.symmetric);
      expect(parsed.texture.image.width, entry.id).toBe(180);
      expect(parsed.texture.image.height, entry.id).toBe(entry.symmetric ? 1 : 360);
      expect(parsed.peakCandela, entry.id).toBeGreaterThan(0);
      expect(parsed.iesLumens, entry.id).toBeGreaterThan(0);

      const data = parsed.texture.image.data as Float32Array;
      let maxNorm = 0;
      for (let i = 0; i < data.length; i++) {
        expect(Number.isFinite(data[i]), entry.id).toBe(true);
        if (data[i]! > maxNorm) maxNorm = data[i]!;
      }
      expect(maxNorm, entry.id).toBeCloseTo(1, 5);

      if (!entry.symmetric) {
        // Verify azimuthal variation across at least one vertical angle theta in 0..179°
        let maxContrast = 0;
        for (let theta = 0; theta < 180; theta++) {
          let minV = Infinity;
          let maxV = -Infinity;
          for (let row = 0; row < 360; row++) {
            const v = data[row * 180 + theta]!;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
          if (maxV - minV > maxContrast) maxContrast = maxV - minV;
        }
        expect(maxContrast, `${entry.id} max azimuthal contrast`).toBeGreaterThan(0.05);
      }
      parsed.texture.dispose();
    }
  });

  it('rotates asymmetric 2D IES azimuth rows by yawOffsetDeg (B-3)', () => {
    const text = readFileSync(resolve(IES_DIR, 'wallwasher.ies'), 'utf8');
    const base = parseIesToTexture(text, 0);
    const rot90 = parseIesToTexture(text, 90);
    const d0 = base.texture.image.data as Float32Array;
    const d90 = rot90.texture.image.data as Float32Array;

    // Row 90 of rot90 must equal row 0 of base
    for (let col = 0; col < 180; col++) {
      expect(d90[90 * 180 + col]).toBeCloseTo(d0[0 * 180 + col]!, 6);
    }
    base.texture.dispose();
    rot90.texture.dispose();
  });

  it('calibrates SpotLight intensity linearly with target lumens', () => {
    const text = readFileSync(resolve(IES_DIR, 'spot-24.ies'), 'utf8');
    const parsed = parseIesToTexture(text);
    const cd500 = iesSpotIntensityCandela(parsed, 500);
    const cd1000 = iesSpotIntensityCandela(parsed, 1000);
    expect(cd1000).toBeCloseTo(cd500 * 2, 4);
    expect(iesSpotIntensityCandela(parsed, 0)).toBe(0);
    parsed.texture.dispose();
  });
});
