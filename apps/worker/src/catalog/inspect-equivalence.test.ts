import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildParametricBox } from '../glb.js';
import {
  inspectImageBuffer,
  inspectImageInProcess,
  inspectModelBuffer,
  inspectModelInProcess,
} from './inspect-core.js';

/**
 * CV2-05b-3 review, deviation 1 (the buffer-level extraction in inspect-core.ts): the path-based and the buffer-based
 * measurements must be the same function, and the inspector's strict output (no `format` key) must be unchanged.
 */
let root: string;
let glb: Buffer;
let png: Buffer;
beforeAll(async () => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'cv2-05b3-inspect-'));
  const photo = await sharp({
    create: { width: 640, height: 480, channels: 3, background: '#4488cc' },
  })
    .jpeg()
    .toBuffer();
  glb = await buildParametricBox({ width: 0.8, depth: 0.5, height: 0.9 }, photo);
  png = await sharp({ create: { width: 900, height: 800, channels: 3, background: '#aa5522' } })
    .png()
    .toBuffer();
  writeFileSync(join(root, 'model.glb'), glb);
  writeFileSync(join(root, 'image.png'), png);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('inspect-core: path variant equals buffer variant', () => {
  it('models: identical facts for the same bytes', async () => {
    const byPath = await inspectModelInProcess(root, 'model.glb');
    const byBuffer = await inspectModelBuffer(glb, 'model.glb');
    expect(byBuffer).toEqual(byPath);
    expect(byPath.triangles).toBe(12);
    expect(byPath.maxTexturePx).toBeGreaterThan(0);
  });
  it('images: the path variant has no `format` key (strict inspector output), the buffer variant adds only it', async () => {
    const byPath = await inspectImageInProcess(root, 'image.png', 'catalogue_photo');
    expect(Object.keys(byPath)).not.toContain('format');
    expect(Object.keys(byPath).sort()).toEqual([
      'bytes',
      'height',
      'path',
      'role',
      'sha256',
      'width',
    ]);
    const byBuffer = await inspectImageBuffer(png, 'image.png', 'catalogue_photo');
    expect(byBuffer.format).toBe('png');
    const { format: _format, ...rest } = byBuffer;
    void _format;
    expect(rest).toEqual(byPath);
  });
  it('the read cap behaves the same: the same stable code for an oversize file', async () => {
    const code = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        return (error as Error).message;
      }
      return 'no error';
    };
    const options = { hardReadCap: 1024 };
    expect(await code(() => inspectModelInProcess(root, 'model.glb', options))).toBe(
      'read_cap_exceeded',
    );
    expect(await code(() => inspectModelBuffer(glb, 'model.glb', options))).toBe(
      'read_cap_exceeded',
    );
  });
  it('garbage is refused with the same stable code by both variants', async () => {
    writeFileSync(join(root, 'bad.glb'), Buffer.from('not a glb at all'));
    const code = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        return (error as Error).message;
      }
      return 'no error';
    };
    const a = await code(() => inspectModelInProcess(root, 'bad.glb'));
    expect(a).not.toBe('no error');
    expect(await code(() => inspectModelBuffer(Buffer.from('not a glb at all'), 'bad.glb'))).toBe(
      a,
    );
  });
});
