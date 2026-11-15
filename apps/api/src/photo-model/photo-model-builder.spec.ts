import { PhotoModelBuildError } from '@keyif/photo-model';
import { beforeAll, describe, expect, it } from 'vitest';
import { EXAMPLE_DRAFT, EXAMPLE_SIZE, testPhoto } from './__fixtures__/runner-fakes';
import { runPhotoModelChecks, ThreadedPhotoModelBuilder } from './photo-model-builder';
import { PHOTO_MODEL_BUILD_OPTIONS } from './photo-model.runner';

/** OC-10a part 7 (spec D1): the build and the checks of a version run in threads of their own, never on the API's event loop. */
describe('ThreadedPhotoModelBuilder', () => {
  let photos: Buffer[];
  const builder = new ThreadedPhotoModelBuilder();
  beforeAll(async () => { photos = [await testPhoto('#e9e4da'), await testPhoto('#b0a090'), await testPhoto('#404040')]; });

  it('builds a draft and checks the result while the event loop keeps turning; the caller\'s photos and GLB stay whole', async () => {
    let turns = 0;
    const timer = setInterval(() => { turns++; }, 1);
    const output = await builder.build({ draft: EXAMPLE_DRAFT, size: EXAMPLE_SIZE, photos, options: PHOTO_MODEL_BUILD_OPTIONS });
    expect(output.report.ok).toBe(true);
    const bytes = output.glb!.byteLength;
    const table = await builder.check({ output, size: EXAMPLE_SIZE, photos, scan: null, framePresent: false, connections: null, validation: null });
    clearInterval(timer);
    expect(turns).toBeGreaterThan(0);
    expect(table.rows.map((row) => row.code)).toEqual(expect.arrayContaining(['SIZE_UNCHECKED', 'PARTS_INTERSECT', 'PART_FLOATS', 'DETAIL_UNCHECKED', 'GLB_VALIDATION']));
    expect(['GOOD', 'NEEDS_WORK', 'RESHOOT']).toContain(table.band);
    // The thread got copies: what the caller holds was not handed over.
    expect(output.glb!.byteLength).toBe(bytes);
    expect(photos.every((photo) => photo.byteLength > 0)).toBe(true);
  }, 60_000);

  it('the checks end with their thread: at the time limit, on abort, and for an input that cannot be read', async () => {
    const output = await builder.build({ draft: EXAMPLE_DRAFT, size: EXAMPLE_SIZE, photos, options: PHOTO_MODEL_BUILD_OPTIONS });
    const input = { output, size: EXAMPLE_SIZE, photos, scan: null, framePresent: false, connections: null, validation: null };
    await expect(runPhotoModelChecks(input, { timeoutMs: 1 })).rejects.toMatchObject({ name: 'PhotoModelBuildError', code: 'TIMEOUT' });
    const stop = new AbortController();
    const aborted = runPhotoModelChecks(input, { signal: stop.signal });
    stop.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'ABORTED' });
    stop.abort();
    await expect(runPhotoModelChecks(input, { signal: stop.signal })).rejects.toBeInstanceOf(PhotoModelBuildError);
    await expect(runPhotoModelChecks({ ...input, output: { ...output, report: null as never } })).rejects.toMatchObject({ code: 'FAILED' });
  }, 60_000);
});
