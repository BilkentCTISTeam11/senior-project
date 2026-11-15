import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { photoModelOperationId } from './call-limits';
import {
  isGlbKeyOf, parsePhotoModelKey, parseRenders, PHOTO_MODEL_RENDER_MAX_BYTES, PHOTO_MODEL_RUN_ID, PHOTO_MODEL_VIEWS, photoModelBuildKey, photoModelGlbKey,
  photoModelRenderKey, photoModelRunPrefix,
} from './storage-keys';

const RUN = '0198a7c2-1111-7222-8333-444455556666';
const OTHER = '0198a7c2-9999-7222-8333-444455556666';
const SHA = 'ab'.repeat(32);

describe('photo model storage keys (spec D8)', () => {
  it('everything of a run lies under its prefix', () => {
    const prefix = photoModelRunPrefix(RUN);
    expect(prefix).toBe(`review/photo-model/${RUN}/`);
    expect(photoModelBuildKey(RUN, 3)).toBe(`${prefix}3/build.glb`);
    expect(photoModelGlbKey(RUN, 3, SHA)).toBe(`${prefix}3/model-${SHA}.glb`);
    expect(photoModelRenderKey(RUN, 3, SHA, 'top_front')).toBe(`${prefix}3/${SHA}-top_front.png`);
    // One run's prefix is never the start of another's.
    expect(photoModelBuildKey(OTHER, 1).startsWith(prefix)).toBe(false);
  });

  it('a run id is a UUID: safe in a key and in the ledger operation of its calls', () => {
    expect(PHOTO_MODEL_RUN_ID.test(RUN)).toBe(true);
    expect(photoModelOperationId(RUN)).toBe(`pm-${RUN}`);
    for (const bad of ['', '../x', `${RUN}/..`, RUN.toUpperCase(), 'run-1']) {
      expect(() => photoModelRunPrefix(bad)).toThrow();
      expect(() => photoModelBuildKey(bad, 1)).toThrow();
    }
    for (const n of [0, -1, 1.5, 10_000]) expect(() => photoModelBuildKey(RUN, n)).toThrow();
    expect(() => photoModelGlbKey(RUN, 1, 'abc')).toThrow();
    expect(() => photoModelRenderKey(RUN, 1, SHA, 'back' as never)).toThrow();
  });

  it('the validator reads back exactly the three forms and nothing else', () => {
    expect(parsePhotoModelKey(photoModelBuildKey(RUN, 12))).toEqual({ kind: 'build', runId: RUN, n: 12 });
    expect(parsePhotoModelKey(photoModelGlbKey(RUN, 1, SHA))).toEqual({ kind: 'glb', runId: RUN, n: 1, sha256: SHA });
    for (const view of PHOTO_MODEL_VIEWS) expect(parsePhotoModelKey(photoModelRenderKey(RUN, 2, SHA, view))).toEqual({ kind: 'render', runId: RUN, n: 2, sha256: SHA, view });
    for (const bad of [
      `review/scan-repair/${RUN}/1/build.glb`, `review/photo-model/${RUN}/01/build.glb`, `review/photo-model/${RUN}/1/../2/build.glb`,
      `review/photo-model/${RUN}/1/model-${SHA}.GLB`, `review/photo-model/${RUN}/1/${SHA}-back.png`, `review/photo-model/${RUN}/1/${SHA}-front.png.exe`,
      `/review/photo-model/${RUN}/1/build.glb`, `review/photo-model/${RUN}/1/`, `evidence/${RUN}/00.jpg`, 7, null, `review/photo-model/${'a'.repeat(36)}/1/build.glb`,
    ]) expect(parsePhotoModelKey(bad)).toBeNull();
  });

  it('the views are the six of @keyif/photo-model, in its order', () => {
    const source = readFileSync(join(__dirname, '../../../../packages/photo-model/src/views.ts'), 'utf8');
    const list = /VIEW_NAMES = \[([^\]]+)\]/.exec(source)![1]!.split(',').map((name) => name.trim().replace(/'/g, ''));
    expect(list).toEqual([...PHOTO_MODEL_VIEWS]);
  });

  it('a version\'s renders are its own six views in order, within the byte cap', () => {
    const version = { runId: RUN, n: 2 };
    const renders = PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, 2, SHA, view), bytes: 400_000 }));
    expect(parseRenders(renders, version)).toEqual(renders);
    expect(parseRenders(renders.slice(0, 5), version)).toBeNull();
    expect(parseRenders([...renders].reverse(), version)).toBeNull();
    expect(parseRenders(renders, { runId: RUN, n: 3 })).toBeNull();
    expect(parseRenders(renders, { runId: OTHER, n: 2 })).toBeNull();
    expect(parseRenders(renders.map((render, index) => (index === 0 ? { ...render, bytes: PHOTO_MODEL_RENDER_MAX_BYTES + 1 } : render)), version)).toBeNull();
    expect(parseRenders(renders.map((render, index) => (index === 0 ? { ...render, key: `evidence/${RUN}/00.jpg` } : render)), version)).toBeNull();
    expect(parseRenders(renders.map((render, index) => (index === 1 ? { ...render, view: 'front' } : render)), version)).toBeNull();
    expect(isGlbKeyOf(photoModelGlbKey(RUN, 2, SHA), version)).toBe(true);
    expect(isGlbKeyOf(photoModelGlbKey(RUN, 3, SHA), version)).toBe(false);
    expect(isGlbKeyOf(photoModelBuildKey(RUN, 2), version)).toBe(false);
  });
});
