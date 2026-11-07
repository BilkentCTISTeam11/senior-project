import { readFile } from 'node:fs/promises';
import { blenderWorkspace } from '../convert.js';
import { analysisReportSchema, parseReport, sha256, type AnalysisReport } from './contracts.js';
import { selectStrategy } from './heuristic.js';
export async function analyseScan(glb: Buffer, signal?: AbortSignal): Promise<AnalysisReport> {
  const python = await readFile(new URL('./analyse.py', import.meta.url), 'utf8');
  const outputs = await blenderWorkspace(glb, 'glb', python, ['analysis.json'], [], signal);
  const report = parseReport(outputs['analysis.json']!, analysisReportSchema);
  if (report.inputHash !== sha256(glb)) throw new Error('Analysis input hash mismatch');
  return selectStrategy(report);
}
