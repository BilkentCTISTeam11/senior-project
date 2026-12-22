import { describe, expect, it } from 'vitest';
import {
  PHOTO_MODEL_AGENT_KEY_MAX_LENGTH, PHOTO_MODEL_JOB_TYPES, PHOTO_MODEL_MAX_CHECK, PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_QUEUE, PHOTO_MODEL_SCULPT_DEADLINE_SECONDS, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_FILES, PHOTO_MODEL_SCULPT_OUTPUT_FILES, PHOTO_MODEL_SCULPT_SOURCE_FILES,
  PHOTO_MODEL_SCULPT_REPORT_MAX_FINDINGS, PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS, PHOTO_MODEL_SCULPT_REPORT_MAX_MESSAGE, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES, PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS,
  PHOTO_MODEL_SCULPT_JOB_BUDGET_MS, PHOTO_MODEL_SCULPT_MAX_BUILD, PHOTO_MODEL_SCULPT_QUEUE, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ, PHOTO_MODEL_VIEWS, PHOTO_MODEL_WAIT_NONCE, PHOTO_MODEL_WORKER_MAX_TRIES,
  isPhotoModelJobType, isPhotoModelSculptJobType, isSculptOutputKeyOf, parsePhotoModelAgentKey, parsePhotoModelKey, parsePhotoModelSculptReport, photoModelBuildKey, photoModelCheckTranscriptKey,
  photoModelGlbKey, photoModelJobId, photoModelJobSchema, photoModelPreviewFile, photoModelRenderKey, photoModelRoundPrefix, photoModelRunPrefix, photoModelSculptBuildPrefix, photoModelSculptOutputKey, photoModelSculptOutputPrefix, photoModelSculptSourceKey,
  photoModelSculptJobId, photoModelSculptJobSchema, photoModelSculptReportSchema, photoModelTranscriptKey, photoModelVersionScriptKey, PHOTO_MODEL_SCULPT_MODES, PHOTO_MODEL_SCULPT_PRELUDES,
  type PhotoModelSculptJob, type PhotoModelSculptReport,
} from './photo-model.js';
import * as root from './index.js';

const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
const ROUND = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
const OTHER = '5c0e2b9a-1d3f-4e6a-8b7c-9d0e1f2a3b4c';
const CALL = '019b1e5a-7c3d-7e2f-9a4b-6c8d0e1f2a3b';
const SHA = 'a'.repeat(64);
const WAIT_MS = 1_794_000_000_000;
const WAIT = WAIT_MS.toString(36);
const JOB: PhotoModelSculptJob = { type: 'photo-model-sculpt', runId: RUN, roundId: ROUND, build: 1, wait: WAIT, waitMs: WAIT_MS, tries: 1, language: 'python' };

describe('the photo-model-sculpt job (OC-17 part S0)', () => {
  it('accepts ids, the build number, the wait (twice), the try and the language only', () => {
    expect(photoModelSculptJobSchema.parse(JOB)).toEqual(JOB);
    expect(photoModelSculptJobSchema.parse({ ...JOB, build: PHOTO_MODEL_SCULPT_MAX_BUILD, tries: 2, language: 'forma' })).toMatchObject({ build: 64, tries: 2, language: 'forma' });
  });

  it.each([
    ['the code beside the ids', { ...JOB, code: 'print(1)' }],
    ['a storage key', { ...JOB, sourceKey: `review/photo-model/${RUN}/a/${ROUND}/b1/source.py` }],
    ['a run id that is not a UUID', { ...JOB, runId: '../../etc' }],
    ['a round id that is not a UUID', { ...JOB, roundId: `${ROUND.slice(0, 35)}:` }],
    ['no round id', { ...JOB, roundId: undefined }],
    ['build 0', { ...JOB, build: 0 }],
    ['a build past the bound', { ...JOB, build: PHOTO_MODEL_SCULPT_MAX_BUILD + 1 }],
    ['a build that is not a whole number', { ...JOB, build: 1.5 }],
    ['a build as text', { ...JOB, build: '1' }],
    ['no build', { ...JOB, build: undefined }],
    ['try 0', { ...JOB, tries: 0 }],
    ['a third try', { ...JOB, tries: 3 }],
    ['an unknown language', { ...JOB, language: 'javascript' }],
    ['no language', { ...JOB, language: undefined }],
    ['no wait', { ...JOB, wait: undefined }],
    ['a wait with a colon', { ...JOB, wait: 'a:b' }],
    ['a wait in upper case', { ...JOB, wait: WAIT.toUpperCase() }],
    ['no waitMs', { ...JOB, waitMs: undefined }],
    ['a waitMs as text (a bigint does not survive JSON)', { ...JOB, waitMs: String(WAIT_MS) }],
    ['a waitMs that is not a whole number', { ...JOB, waitMs: WAIT_MS + 0.5 }],
    ['a waitMs of 0', { ...JOB, wait: '0', waitMs: 0 }],
    ['a waitMs past the safe integers', { ...JOB, wait: (2 ** 60).toString(36), waitMs: 2 ** 60 }],
    ['a wait that is not this waitMs (the previous build\'s nonce)', { ...JOB, wait: (WAIT_MS - 181_000).toString(36) }],
    ['a scan job', { type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1 }],
    ['another type with the same fields', { ...JOB, type: 'photo-model-render' }],
    ['an unknown mode', { ...JOB, mode: 'clay' }],
    ['a mode in upper case', { ...JOB, mode: 'PLAN' }],
    ['a null mode', { ...JOB, mode: null }],
    ['an unknown prelude', { ...JOB, prelude: 'p3' }],
    ['a prelude in upper case', { ...JOB, prelude: 'P1' }],
    ['a null prelude', { ...JOB, prelude: null }],
    ['a prelude given as its text', { ...JOB, prelude: 'def bar(): pass' }],
  ])('refuses %s', (_name, payload) => {
    expect(photoModelSculptJobSchema.safeParse(payload).success).toBe(false);
  });

  it('OC-27 step 2: takes one optional mode, plan; a payload without it parses to exactly itself (no key added)', () => {
    expect(PHOTO_MODEL_SCULPT_MODES).toEqual(['plan']);
    const parsed = photoModelSculptJobSchema.parse(JOB);
    expect(Object.keys(parsed)).not.toContain('mode');
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(JOB));
    expect(photoModelSculptJobSchema.parse({ ...JOB, mode: 'plan' })).toEqual({ ...JOB, mode: 'plan' });
    // The mode does not name another job: one wait and try is one job, whatever the mode.
    expect(photoModelSculptJobId({ ...JOB, mode: 'plan' })).toBe(photoModelSculptJobId(JOB));
  });

  it('OC-27 §5.0c B: takes one optional prelude id (p1; p2 since §5.0f) beside the mode; a payload without it parses to exactly itself', () => {
    expect(PHOTO_MODEL_SCULPT_PRELUDES).toEqual(['p1', 'p2']);
    const plan = { ...JOB, mode: 'plan' as const };
    expect(JSON.stringify(photoModelSculptJobSchema.parse(plan))).toBe(JSON.stringify(plan));
    expect(Object.keys(photoModelSculptJobSchema.parse(plan))).not.toContain('prelude');
    expect(photoModelSculptJobSchema.parse({ ...plan, prelude: 'p1' })).toEqual({ ...plan, prelude: 'p1' });
    expect(photoModelSculptJobSchema.parse({ ...plan, prelude: 'p2' })).toEqual({ ...plan, prelude: 'p2' });
    // The prelude does not name another job either.
    expect(photoModelSculptJobId({ ...plan, prelude: 'p1' })).toBe(photoModelSculptJobId(JOB));
  });

  it('gives each wait and try its own colon-free id, the same every time', () => {
    const first = photoModelSculptJobId(JOB);
    expect(first).toBe(`pm-sculpt-${RUN}-${WAIT}-1`);
    expect(photoModelSculptJobId({ ...JOB })).toBe(first);
    expect(photoModelJobId(JOB)).toBe(first);
    expect(first).not.toContain(':');
    // The re-enqueue of the same wait is a new job.
    expect(photoModelJobId({ ...JOB, tries: 2 })).toBe(`pm-sculpt-${RUN}-${WAIT}-2`);
    // Build k+1 waits anew (`waitForWorker` starts again at try 1): a new deadline, so a new nonce and a new id.
    const laterMs = WAIT_MS + 181_000;
    const later = photoModelJobId({ ...JOB, build: 2, wait: laterMs.toString(36), waitMs: laterMs });
    expect(PHOTO_MODEL_WAIT_NONCE.test(laterMs.toString(36))).toBe(true);
    expect(later).not.toBe(first);
    // The build number is not in the id: the wait alone names the job. (A build re-enqueued after a lease loss keeps
    // its number and gets a new wait, so it is a new job through its wait as well.)
    expect(photoModelJobId({ ...JOB, wait: laterMs.toString(36), waitMs: laterMs })).toBe(later);
    expect(photoModelJobId({ ...JOB, runId: OTHER })).not.toBe(first);
    // The id is the wait's, not the payload's other fields': a doubled enqueue of one try is refused by the queue.
    expect(photoModelJobId({ ...JOB, language: 'forma' })).toBe(first);
    expect(() => photoModelJobId({ ...JOB, runId: 'a:b' })).toThrow();
    expect(() => photoModelJobId({ ...JOB, wait: 'zz' })).toThrow();
    expect(() => photoModelSculptJobId({ ...JOB, build: 0 })).toThrow();
  });

  it('is not one of the photo-model queue\'s two jobs, and has a queue of its own', () => {
    expect(PHOTO_MODEL_JOB_TYPES).toEqual(['photo-model-scan', 'photo-model-render']);
    expect(isPhotoModelJobType('photo-model-sculpt')).toBe(false);
    expect(photoModelJobSchema.safeParse(JOB).success).toBe(false);
    expect(isPhotoModelSculptJobType('photo-model-sculpt')).toBe(true);
    expect(isPhotoModelSculptJobType('photo-model-scan')).toBe(false);
    expect(isPhotoModelSculptJobType(undefined)).toBe(false);
    expect(PHOTO_MODEL_SCULPT_QUEUE).toBe('photo-model-sculpt');
    expect([root.ASSET_QUEUE, root.ROOM_CAPTURE_QUEUE, root.ROOM_MATCH_QUEUE, PHOTO_MODEL_QUEUE]).not.toContain(PHOTO_MODEL_SCULPT_QUEUE);
    expect(PHOTO_MODEL_SCULPT_QUEUE).toMatch(/^[a-z][a-z0-9-]*$/);
  });

  it('leaves the two existing jobs and their ids as they were', () => {
    expect(photoModelJobId({ type: 'photo-model-scan', runId: RUN, wait: WAIT, tries: 1 })).toBe(`pm-scan-${RUN}-${WAIT}-1`);
    expect(photoModelJobId({ type: 'photo-model-render', versionId: ROUND, tries: 2 })).toBe(`pm-render-${ROUND}-2`);
    expect(PHOTO_MODEL_WORKER_MAX_TRIES).toBe(2);
  });

  it('the deadline holds one job budget and 30 s in the queue', () => {
    expect(PHOTO_MODEL_SCULPT_DEADLINE_SECONDS).toBe(180);
    expect(PHOTO_MODEL_SCULPT_JOB_BUDGET_MS).toBe(150_000);
    expect(PHOTO_MODEL_SCULPT_DEADLINE_SECONDS * 1000).toBeGreaterThanOrEqual(PHOTO_MODEL_SCULPT_JOB_BUDGET_MS + 30_000);
  });
});

const PART = { name: 'top', material: 'walnut_gloss', tris: 1200, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: 7_200_000, bboxMin: [-400, 0, 430], bboxMax: [400, 500, 450] };
const BUILT: PhotoModelSculptReport = {
  v: 1, build: 3, wait: WAIT, tries: 1, language: 'python', status: 'BUILT',
  steps: { python: { exit: 0, killed: null, ms: 140 }, eval: { exit: 0, killed: null, ms: 55 }, union: { exit: 0, killed: null, ms: 42 } },
  message: null,
  parts: [PART as PhotoModelSculptReport['parts'][number], { ...PART, name: 'apron_front', tris: 606 } as PhotoModelSculptReport['parts'][number]],
  materials: ['walnut_gloss', 'champagne'],
  tris: 1806,
  bounds: { min: [-400, 0, 0], max: [400, 500, 450] },
  union: 'MERGED',
  merged: [{ keep: 'apron_front', members: ['apron_front', 'apron_right', 'apron_back', 'apron_left'] }],
  findings: [{ code: 'NEAR_GAP', part: 'foot', severity: 'warning' }],
  notes: ['WT=ok NM=0'],
  previews: [{ view: 'front', bytes: 48_211 }, { view: 'left', bytes: 39_870 }, { view: 'iso', bytes: 61_004 }],
  scriptBytes: 4096, glbBytes: 91_332, ms: 2310,
};
const FAILED: PhotoModelSculptReport = {
  v: 1, build: 2, wait: WAIT, tries: 2, language: 'forma', status: 'EVAL_FAILED', steps: { eval: { exit: 1, killed: null, ms: 12 } },
  message: 'line 7: invariant violation', parts: [], materials: [], tris: 0, bounds: null, union: 'NONE', merged: [], findings: [], notes: [], previews: [],
  scriptBytes: 2048, glbBytes: null, ms: 40,
};

describe('a build\'s report.json (OC-17 part S0)', () => {
  it('accepts a built model and a failed build', () => {
    expect(photoModelSculptReportSchema.parse(BUILT)).toEqual(BUILT);
    expect(photoModelSculptReportSchema.parse(FAILED)).toEqual(FAILED);
    // A preview that did not fit the job's budget is left out; a program that printed nothing has no script.
    expect(photoModelSculptReportSchema.safeParse({ ...BUILT, previews: [BUILT.previews[0], BUILT.previews[2]] }).success).toBe(true);
    expect(photoModelSculptReportSchema.safeParse({ ...BUILT, previews: [] }).success).toBe(true);
    expect(photoModelSculptReportSchema.safeParse({ ...FAILED, language: 'python', status: 'PYTHON_FAILED', steps: { python: { exit: null, killed: 'TIMEOUT', ms: 20_000 } }, scriptBytes: null }).success).toBe(true);
    expect(photoModelSculptReportSchema.safeParse({ ...FAILED, status: 'STRICT_FAILED', steps: { eval: { exit: 3, killed: null, ms: 30 } } }).success).toBe(true);
    expect(photoModelSculptReportSchema.safeParse({ ...FAILED, status: 'TOO_SLOW', steps: { eval: { exit: null, killed: 'TIMEOUT', ms: 45_000 } } }).success).toBe(true);
    expect(photoModelSculptReportSchema.safeParse({ ...BUILT, union: 'KEPT_SEPARATE', merged: [], notes: ['parts a, b (material m) overlap; join them with add() in your script'] }).success).toBe(true);
  });

  it.each([
    ['another version', { ...BUILT, v: 2 }],
    ['an unknown key', { ...BUILT, sourceKey: 'x' }],
    ['a score (plan rule 21)', { ...BUILT, score: 0.9 }],
    ['a score on a part', { ...BUILT, parts: [{ ...PART, score: 1 }] }],
    ['an unknown key on a step', { ...BUILT, steps: { ...BUILT.steps, eval: { exit: 0, killed: null, ms: 1, stdout: 'x' } } }],
    ['an unknown step', { ...BUILT, steps: { ...BUILT.steps, render: { exit: 0, killed: null, ms: 1 } } }],
    ['an unknown status', { ...BUILT, status: 'OK' }],
    ['an unknown kill', { ...FAILED, steps: { eval: { exit: null, killed: 'OOM', ms: 1 } } }],
    ['build 0', { ...BUILT, build: 0 }],
    ['no wait', { ...BUILT, wait: undefined }],
    ['a wait that is not a nonce', { ...BUILT, wait: 'a:b' }],
    ['no try', { ...BUILT, tries: undefined }],
    ['a third try', { ...BUILT, tries: 3 }],
    ['a part name with a control character', { ...BUILT, parts: [{ ...PART, name: 'top\u0001' }] }],
    ['a part name outside ASCII', { ...BUILT, parts: [{ ...PART, name: 'üst' }] }],
    ['more parts than the cap', { ...BUILT, parts: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS + 1 }, () => PART) }],
    ['more merged members than parts', { ...BUILT, merged: [{ keep: 'a', members: Array.from({ length: 100 }, () => 'a') }, { keep: 'b', members: Array.from({ length: 29 }, () => 'b') }] }],
    ['more notes than the cap', { ...BUILT, notes: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES + 1 }, () => 'x') }],
    ['a note past the cap', { ...BUILT, notes: ['x'.repeat(PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE + 1)] }],
    ['a built model without its GLB', { ...BUILT, glbBytes: null }],
    ['a built model without bounds', { ...BUILT, bounds: null }],
    ['a built model without parts', { ...BUILT, parts: [] }],
    ['a built model without its script', { ...BUILT, scriptBytes: null }],
    ['a failed build with a GLB', { ...FAILED, glbBytes: 10 }],
    ['a failed build with a preview', { ...FAILED, previews: [{ view: 'front', bytes: 10 }] }],
    ['a failed build with parts', { ...FAILED, parts: [PART] }],
    ['a python build without its python step', { ...BUILT, steps: { eval: BUILT.steps.eval } }],
    ['a forma build with a python step', { ...FAILED, steps: { ...FAILED.steps, python: { exit: 0, killed: null, ms: 1 } } }],
    ['merged parts without a MERGED union', { ...BUILT, union: 'NONE' }],
    ['a MERGED union without parts', { ...BUILT, merged: [] }],
    ['a merge of one part', { ...BUILT, merged: [{ keep: 'top', members: ['top'] }] }],
    ['a Blender view as a preview', { ...BUILT, previews: [{ view: 'top_front', bytes: 10 }] }],
    ['previews out of order', { ...BUILT, previews: [BUILT.previews[1], BUILT.previews[0]] }],
    ['a preview twice', { ...BUILT, previews: [BUILT.previews[0], BUILT.previews[0]] }],
    ['an empty preview', { ...BUILT, previews: [{ view: 'front', bytes: 0 }] }],
    ['a part name longer than 64', { ...BUILT, parts: [{ ...PART, name: 'x'.repeat(65) }] }],
    ['a bound that is not a number', { ...BUILT, bounds: { min: [0, 0, Number.NaN], max: [1, 1, 1] } }],
    ['a box of two numbers', { ...BUILT, bounds: { min: [0, 0], max: [1, 1, 1] } }],
    ['a message past the cap', { ...FAILED, message: 'x'.repeat(4001) }],
    ['a negative triangle count', { ...BUILT, tris: -1 }],
    ['an unknown prelude', { ...BUILT, prelude: 'p3' }],
    ['a prelude on a forma build', { ...BUILT, language: 'forma', steps: { eval: BUILT.steps.eval }, prelude: 'p1' }],
    ['text', 'report'],
    ['null', null],
  ])('refuses %s', (_name, report) => {
    expect(photoModelSculptReportSchema.safeParse(report).success).toBe(false);
  });

  it('OC-27 §5.0c B: a Python build\'s report may name the prelude it ran with; without one it is as before', () => {
    expect(photoModelSculptReportSchema.parse({ ...BUILT, prelude: 'p1' })).toEqual({ ...BUILT, prelude: 'p1' });
    expect(photoModelSculptReportSchema.parse({ ...BUILT, prelude: 'p2' })).toEqual({ ...BUILT, prelude: 'p2' });
    expect(Object.keys(photoModelSculptReportSchema.parse(BUILT))).not.toContain('prelude');
    expect(parsePhotoModelSculptReport({ ...BUILT, prelude: 'p1' }, { build: 3, wait: WAIT, tries: 1 })).toMatchObject({ prelude: 'p1' });
    // The same report without the key is what an older worker wrote: it reads as before.
    expect(photoModelSculptReportSchema.safeParse({ ...BUILT, language: 'forma', steps: { eval: BUILT.steps.eval } }).success).toBe(true);
  });

  it('is read as the report of exactly the build, wait and try the row answered with', () => {
    const row = { build: 3, wait: WAIT, tries: 1 };
    expect(parsePhotoModelSculptReport(BUILT, row)).toEqual(BUILT);
    // A late report of build k-1 is never taken as build k's.
    expect(parsePhotoModelSculptReport(BUILT, { ...row, build: 4 })).toBeNull();
    // The same build waited for again (a new wait after a lease loss): the earlier wait's report is not its answer.
    expect(parsePhotoModelSculptReport(BUILT, { ...row, wait: (WAIT_MS + 181_000).toString(36) })).toBeNull();
    // A late try 1 that finished after try 2 was enqueued: the row waits for try 2, and try 1's report is refused.
    expect(parsePhotoModelSculptReport(BUILT, { ...row, tries: 2 })).toBeNull();
    expect(parsePhotoModelSculptReport({ ...BUILT, tries: 2 }, { ...row, tries: 2 })).toMatchObject({ tries: 2 });
    expect(parsePhotoModelSculptReport({ ...BUILT, score: 1 }, row)).toBeNull();
    expect(parsePhotoModelSculptReport(JSON.parse(JSON.stringify(FAILED)), { build: 2, wait: WAIT, tries: 2 })).toEqual(FAILED);
  });

  it('the largest report the schema accepts fits the cap of report.json', () => {
    // Every text at its cap in the characters that cost most as JSON: a quote in a name (2 bytes), a control character
    // in free text (6 bytes); every number at its longest.
    const name = '"'.repeat(64);
    const number = -Number.MAX_VALUE;
    const step = { exit: 255, killed: null, ms: 100_000_000 };
    const part = { name, material: name, tris: 100_000_000, watertight: false, nonManifoldEdges: 100_000_000, boundaryEdges: 100_000_000, components: 100_000_000, volume: number,
      bboxMin: [number, number, number], bboxMax: [number, number, number] };
    const largest = {
      v: 1, build: PHOTO_MODEL_SCULPT_MAX_BUILD, wait: 'z'.repeat(16), tries: 2, language: 'python', status: 'BUILT', steps: { python: step, eval: step, union: step },
      message: '\u0001'.repeat(PHOTO_MODEL_SCULPT_REPORT_MAX_MESSAGE),
      parts: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS }, () => part),
      materials: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS }, () => name),
      tris: 100_000_000, bounds: { min: [number, number, number], max: [number, number, number] }, union: 'MERGED',
      merged: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS / 2 }, () => ({ keep: name, members: [name, name] })),
      findings: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_FINDINGS }, () => ({ code: name, part: name, severity: '"'.repeat(32) })),
      notes: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES }, () => '\u0001'.repeat(PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE)),
      previews: PHOTO_MODEL_PREVIEW_VIEWS.map((view) => ({ view, bytes: PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[photoModelPreviewFile(view)] })),
      scriptBytes: PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma'], glbBytes: PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['out.glb'], ms: 100_000_000, prelude: 'p1',
    };
    const parsed = photoModelSculptReportSchema.parse(largest);
    // Pretty-printed as well: the worker may write it either way.
    expect(Buffer.byteLength(JSON.stringify(parsed, null, 1))).toBeLessThan(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['report.json']);
    // One merged group holding every member is no larger than the pairs above.
    const oneGroup = { ...largest, merged: [{ keep: name, members: Array.from({ length: PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS }, () => name) }] };
    expect(Buffer.byteLength(JSON.stringify(photoModelSculptReportSchema.parse(oneGroup), null, 1))).toBeLessThan(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['report.json']);
  });
});

const WRITER = '6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b';
const TRY = { build: 4, wait: WAIT, tries: 1 };

describe('the keys of a DETAILED round (OC-17 part S0)', () => {
  const round = `review/photo-model/${RUN}/a/${ROUND}/`;

  it('builds every form under the run\'s prefix', () => {
    expect(photoModelRoundPrefix(RUN, ROUND)).toBe(round);
    expect(round.startsWith(photoModelRunPrefix(RUN))).toBe(true);
    expect(photoModelTranscriptKey(RUN, ROUND, 0, { toolUseId: 'start', writer: WRITER })).toBe(`${round}t-0-rstart-${WRITER}.json`);
    expect(photoModelTranscriptKey(RUN, ROUND, 7, { callId: CALL })).toBe(`${round}t-7-${CALL}.json`);
    expect(photoModelTranscriptKey(RUN, ROUND, 8, { toolUseId: 'toolu_01AbC', writer: WRITER })).toBe(`${round}t-8-rtoolu_01AbC-${WRITER}.json`);
    expect(photoModelCheckTranscriptKey(RUN, ROUND, 2, 3, { callId: CALL })).toBe(`${round}c2-3-${CALL}.json`);
    expect(photoModelSculptBuildPrefix(RUN, ROUND, 4)).toBe(`${round}b4/`);
    expect(photoModelSculptSourceKey(RUN, ROUND, 4, 'source.py')).toBe(`${round}b4/source.py`);
    expect(photoModelSculptSourceKey(RUN, ROUND, 4, 'script.forma')).toBe(`${round}b4/script.forma`);
    expect(photoModelSculptOutputPrefix(RUN, ROUND, TRY)).toBe(`${round}b4/w${WAIT}-1/`);
    expect(photoModelSculptOutputKey(RUN, ROUND, TRY, 'report.json')).toBe(`${round}b4/w${WAIT}-1/report.json`);
    expect(PHOTO_MODEL_PREVIEW_VIEWS.map((view) => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, tries: 2 }, photoModelPreviewFile(view)))).toEqual(
      ['front', 'left', 'iso'].map((view) => `${round}b4/w${WAIT}-2/${view}.png`));
    expect(photoModelVersionScriptKey(RUN, 3, 'script.forma')).toBe(`review/photo-model/${RUN}/3/script.forma`);
    expect(photoModelVersionScriptKey(RUN, 3, 'source.py')).toBe(`review/photo-model/${RUN}/3/source.py`);
  });

  it('two writers of one step never name the same object', () => {
    // Two claims after a lease loss add the same tool results at the same seq: each has its own nonce.
    const one = photoModelTranscriptKey(RUN, ROUND, 8, { toolUseId: 'toolu_01AbC', writer: WRITER });
    expect(photoModelTranscriptKey(RUN, ROUND, 8, { toolUseId: 'toolu_01AbC', writer: OTHER })).not.toBe(one);
    // A late try 1 and try 2 of one wait, and the jobs of two waits of one build, write into different directories.
    const first = photoModelSculptOutputPrefix(RUN, ROUND, TRY);
    expect(photoModelSculptOutputPrefix(RUN, ROUND, { ...TRY, tries: 2 })).not.toBe(first);
    expect(photoModelSculptOutputPrefix(RUN, ROUND, { ...TRY, wait: (WAIT_MS + 181_000).toString(36) })).not.toBe(first);
    expect(photoModelSculptOutputPrefix(RUN, ROUND, { ...TRY, build: 5 }).startsWith(photoModelSculptBuildPrefix(RUN, ROUND, 4))).toBe(false);
    // The worker never writes where the API wrote the source.
    for (const file of PHOTO_MODEL_SCULPT_OUTPUT_FILES) expect(photoModelSculptOutputKey(RUN, ROUND, TRY, file)).not.toBe(`${round}b4/${file}`);
  });

  it('reads back exactly what it built', () => {
    for (const seq of [0, 1, 42, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ]) {
      expect(parsePhotoModelAgentKey(photoModelTranscriptKey(RUN, ROUND, seq, { callId: CALL }))).toEqual({ kind: 'transcript', runId: RUN, roundId: ROUND, seq, after: { callId: CALL } });
      expect(parsePhotoModelAgentKey(photoModelTranscriptKey(RUN, ROUND, seq, { toolUseId: 'toolu_01AbC', writer: WRITER }))).toEqual(
        { kind: 'transcript', runId: RUN, roundId: ROUND, seq, after: { toolUseId: 'toolu_01AbC', writer: WRITER } });
    }
    for (const check of [1, PHOTO_MODEL_MAX_CHECK]) {
      expect(parsePhotoModelAgentKey(photoModelCheckTranscriptKey(RUN, ROUND, check, 5, { toolUseId: 'r_9', writer: WRITER }))).toEqual(
        { kind: 'check-transcript', runId: RUN, roundId: ROUND, check, seq: 5, after: { toolUseId: 'r_9', writer: WRITER } });
    }
    for (const build of [1, 9, 10, PHOTO_MODEL_SCULPT_MAX_BUILD]) {
      for (const file of PHOTO_MODEL_SCULPT_SOURCE_FILES) expect(parsePhotoModelAgentKey(photoModelSculptSourceKey(RUN, ROUND, build, file))).toEqual({ kind: 'sculpt-source', runId: RUN, roundId: ROUND, build, file });
      for (const tries of [1, 2]) {
        for (const file of PHOTO_MODEL_SCULPT_OUTPUT_FILES) {
          const key = photoModelSculptOutputKey(RUN, ROUND, { build, wait: WAIT, tries }, file);
          expect(parsePhotoModelAgentKey(key)).toEqual({ kind: 'sculpt-output', runId: RUN, roundId: ROUND, build, wait: WAIT, tries, file });
          expect(key.startsWith(photoModelSculptBuildPrefix(RUN, ROUND, build))).toBe(true);
        }
      }
    }
    for (const file of PHOTO_MODEL_SCULPT_FILES) expect(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[file]).toBeGreaterThan(0);
    expect([...new Set([...PHOTO_MODEL_SCULPT_SOURCE_FILES, ...PHOTO_MODEL_SCULPT_OUTPUT_FILES])].sort()).toEqual([...PHOTO_MODEL_SCULPT_FILES].sort());
    expect(parsePhotoModelAgentKey(photoModelVersionScriptKey(RUN, 12, 'source.py'))).toEqual({ kind: 'version-script', runId: RUN, n: 12, file: 'source.py' });
    expect(parsePhotoModelAgentKey(photoModelVersionScriptKey(RUN, 9999, 'script.forma'))).toEqual({ kind: 'version-script', runId: RUN, n: 9999, file: 'script.forma' });
  });

  it('the longest key it builds is under the length cap, and nothing longer is read', () => {
    const longest = photoModelCheckTranscriptKey(RUN, ROUND, PHOTO_MODEL_MAX_CHECK, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ, { toolUseId: 'x'.repeat(64), writer: WRITER });
    expect(longest.length).toBe(209);
    expect(longest.length).toBeLessThanOrEqual(PHOTO_MODEL_AGENT_KEY_MAX_LENGTH);
    expect(parsePhotoModelAgentKey(longest)).toMatchObject({ kind: 'check-transcript', after: { toolUseId: 'x'.repeat(64), writer: WRITER } });
    const output = photoModelSculptOutputKey(RUN, ROUND, { build: PHOTO_MODEL_SCULPT_MAX_BUILD, wait: 'z'.repeat(16), tries: 2 }, 'report.json');
    expect(output.length).toBeLessThan(longest.length);
    expect(parsePhotoModelAgentKey(output)).toMatchObject({ kind: 'sculpt-output', wait: 'z'.repeat(16) });
    // The cap is checked before the pattern runs: an over-long string is refused whatever it holds.
    expect(parsePhotoModelAgentKey(`${longest}${' '.repeat(PHOTO_MODEL_AGENT_KEY_MAX_LENGTH)}`)).toBeNull();
    expect(parsePhotoModelAgentKey('x'.repeat(PHOTO_MODEL_AGENT_KEY_MAX_LENGTH + 1))).toBeNull();
    expect(parsePhotoModelAgentKey(`${round}t-1-r${'x'.repeat(65)}-${WRITER}.json`)).toBeNull();
  });

  it('refuses to build a key from anything else', () => {
    for (const bad of ['', '../x', `${RUN}/..`, RUN.toUpperCase(), 'round-1']) {
      expect(() => photoModelRoundPrefix(bad, ROUND)).toThrow();
      expect(() => photoModelRoundPrefix(RUN, bad)).toThrow();
      expect(() => photoModelSculptOutputKey(RUN, bad, TRY, 'out.glb')).toThrow();
      expect(() => photoModelTranscriptKey(RUN, ROUND, 1, { callId: bad })).toThrow();
      expect(() => photoModelTranscriptKey(RUN, ROUND, 1, { toolUseId: 'toolu_1', writer: bad })).toThrow();
    }
    for (const seq of [-1, 1.5, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ + 1, Number.NaN]) expect(() => photoModelTranscriptKey(RUN, ROUND, seq, { callId: CALL })).toThrow();
    for (const tool of ['', 'a/b', 'a.b', '..', 'x'.repeat(65), 'a-b']) expect(() => photoModelTranscriptKey(RUN, ROUND, 1, { toolUseId: tool, writer: WRITER })).toThrow();
    for (const check of [0, PHOTO_MODEL_MAX_CHECK + 1, 1.5]) expect(() => photoModelCheckTranscriptKey(RUN, ROUND, check, 1, { callId: CALL })).toThrow();
    for (const build of [0, -1, 1.5, PHOTO_MODEL_SCULPT_MAX_BUILD + 1]) {
      expect(() => photoModelSculptSourceKey(RUN, ROUND, build, 'source.py')).toThrow();
      expect(() => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, build }, 'out.glb')).toThrow();
    }
    for (const wait of ['', 'a:b', 'A1', '../x', 'z'.repeat(17)]) expect(() => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, wait }, 'out.glb')).toThrow();
    for (const tries of [0, 3, 1.5]) expect(() => photoModelSculptOutputKey(RUN, ROUND, { ...TRY, tries }, 'out.glb')).toThrow();
    expect(() => photoModelSculptOutputKey(RUN, ROUND, TRY, 'source.py' as never)).toThrow();
    expect(() => photoModelSculptOutputKey(RUN, ROUND, TRY, '../report.json' as never)).toThrow();
    expect(() => photoModelSculptSourceKey(RUN, ROUND, 1, 'out.glb' as never)).toThrow();
    expect(() => photoModelVersionScriptKey(RUN, 0, 'source.py')).toThrow();
    expect(() => photoModelVersionScriptKey(RUN, 1, 'build.glb' as never)).toThrow();
  });

  it('the validator refuses everything that is not exactly one of the forms', () => {
    const out = `${round}b1/w${WAIT}-1/`;
    for (const bad of [
      `${round}t-7.json`, `${round}t-07-${CALL}.json`, `${round}t-1000-${CALL}.json`, `${round}t-7-${CALL}.json.bak`, `${round}t-7-${CALL.toUpperCase()}.json`, `${round}t-7-r.json`,
      `${round}t-7-rtoolu_1.json`, `${round}t-7-r-${WRITER}.json`, `${round}t-7-ra/b-${WRITER}.json`, `${round}t-7-ra-b-${WRITER}.json`, `${round}t-7-r${'x'.repeat(65)}-${WRITER}.json`,
      `${round}t-7-rtoolu_1-${WRITER.toUpperCase()}.json`, `${round}c0-1-${CALL}.json`, `${round}c10-1-${CALL}.json`, `${round}c-1-${CALL}.json`, `${round}z-1-${CALL}.json`,
      `${round}b0/source.py`, `${round}b01/source.py`, `${round}b65/source.py`, `${round}b100/source.py`, `${round}b1/build.glb`, `${round}b1/out.glb`, `${round}b1/report.json`, `${round}b1/front.png`,
      `${round}b1/source.py.bak`, `${round}b1/../b2/source.py`, `${round}b1/`, `${round}b1/x/report.json`, `${round}zoom-1.jpg`, `${round}b1/${SHA}-front.png`, round,
      `${out}source.py`, `${out}top.png`, `${out}front_left.png`, `${out}out.glb.bak`, `${out}`, `${out}x/out.glb`, `${round}b1/w${WAIT}-0/out.glb`, `${round}b1/w${WAIT}-3/out.glb`,
      `${round}b1/w${WAIT}/out.glb`, `${round}b1/w-1/out.glb`, `${round}b1/w${WAIT.toUpperCase()}-1/out.glb`, `${round}b1/w${'z'.repeat(17)}-1/out.glb`, `${round}b0/w${WAIT}-1/out.glb`,
      `${round}b65/w${WAIT}-1/out.glb`, `${round}w${WAIT}-1/out.glb`, `${round}b1/w${WAIT}-1/../w${WAIT}-2/out.glb`,
      `review/photo-model/${RUN}/a/not-a-round/b1/source.py`, `review/photo-model/${RUN}/a/b1/source.py`, `review/photo-model/${RUN.toUpperCase()}/a/${ROUND}/b1/source.py`,
      `review/scan-repair/${RUN}/a/${ROUND}/b1/source.py`, `/review/photo-model/${RUN}/a/${ROUND}/b1/source.py`, `review/photo-model/${RUN}/0/source.py`, `review/photo-model/${RUN}/01/source.py`,
      `review/photo-model/${RUN}/1/source.pyc`, `review/photo-model/${RUN}/1/script.py`, `review/photo-model/${RUN}/1/a/source.py`, `evidence/${RUN}/00.jpg`, 7, null, undefined, {},
    ]) expect(parsePhotoModelAgentKey(bad), String(bad)).toBeNull();
  });

  it('keeps the two validators apart: neither reads the other\'s keys', () => {
    const agentKeys = [photoModelTranscriptKey(RUN, ROUND, 1, { callId: CALL }), photoModelTranscriptKey(RUN, ROUND, 2, { toolUseId: 'toolu_1', writer: WRITER }),
      photoModelCheckTranscriptKey(RUN, ROUND, 1, 1, { callId: CALL }), photoModelVersionScriptKey(RUN, 1, 'script.forma'), photoModelVersionScriptKey(RUN, 1, 'source.py'),
      ...PHOTO_MODEL_SCULPT_SOURCE_FILES.map((file) => photoModelSculptSourceKey(RUN, ROUND, 1, file)), ...PHOTO_MODEL_SCULPT_OUTPUT_FILES.map((file) => photoModelSculptOutputKey(RUN, ROUND, TRY, file))];
    for (const key of agentKeys) expect(parsePhotoModelKey(key), key).toBeNull();
    for (const key of [photoModelBuildKey(RUN, 1), photoModelGlbKey(RUN, 1, SHA), ...PHOTO_MODEL_VIEWS.map((view) => photoModelRenderKey(RUN, 1, SHA, view))]) expect(parsePhotoModelAgentKey(key), key).toBeNull();
  });

  it('a job\'s file is checked against its own run, round, build, wait and try', () => {
    const owner = { runId: RUN, roundId: ROUND, build: 2, wait: WAIT, tries: 2 };
    const key = photoModelSculptOutputKey(RUN, ROUND, owner, 'report.json');
    expect(isSculptOutputKeyOf(key, owner, 'report.json')).toBe(true);
    expect(isSculptOutputKeyOf(key, owner, 'out.glb')).toBe(false);
    // Neither the previous build's report, nor the late first try's, nor an earlier wait's is this try's.
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, { ...owner, build: 1 }, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, { ...owner, tries: 1 }, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, ROUND, { ...owner, wait: (WAIT_MS - 181_000).toString(36) }, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(RUN, OTHER, owner, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptOutputKey(OTHER, ROUND, owner, 'report.json'), owner, 'report.json')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelSculptSourceKey(RUN, ROUND, 2, 'script.forma'), owner, 'script.forma')).toBe(false);
    expect(isSculptOutputKeyOf(photoModelBuildKey(RUN, 2), owner, 'out.glb')).toBe(false);
    expect(isSculptOutputKeyOf(null, owner, 'out.glb')).toBe(false);
  });

  it('the previews are three views of their own; the six render views are unchanged', () => {
    expect(PHOTO_MODEL_PREVIEW_VIEWS).toEqual(['front', 'left', 'iso']);
    expect(PHOTO_MODEL_VIEWS).toEqual(['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left']);
    expect(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES).toMatchObject({ 'source.py': 65_536, 'script.forma': 262_144, 'out.glb': 16_777_216, 'front.png': 2_097_152, 'report.json': 262_144 });
  });
});
