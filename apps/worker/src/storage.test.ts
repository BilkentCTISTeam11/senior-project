import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('./config.js', () => ({ config: { S3_BUCKET: 'public', S3_ENDPOINT: 'https://s3.test', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', ASSET_PUBLIC_URL: 'https://cdn.test' } }));
vi.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = send; }, PutObjectCommand: class { constructor(readonly input: unknown) {} }, GetObjectCommand: class { constructor(readonly input: unknown) {} } }));
import { createHash } from 'node:crypto';
import { photoModelBuildKey, photoModelSculptOutputKey, photoModelSculptSourceKey, photoModelTranscriptKey } from '@keyif/jobs/photo-model';
import { getObjectCapped, getPhotoModelBuild, getSculptSource, putPhotoModelObject, putReviewObject, putSculptOutput, reviewBucket } from './storage.js';
const key = `review/scan-repair/asset/before/${'a'.repeat(64)}-front.png`;
beforeEach(() => { send.mockReset(); });
afterEach(() => vi.unstubAllEnvs());
describe('private scan previews', () => {
  it.each([undefined, 'public'])('fails closed for unsafe bucket %s', async value => {
    vi.stubEnv('S3_REVIEW_BUCKET', value);
    await expect(putReviewObject(key, Buffer.from('png'), 'image/png')).rejects.toThrow('Private review');
    expect(send).not.toHaveBeenCalled();
  });
  it('uses exclusively configured private bucket without returning public URL', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    await expect(putReviewObject(key, Buffer.from('png'), 'image/png')).resolves.toBeUndefined();
    expect(send.mock.calls[0]?.[0].input).toMatchObject({ Bucket: 'private-review', Key: key, CacheControl: 'private, max-age=31536000, immutable' });
  });
  it('the public asset bucket and a blank value count as not configured; spaces around the name do not', () => {
    for (const [value, bucket] of [['public', undefined], ['  ', undefined], [' private-review ', 'private-review']] as const) {
      vi.stubEnv('S3_REVIEW_BUCKET', value);
      expect(reviewBucket()).toBe(bucket);
    }
  });
  it('refuses paths outside controlled review prefix', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    await expect(putReviewObject('products/public.png', Buffer.from('png'), 'image/png')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('photo-model objects (OC-10a part 3c, D8)', () => {
  const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
  const body = Buffer.from('normalised glb');
  const sha = createHash('sha256').update(body).digest('hex');
  const glbKey = `review/photo-model/${RUN}/1/model-${sha}.glb`;
  const pngKey = `review/photo-model/${RUN}/1/${sha}-front.png`;
  const buildKey = `review/photo-model/${RUN}/1/build.glb`;
  const answer = (bytes: Buffer, length = bytes.length) => ({ ContentLength: length, Body: { transformToByteArray: async () => new Uint8Array(bytes), destroy: vi.fn() } });

  it('writes a normalised GLB and a render privately, under the name of their bytes', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    await putPhotoModelObject(glbKey, body);
    await putPhotoModelObject(pngKey, body);
    expect(send.mock.calls[0]?.[0].input).toMatchObject({ Bucket: 'private-review', Key: glbKey, ContentType: 'model/gltf-binary', CacheControl: 'private, no-store' });
    expect(send.mock.calls[1]?.[0].input).toMatchObject({ Bucket: 'private-review', Key: pngKey, ContentType: 'image/png' });
  });
  it.each([
    ['the build key (the API\'s object)', buildKey, body],
    ['a key that names other bytes', `review/photo-model/${RUN}/1/model-${'a'.repeat(64)}.glb`, body],
    ['a scan-repair key', key, body],
    ['a key outside the review prefix', `products/p/${sha}.glb`, body],
    ['an evidence key', 'evidence/set/00.jpg', body],
  ])('refuses to write %s', async (_name, target, bytes) => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    await expect(putPhotoModelObject(target, bytes)).rejects.toThrow('refused');
    expect(send).not.toHaveBeenCalled();
  });
  it('refuses a render over its cap and a GLB over its cap', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = Buffer.alloc(1_572_865, 1);
    await expect(putPhotoModelObject(`review/photo-model/${RUN}/1/${createHash('sha256').update(png).digest('hex')}-left.png`, png)).rejects.toThrow('size');
    const glb = Buffer.alloc(6 * 1024 * 1024 + 1, 1);
    await expect(putPhotoModelObject(`review/photo-model/${RUN}/1/model-${createHash('sha256').update(glb).digest('hex')}.glb`, glb)).rejects.toThrow('size');
    expect(send).not.toHaveBeenCalled();
  });
  it.each([undefined, 'public'])('fails closed without a private bucket (%s)', async value => {
    vi.stubEnv('S3_REVIEW_BUCKET', value);
    await expect(putPhotoModelObject(glbKey, body)).rejects.toThrow('not configured');
    await expect(getPhotoModelBuild(buildKey, 100)).rejects.toThrow('not configured');
    expect(send).not.toHaveBeenCalled();
  });
  it('reads only a build key from the review bucket, capped', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    send.mockResolvedValueOnce(answer(body));
    expect(await getPhotoModelBuild(buildKey, 100)).toEqual(body);
    expect(send.mock.calls[0]?.[0].input).toEqual({ Bucket: 'private-review', Key: buildKey });
    for (const other of [glbKey, pngKey, key, 'evidence/set/00.jpg', `review/photo-model/${RUN}/1/../2/build.glb`]) {
      await expect(getPhotoModelBuild(other, 100)).rejects.toThrow('refused');
    }
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('says MISSING and TOO_LARGE instead of throwing, and throws every other fault', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    send.mockRejectedValueOnce(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }));
    expect(await getPhotoModelBuild(buildKey, 100)).toBe('MISSING');
    const large = answer(body, 101);
    send.mockResolvedValueOnce(large);
    expect(await getPhotoModelBuild(buildKey, 100)).toBe('TOO_LARGE');
    expect(large.Body.destroy).toHaveBeenCalled();
    // A length the header did not state is still held to the cap.
    send.mockResolvedValueOnce({ Body: { transformToByteArray: async () => new Uint8Array(101) } });
    expect(await getObjectCapped('products/p/raw/scan.glb', 100)).toBe('TOO_LARGE');
    send.mockRejectedValueOnce(Object.assign(new Error('slow down'), { name: 'SlowDown', $metadata: { httpStatusCode: 503 } }));
    await expect(getObjectCapped('products/p/raw/scan.glb', 100)).rejects.toThrow('slow down');
    send.mockResolvedValueOnce(answer(body));
    expect(await getObjectCapped('products/p/raw/scan.glb', 100)).toEqual(body);
    expect(send.mock.calls.at(-1)?.[0].input).toEqual({ Bucket: 'public', Key: 'products/p/raw/scan.glb' });
  });
  it('review M2: a 404 that is not "no such key" (a wrong bucket) is thrown, never read as a missing file', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const noBucket = () => Object.assign(new Error('The specified bucket does not exist'), { name: 'NoSuchBucket', Code: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } });
    send.mockRejectedValueOnce(noBucket());
    await expect(getPhotoModelBuild(buildKey, 100)).rejects.toMatchObject({ name: 'NoSuchBucket' });
    send.mockRejectedValueOnce(noBucket());
    await expect(getObjectCapped('products/p/raw/scan.glb', 100)).rejects.toMatchObject({ name: 'NoSuchBucket' });
    // A bare 404 without a code says nothing about the key either.
    send.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }));
    await expect(getPhotoModelBuild(buildKey, 100)).rejects.toThrow('Not Found');
    // The key's own answer, by name or by code.
    send.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'S3ServiceException', Code: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }));
    expect(await getPhotoModelBuild(buildKey, 100)).toBe('MISSING');
  });
  it('review minor 6: the body is counted while it streams; over the cap the stream is closed and the rest is not downloaded', async () => {
    const chunk = Buffer.alloc(40, 7);
    let produced = 0;
    const destroy = vi.fn();
    const stream = { destroy, async *[Symbol.asyncIterator]() { for (let i = 0; i < 1000; i++) { produced += 1; yield chunk; } } };
    // The header states no length (or lies): only the count stops it.
    send.mockResolvedValueOnce({ Body: stream });
    expect(await getObjectCapped('products/p/raw/scan.glb', 100)).toBe('TOO_LARGE');
    expect(produced).toBe(3);
    expect(destroy).toHaveBeenCalledOnce();
    // Within the cap the chunks come back as one buffer.
    send.mockResolvedValueOnce({ Body: { async *[Symbol.asyncIterator]() { yield Buffer.from('ab'); yield Buffer.from('cd'); } } });
    expect(await getObjectCapped('products/p/raw/scan.glb', 100)).toEqual(Buffer.from('abcd'));
    // Exactly at the cap is taken.
    send.mockResolvedValueOnce({ Body: { async *[Symbol.asyncIterator]() { yield Buffer.alloc(100, 1); } } });
    expect(await getObjectCapped('products/p/raw/scan.glb', 100)).toHaveLength(100);
  });
  it('review minor 6: an abort during the body read closes the stream and is thrown as the caller\'s stop', async () => {
    const stop = new AbortController();
    const reason = new Error('row deadline');
    const destroy = vi.fn();
    let produced = 0;
    const stream = { destroy, async *[Symbol.asyncIterator]() {
      for (;;) { produced += 1; if (produced === 2) stop.abort(reason); yield Buffer.alloc(10, 1); await new Promise((resolve) => setTimeout(resolve, 1)); }
    } };
    send.mockResolvedValueOnce({ Body: stream });
    await expect(getObjectCapped('products/p/raw/scan.glb', 1_000_000, stop.signal)).rejects.toBe(reason);
    expect(destroy).toHaveBeenCalled();
    expect(produced).toBeLessThanOrEqual(3);
    // A stream that fails for its own reason is thrown as that.
    send.mockResolvedValueOnce({ Body: { async *[Symbol.asyncIterator]() { yield Buffer.from('a'); throw new Error('socket hang up'); } } });
    await expect(getObjectCapped('products/p/raw/scan.glb', 100)).rejects.toThrow('socket hang up');
  });
});

describe('sculpt objects (OC-17 part B1)', () => {
  const RUN_ID = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
  const ROUND_ID = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
  const attempt = { build: 2, wait: 'mh2k7x1a', tries: 1 };
  const source = photoModelSculptSourceKey(RUN_ID, ROUND_ID, 2, 'source.py');
  const output = photoModelSculptOutputKey(RUN_ID, ROUND_ID, attempt, 'report.json');
  beforeEach(() => { vi.stubEnv('S3_REVIEW_BUCKET', 'private-review'); });

  it('reads only a build source, from the private bucket, capped by its name', async () => {
    send.mockResolvedValueOnce({ ContentLength: 64 * 1024 + 1, Body: { destroy: vi.fn() } });
    expect(await getSculptSource(source)).toBe('TOO_LARGE');
    expect(send.mock.calls[0]?.[0].input).toEqual({ Bucket: 'private-review', Key: source });
    for (const key of [output, photoModelBuildKey(RUN_ID, 1), photoModelTranscriptKey(RUN_ID, ROUND_ID, 0, { callId: RUN_ID }), `${source}/../x`, 'products/p/raw/x.glb']) {
      await expect(getSculptSource(key)).rejects.toThrow('refused');
    }
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('writes only into a try\'s own directory, within the file\'s cap, private and uncached', async () => {
    await putSculptOutput(output, Buffer.from('{}'));
    expect(send.mock.calls[0]?.[0].input).toMatchObject({ Bucket: 'private-review', Key: output, ContentType: 'application/json', CacheControl: 'private, no-store' });
    for (const key of [source, photoModelBuildKey(RUN_ID, 1), `${output}x`, output.replace('/b2/', '/b2/../b3/'), 'report.json']) {
      await expect(putSculptOutput(key, Buffer.from('{}'))).rejects.toThrow('refused');
    }
    await expect(putSculptOutput(output, Buffer.alloc(256 * 1024 + 1))).rejects.toThrow('size');
    await expect(putSculptOutput(output, Buffer.alloc(0))).rejects.toThrow('size');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
