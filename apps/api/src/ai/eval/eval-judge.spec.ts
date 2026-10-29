import { describe, expect, it } from 'vitest';
import {
  ANCHORS, anchorDeviation, anchorsOk, batchComplete, BATCH_SIZE, buildJudgeBatches, ISSUES, JudgeBatchOutputSchema, JudgeScoreSchema, judgeVeto, mergeJudge, RUBRIC_MD,
  RUBRIC_VERSION, type JudgeBatchOutput, type JudgeKey, type RenderItem,
} from '../../../test/live/eval/judge';

const items = (run: RenderItem['run'], n: number): RenderItem[] => Array.from({ length: n }, (_, i) => ({ run, cellKey: `${run}-${i}`, pairId: `b${i}|studio|1`, text: `rendering ${run} ${i}` }));
const valid = { id: 'j0123abcd', styleCoherence: 4, placementSense: 3, briefFidelity: 5, overall: 4, issues: ['NONE'], comment: 'ok' };

describe('judge output schema', () => {
  it('accepts a valid score and batch file', () => {
    expect(JudgeScoreSchema.safeParse(valid).success).toBe(true);
    expect(JudgeBatchOutputSchema.safeParse({ batch: 'batch-01', scores: [valid] }).success).toBe(true);
  });
  it('rejects out-of-range scores, unknown issues, long comments, extra keys and bad ids', () => {
    for (const bad of [
      { ...valid, overall: 0 }, { ...valid, overall: 6 }, { ...valid, overall: 3.5 }, { ...valid, issues: ['MESSY'] }, { ...valid, issues: [] }, { ...valid, comment: 'x'.repeat(141) },
      { ...valid, extra: 1 }, { ...valid, id: 'abc' }, { ...valid, styleCoherence: undefined },
    ]) expect(JudgeScoreSchema.safeParse(bad).success).toBe(false);
    expect(JudgeBatchOutputSchema.safeParse({ batch: 'one', scores: [valid] }).success).toBe(false);
    expect(JudgeBatchOutputSchema.safeParse({ batch: 'batch-01', scores: [] }).success).toBe(false);
    expect(ISSUES).toContain('NONE');
  });
  it('ships a versioned rubric with the closed issue list', () => {
    expect(RUBRIC_VERSION).toBe('rubric.v1');
    for (const issue of ISSUES) expect(RUBRIC_MD).toContain(issue);
    expect(RUBRIC_MD).toContain('styleCoherence');
    expect(RUBRIC_MD).toContain('placementSense');
    expect(RUBRIC_MD).toContain('briefFidelity');
  });
});

describe('batches', () => {
  const build = (seed = 1) => buildJudgeBatches([...items('baseline', 16), ...items('candidate', 16)], seed);

  it('is deterministic for a seed and different for another', () => {
    expect(build(1).key).toEqual(build(1).key);
    expect([...build(1).files]).toEqual([...build(1).files]);
    expect(build(2).key.batches).not.toEqual(build(1).key.batches);
  });

  it('mixes baseline and candidate renderings in the same batches', () => {
    const { key } = build();
    let mixed = 0;
    for (const ids of Object.values(key.batches)) {
      const runs = new Set(ids.map((id) => (key.opaque[id]!.kind === 'cell' ? (key.opaque[id] as { run: string }).run : 'anchor')));
      if (runs.has('baseline') && runs.has('candidate')) mixed++;
    }
    expect(mixed).toBe(Object.keys(key.batches).length);
  });

  it('puts two anchors in every batch, about 10% of the cells in a second batch, never both in the same one', () => {
    const { key, files } = build();
    const batches = Object.entries(key.batches);
    expect(batches.length).toBe(4);
    for (const [, ids] of batches) {
      expect(ids.filter((id) => key.opaque[id]!.kind === 'anchor')).toHaveLength(2);
      expect(ids.length).toBeLessThanOrEqual(BATCH_SIZE + 2 + 2);
    }
    const cellIds = Object.entries(key.opaque).filter(([, e]) => e.kind === 'cell') as [string, Extract<JudgeKey['opaque'][string], { kind: 'cell' }>][];
    const dupes = cellIds.filter(([, e]) => e.duplicate);
    expect(dupes).toHaveLength(Math.ceil(0.1 * 32));
    const batchOf = (id: string) => batches.find(([, ids]) => ids.includes(id))![0];
    for (const [id, e] of dupes) {
      const original = cellIds.find(([, o]) => !o.duplicate && o.cellKey === e.cellKey && o.run === e.run)!;
      expect(batchOf(id)).not.toBe(batchOf(original[0]));
    }
    // Every id in a batch has a file; the batch order is shuffled, not baseline-first.
    for (const [, ids] of batches) for (const id of ids) expect(files.has(id)).toBe(true);
  });

  it('files carry no score, label, model, run id or baseline/candidate marker', () => {
    const { files, key } = build();
    for (const id of files.keys()) {
      expect(id).toMatch(/^j[0-9a-f]{8}$/);
    }
    for (const [id, text] of files) { if (key.opaque[id]!.kind === 'cell') expect(text).toMatch(/^rendering (baseline|candidate) \d+$/); }
    // The mapping lives in the key only; the inbox ids reveal nothing about the run.
    const cellId = Object.keys(key.opaque).find((id) => key.opaque[id]!.kind === 'cell')!;
    expect(cellId).not.toMatch(/baseline|candidate/);
  });

  it('handles an empty input and a single batch', () => {
    expect(buildJudgeBatches([], 1).key.batches).toEqual({});
    const one = buildJudgeBatches(items('baseline', 3), 1);
    expect(Object.keys(one.key.batches)).toEqual(['batch-01']);
    expect(Object.values(one.key.opaque).filter((e) => e.kind === 'cell' && e.duplicate)).toHaveLength(0);
  });
});

describe('anchor calibration, batch checks and the veto', () => {
  const { key } = buildJudgeBatches([...items('baseline', 8), ...items('candidate', 8)], 3);
  const name = Object.keys(key.batches)[0]!;
  const gradeAll = (anchorBias: (known: number, kind: string) => number, cell = 4): JudgeBatchOutput => ({
    batch: name,
    scores: key.batches[name]!.map((id) => {
      const e = key.opaque[id]!;
      const f = (known: number, kind: string) => Math.min(5, Math.max(1, Math.round(e.kind === 'anchor' ? anchorBias(known, kind) : cell)));
      const k = e.kind === 'anchor' ? e.known : { styleCoherence: 4, placementSense: 4, briefFidelity: 4, overall: 4 };
      return { id, styleCoherence: f(k.styleCoherence, e.kind), placementSense: f(k.placementSense, e.kind), briefFidelity: f(k.briefFidelity, e.kind), overall: f(k.overall, e.kind), issues: ['NONE' as const], comment: '' };
    }),
  });

  it('keeps a batch whose anchors are within one point on average and discards a drifting one', () => {
    expect(anchorsOk(gradeAll((known) => known), key)).toBe(true);
    expect(anchorsOk(gradeAll((known) => known + 1), key)).toBe(true);
    expect(anchorDeviation(gradeAll((known) => known), key)).toBe(0);
    expect(anchorsOk(gradeAll((known) => 6 - known), key)).toBe(false); // good graded bad and bad graded good
    expect(anchorDeviation({ batch: name, scores: [] } as unknown as JudgeBatchOutput, key)).toBeNull();
    expect(ANCHORS.map((a) => a.kind)).toEqual(['good', 'bad']);
  });

  it('a batch must answer exactly its ids', () => {
    const full = gradeAll((k) => k);
    expect(batchComplete(full, key)).toBe(true);
    expect(batchComplete({ ...full, scores: full.scores.slice(1) }, key)).toBe(false);
    expect(batchComplete({ ...full, scores: [...full.scores, full.scores[0]!] }, key)).toBe(false);
    expect(batchComplete({ ...full, batch: 'batch-99' }, key)).toBe(false);
  });

  it('veto: fires when the paired mean drop reaches max(0.3, 2 x sd / sqrt(16))', () => {
    expect(judgeVeto([-0.3, -0.3, -0.3], 0).fires).toBe(true);
    expect(judgeVeto([-0.2, -0.2], 0).fires).toBe(false);
    expect(judgeVeto([-0.2, -0.2], 0).threshold).toBe(0.3);
    // sd 1.0 -> threshold 0.5
    expect(judgeVeto([-0.4], 1).threshold).toBeCloseTo(0.5, 10);
    expect(judgeVeto([-0.4], 1).fires).toBe(false);
    expect(judgeVeto([-0.5], 1).fires).toBe(true);
    expect(judgeVeto([0.5, 0.4], 0).fires).toBe(false); // an improvement never vetoes
    expect(judgeVeto([], 0).fires).toBe(false);
  });

  it('merges only valid batches, reports coverage k/N, agreement on double-graded cells and marks an incomplete phase inconclusive', () => {
    const merged = buildJudgeBatches([...items('baseline', 12), ...items('candidate', 12)], 5);
    const names = Object.keys(merged.key.batches);
    const out = (n: string, cellScore: (run: string) => number): JudgeBatchOutput => ({
      batch: n,
      scores: merged.key.batches[n]!.map((id) => {
        const e = merged.key.opaque[id]!;
        const base = e.kind === 'anchor' ? e.known : (() => { const v = cellScore(e.run); return { styleCoherence: v, placementSense: v, briefFidelity: v, overall: v }; })();
        return { id, ...base, issues: ['NONE' as const], comment: '' };
      }),
    });
    const all = names.map((n) => out(n, (run) => (run === 'baseline' ? 4 : 3)));
    const full = mergeJudge(all, merged.key, 24);
    expect(full.coverage).toEqual({ k: 24, n: 24 });
    expect(full.inconclusive).toBe(false);
    expect(full.agreement.pairs).toBeGreaterThan(0);
    expect(full.agreement.meanAbsDiff).toBe(0);
    expect(full.veto).toMatchObject({ fires: true, pairs: 12 });
    expect(full.veto!.meanDrop).toBeCloseTo(1, 10);

    const partial = mergeJudge(all.slice(0, names.length - 1), merged.key, 24);
    expect(partial.inconclusive).toBe(true);
    expect(partial.coverage.k).toBeLessThan(24);
    // A drifting batch is left out.
    const drifting = out(names[0]!, () => 4);
    for (const s of drifting.scores) if (merged.key.opaque[s.id]!.kind === 'anchor') for (const k of ['styleCoherence', 'placementSense', 'briefFidelity', 'overall'] as const) s[k] = 6 - s[k];
    expect(mergeJudge([drifting], merged.key, 24).coverage.k).toBe(0);
  });
});
