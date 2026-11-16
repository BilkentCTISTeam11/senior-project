import { readFile } from 'node:fs/promises';
import { blenderWorkspace } from '../convert.js';
import { analysisReportSchema, analysisReportV2Schema, declaredSizeSchema, parseReport, sha256, type AnalysisReport, type AnalysisReportV2, type DeclaredSize } from './contracts.js';
import { selectStrategy, selectStrategyV2 } from './heuristic.js';
export async function analyseScan(glb: Buffer, signal?: AbortSignal): Promise<AnalysisReport> {
  const python = await readFile(new URL('./analyse.py', import.meta.url), 'utf8');
  const outputs = await blenderWorkspace(glb, 'glb', python, ['analysis.json'], [], signal);
  const report = parseReport(outputs['analysis.json']!, analysisReportSchema);
  if (report.inputHash !== sha256(glb)) throw new Error('Analysis input hash mismatch');
  return selectStrategy(report);
}

/**
 * The workspace passes `-- <src> <dst> <extra…>`; analyse.py's v2 entry expects `-- analyse-v2 <src> <dst> <declared>`.
 * This fixed prelude only inserts the mode word. The declared size travels as its own argv entry (JSON of three
 * validated numbers, no shell), never inside the Python source.
 */
export const ANALYSE_V2_PRELUDE = "import sys\n_keyif_args_at = sys.argv.index('--') + 1\nsys.argv = sys.argv[:_keyif_args_at] + ['analyse-v2'] + sys.argv[_keyif_args_at:]\n";

/** OC-11: what else the v2 analysis measures. `floor`: the evidence of a fused floor layer (SCAN_REPAIR_FLOOR_REMOVAL). */
export type AnalyseV2Options = { floor?: boolean };

/**
 * OC-07: the v1 report plus alignment to the declared footprint and the open back; the v2 strategy. Without options (or
 * with nothing asked) the script gets exactly today's arguments; with `floor` a second JSON argument of fixed keys.
 */
export async function analyseScanV2(glb: Buffer, declared: DeclaredSize, signal?: AbortSignal, options?: AnalyseV2Options): Promise<AnalysisReportV2> {
  const size = declaredSizeSchema.parse({ width: declared.width, depth: declared.depth, height: declared.height });
  const python = ANALYSE_V2_PRELUDE + (await readFile(new URL('./analyse.py', import.meta.url), 'utf8'));
  const extra = [JSON.stringify(size), ...(options?.floor === true ? [JSON.stringify({ floor: true })] : [])];
  const outputs = await blenderWorkspace(glb, 'glb', python, ['analysis.json'], extra, signal);
  const report = parseReport(outputs['analysis.json']!, analysisReportV2Schema);
  if (report.inputHash !== sha256(glb)) throw new Error('Analysis input hash mismatch');
  return selectStrategyV2(report);
}
