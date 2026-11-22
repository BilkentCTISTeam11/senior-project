import { dryRunSummary, loadScenarios, runLimitMicroUsd } from './plan';

/** This CLI deliberately offers no execution path. Paid runs require the separate opt-in live guard/config. */
export function main(args = process.argv.slice(2)): void {
  if (args.some((arg) => arg !== '--dry-run' && arg !== '--judge') || !args.includes('--dry-run'))
    throw new Error('chat eval CLI only supports --dry-run [--judge]; paid execution uses the guarded eval.live.ts');
  const cap = runLimitMicroUsd(process.env.AI_LIVE_MAX_USD);
  process.stdout.write(`${dryRunSummary(loadScenarios(), args.includes('--judge'), Number(cap) / 1_000_000)}\n`);
}
if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'chat eval failed'}\n`); process.exitCode = 1; }
}
