import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import type { ProposalCore } from '../propose/propose.types';
import { uuid } from '../propose/__fixtures__/world';
import { exportJudge } from '../../../test/live/eval/judge-export';
import { mergeJudgeOutbox } from '../../../test/live/eval/judge-merge';
import type { JudgeKey } from '../../../test/live/eval/judge';
import { categorySymbols, renderProposalText, RENDER_MAX_CHARS, RENDER_VERSION, type RenderNames, type RenderProduct } from '../../../test/live/eval/render-proposal';
import { runCell } from '../../../test/live/eval/run-cell';
import { fakeCell, happy, testBrief, unitRig } from './support';

async function worldProposal() {
  const r = unitRig(happy(), { wantRender: () => true });
  const out = await runCell(r.ctx, { brief: testBrief({ text: 'Sakin, açık tonlarda modern bir salon.' }), templateKey: 'living-room', repeat: 1 });
  return { out, rig: r };
}

describe('renderProposalText', () => {
  it('is a deterministic snapshot of a World proposal, within 2 500 characters, with no ids or emails', async () => {
    const { out } = await worldProposal();
    const { out: again } = await worldProposal();
    expect(out.render).toBeDefined();
    expect(again.render).toBe(out.render);
    expect(out.render!.length).toBeLessThanOrEqual(RENDER_MAX_CHARS);
    expect(out.render).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}|@|ai-[0-9a-f]{6}/);
    expect(out.render).toMatchSnapshot();
  });

  it('truncates from the end: unplaced slots go first, then the smallest items (replaced by a "+k more" marker); the head and grid survive', async () => {
    const r = unitRig(happy(), { wantRender: () => true });
    const first = await runCell(r.ctx, { brief: testBrief(), templateKey: 'living-room', repeat: 1 });
    expect(first.render).toBeDefined();
    // Rebuild the same proposal's inputs to feed a core with a very long unplaced list and many items.
    const probe = unitRig(happy());
    const room = probe.world.room;
    const kanepe = probe.world.product('kanepe', 0);
    const items = Array.from({ length: 40 }, (_, i) => ({
      id: `i${i}`, productId: kanepe.id, variantId: null, assetVersion: 2, position: { x: 0.5 + (i % 8) * 0.6, y: 0, z: 0.5 + Math.floor(i / 8) * 0.7 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'AI' as const,
    }));
    const core = {
      designId: 'd', baseVersion: 1, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: [], title: 't' }, scene: { ...emptyScene(uuid(1)), items }, aiItemIds: items.map((i) => i.id),
      cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, band: { min: 1, max: 2, proposalTotal: 1, withinMax: true, belowMin: false, downgrades: [] },
      slots: items.map((i) => ({ slotId: i.id, layer: 'FURNITURE', category: 'kanepe', status: 'PLACED', productId: kanepe.id, variantId: null, itemIds: [i.id], unitPrice: 1, rationale: null })),
      unplaced: Array.from({ length: 60 }, (_, i) => ({ slotId: `u${i}`, itemId: null, category: `kategori-${i}`, reason: 'NO_MATCH', issueCodes: [] })), warnings: [], unlitFixtureItemIds: [],
    } as unknown as ProposalCore;
    const names: RenderNames = { brief: 'Kısa bir brief', roomName: 'Salon', products: new Map<string, RenderProduct>([[kanepe.id, { name: 'Lora Kanepe', category: 'kanepe', dims: [2.1, 0.92, 0.84] }]]) };
    const text = renderProposalText(core, room, names);
    expect(text.length).toBeLessThanOrEqual(RENDER_MAX_CHARS);
    expect(text.startsWith('BRIEF: Kısa bir brief')).toBe(true);
    expect(text).toContain('GRID (0.3 m per char');
    expect(text).toMatch(/\+\d+ more/);
    expect(text).not.toContain('UNPLACED:'); // cut first
    expect(text.indexOf('ROOM:')).toBeLessThan(text.indexOf('GRID'));
    expect(text.indexOf('GRID')).toBeLessThan(text.indexOf('ITEMS:'));
    // With few items the unplaced list is kept and listed after the items.
    const small = renderProposalText({ ...core, scene: { ...core.scene, items: items.slice(0, 2) }, aiItemIds: ['i0', 'i1'], unplaced: core.unplaced.slice(0, 3) }, room, names);
    expect(small.indexOf('ITEMS:')).toBeLessThan(small.indexOf('UNPLACED:'));
    expect(small).not.toMatch(/more/);
  });
});

describe('render.v2 legend and accent walls (AI-07 E6a)', () => {
  const probe = () => {
    const r = unitRig(happy());
    const room = r.world.room;
    const perde = r.world.product('perde', 0);
    const parkeLike = r.world.product('kanepe', 0);
    const item = (id: string, productId: string, x: number, z: number) => ({
      id, productId, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'AI' as const,
    });
    const items = [item('i1', parkeLike.id, 2, 2), item('i2', perde.id, 4, 1)];
    const core = {
      designId: 'd', baseVersion: 1, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: [], title: 't' },
      scene: { ...emptyScene(uuid(1)), items, walls: [{ wallIndex: 2, material: { key: 'wall/paint-green', productId: 'paint-green' } }] }, aiItemIds: items.map((i) => i.id),
      cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, band: { min: 1, max: 2, proposalTotal: 1, withinMax: true, belowMin: false, downgrades: [] },
      slots: [], unplaced: [], warnings: [], unlitFixtureItemIds: [],
    } as unknown as ProposalCore;
    // Two categories with the same initial ("perde", "piyano"), and one whose initial is reserved for doors ("dolap").
    const names: RenderNames = { brief: 'b', roomName: 'Salon', products: new Map<string, RenderProduct>([
      [parkeLike.id, { name: 'Lora Piyano', category: 'piyano', dims: [1.5, 0.6, 1.2] }],
      [perde.id, { name: 'Mira Perde', category: 'perde', dims: [1.4, 0.4, 2.3] }],
      ['paint-green', { name: 'Nila Boya', category: 'boya', dims: [1, 1, 1] }],
    ]) };
    return { core, room, names };
  };

  it('gives categories with the same initial different symbols, names both in the legend and never uses D or W for items', () => {
    const { core, room, names } = probe();
    const text = renderProposalText(core, room, names);
    expect(text).toContain('LEGEND: p=piyano, P=perde');
    const grid = text.split('\n').slice(text.split('\n').findIndex((l) => l.startsWith('GRID')) + 2, text.split('\n').indexOf('ITEMS:'));
    expect(grid.join('')).toContain('p');
    expect(grid.join('')).toContain('P');
    expect(renderProposalText(core, room, names)).toBe(text);
    expect(text.indexOf('GRID')).toBeLessThan(text.indexOf('LEGEND:'));
    expect(text.indexOf('LEGEND:')).toBeLessThan(text.indexOf('ITEMS:'));
  });

  it('categorySymbols: slug initial, then its uppercase, then the first free of a-z, A-Z, 0-9; reserved D, W, ".", " " are skipped', () => {
    const s = categorySymbols(['perde', 'piyano', 'parke', 'dolap', 'duvar-rafi', 'dresuar', 'wc', 'perde']);
    expect([...s.values()]).toEqual(['p', 'P', 'a', 'd', 'b', 'c', 'w']);
    expect([...s.values()].some((v) => v === 'D' || v === 'W')).toBe(false);
    expect(new Set(s.values()).size).toBe(s.size);
    expect(categorySymbols(['perde', 'piyano'])).toEqual(categorySymbols(['perde', 'piyano']));
  });

  it('lists accent walls in FINISHES with their compass and names the renderer version', () => {
    const { core, room, names } = probe();
    const finishes = renderProposalText(core, room, names).split('\n').find((l) => l.startsWith('FINISHES:'))!;
    expect(finishes).toMatch(/walls .* \+ accent wall 2 [NESW]{1,2} "Nila Boya", ceiling/);
    expect(RENDER_VERSION).toBe('render.v2');
  });
});

describe('judge export and merge (files)', () => {
  it('writes an inbox without markers, an orchestrator-only key, and merges a valid outbox into results.json', () => {
    const out = mkdtempSync(join(tmpdir(), 'ai-eval-judge-'));
    const env = { AI_EVAL_OUT: out } as NodeJS.ProcessEnv;
    try {
      for (const [run, bias] of [['base-run', 0], ['cand-run', 1]] as const) {
        const dir = join(out, run);
        mkdirSync(join(dir, 'renders'), { recursive: true });
        const cells = Array.from({ length: 12 }, (_, i) => fakeCell({ cellKey: `${run}-${i}`, briefId: `b${String(i).padStart(2, '0')}`, split: 'validation', templateKey: 'studio' }));
        writeFileSync(join(dir, 'cells.jsonl'), `${cells.map((c) => JSON.stringify(c)).join('\n')}\n`);
        cells.forEach((c, i) => writeFileSync(join(dir, 'renders', `${c.cellKey}.txt`), `BRIEF: proposal ${i + bias * 100}`));
        writeFileSync(join(dir, 'cells.jsonl'), `${[...cells, fakeCell({ cellKey: `${run}-train`, split: 'train' }), fakeCell({ cellKey: `${run}-fail`, split: 'validation', outcome: 'NO_CANDIDATES' })].map((c) => JSON.stringify(c)).join('\n')}\n`);
      }
      writeFileSync(join(out, 'cand-run', 'results.json'), JSON.stringify({ runId: 'cand-run' }));
      const r = exportJudge('base-run', 'cand-run', env);
      expect(r.cells).toBe(24); // OK validation cells of both runs only
      const dir = join(out, 'cand-run', 'judge');
      const inbox = readdirSync(join(dir, 'inbox'));
      expect(inbox.filter((f) => f.endsWith('.txt')).length).toBe(r.files);
      for (const f of inbox.filter((x) => x.endsWith('.txt'))) expect(readFileSync(join(dir, 'inbox', f), 'utf8')).not.toMatch(/base-run|cand-run|baseline|candidate/);
      for (const f of inbox.filter((x) => x.endsWith('.json'))) expect(readFileSync(join(dir, 'inbox', f), 'utf8')).not.toMatch(/base-run|cand-run|baseline|candidate/);
      expect(readdirSync(dir).sort()).toEqual(['inbox', 'judge.meta.json', 'key.json', 'outbox', 'rubric.md']);
      expect(readFileSync(join(dir, 'rubric.md'), 'utf8')).toContain('rubric.v1');
      expect(JSON.parse(readFileSync(join(dir, 'judge.meta.json'), 'utf8'))).toMatchObject({ rubric: 'rubric.v1', render: 'render.v2' });

      const key = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8')) as JudgeKey & { cells: number };
      for (const [batch, ids] of Object.entries(key.batches)) {
        const scores = ids.map((id) => {
          const e = key.opaque[id]!;
          const v = e.kind === 'anchor' ? e.known : { styleCoherence: 4, placementSense: 4, briefFidelity: 4, overall: e.run === 'candidate' ? 3 : 4 };
          return { id, ...v, issues: ['NONE'], comment: '' };
        });
        writeFileSync(join(dir, 'outbox', `${batch}.json`), JSON.stringify({ batch, scores }));
      }
      writeFileSync(join(dir, 'outbox', 'broken.json'), '{ not json');
      const merged = mergeJudgeOutbox('cand-run', env);
      expect(merged.coverage).toEqual({ k: 24, n: 24 });
      expect(merged.inconclusive).toBe(false);
      expect(merged.veto?.fires).toBe(true);
      expect(JSON.parse(readFileSync(join(out, 'cand-run', 'results.json'), 'utf8')).judge.coverage).toEqual({ k: 24, n: 24 });
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
});
