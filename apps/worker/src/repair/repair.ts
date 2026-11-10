import { readFile } from 'node:fs/promises';
import { blenderWorkspace, ConversionError } from '../convert.js';
import { analysisReportSchema, parseReport, repairMetricsSchema, sha256, type AnalysisReport, type RepairMetrics } from './contracts.js';
import { selectStrategy } from './heuristic.js';
export async function repairScan(glb: Buffer, analysis: AnalysisReport, signal?: AbortSignal): Promise<{glb:Buffer; metrics:RepairMetrics}> {
  const report = analysisReportSchema.parse(analysis);
  if (report.inputHash !== sha256(glb)) throw new Error('Repair input hash mismatch');
  const selected = selectStrategy(report);
  if (JSON.stringify(selected.operations) !== JSON.stringify(report.operations) || selected.strategy.strategy !== report.strategy.strategy) throw new Error('Repair strategy does not match geometry guards');
  const python = await readFile(new URL('./repair.py',import.meta.url),'utf8');
  const helper = await readFile(new URL('./analyse.py',import.meta.url),'utf8');
  // Both sources are controlled package resources; no user text is interpolated into Python.
  const outputs = await blenderWorkspace(glb,'glb',helper + '\n' + python,['model.glb','metrics.json'],[JSON.stringify(report)],signal);
  const metrics = parseReport(outputs['metrics.json']!,repairMetricsSchema);
  if (!metrics.newFaceCount || !metrics.operations.length) throw new ConversionError('No safely supported repair operation remained after topology checks.', 'NO_SAFE_REPAIR');
  return {glb:outputs['model.glb']!, metrics};
}
