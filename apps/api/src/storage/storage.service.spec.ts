import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageService } from './storage.service';
import type { AppConfigService } from '../config/app-config.service';

const signed = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'signed'));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: signed }));
const config = { s3: { endpoint: 'http://localhost:9000', region: 'test', bucket: 'public', publicUrl: 'https://cdn.invalid', accessKeyId: 'test', secretAccessKey: 'test', forcePathStyle: true }, corsOrigins: [] } as unknown as AppConfigService;
const key = `review/scan-repair/asset/before/${'a'.repeat(64)}-front.png`;
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
describe('AI-08 private preview signing', () => {
  it.each(['', 'public'])('fails closed for missing/public review bucket %s', async bucket => {
    vi.stubEnv('S3_REVIEW_BUCKET', bucket);
    await expect(new StorageService(config).presignReviewGet(key)).rejects.toThrow('Private review storage');
    expect(signed).not.toHaveBeenCalled();
  });
  it('uses only the explicit private bucket and clamps expiry to 300s', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    expect(await new StorageService(config).presignReviewGet(key, 900)).toBe('signed');
    expect(signed.mock.calls[0]?.[1]).toMatchObject({ input: { Bucket: 'private-review', Key: key } });
    expect(signed.mock.calls[0]?.[2]).toEqual({ expiresIn: 300 });
  });
  it.each(['products/raw.glb', 'review/scan-repair/../../secret', key.replace('-front', '-unknown')])('rejects unsafe key %s', async invalid => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    await expect(new StorageService(config).presignReviewGet(invalid)).rejects.toThrow();
    expect(signed).not.toHaveBeenCalled();
  });
});
