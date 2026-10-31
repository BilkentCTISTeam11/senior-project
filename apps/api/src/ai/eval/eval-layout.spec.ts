import { solveLayout, type LayoutQuality } from '@keyif/scene-engine';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compareLayout, layoutAggregates } from '../../../test/live/eval/aggregate';
import {
  deserialiseLayoutInput, LAYOUT_INPUTS_DIR, loadCorpus, MANIFEST_FILE, rebuildCore, removeCapture, renderNamesOf, writeCapture, writeManifest,
  type LayoutCaptureFile,
} from '../../../test/live/eval/layout-capture';
import {
  gateFailures, lostCategories, PLACED_DROP_GATE, placedDrops, renderReplayReport, replayRuns, type ReplayRow,
} from '../../../test/live/eval/layout-replay';
import { renderProposalText } from '../../../test/live/eval/render-proposal';
import { buildResults, renderReport } from '../../../test/live/eval/report';
import { runCell } from '../../../test/live/eval/run-cell';
import { fakeCell, happy, testBrief, unitRig } from './support';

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
