/** OC-07 07a: the evaluation as a Markdown table and as parsed command-line arguments. Pure. */
import { FACINGS, type EvalCase } from './harness.js';

const share = (value: number | null | undefined) => (value === null || value === undefined ? '–' : `${Math.round(value * 100)}`);
const ratio = (value: number | null) => (value === null ? '–' : value.toFixed(2));

/**
 * One row per candidate: coverage of the ground truth in percent by facing, the mean distance from the ground truth's
 * back to the candidate (a panel a little off its plane covers nothing but is close), excess, size, open boundary.
 */
export function evalTable(cases: readonly EvalCase[]): string {
  const head = ['Product', 'Arc', 'Candidate', 'All', ...FACINGS.map((facing) => facing[0]!.toUpperCase() + facing.slice(1)), 'Back gap cm', 'Excess m²', 'W × D × H', 'Open edges', 'Loops', 'Branched', 'Outcome'];
  const rows = cases.flatMap((entry) =>
    entry.candidates.map((candidate) => {
      const m = candidate.measure;
      const t = candidate.topology;
      return [
        entry.product,
        `${entry.arc}°${entry.yaw ? ` (yaw ${entry.yaw}°)` : ''}`,
        candidate.name,
        share(m?.coverage.all),
        ...FACINGS.map((facing) => share(m?.coverage[facing])),
        m && m.meanGap.back !== null ? (m.meanGap.back * 100).toFixed(1) : '–',
        m ? m.excessArea.toFixed(2) : '–',
        m ? m.sizeRatio.map(ratio).join(' × ') : '–',
        t ? String(t.boundaryEdges) : '–',
        t ? String(t.loops) : '–',
        t ? String(t.branched) : '–',
        [candidate.outcome, candidate.operations.join('+'), candidate.detail].filter(Boolean).join(': '),
      ];
    }),
  );
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

export interface EvalArgs {
  dataDir: string;
  outDir: string;
  arcs: number[];
  yaw: number;
  products: string[] | null;
  sheets: boolean;
}

/** `<data-dir> <out-dir> [--arc 180,245,270] [--yaw 0] [--products a,b] [--sheets]` */
export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) positional.push(arg);
    else if (arg === '--sheets') flags.set('sheets', 'true');
    else if (['--arc', '--yaw', '--products'].includes(arg)) flags.set(arg.slice(2), argv[++i] ?? '');
    else throw new Error(`unknown option ${arg}`);
  }
  if (positional.length !== 2) throw new Error('usage: repair-eval <data-dir> <out-dir> [--arc 180,245,270] [--yaw 0] [--products a,b] [--sheets]');
  const arcs = (flags.get('arc') ?? '180').split(',').map(Number);
  if (arcs.length === 0 || arcs.some((arc) => !Number.isFinite(arc) || arc <= 0 || arc > 360)) throw new Error('--arc must be a list of degrees in (0, 360]');
  const yaw = Number(flags.get('yaw') ?? '0');
  if (!Number.isFinite(yaw) || Math.abs(yaw) > 180) throw new Error('--yaw must be degrees in -180..180');
  const products = flags.has('products') ? flags.get('products')!.split(',').map((name) => name.trim()).filter(Boolean) : null;
  if (products && (products.length === 0 || products.some((name) => !/^[a-z0-9_-]{1,60}$/.test(name)))) throw new Error('--products must be folder names');
  return { dataDir: positional[0]!, outDir: positional[1]!, arcs, yaw, products, sheets: flags.has('sheets') };
}
