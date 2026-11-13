import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import { repairReviewMetadata } from '../assets/vendor-assets.controller';
import { isReviewObjectKey, reviewManifestEntries, REVIEW_VIEWS } from './review-keys';
import { pngSize, REVIEW_OBJECT_MAX_BYTES, StorageService } from './storage.service';

/**
 * OC-08 08b-1: the review render read of the judge (`getReviewObject`) and the one key and manifest check it shares with the
 * presign and with `repairReviewMetadata`. The S3 client is stubbed: nothing leaves the process.
 */
const signed = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'signed'));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: signed }));

const config = { s3: { endpoint: 'http://localhost:9000', region: 'test', bucket: 'public', publicUrl: 'https://cdn.invalid', accessKeyId: 'test', secretAccessKey: 'test', forcePathStyle: true }, corsOrigins: [] } as unknown as AppConfigService;
const ASSET = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';

/** A small but real PNG header (signature, IHDR with the given size) and some bytes after it. */
function pngOf(width: number, height: number, pad = 64): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(pad, 7)]);
}
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const keyOf = (data: Buffer, view = 'front', phase = 'before', asset = ASSET) => `review/scan-repair/${asset}/${phase}/${sha(data)}-${view}.png`;
async function* chunks(...parts: Buffer[]) { for (const part of parts) yield part; }

function serviceWith(send: (input: Record<string, unknown>, options: { abortSignal?: AbortSignal }) => unknown) {
  const service = new StorageService(config);
  const spy = vi.spyOn(service.client, 'send').mockImplementation((async (command: { input: Record<string, unknown> }, options: { abortSignal?: AbortSignal }) => send(command.input, options ?? {})) as never);
  return { service, spy };
}

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); vi.useRealTimers(); });

describe('one review key check for the presign and the read', () => {
  const good = keyOf(pngOf(256, 256));
  const bad = [
    'products/raw.glb', 'review/scan-repair/../../secret', good.replace('-front', '-unknown'), good.replace('/before/', '/middle/'),
    good.replace('review/', 'reviews/'), good.replace('.png', '.jpg'), `${good}?x=1`, good.replace(/[a-f0-9]{64}/, 'a'.repeat(63)), `/${good}`,
  ];

  it.each(bad)('refuses %s in both, before any storage call', async (key) => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    expect(isReviewObjectKey(key)).toBe(false);
    const { service, spy } = serviceWith(() => { throw new Error('must not be called'); });
    await expect(service.presignReviewGet(key)).rejects.toMatchObject({ code: 'REVIEW_KEY_INVALID' });
    await expect(service.getReviewObject(key, 'a'.repeat(64))).rejects.toMatchObject({ code: 'REVIEW_KEY_INVALID' });
    expect(signed).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([['unset', ''], ['the public bucket', 'public']])('a review bucket that is %s: both refuse, and nothing counts as configured', async (_name, bucket) => {
    vi.stubEnv('S3_REVIEW_BUCKET', bucket);
    const { service, spy } = serviceWith(() => { throw new Error('must not be called'); });
    expect(service.reviewStorageConfigured).toBe(false);
    await expect(service.presignReviewGet(good)).rejects.toMatchObject({ code: 'REVIEW_STORAGE_UNAVAILABLE' });
    await expect(service.getReviewObject(good, good.split('/')[4]!.slice(0, 64))).rejects.toMatchObject({ code: 'REVIEW_STORAGE_UNAVAILABLE' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('a manifest entry whose key is not of the layout is not presigned and not handed to the judge', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const entries = REVIEW_VIEWS.map((view) => {
      const hash = 'b'.repeat(64);
      return { view, sha256: hash, width: 256, height: 256, contentType: 'image/png', objectKey: `review/scan-repair/${ASSET}/before/${hash}-${view}.png` };
    });
    const manifest = { schemaVersion: 1, phase: 'before', assetId: ASSET, inputHash: 'c'.repeat(64), entries };
    const ok = { id: ASSET, repairSourceAssetId: null, repairMetadata: { before: manifest } };
    expect(reviewManifestEntries(ok, 'before')?.map((entry) => entry.view)).toEqual([...REVIEW_VIEWS]);
    // An asset id outside the key alphabet makes a key the presign and the read refuse: the manifest is refused as a whole.
    const odd = 'asset_with_underscore';
    const oddEntries = entries.map((entry) => ({ ...entry, objectKey: `review/scan-repair/${odd}/before/${entry.sha256}-${entry.view}.png` }));
    const refused = { id: odd, repairSourceAssetId: null, repairMetadata: { before: { ...manifest, assetId: odd, entries: oddEntries } } };
    expect(reviewManifestEntries(refused, 'before')).toBeNull();
    const storage = { presignReviewGet: vi.fn(async () => 'url') };
    expect((await repairReviewMetadata(refused, storage))?.previews).toEqual({});
    expect(storage.presignReviewGet).not.toHaveBeenCalled();
    // A size other than 256 (the production render size) is not a manifest either.
    const resized = { ...ok, repairMetadata: { before: { ...manifest, entries: entries.map((entry) => ({ ...entry, width: 512, height: 512 })) } } };
    expect(reviewManifestEntries(resized, 'before')).toBeNull();
    // A child's before manifest belongs to its root.
    const child = { id: '0192f3a4-5b6c-7d8e-9f01-23456789abce', repairSourceAssetId: ASSET, repairMetadata: { before: manifest } };
    expect(reviewManifestEntries(child, 'before')).toHaveLength(6);
  });
});

describe('StorageService.getReviewObject', () => {
  it('reads one render from the private bucket, checks its sha and returns the PNG header size', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf(256, 256);
    const { service, spy } = serviceWith(() => ({ ContentLength: png.length, Body: chunks(png.subarray(0, 10), png.subarray(10)) }));
    const object = await service.getReviewObject(keyOf(png), sha(png));
    expect(object).toEqual({ data: png, width: 256, height: 256 });
    expect(spy.mock.calls[0]![0]).toMatchObject({ input: { Bucket: 'private-review', Key: keyOf(png) } });
  });

  it('refuses a sha that is not the one the key names', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf(256, 256);
    const { service, spy } = serviceWith(() => ({ Body: chunks(png) }));
    await expect(service.getReviewObject(keyOf(png), 'd'.repeat(64))).rejects.toMatchObject({ code: 'REVIEW_KEY_INVALID' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses bytes that do not hash to the manifest sha', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf(256, 256);
    const other = pngOf(256, 256, 65);
    const { service } = serviceWith(() => ({ Body: chunks(other) }));
    await expect(service.getReviewObject(keyOf(png), sha(png))).rejects.toMatchObject({ code: 'REVIEW_OBJECT_MISMATCH' });
  });

  it('refuses an object declared over 512 kB without reading it, and one that streams over 512 kB without a length', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf(256, 256);
    const read = vi.fn();
    const declared = serviceWith(() => ({ ContentLength: REVIEW_OBJECT_MAX_BYTES + 1, Body: { async *[Symbol.asyncIterator]() { read(); yield png; } } }));
    await expect(declared.service.getReviewObject(keyOf(png), sha(png))).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TOO_LARGE' });
    expect(read).not.toHaveBeenCalled();
    const big = Buffer.alloc(200 * 1024, 1);
    const streamed = serviceWith(() => ({ Body: chunks(png, big, big, big) }));
    await expect(streamed.service.getReviewObject(keyOf(png), sha(png))).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TOO_LARGE' });
    // Exactly at the cap is allowed through to the sha check.
    const atCap = Buffer.concat([png, Buffer.alloc(REVIEW_OBJECT_MAX_BYTES - png.length, 2)]);
    const exact = serviceWith(() => ({ Body: chunks(atCap) }));
    await expect(exact.service.getReviewObject(keyOf(atCap), sha(atCap))).resolves.toMatchObject({ width: 256 });
  });

  it('times out a request that never answers and a body that stalls, aborting the request', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf(256, 256);
    const signals: AbortSignal[] = [];
    const silent = serviceWith((_input, options) => { signals.push(options.abortSignal!); return new Promise(() => undefined); });
    await expect(silent.service.getReviewObject(keyOf(png), sha(png), 30)).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TIMEOUT' });
    expect(signals[0]?.aborted).toBe(true);
    const stalled = serviceWith(() => ({ Body: { async *[Symbol.asyncIterator]() { yield png.subarray(0, 8); await new Promise(() => undefined); } } }));
    await expect(stalled.service.getReviewObject(keyOf(png), sha(png), 30)).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TIMEOUT' });
  });

  it('never surfaces an SDK error (its message may name the bucket or the key)', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf(256, 256);
    const { service } = serviceWith(() => { throw new Error(`NoSuchKey private-review/${keyOf(png)}`); });
    const error = (await service.getReviewObject(keyOf(png), sha(png)).catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ code: 'REVIEW_OBJECT_UNREADABLE' });
    expect(error.message).not.toContain('private-review');
  });

  it('refuses bytes that are not a PNG, and reads the size from the header only', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 3)]);
    const { service } = serviceWith(() => ({ Body: chunks(jpeg) }));
    await expect(service.getReviewObject(keyOf(jpeg), sha(jpeg))).rejects.toMatchObject({ code: 'REVIEW_OBJECT_NOT_PNG' });
    expect(pngSize(pngOf(512, 300))).toEqual({ width: 512, height: 300 });
    expect(pngSize(pngOf(0, 300))).toBeNull();
    const notIhdr = pngOf(256, 256);
    notIhdr.write('IDAT', 12, 'ascii');
    expect(pngSize(notIhdr)).toBeNull();
  });
});
