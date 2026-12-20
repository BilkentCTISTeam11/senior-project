/**
 * OC-17 part B1: the build job against a fake database that applies the guards of the statements it is given (run, step,
 * round, try, no result and THE WAIT), a storage map without a delete, and a scripted sandbox. The statements run against a
 * real PostgreSQL in `test/photo-model-sculpt.db-check.ts`; the sandbox itself in `test/sculpt-local.docker-check.ts`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, parsePhotoModelSculptReport, photoModelPreludeProgram, photoModelPreludeText, photoModelSculptOutputPrefix, photoModelSculptSourceKey, type PhotoModelSculptJob,
} from '@keyif/jobs/photo-model';
import {
  EXPIRE_SCULPT_DEADLINE_SQL, RECORD_SCULPT_RESULT_SQL, SCULPT_MAY_WRITE_SQL, SCULPT_TARGET_SQL, handleSculptJob, type SculptJobDeps,
} from './sculpt-job.js';
import { SCULPT_INPUT_MAX_BYTES, SculptUnavailableError, type SculptJob, type SculptResult, type SculptRunner } from './sculpt-types.js';

const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
const ROUND = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
const log = { info: vi.fn(), warn: vi.fn() };

/** A GLB that is only its JSON chunk: what the job reads of it (names and indices). */
function glbOf(parts: Record<string, string>, extra: Record<string, unknown> = {}): Buffer {
  const materials = [...new Set(Object.values(parts))];
  const names = Object.keys(parts);
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, materials: materials.map((name) => ({ name })),
    meshes: names.map((name) => ({ name, primitives: [{ material: materials.indexOf(parts[name]!) }] })), nodes: names.map((name, mesh) => ({ name, mesh })), ...extra }));
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1'); header.writeUInt32LE(2, 4); header.writeUInt32LE(20 + padded.length, 8); header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, padded]);
}
const partOf = (volume: number) => ({ tris: 12, watertight: true, non_manifold_edges: 0, boundary_edges: 0, components: 1, volume, bbox_min: [-400, -150, 0], bbox_max: [400, 150, 500] });
function evalOk(parts: Record<string, string>, contacts: [string, string][] = [], extra: Record<string, unknown> = {}): SculptResult {
  const observation = { ok: true, parts: Object.fromEntries(Object.keys(parts).map((name, index) => [name, partOf(1000 - index)])),
    lint: { contacts: contacts.map(([a, b]) => ({ a, b, kind: 'Intersecting', min_distance: 0 })), findings: [{ code: 'PART_INTERSECTION', part: 'a<->b', severity: 'warn', message: 'm' }] },
    warnings: ['a forma warning'], ...extra };
  return { exit: 0, killed: null, stdout: Buffer.from(JSON.stringify(observation)), stderrTail: '', files: { glb: glbOf(parts) } };
}
const exited = (exit: number, stdout = '', stderrTail = ''): SculptResult => ({ exit, killed: null, stdout: Buffer.from(stdout), stderrTail, files: {} });
const killed = (why: 'TIMEOUT' | 'OUTPUT_TOO_LARGE' | 'RLIMIT'): SculptResult => ({ exit: null, killed: why, stdout: Buffer.alloc(0), stderrTail: 'tail', files: {} });
/** A PNG as far as the job looks: the signature and an IHDR of `size` x `size`. */
function pngOf(size: number): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(13, 8); head.write('IHDR', 12, 'latin1'); head.writeUInt32BE(size, 16); head.writeUInt32BE(size, 20);
  return head;
}
const PNG = pngOf(768);
const rendered = (): SculptResult => ({ exit: 0, killed: null, stdout: Buffer.alloc(0), stderrTail: '', files: { png: PNG } });

function world(options: { language?: 'python' | 'forma'; build?: number; source?: string | null } = {}) {
  const waitMs = 1_800_000_000_000 + 180_000;
  const row = { id: RUN, status: 'WAITING_WORKER', step: 'AGENT_BUILD', round_id: ROUND, worker_tries: 1, worker_result_at: null as number | null,
    worker_failure_code: null as string | null, deadlineAtMs: waitMs, leftMs: 180_000 };
  const job: PhotoModelSculptJob = { type: 'photo-model-sculpt', runId: RUN, roundId: ROUND, build: options.build ?? 3, wait: waitMs.toString(36), waitMs, tries: 1, language: options.language ?? 'forma' };
  /** The guard every statement shares: $1 run, $2 round, $3 try, $4 waitMs. */
  const waits = (values: unknown[]): boolean => row.id === values[0] && row.status === 'WAITING_WORKER' && row.step === 'AGENT_BUILD' && row.round_id === values[1]
    && row.worker_tries === values[2] && row.worker_result_at === null && row.deadlineAtMs === values[3];
  const statements: string[] = [];
  const db: SculptJobDeps['db'] = { query: async (text, values = []) => {
    statements.push(text);
    if (text === SCULPT_TARGET_SQL) return { rows: waits(values) ? [{ id: RUN, deadline_ms: row.leftMs }] : [] };
    if (text === SCULPT_MAY_WRITE_SQL) return { rows: waits(values) ? [{ id: RUN }] : [] };
    if (text === RECORD_SCULPT_RESULT_SQL) {
      if (!waits(values)) return { rows: [], rowCount: 0 };
      row.worker_result_at = Date.now(); row.worker_failure_code = values[4] as string | null;
      return { rows: [], rowCount: 1 };
    }
    if (text === EXPIRE_SCULPT_DEADLINE_SQL) {
      if (!waits(values) || row.leftMs <= 0) return { rows: [], rowCount: 0 };
      row.deadlineAtMs -= row.leftMs; row.leftMs = 0;
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unknown statement: ${text}`);
  } };
  const sourceKey = photoModelSculptSourceKey(RUN, ROUND, job.build, job.language === 'python' ? 'source.py' : 'script.forma');
  const objects = new Map<string, Buffer>();
  if (options.source !== null) objects.set(sourceKey, Buffer.from(options.source ?? 'top = box(1,1,1)\n'));
  const reads: string[] = [];
  const steps: SculptJob[] = [];
  let script: (step: SculptJob, signal: AbortSignal, index: number) => SculptResult | Promise<SculptResult> = (step) => (step.kind === 'render' ? rendered() : evalOk({ top: 'oak' }));
  const runner: SculptRunner = { run: async (step, signal, onStart) => { onStart?.(); steps.push(step); return script(step, signal, steps.length - 1); } };
  const deps: SculptJobDeps = { db, runner: async () => runner,
    getSource: async (key) => { reads.push(key); return objects.get(key) ?? 'MISSING'; },
    putOutput: async (key, body) => { objects.set(key, body); } };
  const prefix = photoModelSculptOutputPrefix(RUN, ROUND, { build: job.build, wait: job.wait, tries: 1 });
  const report = () => {
    const stored = objects.get(`${prefix}report.json`);
    return stored ? parsePhotoModelSculptReport(JSON.parse(stored.toString()), { build: job.build, wait: job.wait, tries: 1 }) : null;
  };
  const written = () => [...objects.keys()].filter((key) => key !== sourceKey).map((key) => key.slice(prefix.length)).sort();
  return { row, job, deps, objects, reads, steps, statements, prefix, report, written, onStep: (next: typeof script) => { script = next; } };
}
/** A sandbox step that takes `ms`, and ends as the adapter does when its caller stops it. */
const slow = (ms: number, result: () => SculptResult) => (_step: SculptJob, signal: AbortSignal): Promise<SculptResult> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve(result()), ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

describe('the statements', () => {
  it('all four match the run, the step, the round, the try, "no result" and the wait itself (§5.6b)', () => {
    const guard = "id = $1 AND status = 'WAITING_WORKER' AND step = 'AGENT_BUILD' AND round_id = $2 AND worker_tries = $3::int AND worker_result_at IS NULL "
      + 'AND (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint = $4::bigint';
    for (const sql of [SCULPT_TARGET_SQL, SCULPT_MAY_WRITE_SQL, RECORD_SCULPT_RESULT_SQL, EXPIRE_SCULPT_DEADLINE_SQL]) expect(sql.replace(/\s+/g, ' ')).toContain(`WHERE ${guard}`);
    expect(RECORD_SCULPT_RESULT_SQL.replace(/\s+/g, ' ')).toContain('SET worker_result_at = now(), worker_failure_code = $5 WHERE');
    expect(EXPIRE_SCULPT_DEADLINE_SQL.replace(/\s+/g, ' ').trim().endsWith('AND worker_deadline_at > now()')).toBe(true);
    // The wait is spelled as the API's run store spells the nonce's number (`WAIT_MS`).
    expect(SCULPT_TARGET_SQL).toContain('(EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint');
  });
});

describe('a build', () => {
  it('forma source: eval, three previews, the files under b<k>/w<wait>-<try>/, the report, then the write-back', async () => {
    const w = world();
    const result = await handleSculptJob(w.job, log, w.deps);
    expect(result).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(result.failureCode).toBeUndefined();
    expect(w.reads).toEqual([photoModelSculptSourceKey(RUN, ROUND, 3, 'script.forma')]);
    expect(w.steps.map((step) => step.kind)).toEqual(['eval', 'render', 'render', 'render']);
    expect(w.prefix.endsWith(`/b3/w${w.job.wait}-1/`)).toBe(true);
    expect(w.written()).toEqual(['front.png', 'iso.png', 'left.png', 'out.glb', 'report.json', 'script.forma']);
    expect(w.report()).toMatchObject({ status: 'BUILT', build: 3, wait: w.job.wait, tries: 1, language: 'forma', union: 'NONE', materials: ['oak'], tris: 12, message: null,
      parts: [{ name: 'top', material: 'oak', watertight: true }], bounds: { min: [-400, -150, 0], max: [400, 150, 500] }, notes: ['a forma warning'],
      findings: [{ code: 'PART_INTERSECTION', part: 'a<->b', severity: 'warn' }], previews: [{ view: 'front' }, { view: 'left' }, { view: 'iso' }] });
    expect(w.report()!.steps.python).toBeUndefined();
    expect(w.row).toMatchObject({ worker_failure_code: null });
    expect(w.row.worker_result_at).not.toBeNull();
    // The report is the last upload, and the row is asked before every one.
    expect(w.statements.filter((sql) => sql === SCULPT_MAY_WRITE_SQL)).toHaveLength(6);
    expect(w.statements.at(-1)).toBe(RECORD_SCULPT_RESULT_SQL);
    // Nothing model-written is logged.
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('box(');
  });

  it('python source: the program\'s output is the script; overlapping parts of one material are joined and the joined script is what is stored', async () => {
    const w = world({ language: 'python', source: 'print("x")' });
    w.onStep((step, _signal, index) => {
      if (step.kind === 'python') return exited(0, 'top = box(1,1,1)\napron = box(1,1,1)\nleg = box(1,1,1)');
      if (step.kind === 'render') return rendered();
      return index === 1 ? evalOk({ apron: 'oak', leg: 'black', top: 'oak' }, [['apron', 'top'], ['apron', 'leg']]) : evalOk({ apron: 'oak', leg: 'black' });
    });
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.steps.map((step) => step.kind)).toEqual(['python', 'eval', 'eval', 'render', 'render', 'render']);
    const joined = 'top = box(1,1,1)\napron = box(1,1,1)\nleg = box(1,1,1)\napron = apron | add(top)\ndel("top")\n';
    expect((w.steps[2] as { script: string }).script).toBe(joined);
    expect((w.steps[3] as { script: string }).script).toBe(joined);
    expect(w.objects.get(`${w.prefix}script.forma`)!.toString()).toBe(joined);
    expect(w.report()).toMatchObject({ union: 'MERGED', merged: [{ keep: 'apron', members: ['apron', 'top'] }], language: 'python' });
    expect(w.report()!.parts.map((part) => part.name)).toEqual(['apron', 'leg']);
    expect(Object.keys(w.report()!.steps)).toEqual(['python', 'eval', 'union']);
  });

  it.each([['fails strict', () => exited(3, '{"ok":false,"error":"non-manifold"}')], ['does not give what was planned', () => evalOk({ apron: 'oak', top: 'oak' })],
    ['is killed for memory', () => killed('RLIMIT')]])('a union that %s keeps the un-joined build and says which parts overlap', async (_what, second) => {
    const w = world();
    w.onStep((step, _signal, index) => (step.kind === 'render' ? rendered() : index === 0 ? evalOk({ apron: 'oak', top: 'oak' }, [['apron', 'top']]) : second()));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.report()).toMatchObject({ union: 'KEPT_SEPARATE', merged: [], notes: ['parts apron, top (material oak) overlap; join them with add() in your script', 'a forma warning'] });
    expect(w.objects.get(`${w.prefix}script.forma`)!.toString()).toBe('top = box(1,1,1)\n');
    expect((w.steps[2] as { script: string }).script).toBe('top = box(1,1,1)\n');
  });
});

describe('OC-27 step 2: mode plan (sc-4b runs)', () => {
  const CLAY_OAK = 'mat("clay_1", color=(0.62,0.7,0.78), roughness=0.9)';
  const CLAY_FABRIC = 'mat("clay_0", color=(0.8,0.77,0.72), roughness=0.9)';

  it('overlapping parts of one material stay apart: no union step, no "join them with add()" note; the previews are clay, the stored script is the script', async () => {
    const w = world();
    w.onStep((step) => (step.kind === 'render' ? rendered() : evalOk({ shell: 'fabric', roll_1: 'fabric', roll_2: 'fabric', post: 'oak' }, [['shell', 'roll_1'], ['roll_1', 'roll_2']])));
    expect(await handleSculptJob({ ...w.job, mode: 'plan' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.steps.map((step) => step.kind)).toEqual(['eval', 'render', 'render', 'render']);
    const report = w.report()!;
    expect(report).toMatchObject({ union: 'NONE', merged: [], previews: [{ view: 'front' }, { view: 'left' }, { view: 'iso' }] });
    expect(report.steps.union).toBeUndefined();
    expect(report.parts.map((part) => part.name)).toEqual(['shell', 'roll_1', 'roll_2', 'post']);
    expect(JSON.stringify(report.notes)).not.toContain('add()');
    const clay = ['shell', 'roll_1', 'roll_2'].map((name) => `${name} = ${name} | ${CLAY_FABRIC}`).concat([`post = post | ${CLAY_OAK}`]).join('\n');
    for (const step of w.steps.slice(1)) expect((step as { script: string }).script).toBe(`top = box(1,1,1)\n${clay}\n`);
    expect(w.steps.slice(1).map((step) => (step as { view: string }).view)).toEqual(['front', 'left', 'iso']);
    expect(w.objects.get(`${w.prefix}script.forma`)!.toString()).toBe('top = box(1,1,1)\n');
    expect(w.written()).toEqual(['front.png', 'iso.png', 'left.png', 'out.glb', 'report.json', 'script.forma']);
  });

  it('the same build without the mode is joined as before (the payload decides, nothing else)', async () => {
    const w = world();
    w.onStep((step, _signal, index) => (step.kind === 'render' ? rendered() : index === 0 ? evalOk({ apron: 'oak', top: 'oak' }, [['apron', 'top']]) : evalOk({ apron: 'oak' })));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.steps.map((step) => step.kind)).toEqual(['eval', 'eval', 'render', 'render', 'render']);
    expect(w.report()).toMatchObject({ union: 'MERGED' });
    for (const step of w.steps.slice(2)) expect((step as { script: string }).script).not.toContain('clay');
  });

  it('a script the clay lines would take over the input cap keeps its colours in the previews, and the report says so', async () => {
    const big = `top = box(1,1,1)\n#${'x'.repeat(256 * 1024 - 40)}\n`;
    const w = world({ source: big });
    w.onStep((step) => (step.kind === 'render' ? rendered() : evalOk({ top: 'oak' })));
    expect(await handleSculptJob({ ...w.job, mode: 'plan' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    for (const step of w.steps.slice(1)) expect((step as { script: string }).script).toBe(big);
    expect(w.report()!.notes).toContain('previews in the model\'s own colours (the script is too long for the clay lines)');
  });

  it('a plan payload with a mode the worker does not know is refused without a read', async () => {
    const w = world();
    expect(await handleSculptJob({ ...w.job, mode: 'clay' }, log, w.deps)).toMatchObject({ status: 'STALE', reason: 'PAYLOAD_INVALID' });
    expect(w.reads).toEqual([]);
  });
});

describe('OC-27 §5.0c B: the helper prelude (sc-4c Python builds)', () => {
  const SOURCE = 'out = [\'units("mm")\']\nout += named("seat", soft_block(500, 500, 100, r=20))\nprint("\\n".join(out))\n';

  it('a Python build with prelude p1 runs the prelude and its source; the report names it; the stored source stays the agent\'s', async () => {
    const w = world({ language: 'python', source: SOURCE });
    w.onStep((step) => (step.kind === 'python' ? exited(0, 'units("mm")\nseat = box(500,500,100)\n') : step.kind === 'render' ? rendered() : evalOk({ seat: 'fabric' })));
    expect(await handleSculptJob({ ...w.job, mode: 'plan', prelude: 'p1' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    const code = (w.steps[0] as { kind: 'python'; code: string }).code;
    expect(code).toBe(photoModelPreludeProgram('p1', SOURCE));
    expect(code.startsWith(photoModelPreludeText('p1'))).toBe(true);
    expect(code).not.toContain('soft_block(500');
    expect(w.report()).toMatchObject({ status: 'BUILT', language: 'python', prelude: 'p1' });
    // The worker writes no source: the one the API wrote is untouched, and nothing of the prelude is stored.
    expect(w.objects.get(photoModelSculptSourceKey(RUN, ROUND, w.job.build, 'source.py'))!.toString()).toBe(SOURCE);
    expect(w.written()).toEqual(['front.png', 'iso.png', 'left.png', 'out.glb', 'report.json', 'script.forma']);
    for (const file of w.written()) expect(w.objects.get(`${w.prefix}${file}`)!.includes('_keyif_prelude')).toBe(false);
  });

  it('OC-27 §5.0f: a Python build with prelude p2 runs p2 (the report names p2)', async () => {
    const w = world({ language: 'python', source: SOURCE });
    w.onStep((step) => (step.kind === 'python' ? exited(0, 'units("mm")\nseat = box(500,500,100)\n') : step.kind === 'render' ? rendered() : evalOk({ seat: 'fabric' })));
    expect(await handleSculptJob({ ...w.job, mode: 'plan', prelude: 'p2' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect((w.steps[0] as { kind: 'python'; code: string }).code).toBe(photoModelPreludeProgram('p2', SOURCE));
    expect(w.report()).toMatchObject({ status: 'BUILT', language: 'python', prelude: 'p2' });
  });

  it('a failed program with the prelude reports as before and still names the prelude', async () => {
    const w = world({ language: 'python', source: SOURCE });
    w.onStep(() => exited(1, '', 'Traceback (most recent call last):\n  File "program", line 2, in <module>\nValueError: soft_block w must be a positive number of mm'));
    expect(await handleSculptJob({ ...w.job, mode: 'plan', prelude: 'p1' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'PYTHON_FAILED' });
    expect(w.report()).toMatchObject({ status: 'PYTHON_FAILED', prelude: 'p1' });
    expect(w.report()!.message).toContain('File "program", line 2');
  });

  it('without the prelude the program is the source itself, byte for byte, and the report has no prelude key', async () => {
    const w = world({ language: 'python', source: SOURCE });
    w.onStep((step) => (step.kind === 'python' ? exited(0, 'seat = box(1,1,1)\n') : step.kind === 'render' ? rendered() : evalOk({ seat: 'fabric' })));
    expect(await handleSculptJob({ ...w.job, mode: 'plan' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect((w.steps[0] as { code: string }).code).toBe(SOURCE);
    expect(Object.keys(w.report()!)).not.toContain('prelude');
  });

  it('a forma build ignores the prelude: its script is evaluated as written and the report has no prelude', async () => {
    const w = world({ language: 'forma' });
    expect(await handleSculptJob({ ...w.job, mode: 'plan', prelude: 'p1' }, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.steps.map((step) => step.kind)).toEqual(['eval', 'render', 'render', 'render']);
    expect((w.steps[0] as { script: string }).script).toBe('top = box(1,1,1)\n');
    expect(Object.keys(w.report()!)).not.toContain('prelude');
  });

  it('the largest source the job reads, in the characters that cost most, fits the step\'s input cap with the prelude', () => {
    const cap = PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['source.py'];
    for (const char of ['\u0000', 'é', '€', '😀', "'"]) {
      const source = char.repeat(Math.floor(cap / Buffer.byteLength(char)));
      expect(Buffer.byteLength(photoModelPreludeProgram('p1', source)), JSON.stringify(char)).toBeLessThan(SCULPT_INPUT_MAX_BYTES / 2);
    }
  });

  it('a payload naming a prelude the worker does not know is refused without a read', async () => {
    const w = world({ language: 'python' });
    expect(await handleSculptJob({ ...w.job, prelude: 'p3' }, log, w.deps)).toMatchObject({ status: 'STALE', reason: 'PAYLOAD_INVALID' });
    expect(w.reads).toEqual([]);
  });
});

describe('OC-26: forma\'s instanced parts', () => {
  it('the stored out.glb has every node in place: no transform, no shared mesh, names kept (the real forma 0.4.6 file)', async () => {
    const fixtures = fileURLToPath(new URL('../../../api/src/photo-model/__fixtures__/oc26/', import.meta.url));
    const raw = readFileSync(`${fixtures}forma-chair.glb`);
    const names = { back: 'wood', back_leg_l: 'steel', back_leg_r: 'steel', front_leg_l: 'wood', front_leg_r: 'wood', rail: 'steel', seat: 'wood' };
    const w = world();
    w.onStep((step) => (step.kind === 'render' ? rendered() : { ...evalOk(names), files: { glb: raw } }));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    const stored = w.objects.get(`${w.prefix}out.glb`)!;
    expect(stored.equals(readFileSync(`${fixtures}forma-chair.baked.glb`))).toBe(true);
    const nodes = (JSON.parse(stored.toString('utf8', 20, 20 + stored.readUInt32LE(12))) as { nodes: Record<string, unknown>[] }).nodes;
    expect(nodes.map((node) => node.name)).toEqual(Object.keys(names));
    expect(new Set(nodes.map((node) => node.mesh)).size).toBe(nodes.length);
    for (const node of nodes) expect(Object.keys(node).sort()).toEqual(['mesh', 'name']);
    expect(w.report()).toMatchObject({ status: 'BUILT', glbBytes: stored.length, materials: ['wood', 'steel'] });
    expect(w.report()!.parts.map((part) => [part.name, part.material])).toEqual(Object.entries(names));
  });
});

describe('what the script causes is a failed-build report, not a job failure', () => {
  it.each([
    ['a Python error', exited(1, '', 'Traceback\nZeroDivisionError'), 'PYTHON_FAILED', /python failed \(exit 1\):\nTraceback\nZeroDivisionError/],
    ['docker\'s own exit code from a script', exited(125, '', 'x'), 'PYTHON_FAILED', /exit 125/],
    ['a timeout', killed('TIMEOUT'), 'TOO_SLOW', /ran out of time/],
    ['an output over its cap', killed('OUTPUT_TOO_LARGE'), 'PYTHON_FAILED', /printed more than it may/],
    ['a resource-limit kill', killed('RLIMIT'), 'PYTHON_FAILED', /more memory, CPU time or disk/],
    ['no output', exited(0, '  \n'), 'PYTHON_FAILED', /printed no forma script/],
    ['output that is not text', { ...exited(0), stdout: Buffer.from([0xff, 0xfe, 0x00]) }, 'PYTHON_FAILED', /printed no forma script/],
  ] as const)('python: %s', async (_what, result, status, message) => {
    const w = world({ language: 'python', source: 'print(1/0)' });
    w.onStep(() => result);
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: status });
    expect(w.row).toMatchObject({ worker_failure_code: null });
    expect(w.report()).toMatchObject({ status, parts: [], bounds: null, glbBytes: null, previews: [] });
    expect(w.report()!.message).toMatch(message);
    expect(w.report()!.steps.python).toMatchObject({ killed: result.killed, exit: result.killed ? null : result.exit });
    expect(w.written()).toEqual(['report.json']);
    expect(w.steps).toHaveLength(1);
  });

  it.each([
    ['a script error (exit 1)', exited(1, '{"ok":false,"error":"line 1: unknown function"}'), 'EVAL_FAILED', /exit 1\):\nline 1: unknown function/],
    ['a usage error (exit 2)', exited(2, '', 'ERR: usage'), 'EVAL_FAILED', /exit 2\):\nERR: usage/],
    ['the strict check (exit 3)', exited(3, '{"ok":false,"error":"open edges"}'), 'STRICT_FAILED', /strict check failed \(exit 3\):\nopen edges/],
    ['a timeout', killed('TIMEOUT'), 'TOO_SLOW', /build took too long; simplify/],
    ['an output over its cap', killed('OUTPUT_TOO_LARGE'), 'EVAL_FAILED', /printed more than it may/],
    ['a resource-limit kill', killed('RLIMIT'), 'EVAL_FAILED', /more memory/],
    ['exit 0 without a model', exited(0, '{"ok":true,"parts":{}}'), 'EVAL_FAILED', /no model/],
    ['a part name that is not printable ASCII', evalOk({ 'masa-ü': 'oak' }), 'EVAL_FAILED', /printable ASCII/],
    ['a material name that is too long', evalOk({ top: 'm'.repeat(65) }), 'EVAL_FAILED', /printable ASCII/],
    ['a model that names an outside file', { ...evalOk({ top: 'oak' }), files: { glb: glbOf({ top: 'oak' }, { buffers: [{ byteLength: 4, uri: 'file:///etc/passwd' }] }) } }, 'EVAL_FAILED', /no readable model/],
    ['a model that names an outside image', { ...evalOk({ top: 'oak' }), files: { glb: glbOf({ top: 'oak' }, { images: [{ uri: 'https://example.com/x.png' }] }) } }, 'EVAL_FAILED', /no readable model/],
    ['a model with an absurd accessor', { ...evalOk({ top: 'oak' }), files: { glb: glbOf({ top: 'oak' }, { accessors: [{ count: 4_000_000_000 }] }) } }, 'EVAL_FAILED', /no readable model/],
  ] as const)('forma: %s', async (_what, result, status, message) => {
    const w = world();
    w.onStep(() => result);
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: status });
    expect(w.row).toMatchObject({ worker_failure_code: null });
    expect(w.report()).toMatchObject({ status, parts: [], glbBytes: null });
    expect(w.report()!.message).toMatch(message);
    // The script that failed is kept beside the report; no model, no preview.
    expect(w.written()).toEqual(['report.json', 'script.forma']);
  });

  it('a source that is too large or not text', async () => {
    const w = world({ language: 'python', source: null });
    w.deps.getSource = async () => 'TOO_LARGE';
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'PYTHON_FAILED' });
    expect(w.steps).toHaveLength(0);
    expect(w.report()!.message).toMatch(/too large or not UTF-8/);
  });

  it('a very long traceback is cut to its end, and the report stays within its caps', async () => {
    const w = world({ language: 'python' });
    w.onStep(() => exited(1, '', `${'x\u0000'.repeat(40_000)}THE LAST LINE`));
    await handleSculptJob(w.job, log, w.deps);
    expect(w.report()!.message!.length).toBeLessThanOrEqual(4000);
    expect(w.report()!.message!.endsWith('THE LAST LINE')).toBe(true);
    expect(w.report()!.message).not.toContain('\u0000');
  });
});

describe('one budget for all steps', () => {
  it('a step gets min(its cap, what is left); a preview that does not fit is left out and the report says so', async () => {
    const w = world();
    w.deps.budgetMs = 2_600;
    w.onStep((step, signal) => (step.kind === 'eval' ? evalOk({ top: 'oak' }) : slow(1_200, rendered)(step, signal)));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    // front fits (1.2 s of 2.6 s); left is cut at what is left (1.4 s is over... it fits too); iso has under a second and is not started.
    expect(w.report()!.previews.map((preview) => preview.view)).toEqual(['front', 'left']);
    expect(w.report()!.notes).toContain('preview iso left out (no time left)');
    expect(w.steps.filter((step) => step.kind === 'render')).toHaveLength(2);
    expect(w.written()).not.toContain('iso.png');
  });

  it('an eval that runs out of the budget is "build took too long", and the sandbox step was stopped', async () => {
    const w = world();
    w.deps.budgetMs = 1_500;
    let stopped = false;
    w.onStep((step, signal) => { signal.addEventListener('abort', () => { stopped = true; }); return slow(60_000, () => evalOk({ top: 'oak' }))(step, signal); });
    const started = Date.now();
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'TOO_SLOW' });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(stopped).toBe(true);
    expect(w.report()).toMatchObject({ status: 'TOO_SLOW', message: 'build took too long; simplify', steps: { eval: { exit: null, killed: 'TIMEOUT' } } });
    expect(w.row.worker_failure_code).toBeNull();
  });

  it('a union that runs out of the budget keeps the script\'s valid build: BUILT, un-joined, with the overlap note', async () => {
    const w = world();
    w.deps.budgetMs = 1_500;
    w.onStep((step, signal, index) => (index === 0 ? evalOk({ apron: 'oak', top: 'oak' }, [['apron', 'top']]) : slow(60_000, rendered)(step, signal)));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.report()).toMatchObject({ status: 'BUILT', union: 'KEPT_SEPARATE', merged: [], steps: { union: { killed: 'TIMEOUT' } }, previews: [] });
    expect(w.report()!.notes).toEqual(expect.arrayContaining(['parts apron, top (material oak) overlap; join them with add() in your script', 'preview front left out (no time left)']));
    expect(w.objects.get(`${w.prefix}script.forma`)!.toString()).toBe('top = box(1,1,1)\n');
    expect(w.written()).toContain('out.glb');
  });

  it('a union that cannot even start (no time left after the eval) is the same', async () => {
    const w = world();
    w.deps.budgetMs = 1_300;
    w.onStep((step, signal) => slow(600, () => evalOk({ apron: 'oak', top: 'oak' }, [['apron', 'top']]))(step, signal));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.steps).toHaveLength(1);
    expect(w.report()).toMatchObject({ union: 'KEPT_SEPARATE', steps: { union: { killed: 'TIMEOUT', ms: 0 } } });
  });

  it('a job picked up with too little of the row\'s time left gives its try back; the script is not blamed', async () => {
    const w = world();
    w.row.leftMs = 5_500;
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'NO_RESULT', reason: 'PICKED_UP_TOO_LATE' });
    expect(w.steps).toHaveLength(0);
    expect(w.reads).toEqual([]);
    expect(w.written()).toEqual([]);
    expect(w.row).toMatchObject({ leftMs: 0, worker_result_at: null });
  });

  it('a step\'s clock starts when the step has the sandbox, not while it waits for another job\'s step', async () => {
    const w = world();
    w.deps.budgetMs = 4_000;
    // The sandbox is busy with another job's step for 1.2 s before this eval gets it (the adapter calls onStart only then).
    const real = await w.deps.runner();
    let waited = 0;
    w.deps.runner = async () => ({ run: async (step, signal, onStart) => {
      if (step.kind === 'eval') { await new Promise((resolve) => setTimeout(resolve, 1_200)); waited += 1; }
      return real.run(step, signal, onStart);
    } });
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(waited).toBe(1);
    // The recorded time of the eval is its own run, not the wait in front of it.
    expect(w.report()!.steps.eval!.ms).toBeLessThan(600);
  });

  it('a preview that is not exactly 768 x 768 is not stored', async () => {
    const w = world();
    w.onStep((step) => (step.kind !== 'render' ? evalOk({ top: 'oak' }) : { ...rendered(), files: { png: step.view === 'left' ? pngOf(4096) : PNG } }));
    await handleSculptJob(w.job, log, w.deps);
    expect(w.report()!.previews.map((preview) => preview.view)).toEqual(['front', 'iso']);
    expect(w.report()!.notes).toContain('preview left left out');
    expect(w.written()).not.toContain('left.png');
  });

  it('the first sandbox check is waited for only as long as the row\'s clock allows', async () => {
    const w = world();
    w.row.leftMs = 6_300;
    w.deps.runner = (signal) => new Promise((_resolve, reject) => { signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }); });
    const started = Date.now();
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'NO_RESULT', reason: 'ROW_DEADLINE' });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(w.row.worker_result_at).toBeNull();
  }, 10_000);

  it('a row whose deadline has passed gets nothing', async () => {
    const w = world();
    w.row.leftMs = -1;
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE_PASSED' });
    expect(w.written()).toEqual([]);
  });
});

describe('an unavailable sandbox is the one job failure', () => {
  it('before the build: SCULPT_UNAVAILABLE is written, nothing is read or stored', async () => {
    const w = world();
    w.deps.runner = async () => { throw new SculptUnavailableError('the forma binary is not the pinned one'); };
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', failureCode: 'SCULPT_UNAVAILABLE' });
    expect(w.row.worker_failure_code).toBe('SCULPT_UNAVAILABLE');
    expect(w.reads).toEqual([]);
    expect(w.written()).toEqual([]);
  });

  it('in the middle of a build', async () => {
    const w = world();
    w.onStep((step) => { if (step.kind === 'render') throw new SculptUnavailableError('the sandbox container could not be created'); return evalOk({ top: 'oak' }); });
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', failureCode: 'SCULPT_UNAVAILABLE' });
    expect(w.written()).toEqual([]);
  });

  it('any other fault (storage, the database) is thrown for the queue to try again', async () => {
    const w = world();
    w.deps.putOutput = async () => { throw new Error('storage down'); };
    await expect(handleSculptJob(w.job, log, w.deps)).rejects.toThrow('storage down');
    expect(w.row.worker_result_at).toBeNull();
  });
});

describe('stale jobs (§5.6b)', () => {
  it('a late job of the previous build (its own wait, try 1) changes nothing while the row waits for the next build at try 1', async () => {
    const w = world({ build: 2 });
    // Build 3's wait has begun: the same step, the same round, try 1 again, a new deadline.
    const previous = { ...w.job };
    w.row.deadlineAtMs += 40_000;
    expect(await handleSculptJob(previous, log, w.deps)).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING' });
    expect(w.reads).toEqual([]);
    expect(w.steps).toEqual([]);
    expect(w.written()).toEqual([]);
    // Its write-back and its give-back, sent directly: 0 rows.
    const guard = [previous.runId, previous.roundId, previous.tries, previous.waitMs];
    expect((await w.deps.db.query(RECORD_SCULPT_RESULT_SQL, [...guard, null])).rowCount).toBe(0);
    expect((await w.deps.db.query(EXPIRE_SCULPT_DEADLINE_SQL, guard)).rowCount).toBe(0);
    expect(w.row).toMatchObject({ worker_result_at: null, leftMs: 180_000 });
  });

  it('a job overtaken while it works stores no report in the new wait\'s place and its write-back is refused', async () => {
    const w = world({ build: 2 });
    w.onStep((step) => { if (step.kind === 'render' && step.view === 'iso') w.row.deadlineAtMs += 40_000; return step.kind === 'render' ? rendered() : evalOk({ top: 'oak' }); });
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'REFUSED', build: 'BUILT' });
    expect(w.written()).toEqual([]);
    expect(w.row.worker_result_at).toBeNull();
    // What the row waits for now is another directory: the API reads no report.json there.
    const next = photoModelSculptOutputPrefix(RUN, ROUND, { build: 3, wait: w.row.deadlineAtMs.toString(36), tries: 1 });
    expect(next).not.toBe(w.prefix);
    expect(w.objects.has(`${next}report.json`)).toBe(false);
  });

  it.each([['another round', { roundId: '11111111-2222-4333-8444-555555555555' }], ['another try', { tries: 2 }]])('a job of %s is stale', async (_what, change) => {
    const w = world();
    expect(await handleSculptJob({ ...w.job, ...change }, log, w.deps)).toMatchObject({ status: 'STALE' });
    expect(w.reads).toEqual([]);
  });

  it('a payload that is not a sculpt job, or whose nonce is not its wait, is refused without a read', async () => {
    const w = world();
    for (const payload of [{ ...w.job, type: 'photo-model-render' }, { ...w.job, waitMs: w.job.waitMs + 1 }, { ...w.job, key: 'x' }, null]) {
      expect(await handleSculptJob(payload, log, w.deps)).toMatchObject({ status: 'STALE', reason: 'PAYLOAD_INVALID' });
    }
    expect(w.statements).toEqual([]);
  });

  it('a source that is not there gives the try back at once (the wait\'s deadline becomes now)', async () => {
    const w = world({ source: null });
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'NO_RESULT', reason: 'SOURCE_MISSING' });
    expect(w.row).toMatchObject({ leftMs: 0, worker_result_at: null });
    expect(w.written()).toEqual([]);
  });
});
