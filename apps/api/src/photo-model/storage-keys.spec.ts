import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { photoModelOperationId } from './call-limits';
import {
  isSculptOutputKeyOf, parsePhotoModelAgentKey, PHOTO_MODEL_AGENT_KEY_MAX_LENGTH, PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_FILES, PHOTO_MODEL_SCULPT_MAX_BUILD,
  PHOTO_MODEL_SCULPT_OUTPUT_FILES, PHOTO_MODEL_SCULPT_SOURCE_FILES, photoModelCheckTranscriptKey, photoModelPreviewFile, photoModelRoundPrefix, photoModelSculptBuildPrefix, photoModelSculptOutputKey,
  photoModelSculptOutputPrefix, photoModelSculptSourceKey, photoModelTranscriptKey, photoModelVersionScriptKey,
} from './storage-keys';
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

const ROUND = '0198a7c2-2222-7222-8333-444455556666';
const CALL = '0198a7c2-3333-7222-8333-444455556666';
const WRITER = '0198a7c2-4444-7222-8333-444455556666';
const TRY = { build: 3, wait: 'mwdtiha8', tries: 1 };

describe('photo model storage keys of a DETAILED round (OC-17 part S0)', () => {
  const prefix = photoModelRunPrefix(RUN);

  it('everything of a round lies under its run\'s prefix, so the purge takes it', () => {
    const round = photoModelRoundPrefix(RUN, ROUND);
    expect(round).toBe(`${prefix}a/${ROUND}/`);
    expect(photoModelTranscriptKey(RUN, ROUND, 4, { callId: CALL })).toBe(`${round}t-4-${CALL}.json`);
    expect(photoModelTranscriptKey(RUN, ROUND, 5, { toolUseId: 'toolu_01X', writer: WRITER })).toBe(`${round}t-5-rtoolu_01X-${WRITER}.json`);
    expect(photoModelCheckTranscriptKey(RUN, ROUND, 1, 2, { callId: CALL })).toBe(`${round}c1-2-${CALL}.json`);
    expect(photoModelSculptBuildPrefix(RUN, ROUND, 3)).toBe(`${round}b3/`);
    expect(PHOTO_MODEL_SCULPT_SOURCE_FILES.map((file) => photoModelSculptSourceKey(RUN, ROUND, 3, file))).toEqual([`${round}b3/source.py`, `${round}b3/script.forma`]);
    expect(photoModelSculptOutputPrefix(RUN, ROUND, TRY)).toBe(`${round}b3/wmwdtiha8-1/`);
    expect(PHOTO_MODEL_SCULPT_OUTPUT_FILES.map((file) => photoModelSculptOutputKey(RUN, ROUND, TRY, file))).toEqual(
      ['script.forma', 'out.glb', 'front.png', 'left.png', 'iso.png', 'report.json'].map((file) => `${round}b3/wmwdtiha8-1/${file}`));
    expect(PHOTO_MODEL_PREVIEW_VIEWS.map(photoModelPreviewFile)).toEqual(['front.png', 'left.png', 'iso.png']);
    expect(photoModelVersionScriptKey(RUN, 2, 'script.forma')).toBe(`${prefix}2/script.forma`);
    expect(photoModelVersionScriptKey(RUN, 2, 'source.py')).toBe(`${prefix}2/source.py`);
    expect(photoModelSculptOutputKey(OTHER, ROUND, TRY, 'out.glb').startsWith(prefix)).toBe(false);
  });

  it('refuses ids and numbers that are not safe in a key', () => {
    for (const bad of ['', '../x', `${ROUND}/..`, ROUND.toUpperCase(), 'round-1']) {
      expect(() => photoModelRoundPrefix(RUN, bad)).toThrow();
      expect(() => photoModelRoundPrefix(bad, ROUND)).toThrow();
      expect(() => photoModelTranscriptKey(RUN, ROUND, 1, { callId: bad })).toThrow();
      expect(() => photoModelTranscriptKey(RUN, ROUND, 1, { toolUseId: 'toolu_1', writer: bad })).toThrow();
    }
    for (const tool of ['', 'a/b', '..', 'a.json', 'x'.repeat(65)]) expect(() => photoModelTranscriptKey(RUN, ROUND, 1, { toolUseId: tool, writer: WRITER })).toThrow();
    for (const seq of [-1, 1.5, 1000]) expect(() => photoModelTranscriptKey(RUN, ROUND, seq, { callId: CALL })).toThrow();
    for (const check of [0, 10]) expect(() => photoModelCheckTranscriptKey(RUN, ROUND, check, 1, { callId: CALL })).toThrow();
    for (const build of [0, 1.5, PHOTO_MODEL_SCULPT_MAX_BUILD + 1]) expect(() => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, build }, 'out.glb')).toThrow();
    for (const wait of ['', 'a:b', '../x', 'MWDTIHA8']) expect(() => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, wait }, 'out.glb')).toThrow();
    for (const tries of [0, 3]) expect(() => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, tries }, 'out.glb')).toThrow();
    expect(() => photoModelSculptOutputKey(RUN, ROUND, TRY, 'zoom.jpg' as never)).toThrow();
    expect(() => photoModelSculptSourceKey(RUN, ROUND, 1, 'out.glb' as never)).toThrow();
    expect(() => photoModelVersionScriptKey(RUN, 0, 'source.py')).toThrow();
    expect(() => photoModelVersionScriptKey(RUN, 1, 'build.glb' as never)).toThrow();
  });

  it('its validator reads back exactly these forms and nothing else', () => {
    expect(parsePhotoModelAgentKey(photoModelTranscriptKey(RUN, ROUND, 0, { toolUseId: 'start', writer: WRITER }))).toEqual(
      { kind: 'transcript', runId: RUN, roundId: ROUND, seq: 0, after: { toolUseId: 'start', writer: WRITER } });
    expect(parsePhotoModelAgentKey(photoModelTranscriptKey(RUN, ROUND, 4, { callId: CALL }))).toEqual({ kind: 'transcript', runId: RUN, roundId: ROUND, seq: 4, after: { callId: CALL } });
    expect(parsePhotoModelAgentKey(photoModelCheckTranscriptKey(RUN, ROUND, 2, 6, { callId: CALL }))).toEqual({ kind: 'check-transcript', runId: RUN, roundId: ROUND, check: 2, seq: 6, after: { callId: CALL } });
    for (const file of PHOTO_MODEL_SCULPT_SOURCE_FILES) expect(parsePhotoModelAgentKey(photoModelSculptSourceKey(RUN, ROUND, 64, file))).toEqual({ kind: 'sculpt-source', runId: RUN, roundId: ROUND, build: 64, file });
    for (const file of PHOTO_MODEL_SCULPT_OUTPUT_FILES) {
      expect(parsePhotoModelAgentKey(photoModelSculptOutputKey(RUN, ROUND, { ...TRY, build: 64, tries: 2 }, file))).toEqual(
        { kind: 'sculpt-output', runId: RUN, roundId: ROUND, build: 64, wait: TRY.wait, tries: 2, file });
    }
    for (const file of PHOTO_MODEL_SCULPT_FILES) expect(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[file]).toBeGreaterThan(0);
    expect(parsePhotoModelAgentKey(photoModelVersionScriptKey(RUN, 7, 'source.py'))).toEqual({ kind: 'version-script', runId: RUN, n: 7, file: 'source.py' });
    const round = photoModelRoundPrefix(RUN, ROUND);
    for (const bad of [
      `${round}t-4.json`, `${round}t-04-${CALL}.json`, `${round}t-4-${CALL}.json.exe`, `${round}t-4-rtoolu_1.json`, `${round}c0-1-${CALL}.json`, `${round}b0/source.py`, `${round}b65/source.py`,
      `${round}b1/build.glb`, `${round}b1/out.glb`, `${round}b1/report.json`, `${round}b1/../b2/source.py`, `${round}b1/wmwdtiha8-1/top_front.png`, `${round}b1/wmwdtiha8-1/source.py`,
      `${round}b1/wmwdtiha8-3/out.glb`, `${round}b1/wmwdtiha8/out.glb`, `${round}zoom-1-${SHA}.jpg`, `${round}b1/`, `/${round}b1/source.py`, `${prefix}a/b1/source.py`, `${prefix}01/source.py`,
      `${prefix}1/source.PY`, `review/scan-repair/${RUN}/1/source.py`, `evidence/${RUN}/00.jpg`, `${round}b1/source.py${' '.repeat(PHOTO_MODEL_AGENT_KEY_MAX_LENGTH)}`, 7, null,
    ]) expect(parsePhotoModelAgentKey(bad)).toBeNull();
  });

  it('the two validators stay apart: a version\'s proxied read and the worker\'s sha-named write never see a round\'s file', () => {
    const agentKeys = [photoModelTranscriptKey(RUN, ROUND, 1, { callId: CALL }), photoModelCheckTranscriptKey(RUN, ROUND, 1, 1, { toolUseId: 'toolu_1', writer: WRITER }),
      photoModelVersionScriptKey(RUN, 1, 'script.forma'), photoModelVersionScriptKey(RUN, 1, 'source.py'), ...PHOTO_MODEL_SCULPT_SOURCE_FILES.map((file) => photoModelSculptSourceKey(RUN, ROUND, 1, file)),
      ...PHOTO_MODEL_SCULPT_OUTPUT_FILES.map((file) => photoModelSculptOutputKey(RUN, ROUND, TRY, file))];
    for (const key of agentKeys) expect(parsePhotoModelKey(key)).toBeNull();
    for (const key of [photoModelBuildKey(RUN, 1), photoModelGlbKey(RUN, 1, SHA), photoModelRenderKey(RUN, 1, SHA, 'front')]) expect(parsePhotoModelAgentKey(key)).toBeNull();
  });

  it('a job\'s file belongs to exactly one run, round, build, wait and try', () => {
    const owner = { runId: RUN, roundId: ROUND, ...TRY };
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, TRY, 'report.json'), owner, 'report.json')).toBe(true);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, { ...TRY, build: 2 }, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, { ...TRY, tries: 2 }, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, { ...TRY, wait: 'mwdtiha9' }, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(OTHER, ROUND, TRY, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, TRY, 'out.glb'), owner, 'report.json')).toBe(false);
  });
});
