import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CellResult } from './cell-types';
import { seedOf } from './hash';
import { buildJudgeBatches, MAX_SUBAGENTS, RUBRIC_MD, RUBRIC_VERSION, type RenderItem } from './judge';
import { runDir } from './out-dir';
import { RENDER_VERSION } from './render-proposal';
import { readCells } from './spend';

/**
 * Writes the judge inbox of a candidate run (AI-07 judge step 1), run by the orchestrator, never by the vitest suite:
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/judge-export.ts <baselineRunId> <candidateRunId>
 *
 * Renderings come from `out/<runId>/renders/<cellKey>.txt` (written by the live run for every OK validation cell). Output in
 * `out/<candidateRunId>/judge/`: `inbox/<opaqueId>.txt` and `inbox/batch-NN.json` (what a subagent may read), `rubric.md`, and
 * the orchestrator-only `key.json` (opaque id to run and cell; never inside the inbox) plus an empty `outbox/`.
 */
export function judgeCells(cells: readonly CellResult[]): CellResult[] {
  return cells.filter((c) => c.split === 'validation' && c.outcome === 'OK' && !c.excluded && c.scored);
}

export function exportJudge(baselineRunId: string, candidateRunId: string, env: NodeJS.ProcessEnv = process.env): { files: number; batches: number; cells: number } {
  const collect = (runId: string, run: RenderItem['run']): RenderItem[] => judgeCells(readCells(join(runDir(runId, env), 'cells.jsonl'))).flatMap((c) => {
    const file = join(runDir(runId, env), 'renders', `${c.cellKey}.txt`);
    return existsSync(file) ? [{ run, cellKey: c.cellKey, pairId: `${c.briefId}|${c.templateKey}|${c.repeat}`, text: readFileSync(file, 'utf8') }] : [];
  });
  const items = [...collect(baselineRunId, 'baseline'), ...collect(candidateRunId, 'candidate')];
  const { files, key } = buildJudgeBatches(items, seedOf(`${baselineRunId}:${candidateRunId}`));
  const dir = join(runDir(candidateRunId, env), 'judge');
  mkdirSync(join(dir, 'inbox'), { recursive: true });
  mkdirSync(join(dir, 'outbox'), { recursive: true });
  for (const [id, text] of files) writeFileSync(join(dir, 'inbox', `${id}.txt`), text);
  for (const [batch, ids] of Object.entries(key.batches)) writeFileSync(join(dir, 'inbox', `${batch}.json`), JSON.stringify({ batch, files: ids }, null, 2));
  writeFileSync(join(dir, 'rubric.md'), RUBRIC_MD);
  writeFileSync(join(dir, 'key.json'), JSON.stringify({ ...key, baselineRunId, candidateRunId, cells: items.length }, null, 2));
  writeFileSync(join(dir, 'judge.meta.json'), JSON.stringify({
    rubric: RUBRIC_VERSION, render: RENDER_VERSION, model: 'sonnet', maxSubagents: MAX_SUBAGENTS, maxConcurrent: 3, usageBefore: null, usageAfter: null, subagents: 0, batchesDone: 0,
  }, null, 2));
  return { files: files.size, batches: Object.keys(key.batches).length, cells: items.length };
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const [baseline, candidate] = process.argv.slice(2);
  if (!baseline || !candidate) { process.stderr.write('usage: judge-export <baselineRunId> <candidateRunId>\n'); process.exit(1); }
  const r = exportJudge(baseline, candidate);
  process.stdout.write(`cells ${r.cells}, files ${r.files}, batches ${r.batches}\n`);
}
