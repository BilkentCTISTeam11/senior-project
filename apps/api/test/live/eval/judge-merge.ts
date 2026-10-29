import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JudgeBatchOutputSchema, mergeJudge, type JudgeBatchOutput, type JudgeKey, type MergedJudge } from './judge';
import { runDir } from './out-dir';

/**
 * Validates the outbox files of a judge phase and merges them into `results.json` (`judge` key), run by the orchestrator:
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/judge-merge.ts <candidateRunId>
 *
 * Invalid files are rejected, not repaired; a batch whose anchors deviate by more than 1 point or that does not answer exactly
 * its ids is left out (the report then says `judged k/N` and the veto is inconclusive).
 */
export function mergeJudgeOutbox(candidateRunId: string, env: NodeJS.ProcessEnv = process.env): MergedJudge {
  const dir = join(runDir(candidateRunId, env), 'judge');
  const key = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8')) as JudgeKey & { cells: number };
  const outputs: JudgeBatchOutput[] = [];
  const outbox = join(dir, 'outbox');
  for (const name of existsSync(outbox) ? readdirSync(outbox).filter((f) => f.endsWith('.json')).sort() : []) {
    try {
      const parsed = JudgeBatchOutputSchema.safeParse(JSON.parse(readFileSync(join(outbox, name), 'utf8')));
      if (parsed.success) outputs.push(parsed.data);
    } catch { /* unreadable: rejected */ }
  }
  const merged = mergeJudge(outputs, key, key.cells);
  const resultsFile = join(runDir(candidateRunId, env), 'results.json');
  if (existsSync(resultsFile)) {
    const results = JSON.parse(readFileSync(resultsFile, 'utf8')) as Record<string, unknown>;
    writeFileSync(resultsFile, JSON.stringify({ ...results, judge: merged }, null, 2));
  }
  return merged;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const [candidate] = process.argv.slice(2);
  if (!candidate) { process.stderr.write('usage: judge-merge <candidateRunId>\n'); process.exit(1); }
  const m = mergeJudgeOutbox(candidate);
  process.stdout.write(`judged ${m.coverage.k}/${m.coverage.n}, double-graded ${m.agreement.pairs}, veto ${m.veto ? (m.veto.fires ? 'fires' : 'clear') : 'n/a'}${m.inconclusive ? ' (inconclusive)' : ''}\n`);
}
