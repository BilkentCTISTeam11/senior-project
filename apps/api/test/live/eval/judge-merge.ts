import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyseJudgeDir, renderArmsReport, round3Gates } from './judge-arms';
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

/**
 * AI-07 J0: `judge-merge.ts --dir <judgeDir> [--retest <dir>[,<dir>]] [--write <dir>]` merges a multi-arm (or two-arm) judge
 * directory by named pairing (`judge-arms.ts`) with the round 3 gates; `--retest` adds the E8 test-retest against earlier rounds'
 * baseline arm (e.g. `judge-history/e9,judge-history/e9e`, read only). Prints the report and, with `--write`, writes
 * `arms-merged.json` and `arms-report.md` there.
 */
export function mergeArmsDir(dir: string, writeTo?: string, retestDirs: readonly string[] = []): string {
  const { analysis, invalidFiles } = analyseJudgeDir(dir, { retestDirs });
  const report = `${renderArmsReport(analysis)}${invalidFiles.length ? `\ninvalid outbox files (rejected): ${invalidFiles.join(', ')}\n` : ''}`;
  if (writeTo) {
    mkdirSync(writeTo, { recursive: true });
    writeFileSync(join(writeTo, 'arms-merged.json'), JSON.stringify({ ...analysis, round3Gates: round3Gates(analysis), invalidFiles }, null, 2));
    writeFileSync(join(writeTo, 'arms-report.md'), report);
  }
  return report;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--dir') {
    if (!args[1]) { process.stderr.write('usage: judge-merge --dir <judgeDir> [--retest <dir>[,<dir>]] [--write <dir>]\n'); process.exit(1); }
    const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const writeTo = opt('--write');
    const retestDirs = (opt('--retest') ?? '').split(',').filter(Boolean).map((d) => resolve(d));
    process.stdout.write(mergeArmsDir(resolve(args[1]), writeTo ? resolve(writeTo) : undefined, retestDirs));
    process.exit(0);
  }
  const [candidate] = args;
  if (!candidate) { process.stderr.write('usage: judge-merge <candidateRunId>\n'); process.exit(1); }
  const m = mergeJudgeOutbox(candidate);
  process.stdout.write(`judged ${m.coverage.k}/${m.coverage.n}, double-graded ${m.agreement.pairs}, veto ${m.veto ? (m.veto.fires ? 'fires' : 'clear') : 'n/a'}${m.inconclusive ? ' (inconclusive)' : ''}\n`);
}
