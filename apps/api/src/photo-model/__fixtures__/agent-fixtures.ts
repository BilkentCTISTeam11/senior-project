/**
 * OC-17 part A2: what the DETAILED runner's unit spec needs beside `runner-fakes.ts`: a GLB the size of a box (its JSON
 * chunk only, as `glbFacts` reads it), a build report as the worker writes one, and a stand-in for the worker's sculpt
 * job (the files of one try under its own directory, then the row's write-back). No test framework is imported here.
 */
import {
  photoModelSculptOutputKey, photoModelSculptReportSchema, type PhotoModelSculptJob, type PhotoModelSculptReport,
} from '@keyif/jobs/photo-model';
import type { MemoryRunStore } from './memory-run-store';
import { testRender, type FakeStorage } from './runner-fakes';

/** The declared size of the test product in metres: the asymmetric box of spec §12 (800 x 300 x 500 mm). */
export const BOX_SIZE = { width: 0.8, depth: 0.3, height: 0.5 };

export interface TestBox {
  /** The model's extents in metres (glTF: X width, Y height, Z depth). Default: `BOX_SIZE`. */
  width?: number;
  depth?: number;
  height?: number;
  /** Lifts the model off the floor (metres). */
  lift?: number;
  /** Part A5: a part's own box in the report (mm, script axes); default the whole box. The GLB is always the whole box. */
  parts?: { name: string; material: string; bboxMin?: [number, number, number]; bboxMax?: [number, number, number] }[];
  triangles?: number;
}

/** A binary glTF with one mesh node per part, all the size of the box: the header and the JSON chunk, no buffer. */
export function testGlb(box: TestBox = {}): Buffer {
  const width = box.width ?? BOX_SIZE.width;
  const depth = box.depth ?? BOX_SIZE.depth;
  const height = box.height ?? BOX_SIZE.height;
  const lift = box.lift ?? 0;
  const parts = box.parts ?? [{ name: 'top', material: 'walnut' }, { name: 'legs', material: 'steel' }];
  const materials = [...new Set(parts.map((part) => part.material))];
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: parts.map((_part, index) => index) }],
    nodes: parts.map((part, index) => ({ name: part.name, mesh: index })),
    meshes: parts.map((part) => ({ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: materials.indexOf(part.material) }] })),
    materials: materials.map((name) => ({ name })),
    accessors: [
      { componentType: 5126, count: 24, type: 'VEC3', min: [-width / 2, lift, -depth / 2], max: [width / 2, lift + height, depth / 2] },
      { componentType: 5125, count: (box.triangles ?? 12) * 3, type: 'SCALAR' },
    ],
  };
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += ' ';
  const chunk = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + chunk.length, 8);
  header.writeUInt32LE(chunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, chunk]);
}

const STEP = { exit: 0, killed: null, ms: 5 };

/** A report as the worker writes it for `job`: BUILT with the box's parts, or a failed build with `message`. */
export function testReport(job: Pick<PhotoModelSculptJob, 'build' | 'wait' | 'tries' | 'language'> & Partial<Pick<PhotoModelSculptJob, 'prelude'>>, outcome: { box?: TestBox; glbBytes?: number } | { failed: 'PYTHON_FAILED' | 'EVAL_FAILED' | 'STRICT_FAILED' | 'TOO_SLOW'; message: string }): PhotoModelSculptReport {
  // OC-27 §5.0c B: as the worker writes it, the prelude a Python build of a payload that named one ran with.
  const base = { v: 1 as const, build: job.build, wait: job.wait, tries: job.tries, language: job.language, steps: { ...(job.language === 'python' ? { python: STEP } : {}), eval: STEP }, ms: 40,
    ...(job.prelude && job.language === 'python' ? { prelude: job.prelude } : {}) };
  if ('failed' in outcome) {
    return photoModelSculptReportSchema.parse({
      ...base, status: outcome.failed, message: outcome.message, parts: [], materials: [], tris: 0, bounds: null, union: 'NONE', merged: [], findings: [], notes: [], previews: [],
      scriptBytes: 10, glbBytes: null,
    });
  }
  const box = outcome.box ?? {};
  const w = (box.width ?? BOX_SIZE.width) * 1000;
  const d = (box.depth ?? BOX_SIZE.depth) * 1000;
  const h = (box.height ?? BOX_SIZE.height) * 1000;
  const parts = box.parts ?? [{ name: 'top', material: 'walnut' }, { name: 'legs', material: 'steel' }];
  return photoModelSculptReportSchema.parse({
    ...base, status: 'BUILT', message: null,
    parts: parts.map((part) => ({
      name: part.name, material: part.material, tris: 12, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: w * d * h,
      bboxMin: part.bboxMin ?? [-w / 2, -d / 2, 0], bboxMax: part.bboxMax ?? [w / 2, d / 2, h],
    })),
    materials: [...new Set(parts.map((part) => part.material))], tris: 12 * parts.length, bounds: { min: [-w / 2, -d / 2, 0], max: [w / 2, d / 2, h] },
    union: 'NONE', merged: [], findings: [], notes: [],
    previews: [{ view: 'front', bytes: 100 }, { view: 'left', bytes: 100 }, { view: 'iso', bytes: 100 }], scriptBytes: 40, glbBytes: outcome.glbBytes ?? 600,
  });
}

/**
 * The worker's sculpt job, stood in for: the files of this try under `b<build>/w<wait>-<try>/` (the evaluated script, the
 * GLB, three previews, the report), then the write-back, which the row takes only for its current wait and try.
 * Returns whether the row took it.
 */
export async function runSculptJob(
  t: { store: MemoryRunStore; storage: FakeStorage }, job: PhotoModelSculptJob,
  outcome: { box?: TestBox; glb?: Buffer; script?: string } | { failed: 'PYTHON_FAILED' | 'EVAL_FAILED' | 'STRICT_FAILED' | 'TOO_SLOW'; message: string } | { unavailable: true } = {},
): Promise<boolean> {
  if ('unavailable' in outcome) return t.store.sculptResult({ waitMs: job.waitMs, tries: job.tries, failureCode: 'SCULPT_UNAVAILABLE' });
  const attempt = { build: job.build, wait: job.wait, tries: job.tries };
  const put = (file: Parameters<typeof photoModelSculptOutputKey>[3], body: Buffer): void => {
    t.storage.agentObjects.set(photoModelSculptOutputKey(job.runId, job.roundId, attempt, file), body);
  };
  put('script.forma', Buffer.from(('script' in outcome && outcome.script) || `units("mm")\n# build ${job.build}\n`, 'utf8'));
  if (!('failed' in outcome)) {
    // Part A4: a test may hand a real GLB (with buffers), so FINISH can texture it.
    const glb = outcome.glb ?? testGlb(outcome.box);
    put('out.glb', glb);
    const png = await testRender('#808080', 16);
    for (const view of ['front', 'left', 'iso'] as const) put(`${view}.png`, png);
    put('report.json', Buffer.from(JSON.stringify(testReport(job, { box: outcome.box ?? {}, glbBytes: glb.length })), 'utf8'));
  } else {
    put('report.json', Buffer.from(JSON.stringify(testReport(job, outcome)), 'utf8'));
  }
  return t.store.sculptResult({ waitMs: job.waitMs, tries: job.tries });
}
