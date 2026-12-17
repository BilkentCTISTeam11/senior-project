/**
 * Writes apps/mobile/src/__tests__/__fixtures__/skeleton-cabinet.glb: the GLB the skeleton route returns for the synthetic
 * cabinet (fitToGlb of its fit). Run: pnpm --filter @keyif/photo-model exec tsx experiments/fixtures/write-cabinet-glb.ts
 * `glb-fixture.test.ts` fails when the output changes, so the phone's GLB reader is always tested on the real output.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cabinetGlb } from '../../src/fit/__fixtures__/cabinet-glb.js';

writeFileSync(resolve(import.meta.dirname, '../../../../apps/mobile/src/__tests__/__fixtures__/skeleton-cabinet.glb'), cabinetGlb());
