import { solveLayout, type LayoutQuality } from '@keyif/scene-engine';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compareLayout, layoutAggregates } from '../../../test/live/eval/aggregate';
import {
  deserialiseLayoutInput, LAYOUT_INPUTS_DIR, loadCorpus, MANIFEST_FILE, rebuildCore, removeCapture, renderNamesOf, writeCapture, writeManifest,
  type LayoutCaptureFile,
} from '../../../test/live/eval/layout-capture';
import {
  canonicalResult, ESSENTIAL_LOST_ALLOWED, essentialLossAllowed, gateFailures, lostCategories, PLACED_DROP_GATE, placedDrops, renderReplayReport,
  replayRuns, reversedInput, summarise, tradesOf, type ReplayRow,
} from '../../../test/live/eval/layout-replay';
import { allowOf, buildBriefManifest, readBriefManifest } from '../../../test/live/eval/brief-index';
import { renderCrossTab, type CrossRender } from '../../../test/live/eval/cramped-crosstab';
import { BriefIndex, fillImportance, stripImportance, type SlotMeta } from '../../../test/live/eval/density-sim';
import { armMeta, capacityGuard, simulateCapacity, type GuardSlot } from '../../../test/live/eval/capacity-sim';
import { fitBands, pav, type CalibrationRow } from '../../../test/live/eval/capacity-calibrate';
import { renderProposalText } from '../../../test/live/eval/render-proposal';
import { buildResults, renderReport } from '../../../test/live/eval/report';
import { runCell } from '../../../test/live/eval/run-cell';
import { briefOut, fakeCell, happy, testBrief, unitRig } from './support';
import { perfBudget } from '../../testing/perfBudget';

const spec = (over = {}) => ({ brief: testBrief(over), templateKey: 'living-room' as const, repeat: 1 });

/** One synthetic capture run on disk, as `eval.live.ts` writes it with `AI_EVAL_CAPTURE_LAYOUT=1`; no network, no database. */
async function captureRun(root: string, runId: string, briefs: string[], meta: { headSha?: string; configHash?: string } = {}) {
  const dir = join(root, runId);
  const outputs = [];
  for (const id of briefs) {
    const r = unitRig(happy(), { captureLayout: true, configHash: meta.configHash ?? 'cfg', wantRender: () => true });
    const out = await runCell(r.ctx, spec({ id }));
    outputs.push(out);
    writeCapture(dir, out.layoutCapture!);
    writeFileSync(join(dir, 'cells.jsonl'), `${outputs.map((o) => JSON.stringify(o.cell)).join('\n')}\n`);
  }
  const manifest = writeManifest(dir, {
    runId, configHash: meta.configHash ?? 'cfg', headSha: meta.headSha ?? 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat',
  });
  return { dir, outputs, manifest };
}

describe('AI-07 E9a layout capture (eval only)', () => {
  const roots: string[] = [];
  const tempRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'e9a-layout-'));
    roots.push(root);
    return root;
  };
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

  it('runCell reports CellResult.layout always and returns a capture only when asked; the capture re-solves byte for byte', async () => {
    const plain = await runCell(unitRig(happy()).ctx, spec());
    expect(plain.layoutCapture).toBeUndefined();
    const layout = plain.cell.layout!;
    expect(layout.placed).toBeGreaterThan(0);
    expect(layout.requests).toBe(layout.placed + Object.values(layout.unplaced).reduce((a, b) => a + b, 0));
    expect(layout.search.total).toBeGreaterThan(0);
    expect(layout.quality.floorItems).toBeGreaterThan(0);
    expect(layout.quality.walkwayWidthM).toBeGreaterThanOrEqual(0.6);
    // Written cells stay numbers and codes only.
    expect(JSON.stringify(layout)).not.toMatch(/Sakin|salon/i);

    const out = await runCell(unitRig(happy(), { captureLayout: true }).ctx, spec());
    const capture = JSON.parse(JSON.stringify(out.layoutCapture)) as LayoutCaptureFile;
    expect(capture).toMatchObject({ version: 2, cellKey: out.cell.cellKey, configHash: 'cfg', briefId: 'b99', templateKey: 'living-room', split: 'train' });
    // AI-07 E10a1: a version 2 capture carries every request's importance as the pipeline sent it.
    for (const r of capture.input.requests) {
      expect(r.priority).toEqual(expect.any(Number));
      expect(r.essential).toEqual(expect.any(Boolean));
    }
    expect(capture.input.products.map(([id]) => id)).toEqual([...capture.input.products.map(([id]) => id)].sort());
    const input = deserialiseLayoutInput(capture.input);
    expect(JSON.stringify(solveLayout(input))).toBe(JSON.stringify(capture.result));
    expect(out.cell.layout!.quality).toEqual(layout.quality);
  });

  it('rebuilds the proposal core from the capture exactly, so both replay arms render like the live run', async () => {
    const out = await runCell(unitRig(happy(), { captureLayout: true, wantRender: () => true }).ctx, spec());
    const capture = JSON.parse(JSON.stringify(out.layoutCapture)) as LayoutCaptureFile;
    const p = capture.proposal!;
    expect(p.core.scene.items).toEqual([]);
    const input = deserialiseLayoutInput(capture.input);
    const rebuilt = rebuildCore(p, input, capture.result, capture.result);
    expect(rebuilt).toEqual(out.core);
    expect(renderProposalText(rebuilt, input.room, renderNamesOf(p))).toBe(out.render);

    // Another arm: one placed item removed is reported unplaced in its slot and leaves the scene, the total drops by its price.
    const gone = capture.result.placed[0]!;
    const arm = {
      ...capture.result, placed: capture.result.placed.slice(1), scene: { ...capture.result.scene, items: capture.result.scene.items.filter((i) => i.id !== gone.id) },
      unplaced: [...capture.result.unplaced, { itemId: gone.id, reason: 'NO_FIT' as const, issueCodes: [] }],
    };
    const other = rebuildCore(p, input, capture.result, arm);
    const slot = out.core!.slots.find((s) => s.itemIds.includes(gone.id))!;
    expect(other.aiItemIds).not.toContain(gone.id);
    expect(other.unplaced.at(-1)).toEqual({ slotId: slot.slotId, itemId: gone.id, category: slot.category, reason: 'NO_FIT', issueCodes: [] });
    expect(other.slots.find((s) => s.slotId === slot.slotId)!.itemIds).not.toContain(gone.id);
    expect(other.band!.proposalTotal).toBe(out.core!.band!.proposalTotal - slot.unitPrice!);
  });

  it('writes captures atomically and a manifest that counts only cells of cells.jsonl; the corpus ignores orphans and lists gaps', async () => {
    const root = tempRoot();
    const { dir, outputs, manifest } = await captureRun(root, 'run-a', ['b01', 'b02']);
    const inputs = join(dir, LAYOUT_INPUTS_DIR);
    expect(readdirSync(inputs).some((f) => f.includes('.tmp-'))).toBe(false);
    expect(manifest).toMatchObject({ version: 2, runId: 'run-a', count: 2, orphans: 0, importance: 'captured' });
    expect(manifest.bytes).toBeGreaterThan(1000);

    // An orphan capture (no cell line, e.g. a crash between the two writes) and a cell whose capture is missing.
    writeFileSync(join(inputs, 'orphan.json'), readFileSync(join(inputs, `${outputs[0]!.cell.cellKey}.json`)));
    const lost = { ...outputs[1]!.cell, cellKey: 'lost-cell' };
    writeFileSync(join(dir, 'cells.jsonl'), `${readFileSync(join(dir, 'cells.jsonl'), 'utf8')}${JSON.stringify(lost)}\n`);
    const corpus = loadCorpus([{ runId: 'run-a', dir }]);
    expect(corpus.entries.map((e) => e.capture.briefId).sort()).toEqual(['b01', 'b02']);
    expect(corpus.orphans).toBe(1);
    expect(corpus.missing).toEqual(['lost-cell']);
    expect(writeManifest(dir, { runId: 'run-a', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' }))
      .toMatchObject({ count: 2, orphans: 1 });
  });

  it('M1: refuses a repeated run, a manifest of another run and a corpus that differs from its manifest; missing captures fail the gate', async () => {
    const root = tempRoot();
    const { dir, outputs } = await captureRun(root, 'run-a', ['b01', 'b02']);
    expect(() => loadCorpus([{ runId: 'run-a', dir }, { runId: 'run-a', dir }])).toThrow(/given twice/);
    expect(() => loadCorpus([{ runId: 'run-z', dir }])).toThrow(/belongs to run run-a/);
    // A capture deleted after the manifest was written: the loaded corpus no longer matches it.
    const second = join(dir, LAYOUT_INPUTS_DIR, `${outputs[1]!.cell.cellKey}.json`);
    const kept = readFileSync(second);
    rmSync(second);
    expect(() => loadCorpus([{ runId: 'run-a', dir }])).toThrow(/has 1 captures .* its manifest 2/);
    // Re-written manifest: consistent again, but the cell is missing and the gate fails on it.
    writeManifest(dir, { runId: 'run-a', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' });
    const summary = replayRuns(['run-a'], {}, { AI_EVAL_OUT: root });
    expect(summary).toMatchObject({ inputs: 1, identical: 1, missing: 1 });
    expect(gateFailures(summary, { identical: true })).toEqual(['1 cells report a layout but have no capture']);
    writeFileSync(second, kept);
    writeManifest(dir, { runId: 'run-a', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' });
    expect(gateFailures(replayRuns(['run-a'], {}, { AI_EVAL_OUT: root }), { identical: true })).toEqual([]);
  });

  it('M2: a stale capture of a re-run cell is removed before the run and never attaches to a cell whose layout differs', async () => {
    const root = tempRoot();
    const { dir, outputs } = await captureRun(root, 'run-a', ['b01']);
    const cell = outputs[0]!.cell;
    const file = join(dir, LAYOUT_INPUTS_DIR, `${cell.cellKey}.json`);
    // The resumed run re-ran the cell and it solved differently: its line now disagrees with the old file.
    writeFileSync(join(dir, 'cells.jsonl'), `${JSON.stringify({ ...cell, layout: { ...cell.layout!, solveMs: cell.layout!.solveMs + 1 } })}\n`);
    expect(writeManifest(dir, { runId: 'run-a', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' }))
      .toMatchObject({ count: 0, orphans: 1 });
    expect(loadCorpus([{ runId: 'run-a', dir }])).toMatchObject({ entries: [], orphans: 1, missing: [cell.cellKey] });
    removeCapture(dir, cell.cellKey);
    expect(existsSync(file)).toBe(false);
    removeCapture(dir, cell.cellKey);
  });

  it('M5: replay arms report validity and band overrun; a pair with an arm the pipeline would reject is left out of the judge', async () => {
    const root = tempRoot();
    const { dir, outputs } = await captureRun(root, 'run-a', ['b01', 'b02']);
    // Make the captured arm of b01 unshippable by lowering its band below the proposal total.
    const file = join(dir, LAYOUT_INPUTS_DIR, `${outputs[0]!.cell.cellKey}.json`);
    const capture = JSON.parse(readFileSync(file, 'utf8')) as LayoutCaptureFile;
    capture.proposal!.core.band!.max = capture.proposal!.core.band!.proposalTotal - 1;
    writeFileSync(file, JSON.stringify(capture));
    writeManifest(dir, { runId: 'run-a', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' });
    const out = join(root, 'replay');
    const summary = replayRuns(['run-a'], { out, render: true }, { AI_EVAL_OUT: root });
    const row = summary.rows.find((r) => r.briefId === 'b01')!;
    expect(row.baseline).toMatchObject({ status: 'COMPLETE', ok: true, unreachable: 0, overBand: true, shippable: false });
    expect(summary.rows.find((r) => r.briefId === 'b02')!.candidate.shippable).toBe(true);
    expect(summary.unshippable).toEqual({ baseline: 1, candidate: 1, regressed: [] });
    expect((JSON.parse(readFileSync(join(out, 'judge', 'key.json'), 'utf8')) as { cells: number }).cells).toBe(2);
    expect(readFileSync(join(out, 'report.md'), 'utf8')).toMatch(/unshippable arms .*baseline 1, candidate 1, regressed 0/);
    expect(summary.solver.sha256).toMatch(/^[0-9a-f]{64}$/);
    // A candidate arm rejected where the captured one was shippable fails the gate.
    expect(gateFailures({ ...summary, unshippable: { ...summary.unshippable, regressed: ['x'] } }, { identical: false })).toEqual([
      '1 candidate arms the pipeline would reject',
    ]);
  });

  it('AI-07 E9 judge follow-up: an input whose candidate places two or more items fewer than the baseline fails the gate', async () => {
    const root = tempRoot();
    await captureRun(root, 'run-a', ['b01', 'b02']);
    const summary = replayRuns(['run-a'], {}, { AI_EVAL_OUT: root });
    expect(summary.placedDrops).toEqual([]);
    expect(gateFailures(summary, { identical: false })).toEqual([]);
    const row = summary.rows.find((r) => r.briefId === 'b01')!;
    const withPlaced = (lost: number): ReplayRow[] =>
      summary.rows.map((r) => (r === row ? { ...r, candidate: { ...r.candidate, placed: r.baseline.placed - lost } } : r));
    // One item fewer is reported in the counts only; two or more is a gate failure naming the input.
    expect(placedDrops(withPlaced(1))).toEqual([]);
    expect(placedDrops(withPlaced(-3))).toEqual([]);
    // AI-07 E9e: instances the density drop removed (and the baseline placed) are not solver losses.
    expect(placedDrops(withPlaced(3).map((r) => (r.cellKey === row.cellKey ? { ...r, roomFullPlaced: 2 } : r)))).toEqual([]);
    const drops = placedDrops(withPlaced(PLACED_DROP_GATE));
    expect(drops).toEqual([`b01|${row.templateKey}|${row.repeat} ${row.cellKey.slice(0, 12)} (${row.baseline.placed} -> ${row.baseline.placed - 2})`]);
    expect(gateFailures({ ...summary, placedDrops: drops }, { identical: false })).toEqual([
      `1 inputs lose >= 2 placed items against the baseline: ${drops[0]}`,
    ]);
    expect(renderReplayReport({ ...summary, placedDrops: drops }, ['run-a'])).toContain(
      `inputs losing >= 2 placed items against the baseline: 1 (${drops[0]})`,
    );
  });

  it('no-loss review finding 6: lost items and lost brief essentials are listed per input against the baseline arm', async () => {
    const root = tempRoot();
    await captureRun(root, 'run-a', ['b01']);
    const corpus = loadCorpus([{ runId: 'run-a', dir: join(root, 'run-a') }]);
    const entry = corpus.entries[0]!;
    const input = deserialiseLayoutInput(entry.capture.input);
    const base = entry.capture.result;
    expect(base.placed.length).toBeGreaterThan(1);
    const category = (id: string) => input.products.get(input.requests.find((r) => r.itemId === id)!.productId)!.categorySlug!;
    const gone = base.placed[0]!;
    const fewer = { ...base, placed: base.placed.filter((i) => i !== gone) };
    const essential = category(gone.id);
    // The category is lost when no other placed item carries it.
    const stillThere = fewer.placed.some((i) => category(i.id) === essential);
    expect(lostCategories(input, base, fewer, [essential, 'not-requested'])).toEqual({
      lostItems: [essential],
      lostEssentials: stillThere ? [] : [essential],
      excludedEssentials: [],
    });
    expect(lostCategories(input, base, base, [essential])).toEqual({ lostItems: [], lostEssentials: [], excludedEssentials: [] });
    // AI-07 E9e: an item the pre-A5 drop removed is no solver loss; an essential lost only through it is listed apart.
    expect(lostCategories(input, base, fewer, [essential], new Set([gone.id]))).toEqual({
      lostItems: [], lostEssentials: [], excludedEssentials: stillThere ? [] : [essential],
    });
    // Through the replay: the injected essentials map, the summary lines and the report.
    const summary = replayRuns(['run-a'], { essentials: new Map([['b01', [essential]]]) }, { AI_EVAL_OUT: root });
    expect(summary.essentialDrops).toEqual([]);
    expect(summary.itemDrops).toBe(0);
    expect(renderReplayReport(summary, ['run-a'])).toContain('inputs losing a brief essential against the baseline: 0');
  });

  it('refuses to mix manifests of different code states and captures that do not belong to their manifest', async () => {
    const root = tempRoot();
    const a = await captureRun(root, 'run-a', ['b01']);
    const b = await captureRun(root, 'run-b', ['b02'], { headSha: 'other-head' });
    expect(() => loadCorpus([{ runId: 'run-a', dir: a.dir }, { runId: 'run-b', dir: b.dir }])).toThrow(/refusing to mix manifests \(headSha/);
    // Same code state, another config (the hard probes): allowed.
    const c = await captureRun(root, 'run-c', ['b03'], { configHash: 'cfg-hard' });
    expect(loadCorpus([{ runId: 'run-a', dir: a.dir }, { runId: 'run-c', dir: c.dir }]).entries).toHaveLength(2);
    // A capture whose config is not its manifest's.
    const file = join(a.dir, LAYOUT_INPUTS_DIR, MANIFEST_FILE);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), configHash: 'cfg-other' }));
    expect(() => loadCorpus([{ runId: 'run-a', dir: a.dir }])).toThrow(/does not belong to its manifest/);
    expect(() => loadCorpus([{ runId: 'none', dir: join(root, 'none') }])).toThrow(/no layout-inputs/);
  });

  it('AI-07 E10a1: reads version 1 corpora as importance none and never mixes a version 1 run with a version 2 run', async () => {
    const root = tempRoot();
    const v2 = await captureRun(root, 'run-v2', ['b01']);
    const v1 = await captureRun(root, 'run-v1', ['b02']);
    // Turn run-v1 into a pre-E10 corpus: version 1 captures without the request fields and a manifest without `importance`.
    const inputs = join(v1.dir, LAYOUT_INPUTS_DIR);
    for (const name of readdirSync(inputs).filter((f) => f !== MANIFEST_FILE)) {
      const capture = JSON.parse(readFileSync(join(inputs, name), 'utf8')) as LayoutCaptureFile;
      capture.version = 1;
      capture.input.requests = capture.input.requests.map(({ priority: _p, essential: _e, ...r }) => r);
      writeFileSync(join(inputs, name), JSON.stringify(capture));
    }
    const { importance, ...rest } = writeManifest(v1.dir, { runId: 'run-v1', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' });
    expect(importance).toBe('none');
    writeFileSync(join(inputs, MANIFEST_FILE), JSON.stringify({ ...rest, version: 1 }));
    const old = loadCorpus([{ runId: 'run-v1', dir: v1.dir }]);
    expect(old.manifests).toEqual([expect.objectContaining({ version: 1, importance: 'none' })]);
    expect(old.entries[0]!.capture.input.requests.some((r) => 'priority' in r || 'essential' in r)).toBe(false);
    expect(loadCorpus([{ runId: 'run-v2', dir: v2.dir }]).manifests).toEqual([expect.objectContaining({ version: 2, importance: 'captured' })]);
    expect(() => loadCorpus([{ runId: 'run-v2', dir: v2.dir }, { runId: 'run-v1', dir: v1.dir }])).toThrow(/refusing to mix manifests \(version/);
    // The v1 corpus still replays byte for byte.
    expect(replayRuns(['run-v1'], {}, { AI_EVAL_OUT: root })).toMatchObject({ inputs: 1, identical: 1 });
    // A capture whose version is not its manifest's, and an unknown manifest version, are refused.
    writeFileSync(join(inputs, MANIFEST_FILE), JSON.stringify({ ...rest, version: 2, importance: 'none' }));
    expect(() => loadCorpus([{ runId: 'run-v1', dir: v1.dir }])).toThrow(/is version 1, its manifest version 2/);
    // Review finding 4: a v2 manifest whose importance label does not describe its captures is refused.
    const v2Manifest = join(v2.dir, LAYOUT_INPUTS_DIR, MANIFEST_FILE);
    writeFileSync(v2Manifest, JSON.stringify({ ...JSON.parse(readFileSync(v2Manifest, 'utf8')), importance: 'none' }));
    expect(() => loadCorpus([{ runId: 'run-v2', dir: v2.dir }])).toThrow(/manifest importance none, its captures captured/);
    writeFileSync(join(inputs, MANIFEST_FILE), JSON.stringify({ ...rest, version: 3 }));
    expect(() => loadCorpus([{ runId: 'run-v1', dir: v1.dir }])).toThrow(/manifest version 3/);
  });

  it('the replay reproduces every captured result, is deterministic, and --render writes both arms into one blind inbox', async () => {
    const root = tempRoot();
    await captureRun(root, 'run-a', ['b01', 'b02']);
    const out = join(root, 'replay');
    const env = { AI_EVAL_OUT: root };
    const summary = replayRuns(['run-a'], { out, render: true }, env);
    expect(summary).toMatchObject({ inputs: 2, identical: 2, deterministic: 2, moved: 0, orphans: 0, missing: 0 });
    expect(summary.arms.candidate.placed).toBe(summary.arms.baseline.placed);
    expect(summary.metrics.floatingRatio.delta).toBe(0);
    expect(summary.arms.candidate.search).toEqual(summary.arms.baseline.search);
    expect(JSON.stringify(replayRuns(['run-a'], {}, env).rows.map((r) => [r.identical, r.candidate.quality, r.candidate.search])))
      .toBe(JSON.stringify(summary.rows.map((r) => [r.identical, r.candidate.quality, r.candidate.search])));
    expect(readFileSync(join(out, 'report.md'), 'utf8')).toMatch(/reproduced byte for byte 2\/2, deterministic 2\/2/);
    const key = JSON.parse(readFileSync(join(out, 'judge', 'key.json'), 'utf8')) as { cells: number; opaque: Record<string, { kind: string; run?: string }> };
    expect(key.cells).toBe(4);
    const cells = Object.values(key.opaque).filter((e) => e.kind === 'cell');
    expect(new Set(cells.map((e) => e.run))).toEqual(new Set(['baseline', 'candidate']));
    expect(existsSync(join(out, 'judge', 'inbox', 'batch-01.json'))).toBe(true);
    expect(existsSync(join(out, 'judge', 'inbox', 'key.json'))).toBe(false);
  });

  it('aggregates the layout of live cells and pairs layout metrics by brief, room and repeat', () => {
    const quality: LayoutQuality = { floorItems: 4, floating: 1, floatingRatio: 0.25, floatingByCategory: { sehpa: 1 }, orientationChecked: 2, orientationErrors: 1, orientationErrorsDefault: 0, orientationErrorsNamed: 1, relatedItems: 2, nearestRelatedGapM: 0.4, relatedExcessGapM: 0.1, relatedFarShare: 0.5, walkwayWidthM: 0.8, densityRatio: 0.3, windowFrontItems: 1, groupCohesion: 0.5, groupPredicates: 4, groupSatisfied: 2, useZoneIntrusions: 1, useZoneIntrusionM2: 0.2, useZoneWallBlocked: 0 };
    const layout = (over: Partial<LayoutQuality> = {}, solveMs = 100) => ({ solveMs, search: { cost: 1000, total: 50 }, requests: 5, placed: 4, unplaced: { NO_FIT: 1 }, quality: { ...quality, ...over } });
    const base = [fakeCell({ briefId: 'b01', layout: layout() }), fakeCell({ briefId: 'b02', layout: layout({ nearestRelatedGapM: null }) }), fakeCell({ briefId: 'b03' })];
    const cand = [
      fakeCell({ briefId: 'b01', layout: layout({ floatingRatio: 0, orientationErrors: 0 }, 300) }), fakeCell({ briefId: 'b02', layout: layout() }),
      fakeCell({ briefId: 'b04', layout: layout(), excluded: true }),
    ];
    const agg = layoutAggregates(cand);
    expect(agg).toMatchObject({ cells: 2, placed: 8, requests: 10, unplacedHistogram: { NO_FIT: 2 }, solveMs: { p50: 100, p95: 300, max: 300 } });
    expect(agg.metrics.floatingRatio).toEqual({ n: 2, mean: 0.125 });
    expect(layoutAggregates(base).metrics.nearestRelatedGapM).toEqual({ n: 1, mean: 0.4 });
    const deltas = Object.fromEntries(compareLayout('previous', 'run-x', base, cand).map((c) => [c.metric, c.delta]));
    expect(deltas.floatingRatio).toMatchObject({ n: 2, mean: -0.125 });
    expect(deltas.orientationErrors).toMatchObject({ n: 2, mean: -0.5 });
    expect(deltas.nearestRelatedGapM!.n).toBe(1);

    const results = buildResults({
      runId: 'r', label: '', mode: 'propose', matrix: 'core', split: 'all', repeat: 1, cap: 1, cells: cand,
      catalogue: { hash: 'h', products: 1, emptyCategories: [], categoryEmptyStatic: [] },
      config: { hash: 'c', diffHash: 'd', diffStat: '', headSha: 'h', model: 'm', effort: {}, maxTokens: {}, env: {}, promptHashes: {}, briefsHash: 'b' },
      layoutComparisons: compareLayout('previous', 'run-x', base, cand),
    });
    const report = renderReport(results);
    expect(report).toMatch(/## Layout \(AI-07 E9a, code-scored\)/);
    expect(report).toMatch(/\| floatingRatio \| 2 \| 0\.125 \|/);
    expect(report).toMatch(/### Paired layout deltas/);
    expect(renderReport(buildResults({ ...results, cells: [fakeCell()], cap: 1, catalogue: results.catalogue, config: results.config }))).not.toMatch(/## Layout/);
  });
});

describe('AI-07 E10a2 replay tooling (frozen brief index, importance, reversed check, placed-drop accounting)', () => {
  const roots: string[] = [];
  const tempRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'e10a2-layout-'));
    roots.push(root);
    return root;
  };
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const cellLabelOf = (r: ReplayRow) => `${r.briefId}|${r.templateKey}|${r.repeat} ${r.cellKey.slice(0, 12)}`;
  const meta = { runId: '', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' };

  /** A capture run turned into a pre-E10 corpus: version 1 captures without the request fields (as `e9c0-*` / `e9e-*`). */
  async function noneRun(root: string, runId: string, briefs: string[]) {
    const run = await captureRun(root, runId, briefs);
    const inputs = join(run.dir, LAYOUT_INPUTS_DIR);
    for (const name of readdirSync(inputs).filter((f) => f !== MANIFEST_FILE)) {
      const capture = JSON.parse(readFileSync(join(inputs, name), 'utf8')) as LayoutCaptureFile;
      capture.version = 1;
      capture.input.requests = capture.input.requests.map(({ priority: _p, essential: _e, ...r }) => r);
      writeFileSync(join(inputs, name), JSON.stringify(capture));
    }
    const { importance: _i, ...rest } = writeManifest(run.dir, { ...meta, runId });
    writeFileSync(join(inputs, MANIFEST_FILE), JSON.stringify({ ...rest, version: 1 }));
    return run;
  }
  const A_JSON = `${'a'.repeat(64)}.json`, Z_JSON = `${'f'.repeat(64)}.json`;
  /** A brief cache holding the brief the scripted model wrote, plus one unrelated brief; the index allows only the first. */
  function briefCache(root: string) {
    const dir = join(root, 'brief-cache');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, A_JSON), JSON.stringify(briefOut()));
    writeFileSync(join(dir, Z_JSON), JSON.stringify(briefOut({ summary: 'Başka bir salon.' })));
    const manifest = buildBriefManifest(dir);
    const allow = new Map([...allowOf(manifest)].filter(([name]) => name === A_JSON));
    return { dir, allow, manifest };
  }

  it('the frozen index loads only allowed files and refuses a missing or changed one; a tampered manifest is refused', () => {
    const root = tempRoot();
    const { dir, allow, manifest } = briefCache(root);
    expect(manifest).toMatchObject({ version: 1, count: 2 });
    expect(new BriefIndex(dir, allow).files).toBe(1);
    expect(new BriefIndex(dir).files).toBe(2);
    writeFileSync(join(dir, Z_JSON), '{}');
    expect(new BriefIndex(dir, allow).files).toBe(1); // an unlisted file is ignored, whatever it holds
    writeFileSync(join(dir, A_JSON), JSON.stringify(briefOut({ summary: 'changed' })));
    expect(() => new BriefIndex(dir, allow)).toThrow(/a{64}\.json changed since the manifest/);
    rmSync(join(dir, A_JSON));
    expect(() => new BriefIndex(dir, allow)).toThrow(/1 allowed brief-cache files are missing/);
    const file = join(root, 'manifest.json');
    writeFileSync(file, JSON.stringify(manifest));
    expect(readBriefManifest(file).listSha256).toBe(manifest.listSha256);
    writeFileSync(file, JSON.stringify({ ...manifest, files: [{ ...manifest.files[0]!, sha256: '0'.repeat(64) }, manifest.files[1]] }));
    expect(() => readBriefManifest(file)).toThrow(/list hash does not match/);
    // Review finding 3: a manifest can never point outside the cache directory.
    writeFileSync(file, JSON.stringify({ ...manifest, dir: '../..' }));
    expect(() => readBriefManifest(file)).toThrow(/dir must be brief-cache/);
    for (const name of ['../secret.json', 'sub/x.json', 'a.json']) {
      writeFileSync(file, JSON.stringify({ ...manifest, files: [{ name, sha256: '0'.repeat(64) }] }));
      expect(() => readBriefManifest(file)).toThrow(/invalid file entry/);
    }
  });

  it('metaOf + fillImportance rebuild exactly the fields the pipeline sent; moved items are 5/true, a headboard beside a bed 0/false', async () => {
    const root = tempRoot();
    const { dir, allow } = briefCache(root);
    const { outputs } = await captureRun(root, 'run-a', ['b01']);
    const capture = JSON.parse(JSON.stringify(outputs[0]!.layoutCapture)) as LayoutCaptureFile;
    const sent = new Map(capture.input.requests.map((r) => [r.itemId, { priority: r.priority, essential: r.essential }]));
    const m = new BriefIndex(dir, allow).metaOf(capture);
    expect(m.match).toBe('exact');
    const plain = stripImportance(deserialiseLayoutInput(capture.input));
    const fill = fillImportance(capture, plain, m);
    expect(fill).toMatchObject({ match: 'exact', moved: 0, headboards: [], unfilled: 0, fromSlot: plain.requests.length });
    expect(new Map(fill.input.requests.map((r) => [r.itemId, { priority: r.priority, essential: r.essential }]))).toEqual(sent);
    expect(plain.requests.some((r) => 'priority' in r)).toBe(false); // the input is not mutated

    // Headboard rule: a `yatak-basligi` request while a `yatak` is requested reads 0/false; without a bed its slot's values.
    const [sofa, other] = [plain.requests.find((r) => capture.proposal!.requestSlots[r.itemId]?.category === 'kanepe')!, plain.requests.find((r) => capture.proposal!.requestSlots[r.itemId]?.category === 'tv-unitesi')!];
    const withBed: LayoutCaptureFile = JSON.parse(JSON.stringify(capture));
    withBed.proposal!.requestSlots[other.itemId]!.category = 'yatak-basligi';
    const bedInput = { ...plain, products: new Map([...plain.products].map(([id, p]) => [id, id === sofa.productId ? { ...p, categorySlug: 'yatak' } : p])) };
    const hb = fillImportance(withBed, bedInput, m);
    expect(hb.headboards).toEqual([other.itemId]);
    expect(hb.input.requests.find((r) => r.itemId === other.itemId)).toMatchObject({ priority: 0, essential: false });
    expect(fillImportance(withBed, plain, m).input.requests.find((r) => r.itemId === other.itemId)).toMatchObject({ priority: 4, essential: true });
    // A request whose id is a scene item is a moved item: 5/true; a `none` match fills nothing.
    const movedInput = { ...plain, scene: { ...plain.scene, items: [...plain.scene.items, { ...capture.result.placed.find((i) => i.id === other.itemId)! }] } };
    const mv = fillImportance(capture, movedInput, m);
    expect(mv.moved).toBe(1);
    expect(mv.input.requests.find((r) => r.itemId === other.itemId)).toMatchObject({ priority: 5, essential: true });
    const none: SlotMeta = { roomType: null, slots: new Map(), match: 'none' };
    expect(fillImportance(capture, plain, none)).toMatchObject({ match: 'none', fromSlot: 0, input: plain });
    // Review finding 8: a pinned slot (`p…`) is essential whatever its must-have, and a pinned headboard never yields to a bed.
    const pinnedCapture: LayoutCaptureFile = JSON.parse(JSON.stringify(withBed));
    pinnedCapture.proposal!.requestSlots[other.itemId]!.slotId = 'p1';
    const pinnedMeta: SlotMeta = { ...m, slots: new Map([...m.slots, ['p1', { priority: 2, mustHave: false, count: 1 }]]) };
    const pinnedFill = fillImportance(pinnedCapture, bedInput, pinnedMeta);
    expect(pinnedFill.headboards).toEqual([]);
    expect(pinnedFill.input.requests.find((r) => r.itemId === other.itemId)).toMatchObject({ priority: 2, essential: true });
  });

  it('metaOf merges briefs that agree on the slots but disagree on priority / must-have conservatively (ambiguous)', async () => {
    const root = tempRoot();
    const { dir } = briefCache(root);
    const { outputs } = await captureRun(root, 'run-a', ['b01']);
    const capture = JSON.parse(JSON.stringify(outputs[0]!.layoutCapture)) as LayoutCaptureFile;
    const slots = (briefOut().slots as Record<string, unknown>[]).map((sl) => (sl.category === 'tv-unitesi' ? { ...sl, priority: 2, mustHave: false } : sl.category === 'hali' ? { ...sl, priority: 5, mustHave: true } : sl));
    writeFileSync(join(dir, Z_JSON), JSON.stringify(briefOut({ slots })));
    const both = new BriefIndex(dir, allowOf(buildBriefManifest(dir)));
    const m = both.metaOf(capture);
    expect(m.match).toBe('ambiguous');
    const tvSlot = capture.proposal!.requestSlots[capture.input.requests.find((r) => capture.proposal!.requestSlots[r.itemId]!.category === 'tv-unitesi')!.itemId]!.slotId;
    expect(m.slots.get(tvSlot)).toMatchObject({ priority: 4, mustHave: true }); // max priority, OR of must-have
    const fill = fillImportance(capture, stripImportance(deserialiseLayoutInput(capture.input)), m);
    expect(fill.match).toBe('ambiguous');
    expect(fill.input.requests.every((r) => r.essential === true)).toBe(true);
  });

  it('AI-07 E10e-w (review F1): a post-rule capture matches a brief whose unasked window was left out; a pre-rule capture matches as legacy', async () => {
    const root = tempRoot();
    const { dir } = briefCache(root);
    const { outputs } = await captureRun(root, 'run-a', ['b01']);
    const capture = JSON.parse(JSON.stringify(outputs[0]!.layoutCapture)) as LayoutCaptureFile;
    expect(capture.proposal!.core.slots.some((x) => x.category === 'pencere')).toBe(false);
    // Post-rule: the cached brief also has an unnamed window (last, so no id moves); the capture's core has none.
    const withWindow = briefOut({ slots: [...(briefOut().slots as Record<string, unknown>[]), { category: 'pencere', surfaceTarget: 'NONE', count: 1, priority: 2, mustHave: false, named: false, colours: [] }] });
    writeFileSync(join(dir, A_JSON), JSON.stringify(withWindow));
    rmSync(join(dir, Z_JSON));
    const post = new BriefIndex(dir);
    expect(post.metaOf(capture)).toMatchObject({ match: 'exact' });
    expect(post.metaOf(capture).legacyOpenings).toBeUndefined();
    expect(post.legacyMatches).toBe(0);
    // Pre-rule: the capture planned the door although the brief left `named` false (the pipeline before E10e-w).
    const unnamedDoor = briefOut({ slots: (briefOut().slots as Record<string, unknown>[]).map((sl) => (sl.category === 'kapi' ? { ...sl, named: false } : sl)) });
    expect(capture.proposal!.core.slots.some((x) => x.category === 'kapi')).toBe(true);
    writeFileSync(join(dir, A_JSON), JSON.stringify(unnamedDoor));
    const pre = new BriefIndex(dir);
    expect(pre.metaOf(capture)).toMatchObject({ match: 'exact', legacyOpenings: true });
    expect(pre.legacyMatches).toBe(1);
  });

  it('--importance fills a none corpus (coverage, metrics, still byte-identical), is refused on a captured corpus; --strip-importance', async () => {
    const root = tempRoot();
    const { dir, allow } = briefCache(root);
    const briefIndex = { index: new BriefIndex(dir, allow), manifestSha256: 'f'.repeat(64), files: 1 };
    const env = { AI_EVAL_OUT: root };
    await noneRun(root, 'run-none', ['b01', 'b02']);
    const plain = replayRuns(['run-none'], { reversedCheck: true }, env);
    expect(plain.importance.mode).toBe('none');
    expect(plain.splits.all!.candidate.essentialPlacedShare).toBeNull();
    expect(plain.reversed).toEqual({ checked: 2, identical: 2, differing: [] });
    const out = join(root, 'replay');
    const s = replayRuns(['run-none'], { importance: true, briefIndex, out }, env);
    expect(s).toMatchObject({ inputs: 2, identical: 2, deterministic: 2, briefIndex: { manifestSha256: 'f'.repeat(64), files: 1 } });
    expect(s.importance).toMatchObject({ mode: 'reconstructed', coverage: { exact: 2, ambiguous: 0, none: 0 }, requests: { moved: 0, headboards: 0, unfilled: 0 } });
    const all = s.splits.all!;
    expect(all.candidate.essentialPlacedShare).toBe(1);
    expect(all.candidate.essentialRequests).toBe(4); // kanepe and tv-unitesi in both inputs
    expect(all.baseline.evalEssentialCoverage).toBe(1);
    expect(all.candidate).toMatchObject({ roomFullSolver: 0, displaceRetry: {}, yielded: {} });
    expect(s.trades).toEqual([]);
    expect(JSON.parse(readFileSync(join(out, 'replay.json'), 'utf8')).briefIndex.manifestSha256).toBe('f'.repeat(64));
    expect(readFileSync(join(out, 'report.md'), 'utf8')).toMatch(/coverage: inputs exact 2 \/ ambiguous 0 \/ none 0/);
    // A captured (v2) corpus already carries the pipeline's fields: --importance is refused, --strip-importance is the E9 arm.
    await captureRun(root, 'run-v2', ['b01']);
    expect(() => replayRuns(['run-v2'], { importance: true, briefIndex }, env)).toThrow(/refused on a corpus captured with importance/);
    const stripped = replayRuns(['run-v2'], { stripImportance: true }, env);
    expect(stripped).toMatchObject({ identical: 1, importance: { mode: 'stripped', coverage: { captured: 1 } } });
    expect(stripped.splits.all!.candidate.essentialPlacedShare).toBe(1);
    expect(() => replayRuns(['run-v2'], { importance: true, stripImportance: true }, env)).toThrow(/exclude each other/);
  });

  it('cross-tab: registers the best trigger form, and refuses to register when a rebuilt render is not the judged text', () => {
    const r = (i: number, cramped: boolean, walkway: number, intrusions: number, verified: boolean | null = true): CrossRender => ({
      round: 'e9e', arm: 'baseline', id: `j${i}`, cellKey: `c${i}`, pairId: '', duplicate: false, cramped, placement: 3, verified,
      quality: { walkwayWidthM: walkway, useZoneIntrusions: intrusions, densityRatio: 0.2 }, cap: 0.65, estimate: 0.2,
    });
    const renders = [r(1, true, 0.7, 0), r(2, true, 0.9, 2), r(3, false, 0.9, 0), r(4, false, 0.9, 0)];
    const ok = renderCrossTab(renders, [], ['e9e']);
    expect(ok.registration).toMatchObject({ proxy: 'walkwayWidthM < 0.8 or useZoneIntrusions > 0', balancedAccuracy: 1 });
    const bad = renderCrossTab([...renders.slice(0, 3), r(4, false, 0.9, 0, false)], [], ['e9e']);
    expect(bad.registration.proxy).toBeNull();
    expect(bad.registration.rule).toMatch(/refused: 1 rebuilt renders differ .*e9e\/j4/);
    expect(renderCrossTab([...renders.slice(0, 3), r(4, false, 0.9, 0, null)], [], ['e9e']).report).toMatch(/without an inbox file in the checked rounds \(e9e\): 1/);
  });

  it('--reversed-check compares canonically; a difference fails the gate', async () => {
    const root = tempRoot();
    await captureRun(root, 'run-a', ['b01']);
    const corpus = loadCorpus([{ runId: 'run-a', dir: join(root, 'run-a') }]);
    const input = deserialiseLayoutInput(corpus.entries[0]!.capture.input);
    const forward = solveLayout(input), back = solveLayout(reversedInput(input));
    const rev = reversedInput(input);
    expect(canonicalResult(back, rev)).toBe(canonicalResult(forward, input));
    // The raw order follows the request order; the canonical form does not.
    expect(canonicalResult({ ...forward, placed: [...forward.placed].reverse(), unplaced: [...forward.unplaced].reverse() }, input)).toBe(canonicalResult(forward, input));
    expect(canonicalResult({ ...forward, placed: forward.placed.slice(1) }, input)).not.toBe(canonicalResult(forward, input));
    // Review finding 2: an INVALID_INPUT result; its error indices are positions the reversal permutes, mapped to item ids.
    const relations = input.relations as { items: { item: string }[] };
    const bad = { ...input, relations: { ...relations, items: relations.items.map((r, i) => (i === 0 ? { ...r, facing: 'no-such-item' } : r)) } } as typeof input;
    const invalid = solveLayout(bad), invalidBack = solveLayout(reversedInput(bad));
    expect(invalid.status).toBe('INVALID_INPUT');
    expect(invalid.relationErrors.length).toBeGreaterThan(0);
    if (bad.requests.length > 1) expect(JSON.stringify(invalidBack.relationErrors)).not.toBe(JSON.stringify(invalid.relationErrors));
    expect(canonicalResult(invalidBack, reversedInput(bad))).toBe(canonicalResult(invalid, bad));
    const e0 = invalid.relationErrors[0]!;
    const recoded = { ...invalid, relationErrors: [{ ...e0, code: `${e0.code}_X` }, ...invalid.relationErrors.slice(1)] };
    expect(canonicalResult(recoded, bad)).not.toBe(canonicalResult(invalid, bad));
    const unattributed = { ...invalid, relationErrors: [{ ...e0, requestIndex: null, relationIndex: null }, ...invalid.relationErrors.slice(1)] };
    if (e0.requestIndex !== null || e0.relationIndex !== null) expect(canonicalResult(unattributed, bad)).not.toBe(canonicalResult(invalid, bad));
    const other = { ...invalid, relationErrors: [{ ...e0, requestIndex: e0.requestIndex === 0 ? 1 : 0 }, ...invalid.relationErrors.slice(1)] };
    if (bad.requests.length > 1) expect(canonicalResult(other, bad)).not.toBe(canonicalResult(invalid, bad));
    const s = replayRuns(['run-a'], { reversedCheck: true }, { AI_EVAL_OUT: root });
    expect(gateFailures(s, { identical: true })).toEqual([]);
    expect(gateFailures({ ...s, reversed: { checked: 1, identical: 0, differing: ['x'] } }, { identical: true })).toEqual(['1 inputs differ on the reversed input']);
  });

  it('placed-drop accounting: solver ROOM_FULL yields and items traded for more essentials leave the gate and are listed', async () => {
    const root = tempRoot();
    const { outputs } = await captureRun(root, 'run-a', ['b01']);
    const capture = JSON.parse(JSON.stringify(outputs[0]!.layoutCapture)) as LayoutCaptureFile;
    // The scripted World requests a sofa (p5, essential) and a TV unit; the TV unit is made optional here (p2).
    const captured = deserialiseLayoutInput(capture.input);
    const ref = { ...captured, requests: captured.requests.map((r) => (capture.proposal!.requestSlots[r.itemId]!.category === 'tv-unitesi' ? { ...r, priority: 2, essential: false } : r)) };
    const base = capture.result;
    const cat = (id: string) => capture.proposal!.requestSlots[id]!.category;
    const idOf = (c: string) => base.placed.find((i) => cat(i.id) === c)!.id;
    const without = (r: typeof base, id: string, reason: string) => ({
      ...r, placed: r.placed.filter((i) => i.id !== id), unplaced: [...r.unplaced, { itemId: id, reason: reason as 'NO_FIT', issueCodes: [] }],
    });
    // A synthetic yield: the optional TV unit reported as solver ROOM_FULL.
    const yielded = tradesOf(ref, base, without(base, idOf('tv-unitesi'), 'ROOM_FULL'));
    expect(yielded).toMatchObject({ yieldDrops: ['tv-unitesi'], essentialTrades: [], trades: ['-tv-unitesi(p2)'] });
    // A synthetic essential trade: the baseline lacks the essential sofa, the candidate places it and gives up the TV unit.
    const noSofa = without(base, idOf('kanepe'), 'NO_FIT');
    const traded = tradesOf(ref, noSofa, without(base, idOf('tv-unitesi'), 'NO_FIT'));
    expect(traded).toMatchObject({ yieldDrops: [], essentialTrades: ['tv-unitesi'], trades: ['+kanepe(p5,e)', '-tv-unitesi(p2)'] });
    expect(traded.counts.candidate[0]).toBe(traded.counts.baseline[0]! + 1);
    // The reverse (an essential lost for an optional item) is no essential trade.
    expect(tradesOf(ref, without(base, idOf('tv-unitesi'), 'NO_FIT'), noSofa).essentialTrades).toEqual([]);
    // Review finding 1: a lost essential is never a trade or a yield, even when the candidate places more essentials.
    const allEssential = { ...captured, requests: [...captured.requests, { ...captured.requests.find((r) => r.itemId === idOf('kanepe'))!, itemId: 'extra-sofa' }] };
    const sofaItem = base.placed.find((i) => i.id === idOf('kanepe'))!;
    const onlyTv = { ...base, placed: base.placed.filter((i) => i.id === idOf('tv-unitesi')) };
    const twoSofas = { ...base, placed: [sofaItem, { ...sofaItem, id: 'extra-sofa' }], unplaced: [{ itemId: idOf('tv-unitesi'), reason: 'NO_FIT' as const, issueCodes: [] }] };
    const netGain = tradesOf(allEssential, onlyTv, twoSofas);
    expect(netGain.counts.candidate[0]).toBe(netGain.counts.baseline[0]! + 1);
    expect(netGain).toMatchObject({ essentialTrades: [], yieldDrops: [], essentialLost: ['tv-unitesi'] });
    // E10b2: the TV unit is a member of the sofa's group (no root); net +2 essentials for it is a trade the solver allows, so it
    // is listed as an essential trade `(e)`, not a loss (net +1 above stays a loss).
    const threeSofas = { ...twoSofas, placed: [...twoSofas.placed, { ...sofaItem, id: 'extra-sofa-2' }] };
    const threeInput = { ...allEssential, requests: [...allEssential.requests, { ...allEssential.requests.at(-1)!, itemId: 'extra-sofa-2' }] };
    expect(tradesOf(threeInput, onlyTv, threeSofas)).toMatchObject({ essentialTrades: ['tv-unitesi(e)'], essentialLost: [] });
    // E10b2 review E2-3b: the sofa (a root) and the TV unit (a member) given up together, for six more essentials: the root loss
    // fails the trade rule, so both stay essential losses, neither is an `(e)` trade.
    const sofaReq = captured.requests.find((r) => r.itemId === idOf('kanepe'))!;
    const extras = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'];
    const manyInput = { ...captured, requests: [...captured.requests, ...extras.map((id) => ({ ...sofaReq, itemId: id }))] };
    const manySofas = {
      ...base,
      placed: [...base.placed.filter((i) => i.id !== idOf('kanepe') && i.id !== idOf('tv-unitesi')), ...extras.map((id) => ({ ...sofaItem, id }))],
    };
    expect(tradesOf(manyInput, base, manySofas)).toMatchObject({ essentialTrades: [], essentialLost: ['kanepe', 'tv-unitesi'] });
    const essentialYield = tradesOf(captured, base, without(base, idOf('tv-unitesi'), 'ROOM_FULL'));
    expect(essentialYield).toMatchObject({ yieldDrops: [], essentialTrades: [], essentialLost: ['tv-unitesi'] });

    const summary = replayRuns(['run-a'], {}, { AI_EVAL_OUT: root });
    const row = summary.rows[0]!;
    const lose = (n: number, over: Partial<ReplayRow> = {}): ReplayRow[] => [{ ...row, ...over, candidate: { ...row.candidate, placed: row.baseline.placed - n } }];
    expect(placedDrops(lose(3))).toHaveLength(1);
    expect(placedDrops(lose(3, { yieldDrops: ['hali', 'sehpa'] }))).toEqual([]);
    expect(placedDrops(lose(3, { essentialTrades: ['hali', 'sehpa'] }))).toEqual([]);
    expect(placedDrops(lose(3, { yieldDrops: ['hali'] }))).toHaveLength(1);
    // A lost essential stays in the count and fails the gate on its own.
    expect(placedDrops(lose(2, { essentialLost: ['kanepe'] }))).toHaveLength(1);
    const lostSummary = summarise(loadCorpus([{ runId: 'run-a', dir: join(root, 'run-a') }]), lose(1, { essentialLost: ['kanepe'] }), summary.solver, false, { importance: 'reconstructed' });
    expect(gateFailures(lostSummary, { identical: false })).toEqual([`1 inputs lose an essential item against the baseline: ${cellLabelOf(row)}: kanepe`]);
    // E10b review finding 3: a reviewed residual (exact cell and categories) is listed, not failing; anything more still fails.
    expect(Object.keys(ESSENTIAL_LOST_ALLOWED).sort()).toEqual(['5a2c7b30f7ed', 'caf94fd797ca', 'df182ee181bc']);
    const residual = (lost: string[]) => lose(1, { cellKey: `df182ee181bc${row.cellKey.slice(12)}`, essentialLost: lost });
    expect(essentialLossAllowed(residual(['gardirop'])[0]!)).toBe(true);
    expect(essentialLossAllowed(residual(['gardirop', 'yatak'])[0]!)).toBe(false);
    expect(essentialLossAllowed(residual(['yatak'])[0]!)).toBe(false);
    expect(essentialLossAllowed({ cellKey: row.cellKey, essentialLost: ['gardirop'] })).toBe(row.cellKey.startsWith('df182ee181bc'));
    const allowed = summarise(loadCorpus([{ runId: 'run-a', dir: join(root, 'run-a') }]), residual(['gardirop']), summary.solver, false, { importance: 'reconstructed' });
    expect(gateFailures(allowed, { identical: false })).toEqual([]);
    expect(allowed.essentialLostAllowed).toHaveLength(1);
    expect(renderReplayReport(allowed, ['run-a'])).toContain('reviewed residuals (ESSENTIAL_LOST_ALLOWED) 1');
    const extra = summarise(loadCorpus([{ runId: 'run-a', dir: join(root, 'run-a') }]), residual(['gardirop', 'yatak']), summary.solver, false, { importance: 'reconstructed' });
    expect(gateFailures(extra, { identical: false })).toHaveLength(1);
    // Listed by cell in the summary and the report.
    const rows = summary.rows.map((r) => ({ ...r, importance: { source: 'reconstructed' as const, match: 'exact' as const, fromSlot: 2, moved: 0, headboards: 0, unfilled: 0, counts: null }, yieldDrops: ['tv-unitesi'], essentialTrades: ['sehpa'] }));
    const listed = summarise(loadCorpus([{ runId: 'run-a', dir: join(root, 'run-a') }]), rows, summary.solver, false, { importance: 'reconstructed' });
    const label = cellLabelOf(row);
    expect(listed).toMatchObject({ yieldDrops: [`${label}: tv-unitesi`], essentialTrades: [`${label}: sehpa`] });
    expect(renderReplayReport(listed, ['run-a'])).toContain(`placed-drop accounting: yield drops 1 (${label}: tv-unitesi); essential trades 1 (${label}: sehpa)`);
  });
});

describe('AI-07 E10e-a capacity guard simulation and calibration (eval only)', () => {
  const roots: string[] = [];
  const tempRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'e10ea-layout-'));
    roots.push(root);
    return root;
  };
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const meta = { runId: '', configHash: 'cfg', headSha: 'head', diffHash: 'diff', renderVersion: 'render.v2', catalogueHash: 'cat' };
  async function noneRun(root: string, runId: string, briefs: string[]) {
    const run = await captureRun(root, runId, briefs);
    const inputs = join(run.dir, LAYOUT_INPUTS_DIR);
    for (const name of readdirSync(inputs).filter((f) => f !== MANIFEST_FILE)) {
      const capture = JSON.parse(readFileSync(join(inputs, name), 'utf8')) as LayoutCaptureFile;
      capture.version = 1;
      capture.input.requests = capture.input.requests.map(({ priority: _p, essential: _e, ...r }) => r);
      writeFileSync(join(inputs, name), JSON.stringify(capture));
    }
    const { importance: _i, ...rest } = writeManifest(run.dir, { ...meta, runId });
    writeFileSync(join(inputs, MANIFEST_FILE), JSON.stringify({ ...rest, version: 1 }));
    return run;
  }
  /** The frozen brief of the cells, with the TV unit optional (p2), so the guard has an optional floor item to remove. */
  function optionalTvIndex(root: string) {
    const dir = join(root, 'brief-cache');
    mkdirSync(dir, { recursive: true });
    const slots = (briefOut().slots as Record<string, unknown>[]).map((sl) => (sl.category === 'tv-unitesi' ? { ...sl, priority: 2, mustHave: false } : sl));
    writeFileSync(join(dir, `${'a'.repeat(64)}.json`), JSON.stringify(briefOut({ slots })));
    return { index: new BriefIndex(dir, allowOf(buildBriefManifest(dir))), manifestSha256: 'f'.repeat(64), files: 1 };
  }
  const tiny = { kind: 'perItem' as const, a: 1000 }; // N = 0: only exempt floor items may stay

  it('simulateCapacity removes the optional TV unit with every reference to it; the emulated arm keeps it as named', async () => {
    const root = tempRoot();
    const briefs = optionalTvIndex(root);
    const { outputs } = await captureRun(root, 'run-a', ['b01']);
    const capture = JSON.parse(JSON.stringify(outputs[0]!.layoutCapture)) as LayoutCaptureFile;
    const m = briefs.index.metaOf(capture);
    const input = stripImportance(deserialiseLayoutInput(capture.input));
    const tv = input.requests.find((r) => capture.proposal!.requestSlots[r.itemId]?.category === 'tv-unitesi')!.itemId;
    const raw = simulateCapacity(capture, input, m, ['tv-unitesi'], tiny);
    expect(raw).toMatchObject({
      plannedFloorItems: 2, exemptFloorItems: 1, allowed: 0, optionalBefore: 1, optionalAfter: 0, removedInstances: 1,
      removedCategories: ['tv-unitesi'], removedRequests: [tv], mustHaveRemoved: 0, essentialInstancesRemoved: 1, essentialsLost: ['tv-unitesi'],
    });
    expect(raw.input.requests.map((r) => r.itemId)).not.toContain(tv);
    const relations = raw.input.relations as { items: { item: string; facing?: string }[] };
    expect(relations.items.some((r) => r.item === tv || r.facing === tv)).toBe(false);
    expect(input.requests.map((r) => r.itemId)).toContain(tv); // the input is not mutated
    const emulated = armMeta(capture, m, ['tv-unitesi'], 'emulated');
    const tvSlot = capture.proposal!.requestSlots[tv]!.slotId;
    expect(emulated.slots.get(tvSlot)!.mustHave).toBe(true);
    expect(m.slots.get(tvSlot)!.mustHave).toBe(false);
    expect(simulateCapacity(capture, input, emulated, ['tv-unitesi'], tiny)).toMatchObject({ removedInstances: 0, essentialsLost: [], input });
    // A capacity the plan fits in removes nothing; no brief match guards nothing.
    expect(simulateCapacity(capture, input, m, [], { kind: 'perItem', a: 0.01 }).removedInstances).toBe(0);
    expect(simulateCapacity(capture, input, { roomType: null, slots: new Map(), match: 'none' }, [], tiny)).toMatchObject({ removedInstances: 0, input });
  });

  it('--capacity g1 raw|emulated: guard rows are reported and left out of the placed-drop gate; refused on a captured corpus', { timeout: perfBudget(30_000) }, async () => {
    const root = tempRoot();
    const briefIndex = optionalTvIndex(root);
    const env = { AI_EVAL_OUT: root };
    await noneRun(root, 'run-none', ['b01', 'b02']);
    const essentials = new Map([['b01', ['tv-unitesi']], ['b02', []]]);
    const raw = replayRuns(['run-none'], { capacity: { arm: 'raw', rule: tiny }, briefIndex, essentials, reversedCheck: true }, env);
    expect(raw.importance.mode).toBe('reconstructed');
    expect(raw.capacity).toMatchObject({ arm: 'raw', mustHaveRemoved: 0 });
    expect(raw.capacity!.splits.all).toMatchObject({ inputs: 2, acted: 2, rows: 2, requests: 2, placed: 2, essentialsLost: 1, essentialInstances: 1, withinGuide: 0 });
    expect(raw.capacity!.essentialsLost).toHaveLength(1);
    expect(raw.rows.every((r) => r.candidate.placed === r.baseline.placed - 1 && r.lostItems.length === 0)).toBe(true);
    expect(raw.placedDrops).toEqual([]);
    expect(gateFailures(raw, { identical: false })).toEqual([]);
    expect(renderReplayReport(raw, ['run-none'])).toContain('Capacity guard G1 (AI-07 E10e-a, simulated, arm raw)');
    const emulated = replayRuns(['run-none'], { capacity: { arm: 'emulated', rule: tiny }, briefIndex, essentials }, env);
    expect(emulated.capacity!.splits.all).toMatchObject({ acted: 1, rows: 1, essentialsLost: 0 });
    // Without a guard rule that bites, the arm is the --importance arm.
    const loose = replayRuns(['run-none'], { capacity: { arm: 'raw', rule: { kind: 'perItem', a: 0.01 } }, briefIndex, essentials }, env);
    expect(loose).toMatchObject({ identical: 2 });
    expect(loose.capacity!.splits.all).toMatchObject({ acted: 0, withinGuide: 2 });
    await captureRun(root, 'run-v2', ['b01']);
    expect(() => replayRuns(['run-v2'], { capacity: { arm: 'raw' }, briefIndex }, env)).toThrow(/--capacity simulates the guard/);
    expect(() => replayRuns(['run-none'], { capacity: { arm: 'raw' }, stripImportance: true, briefIndex }, env)).toThrow(/--capacity simulates the guard/);
  });

  it('pav is a non-decreasing weighted fit', () => {
    expect(pav([1, 2, 3], [1, 1, 1])).toEqual([1, 2, 3]);
    expect(pav([4, 4, 10, 4, 13], [300, 296, 186, 186, 187])).toEqual([4, 4, 7, 7, 13]);
    expect(pav([3, 1], [1, 3])).toEqual([1.5, 1.5]);
  });

  it('fitBands: reference at the core median, the largest pooled count within it, interpolation for thin bands, fallback rule', () => {
    let n = 0;
    const row = (templateKey: string, usable: number, planned: number, proxy: boolean, set: 'core' | 'hard' = 'core'): CalibrationRow => ({
      corpus: 'e9e', runId: 'r', cellKey: `k${n++}`, briefId: 'b', templateKey, repeat: 1, set, usableFloorM2: usable,
      band: usable < 8 ? '0-8' : usable < 12 ? '8-12' : usable < 18 ? '12-18' : usable < 26 ? '18-26' : '26+', planned, proxy,
    });
    const band = (usable: number, base: number) => [
      ...['a', 'b', 'c', 'd', 'e'].flatMap((t) => [row(`${t}${usable}`, usable, base, false), row(`${t}${usable}`, usable, base, false), row(`${t}${usable}`, usable, base + 1, false)]),
      row(`h${usable}`, usable, base + 2, true, 'hard'), row(`h${usable}`, usable, base + 2, false, 'hard'),
    ];
    const rows = [...band(10, 3), ...band(15, 4), ...band(20, 5), ...band(30, 6), row('t', 5, 2, false, 'hard')];
    const fit = fitBands(rows);
    expect(fit.bands.map((b) => [b.band!, b.rooms, b.coreMedian, b.reference, b.raw, b.interpolated, b.monotone])).toEqual([
      ['0-8', 1, null, null, 4, true, 4], ['8-12', 6, 3, 0, 4, false, 4], ['12-18', 6, 4, 0, 5, false, 5], ['18-26', 6, 5, 0, 6, false, 6], ['26+', 6, 6, 0, 7, false, 7],
    ]);
    expect(fit.fallback).toMatchObject({ triggered: false, thinBands: 1, monotoneChanged: 0 });
    // A non-monotone fit that changes two bands, or two thin bands, triggers the single-parameter fallback.
    const bent = fitBands([...band(10, 3), ...band(15, 8), ...band(20, 3), ...band(30, 3), row('t', 5, 2, false, 'hard')]);
    expect(bent.fallback.triggered).toBe(true);
    expect(fitBands([...band(10, 3), ...band(15, 4), ...band(20, 5)]).fallback).toMatchObject({ triggered: true, thinBands: 2 });
  });
});

const g = (category: string, count: number, priority: number, exempt = false): GuardSlot => ({ category, count, priority, exempt });

describe('AI-07 E10e-a capacityGuard (eval-only G1 arithmetic, owner decision 5)', () => {
  it('allows max(0, N - E) optional floor-object instances', () => {
    const r = capacityGuard([g('yatak', 1, 5, true), g('gardirop', 1, 4, true), g('komodin', 2, 3), g('puf', 1, 2), g('koltuk', 1, 3)], 5);
    expect(r).toMatchObject({ exemptFloorItems: 2, allowed: 3, optionalBefore: 4, optionalAfter: 3 });
    expect(r.counts).toEqual([1, 1, 2, 0, 1]);
  });

  it('when the exempt items reach N, no optional floor item is left, and exempt items are never touched even when E > N', () => {
    const r = capacityGuard([g('kanepe', 2, 5, true), g('koltuk', 2, 4, true), g('sehpa', 1, 3), g('yan-sehpa', 2, 2)], 3);
    expect(r.allowed).toBe(0);
    expect(r.counts).toEqual([2, 2, 0, 0]);
    expect(r.removed).toHaveLength(3);
  });

  it('counts pinned products (extra exempt) in E', () => {
    expect(capacityGuard([g('sehpa', 1, 3), g('puf', 1, 2)], 3, 2).counts).toEqual([1, 0]);
  });

  it('rugs, lamps, wall, ceiling, surface and opening slots are never touched and never counted', () => {
    const slots = [g('hali', 1, 1), g('lambader', 2, 1), g('tablo', 3, 1), g('avize-sarkit', 1, 1), g('masa-lambasi', 2, 1), g('perde', 2, 1), g('parke', 1, 1), g('kapi', 1, 1), g('puf', 1, 1)];
    const r = capacityGuard(slots, 0);
    expect(r.counts).toEqual([1, 2, 3, 1, 2, 2, 1, 1, 0]);
    expect(r.optionalBefore).toBe(1);
  });

  it('lowest priority first; within a priority a count > 1 slot is trimmed toward 1 before any whole slot goes; ties go to the later slot', () => {
    // p2: puf x3 (index 1), yan-sehpa x1 (index 2), koltuk x2 (index 3); p4: kitaplik x1.
    const slots = [g('kitaplik', 1, 4), g('puf', 3, 2), g('yan-sehpa', 1, 2), g('koltuk', 2, 2)];
    const order = (n: number) => capacityGuard(slots, n).removed;
    expect(order(6)).toEqual([3]); // the later count > 1 slot first
    expect(order(5)).toEqual([3, 1]);
    expect(order(4)).toEqual([3, 1, 1]);
    expect(order(3)).toEqual([3, 1, 1, 3]); // all at 1: the later whole slot (koltuk) goes first
    expect(order(2)).toEqual([3, 1, 1, 3, 2]);
    expect(order(1)).toEqual([3, 1, 1, 3, 2, 1]);
    expect(order(0)).toEqual([3, 1, 1, 3, 2, 1, 0]);
  });

  it('seat rule: seats beside a kept table are never trimmed below 2; table and seats go together, at the table priority', () => {
    // dining table p3 with 6 chairs p2 and a p3 sideboard.
    const slots = [g('yemek-masasi', 1, 3), g('sandalye', 6, 2), g('vitrin', 1, 3)];
    expect(capacityGuard(slots, 6).counts).toEqual([1, 4, 1]);
    expect(capacityGuard(slots, 4).counts).toEqual([1, 2, 1]);
    // One more must go: p3 table unit (index 0) and the p3 vitrin (index 2) tie; the later slot (vitrin) goes first.
    expect(capacityGuard(slots, 3).counts).toEqual([1, 2, 0]);
    // Then the table unit: the table and its two remaining chairs together, never a table with one chair.
    const r = capacityGuard(slots, 2);
    expect(r.counts).toEqual([0, 0, 0]);
    expect(r.removed.filter((i) => i === 1)).toHaveLength(6);
  });

  it('seat rule with an exempt table: seats stop at 2; with an exempt seat: the table never goes and the seat is never trimmed', () => {
    expect(capacityGuard([g('yemek-masasi', 1, 5, true), g('sandalye', 4, 2)], 0).counts).toEqual([1, 2]);
    expect(capacityGuard([g('yemek-masasi', 1, 3), g('sandalye', 4, 4, true), g('puf', 1, 1)], 0).counts).toEqual([1, 4, 0]);
  });

  it('seats without a table are ordinary slots (trimmed to 1, then dropped)', () => {
    expect(capacityGuard([g('tabure', 3, 2)], 1).counts).toEqual([1]);
    expect(capacityGuard([g('tabure', 3, 2)], 0).counts).toEqual([0]);
  });

  it('a single seat beside a table never goes alone: when one instance must go, the table and its seat go together', () => {
    expect(capacityGuard([g('calisma-masasi', 1, 4), g('sandalye', 1, 1)], 2).counts).toEqual([1, 1]);
    expect(capacityGuard([g('calisma-masasi', 1, 4), g('sandalye', 1, 1)], 1).counts).toEqual([0, 0]);
    expect(capacityGuard([g('calisma-masasi', 1, 4), g('sandalye', 1, 1)], 0).counts).toEqual([0, 0]);
  });

  it('never mutates its input slots (E10e-a review finding 7)', () => {
    const slots = [g('kanepe', 1, 5), g('koltuk', 2, 3), g('sehpa', 1, 3), g('puf', 2, 1), g('yemek-masasi', 1, 2), g('sandalye', 4, 2)];
    const before = JSON.stringify(slots);
    for (let n = 0; n < 12; n++) capacityGuard(slots, n);
    expect(JSON.stringify(slots)).toBe(before);
  });
});
