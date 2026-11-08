import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assetFactsViolations,
  boundsSize,
  DEFAULT_LIMITS,
  dimsMatch,
  isGlassMaterialName,
  OPENING_MAX_FRAME_M,
  openingBlockViolations,
  webLooksGlass,
  type CatalogRecord,
} from '@keyif/catalog-manifest';
import { buildMobileDerivative, readGlb } from '../glb.js';
import { inspectModelBuffer } from './inspect-core.js';
import { buildOpeningBlock, measuredOuterSize } from './opening-record.js';

/**
 * CV2-16g G1a dry run (spec section 10 item 7): every generated door GLB goes through the worker's own inspection, the gate's opening
 * rules and asset checks, and the mobile derivation (25k triangles, 1024 px). Runs only when `G1A_OUT` points at a generator output
 * directory (one sub-directory per assetId with `<id>.glb` and `receipt.json`); otherwise it is skipped.
 *
 *   G1A_OUT=/private/tmp/claude-501/g1a-out pnpm --filter @keyif/worker exec vitest run src/catalog/opening-g1a-dryrun.test.ts
 */
const OUT = process.env.G1A_OUT;
const MOBILE = { maxTriangles: 25_000, maxTexturePx: 1024 } as const;
const dirs =
  OUT && existsSync(OUT)
    ? readdirSync(OUT)
        .filter((d) => d.startsWith('kapi-'))
        .sort()
    : [];

describe.skipIf(!OUT)('CV2-16g G1a doors through the worker and gate', () => {
  it('has the 15 assets (hand L only; the right swing is mirrored at render)', () => {
    expect(dirs.length).toBe(15);
  });
  for (const id of dirs) {
    it(
      id,
      async () => {
        const bytes = readFileSync(resolve(OUT!, id, `${id}.glb`));
        const receipt = JSON.parse(readFileSync(resolve(OUT!, id, 'receipt.json'), 'utf8'));
        const glazed = id.includes('yarimcam');
        const primary = await inspectModelBuffer(bytes, `${id}.glb`, { names: true });
        expect(
          assetFactsViolations(primary, 'primary', 'opening-bottom-centre', DEFAULT_LIMITS),
        ).toEqual([]);
        expect(primary.triangles).toBeLessThanOrEqual(20_000);

        const outer = measuredOuterSize(primary.bounds);
        // declared dimensions come from the measured bounds, and the receipt says the same
        expect(receipt.measured.outer.width).toBeCloseTo(outer.width, 3);
        expect(receipt.measured.outer.height).toBeCloseTo(outer.height, 3);
        expect(receipt.measured.outer.depth).toBeCloseTo(outer.depth, 3);
        const nominal = receipt.measured.nominal as { width: number; height: number };
        expect(outer.width - nominal.width).toBeLessThanOrEqual(OPENING_MAX_FRAME_M);
        expect(outer.height - nominal.height).toBeLessThanOrEqual(OPENING_MAX_FRAME_M);

        const block = buildOpeningBlock(
          {
            kind: 'door',
            category: 'kapi',
            operation: 'SINGLE_LEAF',
            nominal,
            glazed,
            sillHeight: 0,
          },
          primary,
        );
        const record = {
          source: 'renoda-fixture',
          categorySlug: 'kapi',
          role: 'opening',
          mount: 'wall',
          dimensions: outer,
          primary,
          opening: block,
        } as unknown as CatalogRecord;
        expect(openingBlockViolations(record, 'opening-bottom-centre')).toEqual([]);
        for (const name of block.materialNames)
          expect(webLooksGlass(name)).toBe(isGlassMaterialName(name));
        expect(block.glassMeshes).toEqual(glazed ? ['GlassFrosted'] : []);

        const derived = (await buildMobileDerivative(await readGlb(bytes), MOBILE, bytes.length))
          .buffer;
        const mobile = await inspectModelBuffer(derived, `${id}.mobile.glb`, { names: true });
        expect(
          assetFactsViolations(mobile, 'mobile', 'opening-bottom-centre', DEFAULT_LIMITS, primary),
        ).toEqual([]);
        expect(dimsMatch(boundsSize(mobile), outer, DEFAULT_LIMITS)).toBe(true);
        expect(mobile.maxTexturePx).toBeLessThanOrEqual(1024);
        // the glass survives the derivation: same glass material names, still glass by the gate rule
        expect(mobile.primitiveMaterialNames?.filter(isGlassMaterialName)).toEqual(
          glazed ? ['GlassFrosted'] : [],
        );
        const mdoc = await readGlb(derived);
        const ext = mdoc
          .getRoot()
          .listMaterials()
          .find((m) => m.getName() === 'GlassFrosted');
        if (glazed) {
          expect(ext?.getExtension('KHR_materials_transmission')).toBeTruthy();
          expect(ext?.getExtension('KHR_materials_volume')).toBeTruthy();
        }
        console.log(
          JSON.stringify({
            id,
            bytes: bytes.length,
            tris: primary.triangles,
            maxTex: primary.maxTexturePx,
            outer,
            nominal,
            zMin: primary.bounds.min[2],
            zMax: primary.bounds.max[2],
            mobileBytes: derived.length,
            mobileTris: mobile.triangles,
            mobileTex: mobile.maxTexturePx,
          }),
        );
      },
      60_000,
    );
  }
});
