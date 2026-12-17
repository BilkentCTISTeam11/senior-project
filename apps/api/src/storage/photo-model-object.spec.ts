import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import { photoModelBuildKey, photoModelGlbKey, photoModelRenderKey, photoModelRunPrefix, PHOTO_MODEL_BUILD_MAX_BYTES, PHOTO_MODEL_GLB_MAX_BYTES, PHOTO_MODEL_RENDER_MAX_BYTES } from '../photo-model/storage-keys';
import { StorageService } from './storage.service';

/**
 * OC-10a part 7 (spec D8): the API's side of a photo-model run's files in the private review bucket: the one write
 * (`build.glb`), the authorised read (a render or the normalised model) and the purge by prefix. The S3 client is stubbed.
 */
const config = { s3: { endpoint: 'http://localhost:9000', region: 'test', bucket: 'public', publicUrl: 'https://cdn.invalid', accessKeyId: 'test', secretAccessKey: 'test', forcePathStyle: true }, corsOrigins: [] } as unknown as AppConfigService;
const RUN = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const glbOf = (bytes = 64) => Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(Math.max(8, bytes - 4), 1)]);
function pngOf(pad = 64): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(768, 8);
  ihdr.writeUInt32BE(768, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(pad, 7)]);
}
async function* chunks(...parts: Buffer[]) { for (const part of parts) yield part; }

function serviceWith(send: (name: string, input: Record<string, unknown>) => unknown) {
  const service = new StorageService(config);
  const spy = vi.spyOn(service.client, 'send').mockImplementation((async (command: { constructor: { name: string }; input: Record<string, unknown> }) => send(command.constructor.name, command.input)) as never);
  return { service, spy };
}

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('putPhotoModelBuild', () => {
  it('writes build.glb of the run and version into the private review bucket, never cached, and names its own key', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const { service, spy } = serviceWith(() => ({}));
    const glb = glbOf();
    await service.putPhotoModelBuild(RUN, 3, glb);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ input: { Bucket: 'private-review', Key: photoModelBuildKey(RUN, 3), ContentType: 'model/gltf-binary', CacheControl: 'private, no-store' } });
  });

  it('refuses, before any storage call: no review bucket, the public bucket, bytes that are no GLB, too many bytes, a run id that is no UUID', async () => {
    const { service, spy } = serviceWith(() => { throw new Error('must not be called'); });
    vi.stubEnv('S3_REVIEW_BUCKET', '');
    await expect(service.putPhotoModelBuild(RUN, 1, glbOf())).rejects.toMatchObject({ code: 'REVIEW_STORAGE_UNAVAILABLE' });
    vi.stubEnv('S3_REVIEW_BUCKET', 'public');
    await expect(service.putPhotoModelBuild(RUN, 1, glbOf())).rejects.toMatchObject({ code: 'REVIEW_STORAGE_UNAVAILABLE' });
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    await expect(service.putPhotoModelBuild(RUN, 1, Buffer.from('not a model at all'))).rejects.toMatchObject({ code: 'REVIEW_OBJECT_NOT_GLB' });
    await expect(service.putPhotoModelBuild(RUN, 1, glbOf(PHOTO_MODEL_BUILD_MAX_BYTES + 1))).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TOO_LARGE' });
    await expect(service.putPhotoModelBuild('../other', 1, glbOf())).rejects.toThrow(/UUID/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('a storage fault names no bucket and no key', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const { service } = serviceWith(() => { throw new Error(`AccessDenied: private-review/${photoModelBuildKey(RUN, 1)}`); });
    const error = await service.putPhotoModelBuild(RUN, 1, glbOf()).catch((e: Error) => e);
    expect(error).toMatchObject({ code: 'REVIEW_OBJECT_UNREADABLE' });
    expect((error as Error).message).not.toMatch(/private-review|photo-model/);
  });
});

describe('getPhotoModelObject', () => {
  it('reads a render and the normalised model of the authorised version, checked against the hash in the key', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const png = pngOf();
    const glb = glbOf(2048);
    const objects = new Map([[photoModelRenderKey(RUN, 2, sha(png), 'front_left'), png], [photoModelGlbKey(RUN, 2, sha(glb)), glb]]);
    const { service, spy } = serviceWith((_name, input) => ({ ContentLength: objects.get(input.Key as string)!.length, Body: chunks(objects.get(input.Key as string)!) }));
    await expect(service.getPhotoModelObject(photoModelRenderKey(RUN, 2, sha(png), 'front_left'), { runId: RUN, n: 2 })).resolves.toMatchObject({ contentType: 'image/png', data: png });
    await expect(service.getPhotoModelObject(photoModelGlbKey(RUN, 2, sha(glb)), { runId: RUN, n: 2 })).resolves.toMatchObject({ contentType: 'model/gltf-binary', data: glb });
    expect(spy.mock.calls.every((call) => (call[0] as unknown as { input: { Bucket: string } }).input.Bucket === 'private-review')).toBe(true);
  });

  const png = pngOf();
  const invalid: [string, string][] = [
    ['a key of another run', photoModelRenderKey(OTHER, 2, sha(png), 'front')],
    ['a key of another version', photoModelRenderKey(RUN, 3, sha(png), 'front')],
    ['the unnormalised build', photoModelBuildKey(RUN, 2)],
    ['a scan-repair render', `review/scan-repair/${RUN}/before/${sha(png)}-front.png`],
    ['a path that climbs', `review/photo-model/${RUN}/2/../../x.png`],
    ['an evidence key', 'evidence/abc/00.jpg'],
    ['an unknown view', photoModelRenderKey(RUN, 2, sha(png), 'front').replace('-front', '-bottom')],
  ];
  it.each(invalid)('refuses %s before any storage call', async (_name, key) => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const { service, spy } = serviceWith(() => { throw new Error('must not be called'); });
    await expect(service.getPhotoModelObject(key, { runId: RUN, n: 2 })).rejects.toMatchObject({ code: 'REVIEW_KEY_INVALID' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses bytes that do not hash to the key, that are not the declared kind, or that are too many', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const glb = glbOf();
    let body: Buffer = Buffer.from('other bytes');
    const { service } = serviceWith(() => ({ Body: chunks(body) }));
    await expect(service.getPhotoModelObject(photoModelGlbKey(RUN, 1, sha(glb)), { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_OBJECT_MISMATCH' });
    // A PNG stored under a model key, and a model stored under a render key: the hash fits, the kind does not.
    body = png;
    await expect(service.getPhotoModelObject(photoModelGlbKey(RUN, 1, sha(png)), { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_OBJECT_NOT_GLB' });
    body = glb;
    await expect(service.getPhotoModelObject(photoModelRenderKey(RUN, 1, sha(glb), 'left'), { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_OBJECT_NOT_PNG' });
    body = pngOf(PHOTO_MODEL_RENDER_MAX_BYTES);
    await expect(service.getPhotoModelObject(photoModelRenderKey(RUN, 1, sha(body), 'left'), { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TOO_LARGE' });
    const declared = serviceWith(() => ({ ContentLength: PHOTO_MODEL_GLB_MAX_BYTES + 1, Body: chunks(glb) }));
    await expect(declared.service.getPhotoModelObject(photoModelGlbKey(RUN, 1, sha(glb)), { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_OBJECT_TOO_LARGE' });
  });

  it('review minor 12: an object storage says is not there is REVIEW_OBJECT_MISSING (the caller\'s 404), any other fault REVIEW_OBJECT_UNREADABLE (its 503)', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const key = photoModelGlbKey(RUN, 1, 'a'.repeat(64));
    for (const missing of [Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }), Object.assign(new Error('x'), { name: 'Unknown', $metadata: { httpStatusCode: 404 } })]) {
      const { service } = serviceWith(() => { throw missing; });
      const error = await service.getPhotoModelObject(key, { runId: RUN, n: 1 }).catch((e: Error) => e);
      expect(error).toMatchObject({ code: 'REVIEW_OBJECT_MISSING' });
      expect((error as Error).message).not.toMatch(/private-review|photo-model|does not exist/);
    }
    for (const fault of [Object.assign(new Error('AccessDenied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }), new Error('socket hang up')]) {
      const { service } = serviceWith(() => { throw fault; });
      await expect(service.getPhotoModelObject(key, { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_OBJECT_UNREADABLE' });
    }
  });

  it('without a review bucket nothing is read', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', '');
    const { service, spy } = serviceWith(() => { throw new Error('must not be called'); });
    await expect(service.getPhotoModelObject(photoModelGlbKey(RUN, 1, 'a'.repeat(64)), { runId: RUN, n: 1 })).rejects.toMatchObject({ code: 'REVIEW_STORAGE_UNAVAILABLE' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('deletePhotoModelRun', () => {
  it('deletes every object under the run\'s prefix, page by page, and nothing else', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const prefix = photoModelRunPrefix(RUN);
    const deleted: string[] = [];
    const listed: Record<string, unknown>[] = [];
    const { service } = serviceWith((name, input) => {
      if (name === 'ListObjectsV2Command') {
        listed.push(input);
        return input.ContinuationToken
          ? { Contents: [{ Key: `${prefix}2/build.glb` }], IsTruncated: false }
          // A key outside the prefix in a listing (a storage that ignores the prefix) is left alone.
          : { Contents: [{ Key: `${prefix}1/build.glb` }, { Key: `review/photo-model/${OTHER}/1/build.glb` }], IsTruncated: true, NextContinuationToken: 't' };
      }
      deleted.push(input.Key as string);
      return {};
    });
    await expect(service.deletePhotoModelRun(RUN)).resolves.toBe(2);
    expect(listed.every((input) => input.Bucket === 'private-review' && input.Prefix === prefix)).toBe(true);
    expect(deleted).toEqual([`${prefix}1/build.glb`, `${prefix}2/build.glb`]);
  });

  it('a failed delete throws, so the run is not marked purged; no review bucket throws too', async () => {
    vi.stubEnv('S3_REVIEW_BUCKET', 'private-review');
    const { service } = serviceWith((name) => {
      if (name === 'ListObjectsV2Command') return { Contents: [{ Key: `${photoModelRunPrefix(RUN)}1/build.glb` }] };
      throw new Error('SlowDown');
    });
    await expect(service.deletePhotoModelRun(RUN)).rejects.toMatchObject({ code: 'REVIEW_OBJECT_UNREADABLE' });
    vi.stubEnv('S3_REVIEW_BUCKET', '');
    await expect(service.deletePhotoModelRun(RUN)).rejects.toMatchObject({ code: 'REVIEW_STORAGE_UNAVAILABLE' });
    await expect(service.deletePhotoModelRun('not-a-run')).rejects.toThrow();
  });
});
