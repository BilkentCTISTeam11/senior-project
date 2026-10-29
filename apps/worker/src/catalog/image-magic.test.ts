import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildParametricBox, readGlb, writeGlb } from '../glb.js';
import { inspectImageInProcess, inspectModelInProcess } from './inspect-core.js';
const { decoder, metadata } = vi.hoisted(() => {
  const metadata = vi.fn();
  return { metadata, decoder: vi.fn(() => ({ metadata })) };
});
vi.mock('sharp', () => ({ default: decoder }));
const roots: string[] = [];
const fixture = async () => {
  const root = await mkdtemp('/tmp/cv2-05a-f1-');
  roots.push(root);
  return root;
};
beforeEach(() => {
  vi.clearAllMocks();
  metadata.mockResolvedValue({ format: 'png', width: 800, height: 800 });
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
describe('F1 raster signatures before decoder entry', () => {
  it.each([
    ['jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['png', png],
    ['webp', Buffer.from('RIFF\x04\x00\x00\x00WEBP', 'binary')],
  ])('allows the %s signature through to sharp', async (_format, bytes) => {
    const root = await fixture();
    await writeFile(join(root, 'image'), bytes, { mode: 0o600 });
    await inspectImageInProcess(root, 'image', 'studio_render');
    expect(decoder).toHaveBeenCalledOnce();
    expect(metadata).toHaveBeenCalledOnce();
  });
  it.each([
    ['svg named png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['gif', Buffer.from('GIF89a')],
    ['pdf', Buffer.from('%PDF-1.7')],
    ['truncated png signature', png.subarray(0, 7)],
    ['RIFF without WEBP', Buffer.from('RIFF\x04\x00\x00\x00WAVE', 'binary')],
  ])('rejects %s without calling sharp', async (_format, bytes) => {
    const root = await fixture();
    await writeFile(join(root, 'image.png'), bytes, { mode: 0o600 });
    await expect(inspectImageInProcess(root, 'image.png', 'studio_render')).rejects.toThrow(
      'image_format_unsupported',
    );
    expect(decoder).not.toHaveBeenCalled();
  });
  it('rejects SVG texture bytes even when declared image/png, before sharp', async () => {
    const root = await fixture();
    const doc = await readGlb(await buildParametricBox({ width: 1, height: 1, depth: 1 }));
    const texture = doc
      .createTexture()
      .setImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))
      .setMimeType('image/png');
    doc.getRoot().listMaterials()[0]!.setBaseColorTexture(texture);
    await writeFile(join(root, 'model.glb'), await writeGlb(doc), { mode: 0o600 });
    await expect(inspectModelInProcess(root, 'model.glb')).rejects.toThrow(
      'texture_format_unsupported',
    );
    expect(decoder).not.toHaveBeenCalled();
  });
  it('checks texture bytes rather than trusting the declared MIME', async () => {
    const root = await fixture();
    const doc = await readGlb(await buildParametricBox({ width: 1, height: 1, depth: 1 }));
    const texture = doc.createTexture().setImage(png).setMimeType('image/gif');
    doc.getRoot().listMaterials()[0]!.setBaseColorTexture(texture);
    await writeFile(join(root, 'model.glb'), await writeGlb(doc), { mode: 0o600 });
    await inspectModelInProcess(root, 'model.glb');
    expect(decoder).toHaveBeenCalled();
  });
});
