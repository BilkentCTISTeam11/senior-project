import { afterEach, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { editorProduct } from '../../src/ai/propose/__fixtures__/contract-fixture';
import { PooledLayoutRunner } from '../../src/ai/propose/solver-runner';
import { worldFor } from './scenes';
import { candidateIdOf } from '@keyif/scene-engine';
import { BAD_AS_SENT, BAD_START, runCase } from './exact-scenario-7';
afterEach(() => vi.unstubAllEnvs());
it('shadow preserves the existing response poses with either global selector; experimental works without an observer', async () => {
  const run = (flag: 'on' | 'on-score-exp', observe = true) => runCase('hierarchy-replay',BAD_START(),BAD_AS_SENT,flag,{ observe });
  for (const flag of ['on','on-score-exp'] as const) {
    vi.stubEnv('AI_HIERARCHICAL_LAYOUT','off');
    const before = await run(flag);
    vi.stubEnv('AI_HIERARCHICAL_LAYOUT','shadow');
    const shadow = await run(flag);
    expect(before.completed && shadow.completed).toBe(true);
    expect(shadow.final).toEqual(before.final);
    expect(shadow.warnings).toEqual(before.warnings);
    expect(shadow.unplaced).toEqual(before.unplaced);
  }
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT','experimental');
  const traced = await run('on'), silent = await run('on',false);
  const record = traced.events.find(e => e.phase === 'hard-check')?.layoutScore;
  expect(record).toMatchObject({ hierarchical: { outcome:'evaluated', winnerId:candidateIdOf(traced.final), appliedId:candidateIdOf(traced.final) } });
  expect(silent.final).toEqual(traced.final);
  expect(silent.completed).toBe(true);
  expect(silent.events).toEqual([]);
});

it('transports graph search through the real worker and returns the selected scene', async () => {
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT','experimental');
  const worker = new PooledLayoutRunner({ workers:1, timeoutMs:8000 });
  try {
    const r = await runCase('worker-search',BAD_START(),BAD_AS_SENT,'on',{layout:worker});
    expect(r.completed).toBe(true);
    const score = r.events.find(e => e.phase === 'hard-check')?.layoutScore;
    expect(score).toMatchObject({ hierarchical:{outcome:'evaluated',appliedId:candidateIdOf(r.final),winnerId:candidateIdOf(r.final)} });
    expect(r.final.items).toHaveLength(8);
    if (process.env.PHASE4_EDITOR_FIXTURE) {
      const products = worldFor(r.scene).world.products.filter(p => r.dims.has(p.id)).map(p => ({
        ...editorProduct(p), carriesItems:r.dims.get(p.id)?.carriesItems ?? false,
      }));
      writeFileSync(process.env.PHASE4_EDITOR_FIXTURE, JSON.stringify({ start:r.start, room:r.room, products, core:r.core, selected:candidateIdOf(r.final) },null,2)+'\n');
    }
  } finally { await worker.onModuleDestroy(); }
});
