import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageService } from './storage.service';
import type { AppConfigService } from '../config/app-config.service';

const signed = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'signed'));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: signed }));
const config = { s3: { endpoint: 'http://localhost:9000', region: 'test', bucket: 'public', publicUrl: 'https://cdn.invalid', accessKeyId: 'test', secretAccessKey: 'test', forcePathStyle: true }, corsOrigins: [], assetCorsOrigins: [] } as unknown as AppConfigService;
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

describe('M9-3W purge helpers', () => {
  const make = (send: (cmd: { input: Record<string, unknown> }) => unknown) => {
    const service = new StorageService(config);
    vi.spyOn(service.client, 'send').mockImplementation((async (cmd: { input: Record<string, unknown> }) => send(cmd)) as never);
    return service;
  };
  it('listKeys pages through every result and only accepts a prefix that ends in a slash', async () => {
    const calls: unknown[] = [];
    const service = make((cmd) => {
      calls.push(cmd.input.ContinuationToken);
      return cmd.input.ContinuationToken ? { Contents: [{ Key: 'gen/b/2.glb' }], IsTruncated: false } : { Contents: [{ Key: 'gen/b/1.glb' }], IsTruncated: true, NextContinuationToken: 't1' };
    });
    expect(await service.listKeys('gen/b/')).toEqual(['gen/b/1.glb', 'gen/b/2.glb']);
    expect(calls).toEqual([undefined, 't1']);
    for (const bad of ['gen/b', '/gen/b/', 'gen/../b/', '']) await expect(service.listKeys(bad)).rejects.toThrow('invalid prefix');
  });
  it('deleteStrict throws a storage failure (delete swallows it)', async () => {
    const service = make(() => { throw new Error('down'); });
    await expect(service.deleteStrict('gen/a/b.glb')).rejects.toThrow('down');
    await expect(service.delete('gen/a/b.glb')).resolves.toBeUndefined();
  });
});

describe('subdomains P3b: the bucket CORS rule', () => {
  it('writes the asset origins (ASSET_CORS_ORIGINS, or CORS_ORIGINS while unset), not the API list', async () => {
    const origins = ['https://renoda.app', 'https://m.renoda.app', 'https://partner.renoda.app', 'https://admin.renoda.app'];
    const service = new StorageService({ ...config, corsOrigins: ['https://renoda.app'], assetCorsOrigins: origins } as unknown as AppConfigService);
    const sent: { constructor: { name: string }; input: Record<string, unknown> }[] = [];
    vi.spyOn(service.client, 'send').mockImplementation((async (cmd: (typeof sent)[number]) => {
      sent.push(cmd);
      return {};
    }) as never);
    await service.onModuleInit();
    const cors = sent.find((c) => c.constructor.name === 'PutBucketCorsCommand');
    expect(cors?.input).toMatchObject({
      Bucket: 'public',
      CORSConfiguration: { CORSRules: [{ AllowedOrigins: origins, AllowedMethods: ['GET', 'HEAD'] }] },
    });
  });
});
