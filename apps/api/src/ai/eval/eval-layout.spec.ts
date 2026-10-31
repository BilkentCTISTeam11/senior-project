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
import { renderProposalText } from '../../../test/live/eval/render-proposal';
import { buildResults, renderReport } from '../../../test/live/eval/report';
import { runCell } from '../../../test/live/eval/run-cell';
import { briefOut, fakeCell, happy, testBrief, unitRig } from './support';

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
    expect(other.band.proposalTotal).toBe(out.core!.band.proposalTotal - slot.unitPrice!);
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
    capture.proposal!.core.band.max = capture.proposal!.core.band.proposalTotal - 1;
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
