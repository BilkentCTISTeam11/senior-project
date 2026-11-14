import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from '@keyif/scene-engine/blueprint';
import { buildPhotoModelGlb } from './build.js';
import { ALL_ON, RICH_DRAFT, fronted, striped } from './fixtures.testutil.js';
import { MAX_PHOTOS, PhotoModelBuildError, photoModelBuildQueue, runPhotoModelBuild } from './run-in-thread.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('one build in one worker thread', () => {
  it('returns what the build returns on the calling thread, and leaves the caller\'s photos alone', async () => {
    const photos = [await striped(), await fronted()];
    const before = photos.map(sha);
    const direct = await buildPhotoModelGlb(RICH_DRAFT, SIZE, photos, ALL_ON);
    const threaded = await runPhotoModelBuild({ draft: RICH_DRAFT, size: SIZE, photos, options: ALL_ON });
    expect(sha(threaded.glb!)).toBe(sha(direct.glb!));
    expect({ ...threaded.report, ms: null }).toEqual({ ...direct.report, ms: null });
    expect(threaded.blueprint).toEqual(direct.blueprint);
    expect(photos.map(sha)).toEqual(before);
  });

  it('answers for a draft that cannot be built, and fails with the build\'s error when the build throws', async () => {
    const bad = await runPhotoModelBuild({ draft: { ...BLUEPRINT_EXAMPLE_DRAFT, materials: [] }, size: SIZE, photos: [], options: ALL_ON });
    expect(bad).toMatchObject({ glb: null, report: { ok: false } });
    // Bytes that are not an image: the decoder throws inside the thread.
    const garbage = runPhotoModelBuild({ draft: RICH_DRAFT, size: SIZE, photos: [Buffer.from('not an image'), Buffer.from('nor this')], options: ALL_ON });
    await expect(garbage).rejects.toMatchObject({ name: 'PhotoModelBuildError', code: 'FAILED' });
  });

  it('ends a build at its time limit, on an abort, and refuses input over the limits', async () => {
    const input = { draft: RICH_DRAFT, size: SIZE, photos: [await striped(), await fronted()], options: ALL_ON };
    await expect(runPhotoModelBuild(input, { timeoutMs: 1 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    const stop = new AbortController();
    const aborted = runPhotoModelBuild(input, { signal: stop.signal });
    stop.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'ABORTED' });
    await expect(runPhotoModelBuild({ ...input, photos: Array.from({ length: MAX_PHOTOS + 1 }, () => input.photos[0]!) })).rejects.toMatchObject({ code: 'INPUT' });
    await expect(runPhotoModelBuild(input, { entry: '/nonexistent/thread.js', execArgv: [] })).rejects.toBeInstanceOf(PhotoModelBuildError);
  });

  it('runs one build at a time in a queue, and a failed build does not stop the next', async () => {
    const queue = photoModelBuildQueue();
    const photos = [await striped(), await fronted()];
    const order: string[] = [];
    const first = queue.build({ draft: RICH_DRAFT, size: SIZE, photos: [Buffer.from('not an image'), photos[1]!], options: ALL_ON }).then(
      () => order.push('first ok'),
      () => order.push('first failed'),
    );
    const second = queue.build({ draft: RICH_DRAFT, size: SIZE, photos, options: ALL_ON }).then(() => order.push('second ok'));
    await Promise.all([first, second]);
    expect(order).toEqual(['first failed', 'second ok']);
  });
});
