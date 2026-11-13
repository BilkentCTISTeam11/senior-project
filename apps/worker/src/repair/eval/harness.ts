/**
 * OC-07 07a: the evaluation harness of scan repair. A complete model is cut down to what cameras on a partial orbit
 * see, repaired, and compared with the complete model. Pure tooling: no environment, database, queue or storage.
 *
 * The production `analyseScan` and `repairScan` need the worker's environment (`convert.ts` loads `config.ts`), so the
 * same controlled scripts, the same schemas and the same `selectStrategy` are run here through the local runner. A
 * short prelude gives the scripts the arguments they expect.
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { runBlenderLocal } from '../../blender/runner.js';
import {
  analysisReportSchema, analysisReportV2Schema, declaredSizeSchema, parseReport, repairMetricsSchema, repairMetricsV2Schema, sha256,
  type AnalysisReport, type AnalysisReportV2, type DeclaredSize, type RepairMetrics, type RepairMetricsV2,
} from '../contracts.js';
import { assertRepairQuality, assertRepairQualityV2, RepairQualityError, selectStrategy, selectStrategyV2 } from '../heuristic.js';

export interface RunOptions {
  tmpRoot: string;
  signal?: AbortSignal;
}

export const FACINGS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type Facing = (typeof FACINGS)[number];

const finite = z.number().finite();
const byFacing = <T extends z.ZodTypeAny>(value: T) => z.object({ front: value, back: value, left: value, right: value, top: value, bottom: value });
const triple = z.tuple([finite, finite, finite]);

export const partialInfoSchema = z
  .object({
    arc: finite, yaw: finite, cameras: z.number().int(), voxel: finite, skinTriangles: z.number().int(), keptTriangles: z.number().int(),
    /** Boundary vertices with more than two boundary edges, straight after the cut and after the tidy step. */
    branchedBefore: z.number().int(), branchedAfter: z.number().int(), tidyPasses: z.number().int(),
    droppedComponents: z.number().int(), droppedArea: finite, skinArea: byFacing(finite), keptArea: byFacing(finite),
    /** Width, depth, height in metres. */
    skinSize: triple, partialSize: triple,
  })
  .strict();
export type PartialInfo = z.infer<typeof partialInfoSchema>;

export const measureSchema = z
  .object({
    tolerance: finite, truthArea: finite, candidateArea: finite,
    /** Share of the ground truth's surface within the tolerance of the candidate, by where that surface faces. */
    coverage: byFacing(finite.nullable()).extend({ all: finite.nullable() }),
    meanGap: byFacing(finite.nullable()).extend({ all: finite.nullable() }),
    truthAreaByFacing: byFacing(finite),
    /** Candidate surface further than the tolerance from any ground-truth surface, in m² and as a share. */
    excessArea: finite, excessShare: finite.nullable(),
    /** Width, depth, height of the candidate over the ground truth's. */
    sizeRatio: z.tuple([finite.nullable(), finite.nullable(), finite.nullable()]),
  })
  .strict();
export type Measure = z.infer<typeof measureSchema>;

const source = (name: string) => readFile(new URL(name, import.meta.url), 'utf8');
const run = (options: RunOptions) => ({ tmpRoot: options.tmpRoot, ...(options.signal ? { signal: options.signal } : {}) });

/** The scripts read their arguments after `--`; the runner puts the work directory there. */
const prelude = (args: string) =>
  `import sys, os\n_work = sys.argv[sys.argv.index('--') + 1]\n_at = lambda name: os.path.join(_work, name)\nsys.argv = sys.argv[:sys.argv.index('--') + 1] + ${args}\n`;

/** What cameras on `arc` degrees around the front see of `model`, turned by `yaw` degrees; and the ground truth. */
export async function makePartial(model: Buffer, arc: number, yaw: number, options: RunOptions): Promise<{ skin: Buffer; partial: Buffer; info: PartialInfo }> {
  if (!(arc > 0 && arc <= 360) || !Number.isFinite(yaw)) throw new Error('arc must be in (0, 360] and yaw finite');
  const out = await runBlenderLocal({
    ...run(options),
    script: await source('./partial.py'),
    inputs: { 'model.glb': model },
    outputs: ['skin.glb', 'partial.glb', 'partial.json'],
    args: [String(arc), String(yaw)],
    timeoutMs: 600_000,
  });
  return { skin: out['skin.glb']!, partial: out['partial.glb']!, info: parseReport(out['partial.json']!, partialInfoSchema) };
}

/** The production analysis and strategy selection of a scan. */
export async function analyseLocal(glb: Buffer, options: RunOptions): Promise<AnalysisReport> {
  const out = await runBlenderLocal({
    ...run(options),
    script: prelude(`[_at('model.glb'), _at('analysis.json')]`) + (await source('../analyse.py')),
    inputs: { 'model.glb': glb },
    outputs: ['analysis.json'],
    timeoutMs: 300_000,
  });
  const report = parseReport(out['analysis.json']!, analysisReportSchema);
  if (report.inputHash !== sha256(glb)) throw new Error('Analysis input hash mismatch');
  return selectStrategy(report);
}

/** The v2 analysis (OC-07): alignment to the declared size and the open back, and the v2 strategy. */
export async function analyseLocalV2(glb: Buffer, size: DeclaredSize, options: RunOptions): Promise<AnalysisReportV2> {
  const declared = declaredSizeSchema.parse(size);
  const out = await runBlenderLocal({
    ...run(options),
    script: prelude(`['analyse-v2', _at('model.glb'), _at('analysis.json'), open(_at('declared.json')).read()]`) + (await source('../analyse.py')),
    inputs: { 'model.glb': glb, 'declared.json': Buffer.from(JSON.stringify(declared)) },
    outputs: ['analysis.json'],
    timeoutMs: 300_000,
  });
  const report = parseReport(out['analysis.json']!, analysisReportV2Schema);
  if (report.inputHash !== sha256(glb)) throw new Error('Analysis input hash mismatch');
  return selectStrategyV2(report);
}

/** The production repair for an analysis; `glb` is null when no operation produced a face (production's `NO_SAFE_REPAIR`). */
export async function repairLocal(glb: Buffer, analysis: AnalysisReport, options: RunOptions): Promise<{ glb: Buffer | null; metrics: RepairMetrics }>;
export async function repairLocal(glb: Buffer, analysis: AnalysisReportV2, options: RunOptions): Promise<{ glb: Buffer | null; metrics: RepairMetricsV2 }>;
export async function repairLocal(glb: Buffer, analysis: AnalysisReport | AnalysisReportV2, options: RunOptions): Promise<{ glb: Buffer | null; metrics: RepairMetrics | RepairMetricsV2 }> {
  const out = await runBlenderLocal({
    ...run(options),
    script:
      prelude(`[_at('model.glb'), _at('repaired.glb'), open(_at('report.json')).read()]`) +
      (await source('../analyse.py')) + '\n' + (await source('../repair.py')),
    inputs: { 'model.glb': glb, 'report.json': Buffer.from(JSON.stringify(analysis)) },
    outputs: ['repaired.glb', 'metrics.json'],
    timeoutMs: 300_000,
  });
  const metrics = analysis.schemaVersion === 2 ? parseReport(out['metrics.json']!, repairMetricsV2Schema) : parseReport(out['metrics.json']!, repairMetricsSchema);
  if (!metrics.newFaceCount || metrics.operations.length === 0) return { glb: null, metrics };
  return { glb: out['repaired.glb']!, metrics };
}

/** Coverage of `truth` by `candidate`, which was turned by `yaw` degrees. */
export async function measure(truth: Buffer, candidate: Buffer, yaw: number, options: RunOptions, tolerance = 0.01): Promise<Measure> {
  const out = await runBlenderLocal({
    ...run(options),
    script: await source('./measure.py'),
    inputs: { 'truth.glb': truth, 'candidate.glb': candidate },
    outputs: ['measure.json'],
    args: [String(yaw), String(tolerance)],
    timeoutMs: 300_000,
  });
  return parseReport(out['measure.json']!, measureSchema);
}

export interface V2Run {
  analysed: AnalysisReportV2;
  /** Null when no operation was chosen or none produced a face. */
  repaired: Buffer | null;
  metrics: RepairMetricsV2 | null;
  after: AnalysisReportV2 | null;
  /** Why the v2 gate refused the repaired model, or null. */
  rejection: string | null;
}

/** The whole v2 path on one scan, as `processRepair` will run it: analyse, repair, analyse again, gate. */
export async function repairV2(scan: Buffer, declared: DeclaredSize, options: RunOptions): Promise<V2Run> {
  const analysed = await analyseLocalV2(scan, declared, options);
  const none: V2Run = { analysed, repaired: null, metrics: null, after: null, rejection: null };
  if (analysed.strategy.strategy === 'none') return none;
  const fixed = await repairLocal(scan, analysed, options);
  if (!fixed.glb) return { ...none, metrics: fixed.metrics };
  const after = await analyseLocalV2(fixed.glb, declared, options);
  let rejection: string | null = null;
  try {
    assertRepairQualityV2(analysed, after);
  } catch (error) {
    if (!(error instanceof RepairQualityError)) throw error;
    rejection = error.message;
  }
  return { analysed, repaired: fixed.glb, metrics: fixed.metrics, after, rejection };
}

export interface Topology {
  triangles: number;
  boundaryEdges: number;
  loops: number;
  branched: number;
  nonManifold: number;
}

export interface Candidate {
  name: 'unrepaired' | 'v1' | 'v2';
  /** `repaired`, or why there is nothing to measure. */
  outcome: 'as-is' | 'repaired' | 'no-strategy' | 'no-safe-repair' | 'gate-rejected';
  detail: string;
  operations: string[];
  topology: Topology | null;
  measure: Measure | null;
}

export interface EvalCase {
  product: string;
  arc: number;
  yaw: number;
  partial: PartialInfo;
  candidates: Candidate[];
  seconds: { partial: number; analyse: number; repair: number; measure: number };
}

export const topologyOf = (report: AnalysisReport | AnalysisReportV2): Topology => ({
  triangles: report.triangleCount,
  boundaryEdges: report.boundaryEdgeCount,
  loops: report.loops.length + report.omittedLoopCount,
  branched: report.branchedBoundaryCount,
  nonManifold: report.nonManifoldEdgeCount,
});

export interface CaseOutput {
  result: EvalCase;
  skin: Buffer;
  partial: Buffer;
  repaired: Partial<Record<'v1' | 'v2', Buffer>>;
}

/**
 * One product at one arc: the partial scan, today's repair of it and, with a declared size, the v2 repair; and what
 * each covers of the ground truth.
 */
export async function runCase(product: string, model: Buffer, arc: number, yaw: number, options: RunOptions, declared?: DeclaredSize): Promise<CaseOutput> {
  const seconds = { partial: 0, analyse: 0, repair: 0, measure: 0 };
  const timed = async <T>(key: keyof typeof seconds, step: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try { return await step(); } finally { seconds[key] += (Date.now() - started) / 1000; }
  };
  const made = await timed('partial', () => makePartial(model, arc, yaw, options));
  const before = await timed('analyse', () => analyseLocal(made.partial, options));
  const candidates: Candidate[] = [{
    name: 'unrepaired', outcome: 'as-is', detail: '', operations: [], topology: topologyOf(before),
    measure: await timed('measure', () => measure(made.skin, made.partial, yaw, options)),
  }];
  const repaired: CaseOutput['repaired'] = {};
  const v1: Candidate = { name: 'v1', outcome: 'no-strategy', detail: before.skipReasons.map((reason) => reason.code).join(', '), operations: before.operations, topology: null, measure: null };
  if (before.strategy.strategy !== 'none') {
    const fixed = await timed('repair', () => repairLocal(made.partial, before, options));
    const fixedGlb = fixed.glb;
    if (!fixedGlb) {
      v1.outcome = 'no-safe-repair';
      v1.detail = fixed.metrics.warnings.map((warning) => warning.code).join(', ');
    } else {
      const after = await timed('analyse', () => analyseLocal(fixedGlb, options));
      v1.topology = topologyOf(after);
      v1.operations = fixed.metrics.operations;
      v1.measure = await timed('measure', () => measure(made.skin, fixedGlb, yaw, options));
      repaired.v1 = fixedGlb;
      try {
        assertRepairQuality(before, after);
        v1.outcome = 'repaired';
        v1.detail = `${fixed.metrics.newFaceCount} new faces`;
      } catch (error) {
        if (!(error instanceof RepairQualityError)) throw error;
        v1.outcome = 'gate-rejected';
        v1.detail = error.code;
      }
    }
  }
  candidates.push(v1);
  if (declared) {
    const ran = await timed('repair', () => repairV2(made.partial, declared, options));
    const v2: Candidate = { name: 'v2', outcome: 'no-strategy', detail: ran.analysed.skipReasons.map((reason) => reason.code).join(', '), operations: ran.analysed.operations, topology: null, measure: null };
    if (ran.analysed.strategy.strategy !== 'none') {
      if (!ran.repaired || !ran.metrics || !ran.after) {
        v2.outcome = 'no-safe-repair';
        v2.detail = (ran.metrics?.warnings ?? []).map((warning) => warning.code).join(', ');
      } else {
        v2.topology = topologyOf(ran.after);
        v2.operations = ran.metrics.operations;
        // An aligned model is measured where it stands: a wrong turn must cost coverage. Without an opening a half
        // turn is the same answer; a scan that was not aligned still carries the harness's yaw.
        const residual = ((((yaw + (ran.metrics.yaw * 180) / Math.PI) % 360) + 540) % 360) - 180;
        const aligned = ran.analysed.alignment && !ran.analysed.alignment.uncertain;
        const turned = !aligned ? yaw : !ran.analysed.alignment!.opening && Math.abs(residual) > 90 ? 180 : 0;
        v2.measure = await timed('measure', () => measure(made.skin, ran.repaired!, turned, options));
        repaired.v2 = ran.repaired;
        v2.outcome = ran.rejection ? 'gate-rejected' : 'repaired';
        const left = ran.analysed.skipReasons.map((reason) => reason.code).join(', ');
        v2.detail = ran.rejection ?? `${ran.metrics.newFaceCount} new faces${aligned ? `, ${Math.round((turned === 180 ? Math.abs(residual) - 180 : residual) * 100) / 100}° off` : ''}${left ? `; not done: ${left}` : ''}`;
      }
    }
    candidates.push(v2);
  }
  return { result: { product, arc, yaw, partial: made.info, candidates, seconds }, skin: made.skin, partial: made.partial, repaired };
}
