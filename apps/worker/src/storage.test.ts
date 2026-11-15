import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('./config.js', () => ({ config: { S3_BUCKET: 'public', S3_ENDPOINT: 'https://s3.test', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', ASSET_PUBLIC_URL: 'https://cdn.test' } }));
vi.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = send; }, PutObjectCommand: class { constructor(readonly input: unknown) {} }, GetObjectCommand: class { constructor(readonly input: unknown) {} } }));
import { createHash } from 'node:crypto';
import { getObjectCapped, getPhotoModelBuild, putPhotoModelObject, putReviewObject } from './storage.js';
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
});
