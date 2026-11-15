import { describe, expect, it } from 'vitest';
import {
  PHOTO_MODEL_JOB_OPTIONS, PHOTO_MODEL_QUEUE, PHOTO_MODEL_VIEWS, PHOTO_MODEL_WAIT_NONCE, PHOTO_MODEL_WORKER_DEADLINE_SECONDS, isGlbKeyOf, isPhotoModelJobType, parsePhotoModelKey, parseRenders,
  photoModelBuildKey, photoModelGlbKey, photoModelJobId, photoModelJobSchema, photoModelRenderKey, photoModelRunPrefix,
} from './photo-model.js';
import * as root from './index.js';

const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
const VERSION = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
const SHA = 'a'.repeat(64);
/** A wait's nonce as the API makes it: the wait's deadline in milliseconds, in base 36. */
const WAIT = (1_794_000_000_000n).toString(36);

describe('photo-model job payloads (OC-10a part 3c)', () => {
  it('accepts ids and the try number only', () => {
    expect(photoModelJobSchema.parse({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1 })).toEqual({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1 });
    expect(photoModelJobSchema.parse({ type: 'photo-model-render', versionId: VERSION, tries: 2 })).toEqual({ type: 'photo-model-render', versionId: VERSION, tries: 2 });
  });

  it.each([
    ['a storage key beside the id', { type: 'photo-model-render', versionId: VERSION, tries: 1, glbKey: `review/photo-model/${RUN}/1/build.glb` }],
    ['an evidence key', { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1, evidenceKey: 'evidence/x/00.jpg' }],
    ['a declared size', { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1, declared: { width: 1, depth: 1, height: 1 } }],
    ['an id that is not a UUID', { type: 'photo-model-scan', runId: '../../etc', wait: WAIT, tries: 1 }],
    ['an id with a colon', { type: 'photo-model-render', versionId: `${VERSION.slice(0, 35)}:`, tries: 1 }],
    ['try 0', { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 0 }],
    ['a third try', { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 3 }],
    ['a try that is not a whole number', { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1.5 }],
    ['no try', { type: 'photo-model-scan', runId: RUN, wait: WAIT }],
    ['the other job\'s id field', { type: 'photo-model-scan', versionId: VERSION, wait: WAIT, tries: 1 }],
    ['a scan job without its wait', { type: 'photo-model-scan', runId: RUN, tries: 1 }],
    ['a wait with a colon', { type: 'photo-model-scan', runId: RUN, wait: 'a:b', tries: 1 }],
    ['a wait in upper case', { type: 'photo-model-scan', runId: RUN, wait: 'MH2K7X1A', tries: 1 }],
    ['a wait that is a number', { type: 'photo-model-scan', runId: RUN, wait: 1794000000000, tries: 1 }],
    ['an empty wait', { type: 'photo-model-scan', runId: RUN, wait: '', tries: 1 }],
    ['a wait on a render job (its version is its wait)', { type: 'photo-model-render', versionId: VERSION, wait: WAIT, tries: 1 }],
    ['an asset job', { type: 'process-asset', assetId: 'a', productId: 'p' }],
  ])('refuses %s', (_name, payload) => {
    expect(photoModelJobSchema.safeParse(payload).success).toBe(false);
  });

  it('gives each wait and try its own colon-free job id', () => {
    const scan = photoModelJobId({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1 });
    const render = photoModelJobId({ type: 'photo-model-render', versionId: VERSION, tries: 2 });
    expect(scan).toBe(`pm-scan-${RUN}-${WAIT}-1`);
    expect(render).toBe(`pm-render-${VERSION}-2`);
    expect(`${scan}${render}`).not.toContain(':');
    expect(photoModelJobId({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 2 })).not.toBe(scan);
    // Review minor 3: a run that waits at the scan step a second time starts again at try 1. Without the wait in the id
    // the queue, which still remembers the first job, would drop the second silently.
    const later = (1_794_000_000_000n + 601_000n).toString(36);
    expect(PHOTO_MODEL_WAIT_NONCE.test(later)).toBe(true);
    expect(photoModelJobId({ type: 'photo-model-scan', runId: RUN, wait: later, tries: 1 })).not.toBe(scan);
    expect(() => photoModelJobId({ type: 'photo-model-scan', runId: 'a:b', wait: WAIT, tries: 1 })).toThrow();
  });

  it('tells its two job types from the asset jobs', () => {
    expect(isPhotoModelJobType('photo-model-scan')).toBe(true);
    expect(isPhotoModelJobType('photo-model-render')).toBe(true);
    expect(isPhotoModelJobType('process-asset')).toBe(false);
    expect(isPhotoModelJobType(undefined)).toBe(false);
  });

  it('the render deadline covers one try (Blender\'s limit, the link\'s margin) and one repair job in front; the scan has 600 s', () => {
    expect(PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render).toBe(1500);
    expect(PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render).toBeGreaterThanOrEqual(480 + 120 + 900);
    expect(PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render).toBeGreaterThanOrEqual(2 * 141);
    expect(PHOTO_MODEL_WORKER_DEADLINE_SECONDS.scan).toBe(600);
    expect(PHOTO_MODEL_JOB_OPTIONS.attempts).toBe(2);
  });
});

describe('the root entry', () => {
  it('stays free of the photo-model entry (the offline catalogue inspector bundles index.ts alone)', () => {
    // "photo model" in any spelling; main's matcher has ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS, which is not this entry.
    expect(Object.keys(root).filter((name) => /photo[-_]?model/i.test(name))).toEqual([]);
  });
});

describe('the photo-model queue (owner\'s rule: photo-model jobs and scan conversions do not delay each other)', () => {
  it('is a queue of its own, apart from every queue of the root entry, with a name BullMQ takes', () => {
    expect(PHOTO_MODEL_QUEUE).toBe('photo-model');
    expect([root.ASSET_QUEUE, root.ROOM_CAPTURE_QUEUE, root.ROOM_MATCH_QUEUE]).not.toContain(PHOTO_MODEL_QUEUE);
    expect(PHOTO_MODEL_QUEUE).toMatch(/^[a-z][a-z0-9-]*$/);
  });
  it('leaves the job ids as they were (a job left in the old queue and its re-enqueue name the same try)', () => {
    expect(photoModelJobId({ type: 'photo-model-render', versionId: VERSION, tries: 1 })).toBe(`pm-render-${VERSION}-1`);
    expect(photoModelJobId({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 2 })).toBe(`pm-scan-${RUN}-${WAIT}-2`);
  });
});

describe('photo-model keys (D8)', () => {
  it('builds and parses the three forms under the run\'s prefix', () => {
    expect(photoModelBuildKey(RUN, 3)).toBe(`review/photo-model/${RUN}/3/build.glb`);
    expect(parsePhotoModelKey(photoModelBuildKey(RUN, 3))).toEqual({ kind: 'build', runId: RUN, n: 3 });
    expect(parsePhotoModelKey(photoModelGlbKey(RUN, 3, SHA))).toEqual({ kind: 'glb', runId: RUN, n: 3, sha256: SHA });
    for (const view of PHOTO_MODEL_VIEWS) {
      const key = photoModelRenderKey(RUN, 3, SHA, view);
      expect(key.startsWith(photoModelRunPrefix(RUN))).toBe(true);
      expect(parsePhotoModelKey(key)).toEqual({ kind: 'render', runId: RUN, n: 3, sha256: SHA, view });
    }
  });

  it('refuses everything else', () => {
    for (const key of [`review/photo-model/${RUN}/0/build.glb`, `review/photo-model/${RUN}/1/../2/build.glb`, `review/scan-repair/a/before/${SHA}-front.png`,
      `review/photo-model/${RUN}/1/${SHA}-bottom.png`, `review/photo-model/${RUN}/1/model-${SHA}.glb.bak`, `evidence/${RUN}/00.jpg`, 7, null]) {
      expect(parsePhotoModelKey(key)).toBeNull();
    }
    expect(() => photoModelBuildKey('not-a-uuid', 1)).toThrow();
    expect(() => photoModelGlbKey(RUN, 1, 'abc')).toThrow();
  });

  it('accepts exactly six renders of this run and version, in order, within the cap', () => {
    const renders = PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, 1, SHA, view), bytes: 600_000 }));
    expect(parseRenders(renders, { runId: RUN, n: 1 })).toEqual(renders);
    expect(parseRenders(renders, { runId: RUN, n: 2 })).toBeNull();
    expect(parseRenders(renders.slice(0, 5), { runId: RUN, n: 1 })).toBeNull();
    expect(parseRenders([...renders].reverse(), { runId: RUN, n: 1 })).toBeNull();
    expect(parseRenders(renders.map((render, index) => (index === 0 ? { ...render, bytes: 1_572_865 } : render)), { runId: RUN, n: 1 })).toBeNull();
    expect(isGlbKeyOf(photoModelGlbKey(RUN, 1, SHA), { runId: RUN, n: 1 })).toBe(true);
    expect(isGlbKeyOf(photoModelBuildKey(RUN, 1), { runId: RUN, n: 1 })).toBe(false);
  });
});
