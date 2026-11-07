import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('./config.js', () => ({ config: { S3_BUCKET: 'public', S3_ENDPOINT: 'https://s3.test', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test', ASSET_PUBLIC_URL: 'https://cdn.test' } }));
vi.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = send; }, PutObjectCommand: class { constructor(readonly input: unknown) {} }, GetObjectCommand: class {} }));
import { putReviewObject } from './storage.js';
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
