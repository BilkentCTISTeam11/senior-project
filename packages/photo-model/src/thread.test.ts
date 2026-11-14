import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from '@keyif/scene-engine/blueprint';
import { buildPhotoModelGlb } from './build.js';
import { ALL_ON, RICH_DRAFT, fronted, striped } from './fixtures.testutil.js';
import { MAX_PHOTOS, PhotoModelBuildError, photoModelBuildQueue, runPhotoModelBuild } from './run-in-thread.js';

/** The exit codes of the threads a test started, as they ended. */
const ended = () => {
  const exits: number[] = [];
  return { exits, onThreadExit: (code: number) => { exits.push(code); } };
};

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('one build in one worker thread', () => {
  it('returns what the build returns on the calling thread, and leaves the caller\'s photos alone', async () => {
    const photos = [await striped(), await fronted()];
    const before = photos.map(sha);
    const direct = await buildPhotoModelGlb(RICH_DRAFT, SIZE, photos, ALL_ON);
    const thread = ended();
    const threaded = await runPhotoModelBuild({ draft: RICH_DRAFT, size: SIZE, photos, options: ALL_ON }, thread);
    // By the time the caller has its answer the thread is gone.
    expect(thread.exits).toHaveLength(1);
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

  it('has ended its thread before it settles: after a failure, a time limit and an abort alike', async () => {
    const input = { draft: RICH_DRAFT, size: SIZE, photos: [await striped(), await fronted()], options: ALL_ON };
    const failed = ended();
    await expect(runPhotoModelBuild({ ...input, photos: [Buffer.from('not an image'), Buffer.from('nor this')] }, failed)).rejects.toMatchObject({ code: 'FAILED' });
    expect(failed.exits).toHaveLength(1);
    const late = ended();
    await expect(runPhotoModelBuild(input, { ...late, timeoutMs: 1 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(late.exits).toHaveLength(1);
    const stopped = ended();
    const stop = new AbortController();
    const aborted = runPhotoModelBuild(input, { ...stopped, signal: stop.signal });
    stop.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'ABORTED' });
    expect(stopped.exits).toHaveLength(1);
  });

  it('fails as a PhotoModelBuildError, with no thread left, when the thread cannot be started or the input cannot be handed over', async () => {
    const input = { draft: RICH_DRAFT, size: SIZE, photos: [await striped(), await fronted()], options: ALL_ON };
    // An option Node refuses for a thread: the constructor throws, there is no thread to end.
    const refused = ended();
    const unstarted = await runPhotoModelBuild(input, { ...refused, execArgv: ['--expose-gc'] }).catch((error: unknown) => error);
    expect(unstarted).toBeInstanceOf(PhotoModelBuildError);
    expect(unstarted).toMatchObject({ code: 'FAILED', message: expect.stringMatching(/could not be started/) });
    expect(refused.exits).toEqual([]);
    // A draft that holds a function cannot be posted: the thread that was started for it is ended, the timer cleared.
    const posted = ended();
    const started = Date.now();
    const unposted = await runPhotoModelBuild({ ...input, draft: { ...RICH_DRAFT, summary: () => 'not data' } }, { ...posted, timeoutMs: 20_000 }).catch((error: unknown) => error);
    expect(unposted).toBeInstanceOf(PhotoModelBuildError);
    expect(unposted).toMatchObject({ code: 'INPUT', message: expect.stringMatching(/could not be handed/) });
    expect(posted.exits).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(10_000);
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
    expect(queue.waiting).toBe(0);
  });

  it('takes only so many waiting builds, and takes builds again once they are through', async () => {
    const queue = photoModelBuildQueue({ maxWaiting: 2 });
    const input = { draft: BLUEPRINT_EXAMPLE_DRAFT, size: SIZE, photos: [], options: ALL_ON };
    const running = queue.build(input);
    const second = queue.build(input);
    const third = queue.build(input);
    expect(queue.waiting).toBe(2);
    // The running build is not one of the waiting; a fourth is refused at once, without a thread.
    await expect(queue.build(input)).rejects.toMatchObject({ name: 'PhotoModelBuildError', code: 'QUEUE_FULL' });
    expect(queue.waiting).toBe(2);
    expect((await Promise.all([running, second, third])).map((out) => out.report.ok)).toEqual([true, true, true]);
    expect(queue.waiting).toBe(0);
    expect((await queue.build(input)).report.ok).toBe(true);
    // No waiting place at all: one build runs, a second is refused while it does.
    const single = photoModelBuildQueue({ maxWaiting: 0 });
    const only = single.build(input);
    await expect(single.build(input)).rejects.toMatchObject({ code: 'QUEUE_FULL' });
    await only;
    expect((await single.build(input)).report.ok).toBe(true);
  });
});
