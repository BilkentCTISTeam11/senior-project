import { readFile } from 'node:fs/promises';
import { blenderWorkspace, ConversionError } from '../convert.js';
import { analysisReportSchema, analysisReportV2Schema, parseReport, repairMetricsSchema, repairMetricsV2Schema, sha256, type AnalysisReport, type AnalysisReportV2, type RepairMetrics, type RepairMetricsV2, REPAIR_STRATEGY_MISMATCH } from './contracts.js';
import { selectStrategy, selectStrategyV2 } from './heuristic.js';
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


/**
 * OC-07 repair. repair.py reads the report's schemaVersion, so the arguments are v1's. A stored analysis whose
 * strategy the guards no longer give is a deterministic outcome (same input, same answer), not an infrastructure fault.
 */
export async function repairScanV2(glb: Buffer, analysis: AnalysisReportV2, signal?: AbortSignal): Promise<{glb:Buffer; metrics:RepairMetricsV2}> {
  const report = analysisReportV2Schema.parse(analysis);
  if (report.inputHash !== sha256(glb)) throw new ConversionError('Repair input hash mismatch', REPAIR_STRATEGY_MISMATCH, false);
  const selected = selectStrategyV2(report);
  if (JSON.stringify(selected.operations) !== JSON.stringify(report.operations) || selected.strategy.strategy !== report.strategy.strategy) {
    throw new ConversionError('Repair strategy does not match geometry guards', REPAIR_STRATEGY_MISMATCH, false);
  }
  const python = await readFile(new URL('./repair.py',import.meta.url),'utf8');
  const helper = await readFile(new URL('./analyse.py',import.meta.url),'utf8');
  // OC-11: floor.py only defines `remove_floor`, which repair.py calls for that operation alone.
  const floor = await readFile(new URL('./floor.py',import.meta.url),'utf8');
  // All three sources are controlled package resources; the report is one argv entry, never Python source.
  const outputs = await blenderWorkspace(glb,'glb',helper + '\n' + floor + '\n' + python,['model.glb','metrics.json'],[JSON.stringify(report)],signal);
  const metrics = parseReport(outputs['metrics.json']!,repairMetricsV2Schema);
  if (!metrics.newFaceCount || !metrics.operations.length) throw new ConversionError('No safely supported repair operation remained after topology checks.', 'NO_SAFE_REPAIR');
  return {glb:outputs['model.glb']!, metrics};
}
