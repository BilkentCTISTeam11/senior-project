import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROPOSE_COST_CAP_MICRO_USD } from '../propose/stage-runner';
import { briefsHash, cellSpecs, loadBriefsFile } from '../../../test/live/eval/briefs';
import { behaviourEnv, cellKeyOf, configHash, gitState, promptHashes, type ConfigParts } from '../../../test/live/eval/config-hash';
import { hashOf, seededShuffle, sha256, stableStringify } from '../../../test/live/eval/hash';
import { doneKeys, isSpendStop, mayStartCell, PER_CELL_RESERVE_USD, readCells, seedSpendFile, spentUsd } from '../../../test/live/eval/spend';
import { fakeCell } from './support';

const parts = (over: Partial<ConfigParts> = {}): ConfigParts => ({
  headSha: 'abc', diffHash: sha256('diff-1'), env: { AI_EVAL_MODE: 'propose', AI_EVAL_REUSE_BRIEF: '', AI_MODEL: '' }, promptHashes: { brief: 'x' }, model: 'claude-haiku-5-5', briefsHash: 'b', ...over,
});

describe('config.hash and cellKey', () => {
  it('is stable for equal parts and changes with any part, including two different diffs touching the same file', () => {
    const base = configHash(parts());
    expect(configHash(parts())).toBe(base);
    expect(configHash(parts({ diffHash: sha256('diff-2') }))).not.toBe(base); // same file, other edit
    expect(configHash(parts({ headSha: 'def' }))).not.toBe(base);
    expect(configHash(parts({ env: { AI_EVAL_MODE: 'candidates', AI_EVAL_REUSE_BRIEF: '', AI_MODEL: '' } }))).not.toBe(base);
    expect(configHash(parts({ promptHashes: { brief: 'y' } }))).not.toBe(base);
    expect(configHash(parts({ model: 'other' }))).not.toBe(base);
    expect(configHash(parts({ briefsHash: 'c' }))).not.toBe(base);
  });

  it('cellKey is the hash of (brief, template, config, catalogue, repeat) and two runs of one config have identical key sets', () => {
    const key = (over = {}) => cellKeyOf({ briefId: 'b01', templateKey: 'studio', configHash: 'c', catalogueHash: 'k', repeat: 1, ...over });
    expect(key()).toBe(key());
    for (const over of [{ briefId: 'b02' }, { templateKey: 'living-room' }, { configHash: 'd' }, { catalogueHash: 'l' }, { repeat: 2 }]) expect(key(over)).not.toBe(key());
    const file = loadBriefsFile();
    const keys = () => cellSpecs(file, 'core', 'all', 1).map((s) => cellKeyOf({ briefId: s.brief.id, templateKey: s.templateKey, configHash: 'c', catalogueHash: 'k', repeat: s.repeat })).sort();
    expect(keys()).toEqual(keys());
    expect(new Set(keys()).size).toBe(48);
  });

  it('collects the git state without throwing, hashes prompts, and reads only behaviour env knobs', () => {
    const git = gitState();
    expect(git.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(git.diffHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(promptHashes()).sort()).toEqual(['brief', 'notes', 'relations', 'repair', 'selection']);
    expect(behaviourEnv({ AI_EVAL_MODE: 'candidates', AI_EVAL_RUN_ID: 'x', ANTHROPIC_API_KEY: 'secret' })).toEqual({ AI_EVAL_MODE: 'candidates', AI_EVAL_REUSE_BRIEF: '', AI_MODEL: '' });
    expect(briefsHash(loadBriefsFile())).toMatch(/^[0-9a-f]{64}$/);
  });

  it('stable stringify sorts keys at every depth and the seeded shuffle is deterministic', () => {
    expect(stableStringify({ b: 1, a: { d: 1, c: [{ y: 1, x: 2 }] } })).toBe('{"a":{"c":[{"x":2,"y":1}],"d":1},"b":1}');
    expect(hashOf({ a: 1, b: 2 })).toBe(hashOf({ b: 2, a: 1 }));
    expect(seededShuffle([1, 2, 3, 4, 5, 6], 1)).toEqual(seededShuffle([1, 2, 3, 4, 5, 6], 1));
    expect(seededShuffle([1, 2, 3, 4, 5, 6], 1)).not.toEqual(seededShuffle([1, 2, 3, 4, 5, 6], 2));
  });
});

describe('spend, resume and the pre-cell check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-eval-spec-'));
  const file = join(dir, 'cells.jsonl');
  it('resume: cells already in cells.jsonl are skipped by cellKey (a torn last line is ignored) and their cost seeds the spend file', () => {
    const a = fakeCell({ cellKey: 'k1', costUsd: 0.01 });
    const b = fakeCell({ cellKey: 'k2', costUsd: 0.005, excluded: true, excludedReason: 'PHASE_TIMEOUT' });
    writeFileSync(file, `${JSON.stringify(a)}\n${JSON.stringify(b)}\n{"cellKey":"torn`);
    const cells = readCells(file);
    expect(cells.map((c) => c.cellKey)).toEqual(['k1', 'k2']);
    expect(doneKeys(cells)).toEqual(new Set(['k1', 'k2']));
    expect(spentUsd(cells)).toBeCloseTo(0.015, 10);

    const spendFile = join(dir, 'spend.json');
    writeFileSync(spendFile, '0');
    expect(seedSpendFile(spendFile, cells)).toBeCloseTo(0.015, 10);
    expect(readFileSync(spendFile, 'utf8')).toBe('15000'); // micro-USD, what recordLiveSpend reads
    appendFileSync(file, '\n');
    expect(readCells(join(dir, 'missing.jsonl'))).toEqual([]);
    expect(seedSpendFile(undefined, cells)).toBeCloseTo(0.015, 10);
  });

  it('a cell starts only when spent + 0.03 (AI-17) fits under the cap, so the cap is never exceeded', () => {
    expect(PER_CELL_RESERVE_USD).toBeCloseTo(PROPOSE_COST_CAP_MICRO_USD / 1e6, 12);
    expect(PER_CELL_RESERVE_USD).toBeCloseTo(0.03, 12);
    expect(mayStartCell(0, 0.5)).toBe(true);
    expect(mayStartCell(0.47, 0.5)).toBe(true);
    expect(mayStartCell(0.4701, 0.5)).toBe(false);
    expect(mayStartCell(0.5, 0.5)).toBe(false);
    expect(mayStartCell(0, 0.02)).toBe(false);
    expect(mayStartCell(0, 0.03)).toBe(true);
    // Simulate a run: cells of 0.004 each; the loop stops with the margin intact.
    let spent = 0;
    let n = 0;
    while (mayStartCell(spent, 0.1)) { spent += 0.004; n++; }
    expect(spent).toBeLessThanOrEqual(0.1);
    expect(n).toBe(18); // the 19th would need 0.072 + 0.03 > 0.1
  });

  it('recognises the guard spend stop and the client budget refusal', () => {
    expect(isSpendStop(new Error('live AI test: spend stop reached (limit 0.5 USD)'))).toBe(true);
    expect(isSpendStop({ code: 'AI_BUDGET_EXCEEDED' })).toBe(true);
    expect(isSpendStop(new Error('other'))).toBe(false);
    expect(isSpendStop(null)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
