import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { binomialCdf, mcnemarExact, pairedStats, signTest } from '../../../test/live/eval/aggregate';
import type { CellResult } from '../../../test/live/eval/cell-types';
import {
  acceptOutputs, analyseArms, analyseJudgeDir, defaultPairings, gradesByCell, matchArms, parseRenderArms, pickSlice, readSelection, renderArmsReport,
  requestInfoOf, retest, round3Gates, type ArmData, type ArmMatch, type ArmsAnalysis, type ArmsKey,
} from '../../../test/live/eval/judge-arms';
import {
  ANCHORS, buildJudgeBatches, DUPLICATES_PER_ARM, type ArmRenderItem, type CellKeyEntry, type Issue, type JudgeBatchOutput, type JudgeKey,
} from '../../../test/live/eval/judge';
import { writeCapture, writeManifest, type CorpusEntry } from '../../../test/live/eval/layout-capture';
import { renderArmsCli } from '../../../test/live/eval/layout-replay';
import { runCell } from '../../../test/live/eval/run-cell';
import { fakeCell, happy, testBrief, unitRig } from './support';

const HISTORY = resolve(__dirname, '../../../test/live/eval/judge-history');

describe('AI-07 J0 exact tests', () => {
  it('McNemar exact p on a tiny known case, the sign test and the paired statistics', () => {
    // 5 discordant pairs all one way: two-sided 2 x (1/2)^5, one-sided 1/32.
    expect(mcnemarExact(5, 0)).toEqual({ aOnly: 5, bOnly: 0, pTwoSided: 0.0625, pAWorse: 0.03125 });
    expect(mcnemarExact(0, 5).pAWorse).toBe(1);
    // 3 vs 1: two-sided 2 x P(X <= 1 | 4) = 2 x 5/16; one-sided P(X >= 3 | 4) = 5/16.
    const m = mcnemarExact(3, 1);
    expect(m.pTwoSided).toBeCloseTo(0.625, 12);
    expect(m.pAWorse).toBeCloseTo(0.3125, 12);
    expect(mcnemarExact(0, 0)).toMatchObject({ pTwoSided: 1, pAWorse: 1 });
    expect(binomialCdf(1, 4)).toBeCloseTo(5 / 16, 12);
    // Round 1 placement (23 better, 5 worse): p = 0.0009 as published.
    expect(signTest(23, 5)).toBeCloseTo(0.000912, 6);
    expect(signTest(0, 0)).toBe(1);
    expect(pairedStats([1, 0, -1, 2])).toMatchObject({ n: 4, delta: 0.5, wins: 2, ties: 1, losses: 1 });
    expect(pairedStats([1, 0, -1, 2]).se).toBeCloseTo(Math.sqrt(5 / 3) / 2, 12);
  });

  it('parses --render-arms and names the pairings later minus earlier', () => {
    expect(parseRenderArms('e9c0-hs:E8,e9e-hs:E9,e10e-hs:E10')).toEqual([{ arm: 'E8', runs: ['e9c0-hs'] }, { arm: 'E9', runs: ['e9e-hs'] }, { arm: 'E10', runs: ['e10e-hs'] }]);
    expect(parseRenderArms('e9c0-hs+e9c0-v:E8,e9e-hs+e9e-v:E9')[0]).toEqual({ arm: 'E8', runs: ['e9c0-hs', 'e9c0-v'] });
    for (const bad of ['e9c0-hs:E8', 'a:E8,b:E9,c:E10,d:E11', 'a:E8,b:E8', 'a:E8,a:E9', 'a:E-8,b:E9', ':E8,b:E9']) expect(() => parseRenderArms(bad)).toThrow(/render-arms/);
    expect(defaultPairings(['E8', 'E9', 'E10'])).toEqual(['E10-E8', 'E10-E9', 'E9-E8']);
    expect(defaultPairings(['baseline', 'candidate'])).toEqual(['candidate-baseline']);
    // J0 review F4: E<n> arms are ordered by n whatever the CLI order.
    expect(defaultPairings(['E10', 'E9', 'E8'])).toEqual(['E10-E8', 'E10-E9', 'E9-E8']);
    expect(defaultPairings(['E9', 'E10', 'E8'])).toEqual(['E10-E8', 'E10-E9', 'E9-E8']);
  });
});

describe('AI-07 J0 cross-run matching', () => {
  const entryOf = (runId: string, cell: CellResult, proposal = true): CorpusEntry => ({ runId, cell, capture: { cellKey: cell.cellKey, proposal: proposal ? {} : null } } as unknown as CorpusEntry);
  const arm = (name: string, runId: string, cells: CellResult[], noCapture: string[] = [], noProposal: string[] = []): ArmData => ({
    arm: name, runs: [runId], cells,
    entries: cells.filter((c) => c.outcome === 'OK' && !noCapture.includes(c.briefId)).map((c) => entryOf(runId, c, !noProposal.includes(c.briefId))),
  });
  const cells = (run: string, briefs: string[], over: Partial<CellResult> = {}) => briefs.map((b) => fakeCell({ cellKey: `${run}-${b}`, briefId: b, split: 'hard', ...over }));

  it('pairs by brief, room and repeat (not cellKey), leaves out and lists a request any arm lacks, and why', () => {
    const e8 = arm('E8', 'r8', [...cells('r8', ['c01', 'c02', 'c03', 'c04', 'c05']), fakeCell({ cellKey: 'r8-c06', briefId: 'c06', split: 'hard', outcome: 'BUDGET_TOO_LOW' })], ['c05']);
    const e9 = arm('E9', 'r9', [...cells('r9', ['c01', 'c02', 'c03', 'c05', 'c06']), fakeCell({ cellKey: 'r9-c04', briefId: 'c04', split: 'hard', excluded: true })]);
    const e10 = arm('E10', 'r10', cells('r10', ['c01', 'c02', 'c03', 'c04', 'c05', 'c06']), [], ['c03']);
    const m = matchArms([e8, e9, e10]);
    expect(m.arms).toEqual(['E8', 'E9', 'E10']);
    expect(m.requests.map((r) => r.key)).toEqual(['c01|living-room|1', 'c02|living-room|1']);
    expect(m.requests[0]!.arms.E10!.capture.cellKey).toBe('r10-c01');
    expect(m.completeBySplit).toEqual({ hard: 2 });
    expect(m.missing).toEqual([
      { key: 'c03|living-room|1', split: 'hard', arms: { E8: 'ok', E9: 'ok', E10: 'no proposal' } },
      { key: 'c04|living-room|1', split: 'hard', arms: { E8: 'ok', E9: 'excluded', E10: 'ok' } },
      { key: 'c05|living-room|1', split: 'hard', arms: { E8: 'no capture', E9: 'ok', E10: 'ok' } },
      { key: 'c06|living-room|1', split: 'hard', arms: { E8: 'outcome BUDGET_TOO_LOW', E9: 'ok', E10: 'ok' } },
    ]);
    expect(m.perArm.E8).toEqual({ runs: ['r8'], cells: 6, renderable: 4 });
    // A request absent from one arm altogether.
    const lone = matchArms([arm('E8', 'r8', cells('r8', ['c01', 'c09'])), arm('E9', 'r9', cells('r9', ['c01']))]);
    expect(lone.missing).toEqual([{ key: 'c09|living-room|1', split: 'hard', arms: { E8: 'ok', E9: 'no cell' } }]);
    // A selection restricts its split only.
    const sel = matchArms([e8, e9, e10], { split: 'hard', keys: ['c02|living-room|1'] });
    expect(sel.requests.map((r) => r.key)).toEqual(['c02|living-room|1']);
    expect(sel.notSelected).toBe(1);
    expect(matchArms([e8, e9, e10], { split: 'validation', keys: [] }).requests).toHaveLength(2);
  });

  it('refuses a request held twice by one arm or placed in two splits', () => {
    const twice = { arm: 'E8', runs: ['a', 'b'], cells: [...cells('a', ['c01']), ...cells('b', ['c01'])], entries: [] };
    expect(() => matchArms([twice, arm('E9', 'r9', cells('r9', ['c01']))])).toThrow(/holds request c01\|living-room\|1 twice/);
    expect(() => matchArms([arm('E8', 'r8', cells('r8', ['c01'])), arm('E9', 'r9', cells('r9', ['c01'], { split: 'validation' }))])).toThrow(/in splits/);
  });

  it('picks the held-out slice by a fixed seed, stratified by brief, independent of input order', () => {
    const keys = ['b01', 'b02', 'b03', 'b04'].flatMap((b) => ['studio', 'living-room', 'bedroom-small'].flatMap((t) => [1, 2, 3].map((r) => `${b}|${t}|${r}`)));
    const a = pickSlice(keys, 10, 7);
    expect(a).toHaveLength(10);
    expect(pickSlice([...keys].reverse(), 10, 7)).toEqual(a);
    expect(pickSlice(keys, 10, 8)).not.toEqual(a);
    const perBrief = Object.values(a.reduce<Record<string, number>>((n, k) => ({ ...n, [k.split('|')[0]!]: (n[k.split('|')[0]!] ?? 0) + 1 }), {}));
    expect(Math.max(...perBrief) - Math.min(...perBrief)).toBeLessThanOrEqual(1);
    expect(perBrief).toHaveLength(4);
    expect(pickSlice(keys.slice(0, 3), 10, 7)).toHaveLength(3);
  });

  const roots: string[] = [];
  afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

  it('--render-arms renders each run\'s own capture into one blind inbox; --count and --slice render nothing; never overwrites', async () => {
    const root = mkdtempSync(join(tmpdir(), 'j0-arms-'));
    roots.push(root);
    const capture = async (runId: string, briefs: string[], configHash: string) => {
      const dir = join(root, runId);
      const lines: string[] = [];
      for (const id of briefs) {
        const out = await runCell(unitRig(happy(), { captureLayout: true, configHash }).ctx, { brief: testBrief({ id, split: 'validation' }), templateKey: 'living-room', repeat: 1 });
        writeCapture(dir, out.layoutCapture!);
        lines.push(JSON.stringify(out.cell));
      }
      writeFileSync(join(dir, 'cells.jsonl'), `${lines.join('\n')}\n`);
      writeManifest(dir, { runId, configHash, headSha: runId, diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' });
    };
    await capture('run-a', ['b01', 'b02', 'b03'], 'cfg-a');
    await capture('run-b', ['b01', 'b02'], 'cfg-b');
    const env = { AI_EVAL_OUT: root };
    const arms = 'run-a:ArmAlpha,run-b:ArmBeta';
    const out = join(root, 'render');
    const count = renderArmsCli(['--render-arms', arms, '--count', '--slice', '1', '--slice-seed', '3', '--out', out], env);
    expect(count.code).toBe(0);
    expect(count.text).toMatch(/requests with all 2 arms: validation 2/);
    expect(count.text).toMatch(/- b03\|living-room\|1 \[validation\] ArmAlpha: ok; ArmBeta: no cell/);
    expect(count.text).toMatch(/slice validation: 1 of 2 complete requests \(seed 3, 1 briefs\)/);
    // --slice writes the selection with its split (default validation); it is never overwritten.
    const selection = JSON.parse(readFileSync(join(out, 'selection.json'), 'utf8')) as { split: string; seed: number; n: number; keys: string[] };
    expect(selection).toMatchObject({ split: 'validation', seed: 3, n: 1 });
    expect(selection.keys).toHaveLength(1);
    expect(renderArmsCli(['--render-arms', arms, '--count', '--slice', '1', '--slice-seed', '4', '--out', out], env)).toMatchObject({ code: 1, text: expect.stringMatching(/refusing to overwrite a selection/) });
    expect(existsSync(join(out, 'judge'))).toBe(false);
    expect(renderArmsCli(['--render-arms', arms], env).code).toBe(1);

    const r = renderArmsCli(['--render-arms', arms, '--select', join(out, 'selection.json'), '--out', out], env);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/selection \(validation, 1 keys\): selected 1, not selected 1/);
    const key = JSON.parse(readFileSync(join(out, 'judge', 'key.json'), 'utf8')) as ArmsKey & { cells: number; nonce: string; selection: { split: string; keys: number } };
    expect(key.pairings).toEqual(['ArmBeta-ArmAlpha']);
    expect(key.cells).toBe(2);
    expect(key.missing).toHaveLength(1);
    expect(key.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(key.selection).toMatchObject({ split: 'validation', keys: 1 });
    expect(key.tightFrom).toBeNull();
    expect(Object.keys(key.requestInfo!)).toEqual(selection.keys);
    const cellEntries = Object.values(key.opaque).filter((e): e is Extract<CellKeyEntry, { arm: string }> => e.kind === 'cell' && !e.duplicate && 'arm' in e);
    expect(cellEntries.map((e) => [e.arm, e.run, e.pairId, e.split]).sort()).toEqual([
      ['ArmAlpha', 'run-a', selection.keys[0], 'validation'], ['ArmBeta', 'run-b', selection.keys[0], 'validation'],
    ]);
    // Same pipeline, same brief: the two runs' own renders are byte-identical (a null-control pair) though their cell keys differ.
    const [x, y] = cellEntries;
    expect(x!.cellKey).not.toBe(y!.cellKey);
    expect(x!.sha).toBe(y!.sha);
    // Blinding over every inbox file: no arm name, run id, config, cell key or split; the key is not in the inbox.
    const inbox = join(out, 'judge', 'inbox');
    expect(existsSync(join(inbox, 'key.json'))).toBe(false);
    const names = readdirSync(inbox);
    expect(names.filter((n) => n.endsWith('.txt')).length).toBeGreaterThan(0);
    expect(names.filter((n) => /^batch-\d{2}\.json$/.test(n)).length).toBeGreaterThan(0);
    const secrets = ['ArmAlpha', 'ArmBeta', 'run-a', 'run-b', 'cfg-a', 'cfg-b', 'validation', ...cellEntries.map((e) => e.cellKey)];
    for (const n of names) {
      expect(n).toMatch(/^(j[0-9a-f]{8}\.txt|batch-\d{2}\.json)$/);
      const body = readFileSync(join(inbox, n), 'utf8');
      for (const secret of secrets) expect(body.includes(secret), `${n} holds ${secret}`).toBe(false);
    }
    // A judge directory is never overwritten (its key is the only map from ids to arms).
    expect(() => renderArmsCli(['--render-arms', arms, '--out', out], env)).toThrow(/refusing to overwrite a judge directory/);
    // The random nonce makes the ids of a second render differ.
    renderArmsCli(['--render-arms', arms, '--select', join(out, 'selection.json'), '--out', join(root, 'render2')], env);
    const key2 = JSON.parse(readFileSync(join(root, 'render2', 'judge', 'key.json'), 'utf8')) as ArmsKey & { nonce: string };
    expect(key2.nonce).not.toBe(key.nonce);
    expect(Object.keys(key2.opaque).filter((id) => key2.opaque[id]!.kind === 'cell').sort()).not.toEqual(Object.keys(key.opaque).filter((id) => key.opaque[id]!.kind === 'cell').sort());
  });

  it('a selection must name its split', () => {
    const root = mkdtempSync(join(tmpdir(), 'j0-sel-'));
    roots.push(root);
    const file = join(root, 's.json');
    writeFileSync(file, JSON.stringify(['b01|studio|1']));
    expect(() => readSelection(file)).toThrow(/not a bare list/);
    writeFileSync(file, JSON.stringify({ keys: ['b01|studio|1'] }));
    expect(() => readSelection(file)).toThrow(/no split/);
    writeFileSync(file, JSON.stringify({ split: 'validation', keys: ['b01|studio|1'] }));
    expect(readSelection(file)).toEqual({ split: 'validation', keys: ['b01|studio|1'] });
  });

  it('carries each arm\'s own capacity warning and E10\'s tight decision per request', () => {
    const entry = (arm: string, over: Partial<CellResult>) => ({ runId: arm, cell: fakeCell(over), capture: { cellKey: arm, proposal: {} } } as unknown as CorpusEntry);
    const footprints = (tight: boolean) => ({ tight, applied: true, usableFloorM2: 10, floorItems: 3, plannedFloorItems: 3, slots: [] });
    const match = {
      arms: ['E10', 'E8', 'E9'], missing: [], completeBySplit: {}, perArm: {}, notSelected: 0,
      requests: [
        { key: 'c01|r|1', split: 'hard', arms: { E8: entry('E8', {}), E9: entry('E9', {}), E10: entry('E10', { warnCodes: { ROOM_OVER_CAPACITY: 1 }, candidateFootprints: footprints(true) } as Partial<CellResult>) } },
        { key: 'c02|r|1', split: 'hard', arms: { E8: entry('E8', {}), E9: entry('E9', {}), E10: entry('E10', {}) } },
      ],
    } as unknown as ArmMatch;
    expect(requestInfoOf(match)).toEqual({
      tightFrom: 'E10',
      requestInfo: {
        'c01|r|1': { split: 'hard', overCapacity: { E10: true, E8: false, E9: false }, tight: true },
        'c02|r|1': { split: 'hard', overCapacity: { E10: false, E8: false, E9: false }, tight: null },
      },
    });
    expect(requestInfoOf({ ...match, arms: ['E8', 'E9'] }).tightFrom).toBeNull();
  });
});

describe('AI-07 J0 three-arm merge', () => {
  const ARMS = ['E8', 'E9', 'E10'] as const;
  const hard = Array.from({ length: 12 }, (_, i) => `c${String(i + 1).padStart(2, '0')}|room|1`);
  const val = ['b01|studio|1', 'b02|studio|1', 'b03|studio|1'];
  const placement = (arm: string, i: number) => (arm === 'E8' ? 2 : arm === 'E9' ? 3 : i < 8 ? 4 : 2);
  const cramped: Record<string, number[]> = { E8: [0, 1], E9: [0, 1, 2, 3], E10: [0, 5, 6, 7] };
  const items: ArmRenderItem[] = [
    ...hard.flatMap((pairId, i) => ARMS.map((arm) => ({
      arm, run: `run-${arm}`, cellKey: `${arm}-${i}`, pairId, split: 'hard', text: arm === 'E9' && i >= 9 ? `E8 ${i}` : `${arm} ${i}`,
    }))),
    ...val.flatMap((pairId, i) => ARMS.map((arm) => ({ arm, run: `run-${arm}-v`, cellKey: `${arm}-v${i}`, pairId, split: 'validation', text: arm === 'E10' ? `E10 v${i}` : `v${i}` }))),
  ];
  const { key: built } = buildJudgeBatches(items, 42);
  const key: ArmsKey = {
    ...built, arms: { E8: {}, E9: {}, E10: {} }, pairings: defaultPairings([...ARMS]), tightFrom: 'E10',
    requestInfo: Object.fromEntries([
      ...hard.map((r, i) => [r, { split: 'hard', overCapacity: { E8: false, E9: false, E10: [0, 1, 5].includes(i) }, tight: i < 6 }]),
      ...val.map((r) => [r, { split: 'validation', overCapacity: { E8: false, E9: false, E10: false }, tight: null }]),
    ]),
    missing: [
      { key: 'c13|room|1', split: 'hard', arms: { E8: 'ok', E9: 'ok', E10: 'outcome AI_TIMEOUT' } },
      { key: 'c14|room|1', split: 'hard', arms: { E8: 'no capture', E9: 'no capture', E10: 'ok' } },
      { key: 'c15|room|1', split: 'hard', arms: { E8: 'ok', E9: 'ok', E10: 'outcome BUDGET_TOO_LOW' } },
      { key: 'b09|studio|1', split: 'validation', arms: { E8: 'ok', E9: 'outcome RETRIES_EXHAUSTED', E10: 'ok' } },
    ],
  };

  const grade = (id: string): JudgeBatchOutput['scores'][number] => {
    const e = key.opaque[id]!;
    if (e.kind === 'anchor') return { id, ...e.known, issues: ['NONE'], comment: '' };
    const arm = (e as { arm: string }).arm;
    const i = hard.indexOf(e.pairId);
    const issues: Issue[] = i >= 0 && cramped[arm]!.includes(i) ? ['CRAMPED'] : ['NONE'];
    // E10's second reading of a duplicate is one point higher on overall (judge noise to be measured).
    const overall = arm === 'E10' && e.duplicate ? 4 : 3;
    return { id, styleCoherence: 3, placementSense: i >= 0 ? placement(arm, i) : 3, briefFidelity: arm === 'E10' ? 4 : 3, overall, issues, comment: '' };
  };
  const outputs = (): JudgeBatchOutput[] => Object.entries(key.batches).map(([batch, ids]) => ({ batch, scores: ids.map(grade) }));

  it('writes arm, run, request, split and render sha per id and 10 duplicates per arm', () => {
    const cells = Object.values(key.opaque).filter((e): e is Extract<CellKeyEntry, { arm: string }> => e.kind === 'cell');
    expect(cells.filter((e) => !e.duplicate)).toHaveLength(45);
    for (const arm of ARMS) expect(cells.filter((e) => e.duplicate && e.arm === arm)).toHaveLength(DUPLICATES_PER_ARM);
    expect(cells[0]).toEqual(expect.objectContaining({ arm: expect.any(String), run: expect.stringMatching(/^run-/), cellKey: expect.any(String), split: expect.any(String), sha: expect.stringMatching(/^[0-9a-f]{64}$/) }));
    for (const ids of Object.values(key.batches)) expect(ids.filter((id) => key.opaque[id]!.kind === 'anchor')).toHaveLength(ANCHORS.length);
    // The two-arm form keeps its entries (no arm, run = the arm) and ids.
    const two = buildJudgeBatches([{ run: 'baseline', cellKey: 'k', pairId: 'b|r|1', text: 't' }, { run: 'candidate', cellKey: 'k', pairId: 'b|r|1', text: 'u' }], 1).key;
    expect(Object.values(two.opaque).filter((e) => e.kind === 'cell').every((e) => !('arm' in e) && !('sha' in e))).toBe(true);
  });

  it('gives the expected pair counts, deltas, McNemar, duplicates and null control per split', () => {
    const a = analyseArms(outputs(), key);
    expect(a.arms).toEqual(['E8', 'E9', 'E10']);
    expect(a.coverage).toEqual({ k: 45, n: 45 });
    expect(a.inconclusive).toBe(false);
    expect(a.batches.rejected).toEqual([]);
    expect(a.anchors).toEqual({ good: 0, bad: 0 });
    expect(Object.keys(a.splits)).toEqual(['hard', 'validation']);
    const h = a.splits.hard!;
    expect(h.requests).toBe(12);
    expect(h.pairings.map((p) => [p.pairing, p.requests])).toEqual([['E10-E8', 12], ['E10-E9', 12], ['E9-E8', 12]]);
    const [e10e8, e10e9, e9e8] = h.pairings;
    expect(e10e8!.dims.placementSense).toMatchObject({ delta: 16 / 12, wins: 8, ties: 4, losses: 0, meanA: 40 / 12, meanB: 2 });
    expect(e10e9!.dims.placementSense).toMatchObject({ delta: 4 / 12, wins: 8, ties: 0, losses: 4 });
    expect(e10e9!.dims.placementSense.signP).toBeCloseTo(signTest(8, 4), 12);
    expect(e9e8!.dims.placementSense).toMatchObject({ delta: 1, sd: 0, se: 0, wins: 12 });
    expect(e10e9!.dims.briefFidelity.delta).toBe(1);
    expect(e10e9!.dims.overall).toMatchObject({ delta: 0, ties: 12 });
    expect(h.tags).toMatchObject({ E8: { CRAMPED: 2, NONE: 10 }, E9: { CRAMPED: 4 }, E10: { CRAMPED: 4 } });
    // P(X >= 3 | 6, 1/2) = 42/64.
    expect(e10e9!.tags.CRAMPED).toEqual({ a: 4, b: 4, aOnly: 3, bOnly: 3, pTwoSided: 1, pAWorse: 0.65625 });
    expect(e10e8!.tags.CRAMPED).toMatchObject({ a: 4, b: 2, aOnly: 3, bOnly: 1 });
    expect(e10e8!.tags.CRAMPED.pAWorse).toBeCloseTo(0.3125, 12);
    expect(e10e8!.tags.BLOCKS_DOOR).toMatchObject({ a: 0, b: 0, pTwoSided: 1 });
    // Null control: E9 shows E8's render for c10-c12 (hard) and for every validation request.
    expect(h.pairings.map((p) => p.nullControl?.pairs)).toEqual([0, 0, 3]);
    expect(e9e8!.nullControl!.dims.placementSense).toBe(1);
    expect(a.splits.validation!.pairings.map((p) => p.nullControl?.pairs)).toEqual([0, 0, 3]);
    expect(a.splits.validation!.requests).toBe(3);
    expect(a.duplicates.E8).toMatchObject({ pairs: 10, perCellSdOverall: 0 });
    expect(a.duplicates.E10!.meanAbsDiff.overall).toBe(1);
    expect(a.duplicates.E10!.perCellSdOverall).toBeCloseTo(Math.SQRT1_2, 12);
    const report = renderArmsReport(a);
    expect(report).toMatch(/## hard: 12 requests with every arm graded/);
    expect(report).toMatch(/\| E10-E9 \| CRAMPED \| 4 \| 4 \| 3 \| 3 \|/);
    expect(report).toMatch(/\| E9-E8 \| 3 \|/);
  });

  it('drops a batch with off anchors or missing ids, and is then inconclusive', () => {
    const outs = outputs();
    const bad = outs[0]!;
    bad.scores = bad.scores.map((s) => (key.opaque[s.id]!.kind === 'anchor' ? { ...s, overall: (s.overall === 5 ? 1 : 5), placementSense: s.placementSense === 5 ? 1 : 5, styleCoherence: s.styleCoherence === 5 ? 1 : 5, briefFidelity: s.briefFidelity === 5 ? 1 : 5 } : s));
    outs[1]!.scores = outs[1]!.scores.slice(1);
    const a = analyseArms(outs, key);
    expect(a.batches.rejected).toEqual([{ batch: outs[0]!.batch, reason: 'anchors' }, { batch: outs[1]!.batch, reason: 'incomplete' }]);
    expect(a.inconclusive).toBe(true);
    expect(a.coverage.k).toBeLessThan(45);
    expect(analyseArms(outs.slice(2, 3), key).batches.missing).toHaveLength(Object.keys(key.batches).length - 1);
    expect(() => analyseArms([], { ...key, pairings: ['E10-E7'] })).toThrow(/pairing E10-E7/);
  });

  it('accepts the first valid output per batch: a re-run after an anchor failure counts whatever its file name (F1)', () => {
    const outs = outputs();
    const first = outs[0]!;
    const failed = { ...first, scores: first.scores.map((s) => (key.opaque[s.id]!.kind === 'anchor' ? { ...s, overall: 6 - s.overall, placementSense: 6 - s.placementSense, styleCoherence: 6 - s.styleCoherence, briefFidelity: 6 - s.briefFidelity } : s)) };
    // Sorted file names: batch-01.json (failed) before batch-01-rerun.json (valid).
    const a = analyseArms([failed, first, ...outs.slice(1)], key);
    expect(a.batches.rejected).toEqual([{ batch: first.batch, reason: 'anchors' }]);
    expect(a.batches.accepted).toBe(outs.length);
    expect(a.coverage).toEqual({ k: 45, n: 45 });
    expect(a.inconclusive).toBe(false);
    // The reverse order: the valid output counts, the later one is listed as superseded, never used.
    const b = acceptOutputs([first, failed, ...outs.slice(1)], key);
    expect(b.rejected).toEqual([{ batch: first.batch, reason: 'superseded' }]);
    expect(b.accepted[0]).toBe(first);
    expect(acceptOutputs([{ batch: 'batch-98', scores: first.scores }], key).rejected).toEqual([{ batch: 'batch-98', reason: 'unknown' }]);
  });

  it('round3Gates prints PASS / FAIL / VETO per spec 6 rule on unrounded numbers (F2)', () => {
    const a = analyseArms(outputs(), key);
    const g = round3Gates(a);
    expect(g.applicable).toBe(true);
    expect(Object.fromEntries(g.rules.map((r) => [r.id, r.verdict]))).toEqual({
      P1: 'PASS', P2a: 'PASS', P2b: 'PASS', P3: 'PASS', P4: 'PASS', V1: 'CLEAR', V2: 'CLEAR', V3a: 'CLEAR', V3b: 'CLEAR', H1: 'FAIL', H2: 'PASS',
    });
    expect(g).toMatchObject({ passed: true, vetoed: false, heldOut: false, inconclusive: false });
    expect(g.rules.find((r) => r.id === 'P2b')!.value).toBe('E10 only 3, E9 only 3, pAWorse 0.65625');
    expect(renderArmsReport(a)).toMatch(/\| H1 \| validation \| E10-E8 placementSense Δ > 0 \| Δ 0 \| FAIL \|/);
    // Edit the numbers: the one-sided McNemar decides (9 vs 3: pAWorse 0.073 < 0.1 fails though two-sided p is 0.146), the
    // boundaries are compared unrounded, and a veto fires.
    const edited = structuredClone(a) as ArmsAnalysis;
    const hard10_9 = edited.splits.hard!.pairings.find((p) => p.pairing === 'E10-E9')!;
    const m = mcnemarExact(9, 3);
    expect(m.pTwoSided).toBeGreaterThan(0.1);
    hard10_9.tags.CRAMPED = { ...hard10_9.tags.CRAMPED, aOnly: 9, bOnly: 3, pAWorse: m.pAWorse, pTwoSided: m.pTwoSided };
    const hard10_8 = edited.splits.hard!.pairings.find((p) => p.pairing === 'E10-E8')!;
    hard10_8.dims.placementSense.delta = 0.3;
    hard10_9.dims.briefFidelity.delta = -0.3;
    hard10_8.dims.overall.delta = -0.29999999;
    const e = round3Gates(edited);
    const v = Object.fromEntries(e.rules.map((r) => [r.id, r.verdict]));
    expect(v).toMatchObject({ P1: 'PASS', P2b: 'FAIL', V2: 'VETO', V3a: 'CLEAR' });
    expect(e).toMatchObject({ passed: false, vetoed: true });
    hard10_8.dims.placementSense.delta = 0.29999999;
    expect(round3Gates(edited).rules.find((r) => r.id === 'P1')!.verdict).toBe('FAIL');
    // Not applicable without E10-E8 / E10-E9 (two-arm keys, other arm names).
    expect(round3Gates({ ...a, pairings: ['candidate-baseline'] })).toMatchObject({ applicable: false, rules: [] });
    // A missing split gives N/A, not a verdict.
    const noVal = structuredClone(a) as ArmsAnalysis;
    delete noVal.splits.validation;
    expect(round3Gates(noVal)).toMatchObject({ heldOut: null });
  });

  it('reports the warning share against CRAMPED, the tight-room breakdown and the per-arm exclusions (F3, F7)', () => {
    const a = analyseArms(outputs(), key);
    const h = a.splits.hard!;
    // E10 warned c01, c02, c06 (i 0, 1, 5); E10 CRAMPED at i 0, 5, 6, 7.
    expect(h.warning!.E10).toEqual({ warned: 3, crampedWarned: 2, cramped: 4, precision: 2 / 3, recall: 0.5 });
    expect(h.warning!.E8).toMatchObject({ warned: 0, precision: NaN });
    expect(h.tight).toMatchObject({ from: 'E10', unknown: 0, tight: { requests: 6 }, other: { requests: 6 } });
    expect(h.tight!.tight.pairings[0]!.dims.placementSense.delta).toBe(2);
    expect(h.tight!.other.pairings[0]!.dims.placementSense.delta).toBeCloseTo(4 / 6, 12);
    expect(h.tight!.tight.tags.E10!.CRAMPED).toBe(2);
    expect(a.splits.validation!.tight).toMatchObject({ unknown: 3, tight: { requests: 0 }, other: { requests: 0 } });
    expect(h.leftOut).toEqual({ total: 3, armOnly: { E8: 0, E9: 0, E10: 2 }, several: 1 });
    expect(a.splits.validation!.leftOut).toEqual({ total: 1, armOnly: { E8: 0, E9: 1, E10: 0 }, several: 0 });
    const report = renderArmsReport(a);
    expect(report).toMatch(/left out at render \(an arm missing\): 3; only one arm missing: E8 0, E9 0, E10 2; several arms missing: 1/);
    expect(report).toMatch(/\| E10 \| 3 \| 0\.25 \| 2 \(0\.67\) \| 2\/4 \(0\.50\) \|/);
    expect(report).toMatch(/### hard, tight rooms \(decided by E10's cell, applied to every arm\): 6 requests/);
    // A key without the per-request fields (rounds 1-2) reports none of them.
    const bare = analyseArms(outputs(), { ...key, requestInfo: undefined, tightFrom: undefined, missing: undefined });
    expect(bare.splits.hard).toMatchObject({ warning: null, tight: null, leftOut: null });
  });

  it('mixes the arms across batches (3 arms x 30 requests)', () => {
    const many: ArmRenderItem[] = Array.from({ length: 30 }, (_, i) => ARMS.map((arm) => ({ arm, run: `r-${arm}`, cellKey: `${arm}-${i}`, pairId: `c${i}|room|1`, split: 'hard', text: `${arm} ${i}` }))).flat();
    const { key: k } = buildJudgeBatches(many, 7);
    const armsIn = Object.values(k.batches).map((ids) => new Set(ids.flatMap((id) => { const e = k.opaque[id]!; return e.kind === 'cell' && 'arm' in e ? [e.arm] : []; })));
    expect(armsIn.every((s) => s.size >= 2)).toBe(true);
    for (const arm of ARMS) expect(armsIn.filter((s) => s.has(arm)).length / armsIn.length).toBeGreaterThanOrEqual(0.8);
  });

  it('test-retest joins one arm with an earlier round\'s arm by cell key', () => {
    // An earlier two-arm round graded the same E8 scenes (cell keys E8-0 .. E8-11) as `baseline`.
    const old = buildJudgeBatches(hard.flatMap((pairId, i) => [
      { run: 'baseline' as const, cellKey: `E8-${i}`, pairId, text: `E8 ${i}` }, { run: 'candidate' as const, cellKey: `X-${i}`, pairId, text: `X ${i}` },
    ]), 5).key;
    const oldOut: JudgeBatchOutput[] = Object.entries(old.batches).map(([batch, ids]) => ({ batch, scores: ids.map((id) => {
      const e = old.opaque[id]!;
      if (e.kind === 'anchor') return { id, ...e.known, issues: ['NONE' as const], comment: '' };
      const i = hard.indexOf(e.pairId);
      return { id, styleCoherence: 3, placementSense: i < 6 ? 3 : 2, briefFidelity: 3, overall: 3, issues: [i === 0 ? 'CRAMPED' as const : 'NONE' as const], comment: '' };
    }) }));
    const r = retest(gradesByCell(outputs(), key), 'E8', gradesByCell(oldOut, old), 'baseline', 'old');
    expect(r.matched).toBe(12);
    expect(r.dims.placementSense).toEqual({ meanDiff: -0.5, meanAbsDiff: 0.5, equal: 0.5 });
    expect(r.dims.overall).toEqual({ meanDiff: 0, meanAbsDiff: 0, equal: 1 });
    expect(r.cramped).toEqual({ both: 1, nowOnly: 1, thenOnly: 0 });
  });
});

describe('AI-07 J0 reads the two-arm judge history', () => {
  const round = (n: number, d = 2) => Number(n.toFixed(d));
  it('judge-history/e9e reproduces the published round 2 deltas (AI-07-E9-judge.md)', () => {
    const { analysis, invalidFiles } = analyseJudgeDir(join(HISTORY, 'e9e'));
    expect(invalidFiles).toEqual([]);
    expect(analysis.arms).toEqual(['baseline', 'candidate']);
    expect(analysis.batches).toMatchObject({ total: 20, accepted: 20, rejected: [] });
    expect(analysis.coverage).toEqual({ k: 196, n: 196 });
    const s = analysis.splits.all!;
    expect(s.requests).toBe(98);
    const p = s.pairings[0]!;
    expect(p.pairing).toBe('candidate-baseline');
    const row = (k: keyof typeof p.dims) => [round(p.dims[k].meanB), round(p.dims[k].meanA), round(p.dims[k].delta), round(p.dims[k].se), p.dims[k].wins, p.dims[k].losses];
    // | dimension | E8 | final | paired delta (SE) | better / worse |
    expect(row('placementSense')).toEqual([2.91, 3.09, 0.18, 0.06, 26, 10]);
    expect(row('overall')).toEqual([2.62, 2.66, 0.04, 0.05, 13, 9]);
    expect(row('styleCoherence')).toEqual([3.42, 3.44, 0.02, 0.04, 10, 8]);
    expect(row('briefFidelity')).toEqual([3.19, 3.17, -0.02, 0.05, 7, 10]);
    // Tags E8 to final: FLOATING_ITEM 31 to 24, CRAMPED 15 to 15, BLOCKS_DOOR 3 to 1, MISSING_ESSENTIAL 51 to 53, ODD_PRICE_BALANCE 5 to 10.
    const tag = (t: Issue) => [s.tags.baseline![t], s.tags.candidate![t]];
    expect([tag('FLOATING_ITEM'), tag('CRAMPED'), tag('BLOCKS_DOOR'), tag('MISSING_ESSENTIAL'), tag('ODD_PRICE_BALANCE')]).toEqual([[31, 24], [15, 15], [3, 1], [51, 53], [5, 10]]);
    expect(p.tags.CRAMPED).toMatchObject({ a: 15, b: 15 });
    // The history keeps no inbox and its key no render sha: the null control is unavailable, not zero.
    expect(p.nullControl).toBeNull();
    expect(analysis.duplicates.baseline!.pairs + analysis.duplicates.candidate!.pairs).toBe(20);
    expect(round3Gates(analysis).applicable).toBe(false);
  });

  it('E8 test-retest: round 2 against round 1 over the same byte-identical E8 renders (2.79 -> 2.91, 2.54 -> 2.62)', () => {
    const r = analyseJudgeDir(join(HISTORY, 'e9e'), { retestDirs: [join(HISTORY, 'e9')], arm: 'baseline' }).analysis.retest[0]!;
    expect(r.matched).toBe(98);
    expect(round(r.dims.placementSense.meanDiff)).toBe(0.12);
    expect(round(r.dims.overall.meanDiff)).toBe(0.08);
  });

  it('judge-history/e9 reproduces the published round 1 table (SD, SE, win / tie / loss, sign test)', () => {
    const p = analyseJudgeDir(join(HISTORY, 'e9')).analysis.splits.all!.pairings[0]!;
    const d = p.dims.placementSense;
    expect([round(d.meanB), round(d.meanA), round(d.delta, 3), round(d.sd), round(d.se, 3), d.wins, d.losses, d.ties, round(d.signP, 4)]).toEqual([2.79, 2.98, 0.194, 0.53, 0.054, 23, 5, 70, 0.0009]);
    const o = p.dims.overall;
    expect([round(o.delta, 3), round(o.sd), round(o.se, 3), o.wins, o.losses, o.ties, round(o.signP, 3)]).toEqual([0.112, 0.43, 0.043, 15, 4, 79, 0.019]);
    expect(round(p.dims.briefFidelity.delta, 3)).toBe(-0.112);
    expect(p.tags.BLOCKS_DOOR).toMatchObject({ a: 1, b: 6 });
  });
});
