import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EXTTextureWebP } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from './config.js';
import { glbToUsdz } from './convert.js';
import { computeBounds, normalizeGlb, readGlb, writeGlb } from './glb.js';

const run = promisify(execFile);
const inspection = `
import sys, zipfile, json
from pxr import Usd, UsdGeom
path = sys.argv[sys.argv.index('--') + 1]
with zipfile.ZipFile(path) as archive:
    names = archive.namelist()
stage = Usd.Stage.Open(path)
bounds = UsdGeom.BBoxCache(Usd.TimeCode.Default(), ['default', 'render']).ComputeWorldBound(stage.GetPseudoRoot()).ComputeAlignedRange()
print('KEYIF_USDZ_IT ' + json.dumps(dict(entries=names, upAxis=str(UsdGeom.GetStageUpAxis(stage)), metersPerUnit=UsdGeom.GetStageMetersPerUnit(stage), min=list(bounds.GetMin()), max=list(bounds.GetMax()))))
`;

describe.skipIf(process.env.KEYIF_BLENDER_IT !== '1')('real local Blender USDZ (no DB/storage writes)', () => {
  let directory: string;
  const original = { mode: config.BLENDER_MODE, tmp: config.WORKER_TMP_DIR };
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'keyif-usdz-it-'));
    config.BLENDER_MODE = 'local'; config.WORKER_TMP_DIR = directory;
    await writeFile(join(directory, 'inspect.py'), inspection);
  });
  afterAll(async () => {
    config.BLENDER_MODE = original.mode; config.WORKER_TMP_DIR = original.tmp;
    await rm(directory, { recursive: true, force: true });
  });
  it.each(['png', 'webp'] as const)('exports a %s-textured seed as Y-up, metre-scale USDZ with PNG/JPEG only', async (format) => {
    // Repo seed models are untextured. Attach a deterministic checker texture to the real sofa seed.
    const doc = await normalizeGlb(await readGlb(await readFile(new URL('../../../seed/assets/models/sofa.glb', import.meta.url))));
    const pixels = Buffer.from([255, 64, 32, 255, 32, 128, 255, 255, 32, 128, 255, 255, 255, 64, 32, 255]);
    const encoder = sharp(pixels, { raw: { width: 2, height: 2, channels: 4 } }).resize(32, 32);
    const image = await (format === 'png' ? encoder.png() : encoder.webp()).toBuffer();
    const texture = doc.createTexture('seed-checker').setImage(new Uint8Array(image)).setMimeType(`image/${format}`);
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const primitive of mesh.listPrimitives()) {
        const count = primitive.getAttribute('POSITION')!.getCount();
        const uv = new Float32Array(count * 2);
        for (let vertex = 0; vertex < count; vertex++) { uv[vertex * 2] = vertex % 2; uv[vertex * 2 + 1] = Math.floor(vertex / 2) % 2; }
        primitive.setAttribute('TEXCOORD_0', doc.createAccessor('seed-checker-uv').setType('VEC2').setArray(uv).setBuffer(doc.getRoot().listBuffers()[0]!));
      }
    }
    for (const material of doc.getRoot().listMaterials()) material.setBaseColorTexture(texture);
    if (format === 'webp') doc.createExtension(EXTTextureWebP).setRequired(true);
    const expected = computeBounds(doc);
    const buffer = await glbToUsdz(await writeGlb(doc));
    const path = join(directory, `seed-${format}.usdz`);
    await writeFile(path, buffer);
    const { stdout } = await run('blender', ['--background', '--python', join(directory, 'inspect.py'), '--', path], { timeout: 120_000 });
    const report = JSON.parse(stdout.split('\n').find((line) => line.startsWith('KEYIF_USDZ_IT '))!.slice('KEYIF_USDZ_IT '.length)) as {
      entries: string[]; upAxis: string; metersPerUnit: number; min: number[]; max: number[];
    };
    expect(report.entries[0]).toMatch(/\.usdc$/);
    expect(report.entries.some((entry) => /\.webp$/i.test(entry))).toBe(false);
    const textures = report.entries.filter((entry) => entry !== report.entries[0]);
    expect(textures.length).toBeGreaterThan(0);
    expect(textures.every((entry) => /\.(png|jpe?g)$/i.test(entry))).toBe(true);
    expect(report.upAxis).toBe('Y'); expect(report.metersPerUnit).toBe(1);
    for (let axis = 0; axis < 3; axis++) {
      expect(report.min[axis]).toBeCloseTo(expected.min[axis]!, 5);
      expect(report.max[axis]).toBeCloseTo(expected.max[axis]!, 5);
    }
    console.log(JSON.stringify({ fixture: `sofa seed + ${format} checker`, bytes: buffer.length, ...report }));
  }, 120_000);
});
