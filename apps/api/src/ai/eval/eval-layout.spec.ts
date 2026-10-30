import { solveLayout, type LayoutQuality } from '@keyif/scene-engine';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compareLayout, layoutAggregates } from '../../../test/live/eval/aggregate';
import {
  deserialiseLayoutInput, LAYOUT_INPUTS_DIR, loadCorpus, MANIFEST_FILE, rebuildCore, renderNamesOf, writeCapture, writeManifest, type LayoutCaptureFile,
} from '../../../test/live/eval/layout-capture';
import { replayRuns } from '../../../test/live/eval/layout-replay';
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
    expect(capture).toMatchObject({ version: 1, cellKey: out.cell.cellKey, configHash: 'cfg', briefId: 'b99', templateKey: 'living-room', split: 'train' });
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
    expect(manifest).toMatchObject({ version: 1, runId: 'run-a', count: 2, orphans: 0 });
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
    const quality: LayoutQuality = { floorItems: 4, floating: 1, floatingRatio: 0.25, orientationChecked: 2, orientationErrors: 1, relatedItems: 2, nearestRelatedGapM: 0.4, walkwayWidthM: 0.8, densityRatio: 0.3, windowFrontItems: 1 };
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
