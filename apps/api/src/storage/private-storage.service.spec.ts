import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type PrivateS3Options } from '../config/private-storage.config';
import { PrivateObjectExistsError, PrivateStorageDisabledError, PrivateStorageService } from './private-storage.service';
import { StorageService } from './storage.service';

/** M9-1a §4 / §10: the private bucket never gets a public URL, a public cache header, CORS or a policy. */
const OPTIONS: PrivateS3Options = {
  endpoint: 'http://localhost:9000',
  region: 'auto',
  forcePathStyle: true,
  bucket: 'keyif-m9-e2e-private',
  accessKeyId: 'k',
  secretAccessKey: 's',
  production: false,
};

function withSend(service: PrivateStorageService, send: ReturnType<typeof vi.fn>): PrivateStorageService {
  (service as unknown as { client: Pick<S3Client, 'send'> }).client = { send } as unknown as S3Client;
  return service;
}
const missing = Object.assign(new Error('missing'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
const commands = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map(([command]) => (command as object).constructor);

describe('PrivateStorageService', () => {
  beforeAll(() => {
    // The service logs its bucket state; the expected warnings would only clutter the run.
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('has no public-URL method, unlike the asset store', () => {
    const service = new PrivateStorageService(OPTIONS);
    const methods = Object.getOwnPropertyNames(PrivateStorageService.prototype);
    expect(Object.getOwnPropertyNames(StorageService.prototype)).toContain('publicUrlFor');
    expect(methods).not.toContain('publicUrlFor');
    expect(methods.filter((m) => /public|url/i.test(m))).toEqual([]);
    expect('publicUrlFor' in service).toBe(false);
  });

  it('put returns the key (never a URL) and writes a private cache header', async () => {
    const send = vi.fn().mockResolvedValue({});
    const service = withSend(new PrivateStorageService(OPTIONS), send);
    expect(await service.put('models/detector/v1.aar', Buffer.from('x'), 'application/octet-stream', { metadata: { sha256: 'abc' } })).toBe('models/detector/v1.aar');
    const put = send.mock.calls[0]![0] as PutObjectCommand;
    expect(put).toBeInstanceOf(PutObjectCommand);
    expect(put.input).toMatchObject({ Bucket: 'keyif-m9-e2e-private', Key: 'models/detector/v1.aar', CacheControl: 'private, no-store', Metadata: { sha256: 'abc' } });
    expect(put.input.CacheControl).not.toMatch(/public/);
    expect(put.input.IfNoneMatch).toBeUndefined();
  });

  it('a conditional put sends If-None-Match: * and turns a 412 or 409 into PrivateObjectExistsError', async () => {
    const precondition = Object.assign(new Error('precondition'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
    const conflict = Object.assign(new Error('conflict'), { name: 'ConditionalRequestConflict', $metadata: { httpStatusCode: 409 } });
    const send = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(precondition).mockRejectedValueOnce(conflict).mockRejectedValueOnce(new Error('denied'));
    const service = withSend(new PrivateStorageService(OPTIONS), send);
    await service.put('a/b', Buffer.from('x'), 'text/plain', { ifNoneMatch: true });
    expect((send.mock.calls[0]![0] as PutObjectCommand).input.IfNoneMatch).toBe('*');
    await expect(service.put('a/b', Buffer.from('x'), 'text/plain', { ifNoneMatch: true })).rejects.toThrow(PrivateObjectExistsError);
    await expect(service.put('a/b', Buffer.from('x'), 'text/plain', { ifNoneMatch: true })).rejects.toThrow(PrivateObjectExistsError);
    await expect(service.put('a/b', Buffer.from('x'), 'text/plain', { ifNoneMatch: true })).rejects.toThrow('denied');
  });

  it('outside production a missing bucket is created; CORS and a policy are never applied', async () => {
    const send = vi.fn().mockRejectedValueOnce(missing).mockResolvedValue({});
    await withSend(new PrivateStorageService(OPTIONS), send).onModuleInit();
    expect(commands(send)).toEqual([HeadBucketCommand, CreateBucketCommand]);
    expect(commands(send)).not.toContain(PutBucketCorsCommand);
    expect(commands(send)).not.toContain(PutBucketPolicyCommand);
  });

  it('production never creates the bucket and makes no bucket-level call at startup', async () => {
    const send = vi.fn().mockRejectedValue(missing);
    const service = withSend(new PrivateStorageService({ ...OPTIONS, production: true }), send);
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    await expect(service.ensureBucket()).rejects.toThrow('missing');
    expect(commands(send)).toEqual([HeadBucketCommand]);
  });

  it('presigns reads of at most 300 s', async () => {
    const service = new PrivateStorageService(OPTIONS);
    const url = new URL(await service.presignGet('models/detector/v1.aar', 300));
    expect(url.origin + url.pathname).toBe('http://localhost:9000/keyif-m9-e2e-private/models/detector/v1.aar');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    for (const ttl of [0, 301, 3600, 1.5]) await expect(service.presignGet('models/detector/v1.aar', ttl)).rejects.toThrow(RangeError);
    // A given signing date is the link's X-Amz-Date, so the caller knows the exact expiry.
    const signed = new URL(await service.presignGet('models/detector/v1.aar', 300, new Date('2026-10-30T12:00:07.000Z')));
    expect(signed.searchParams.get('X-Amz-Date')).toBe('20261030T120007Z');
  });

  it('head returns null for a missing object and passes size and metadata through; delete sends DeleteObject', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }))
      .mockResolvedValueOnce({ ContentLength: 7, ContentType: 'application/octet-stream', Metadata: { sha256: 'abc' } })
      .mockResolvedValue({});
    const service = withSend(new PrivateStorageService(OPTIONS), send);
    expect(await service.head('a/b')).toBeNull();
    expect(await service.head('a/b')).toEqual({ bytes: 7, contentType: 'application/octet-stream', metadata: { sha256: 'abc' } });
    await service.delete('a/b');
    expect(commands(send)).toEqual([HeadObjectCommand, HeadObjectCommand, DeleteObjectCommand]);
    const denied = withSend(new PrivateStorageService(OPTIONS), vi.fn().mockRejectedValue(new Error('denied')));
    await expect(denied.head('a/b')).rejects.toThrow('denied');
  });

  it('refuses keys that could escape their prefix', async () => {
    const service = withSend(new PrivateStorageService(OPTIONS), vi.fn().mockResolvedValue({}));
    for (const key of ['', '/abs', 'a/../b', 'a//b', './a', 'a/.']) {
      await expect(service.put(key, Buffer.from('x'), 'text/plain')).rejects.toThrow('invalid private object key');
    }
  });

  it('list pages through every key under a prefix that ends in a slash', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Contents: [{ Key: 'u/a/rooms/r/crops/o/0.jpg' }], IsTruncated: true, NextContinuationToken: 't1' })
      .mockResolvedValueOnce({ Contents: [{ Key: 'u/a/rooms/r/crops/o/1.jpg' }], IsTruncated: false });
    const service = withSend(new PrivateStorageService(OPTIONS), send);
    expect(await service.list('u/a/rooms/r/crops/')).toEqual(['u/a/rooms/r/crops/o/0.jpg', 'u/a/rooms/r/crops/o/1.jpg']);
    expect(commands(send)).toEqual([ListObjectsV2Command, ListObjectsV2Command]);
    expect((send.mock.calls[0]![0] as ListObjectsV2Command).input).toMatchObject({ Bucket: OPTIONS.bucket, Prefix: 'u/a/rooms/r/crops/' });
    expect((send.mock.calls[1]![0] as ListObjectsV2Command).input.ContinuationToken).toBe('t1');
    send.mockResolvedValueOnce({ Contents: [{ Key: 'u/a/1' }, { Key: 'u/a/2' }], IsTruncated: false });
    await expect(service.list('u/a/', 1)).rejects.toThrow('more than 1 objects');
    await expect(service.list('u/a/rooms/r/crops')).rejects.toThrow('invalid private prefix');
    await expect(service.list('../x/')).rejects.toThrow('invalid private object key');
  });

  it('is disabled cleanly when the bucket is unset', async () => {
    const service = new PrivateStorageService(null);
    expect(service.enabled).toBe(false);
    expect(service.bucket).toBeNull();
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await expect(service.presignGet('models/detector/v1.aar')).rejects.toThrow(PrivateStorageDisabledError);
    await expect(service.put('a', Buffer.from('x'), 'text/plain')).rejects.toThrow(PrivateStorageDisabledError);
    await expect(service.head('a')).rejects.toThrow(PrivateStorageDisabledError);
    await expect(service.delete('a')).rejects.toThrow(PrivateStorageDisabledError);
    await expect(service.list('a/')).rejects.toThrow(PrivateStorageDisabledError);
  });
});
