/**
 * OC-17 part B1 against a real docker daemon: the `local` adapter of the sculpt sandbox (`src/photo-model/sculpt-local.ts`)
 * running a real Python -> forma build, and what hostile model-written code can and cannot do in it (spec §8's test list).
 * No network, no storage, no database, no paid call. Needs the pinned forma binary and the two images, present locally:
 *
 *   SCULPT_CHECK_FORMA_BIN=/abs/path/forma \
 *   SCULPT_CHECK_PYTHON_IMAGE=python@sha256:… SCULPT_CHECK_FORMA_IMAGE=busybox@sha256:… \
 *     pnpm --filter @keyif/worker test:sculpt-local:reviewed
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parsePhotoModelSculptReport, photoModelSculptOutputPrefix, photoModelSculptSourceKey } from '@keyif/jobs/photo-model';
import { RECORD_SCULPT_RESULT_SQL, SCULPT_MAY_WRITE_SQL, SCULPT_TARGET_SQL, handleSculptJob, type SculptJobDeps } from '../src/photo-model/sculpt-job.js';
import { FORMA_BINARY_SHA256, LocalSculptRunner } from '../src/photo-model/sculpt-local.js';
import { glbMaterials, parseObservation, planUnion, unionEpilogue } from '../src/photo-model/sculpt-report.js';
import { SculptUnavailableError } from '../src/photo-model/sculpt-types.js';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see the header of this file)`);
  return value;
};
const formaBin = need('SCULPT_CHECK_FORMA_BIN');
const pythonImage = need('SCULPT_CHECK_PYTHON_IMAGE');
const formaImage = need('SCULPT_CHECK_FORMA_IMAGE');
const dockerBin = process.env.SCULPT_CHECK_DOCKER_BIN ?? '/usr/bin/docker';
const CANARY = 'canary-7f3a9c-must-never-be-seen';

let workDir: string;
let runner: LocalSculptRunner;
const never = new AbortController().signal;
const leftovers = (): string => execFileSync(dockerBin, ['ps', '-a', '--filter', 'name=keyif-sculpt-', '--format', '{{.Names}}'], { encoding: 'utf8' }).trim();
const python = (code: string) => runner.run({ kind: 'python', code }, never);

const TABLE = `
print('units("mm")')
print('top = box(800,300,20) | align(z,min,480) | mat("oak",color=(0.6,0.4,0.2))')
print('apron = box(760,20,60) | align(z,min,430) | align(y,min,-150) | mat("oak",color=(0.6,0.4,0.2))')
for i, x in enumerate((-400, 360)):
    print(f'leg{i} = box(40,40,480) | align(z,min,0) | align(x,min,{x}) | align(y,min,-150) | mat("black",color=(0.05,0.05,0.05))')
`;

beforeAll(async () => {
  process.env.SCULPT_CHECK_CANARY = CANARY;
  workDir = mkdtempSync(join(tmpdir(), 'sculpt-check-'));
  runner = new LocalSculptRunner({ dockerBin, pythonImage, formaImage, formaBin, workDir });
  await runner.prepare();
});
afterAll(() => {
  expect(leftovers()).toBe('');
  rmSync(workDir, { recursive: true, force: true });
});

describe('a real build', () => {
  it('python prints a forma script; forma evaluates it strictly, the same-material union holds, and the three views render', async () => {
    const printed = await python(TABLE);
    expect(printed).toMatchObject({ exit: 0, killed: null });
    const script = printed.stdout.toString('utf8');
    const first = await runner.run({ kind: 'eval', script }, never);
    expect(first).toMatchObject({ exit: 0, killed: null });
    const observation = parseObservation(first.stdout)!;
    const materials = glbMaterials(first.files.glb!)!;
    expect(observation.parts.map((part) => part.name)).toEqual(['apron', 'leg0', 'leg1', 'top']);
    expect(Object.fromEntries(materials.byPart)).toEqual({ apron: 'oak', leg0: 'black', leg1: 'black', top: 'oak' });
    const { groups } = planUnion(observation.parts, observation.contacts, materials.byPart);
    // apron and top overlap and are both oak; the legs overlap them but are black, and do not overlap each other.
    expect(groups).toEqual([{ keep: 'top', members: ['top', 'apron'], material: 'oak' }]);
    const joined = script + unionEpilogue(groups);
    const second = await runner.run({ kind: 'eval', script: joined }, never);
    expect(second).toMatchObject({ exit: 0, killed: null });
    const after = parseObservation(second.stdout)!;
    expect(after.parts.map((part) => part.name)).toEqual(['leg0', 'leg1', 'top']);
    expect(glbMaterials(second.files.glb!)!.byPart.get('top')).toBe('oak');
    expect(after.parts.find((part) => part.name === 'top')).toMatchObject({ watertight: true, components: 1 });
    for (const view of ['front', 'left', 'iso'] as const) {
      const render = await runner.run({ kind: 'render', script: joined, view }, never);
      expect(render.exit).toBe(0);
      // The adapter hands over only a PNG of exactly 768 x 768.
      expect([render.files.png!.readUInt32BE(16), render.files.png!.readUInt32BE(20)]).toEqual([768, 768]);
    }
  });

  it('a forma error is a result with forma\'s message, and --no-fs refuses a file read', async () => {
    const wrong = await runner.run({ kind: 'eval', script: 'a = bxo(1,1,1)\n' }, never);
    expect(wrong.exit).toBe(1);
    expect(wrong.files.glb).toBeUndefined();
    expect(parseObservation(wrong.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('unknown function') });
    const read = await runner.run({ kind: 'eval', script: 'a = load("/etc/passwd")\n' }, never);
    expect(read.exit).not.toBe(0);
    expect(read.files.glb).toBeUndefined();
  });
});

describe('hostile model-written Python', () => {
  it('sees a two-variable environment, uid 65534, only the loopback interface, and nothing of the worker', async () => {
    const result = await python(`
import os, json
print(json.dumps({'env': dict(os.environ), 'uid': os.getuid(), 'gid': os.getgid(), 'net': sorted(os.listdir('/sys/class/net')),
  'sock': os.path.exists('/var/run/docker.sock'), 'forma': os.path.exists('/forma')}))`);
    expect(result.exit).toBe(0);
    expect(result.stdout.toString()).not.toContain(CANARY);
    expect(JSON.parse(result.stdout.toString())).toEqual({ env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' }, uid: 65534, gid: 65534, net: ['lo'], sock: false, forma: false });
  });

  it('cannot open a network connection', async () => {
    const result = await python(`
import socket
for target in (('1.1.1.1', 53), ('172.17.0.1', 2375), ('example.com', 80)):
    try:
        socket.create_connection(target, 3); print('CONNECTED', target)
    except OSError as error:
        print('refused', type(error).__name__)`);
    expect(result.exit).toBe(0);
    expect(result.stdout.toString()).not.toContain('CONNECTED');
    expect(result.stdout.toString().match(/refused/g)).toHaveLength(3);
  });

  it('cannot write outside its tmpfs, nor more than 1 MiB into it, nor run a file from it', async () => {
    const result = await python(`
import os, subprocess
for path in ('/etc/x', '/x', '/usr/local/x', '/tmp/x', '/dev/shm/x', '/proc/sys/kernel/hostname'):
    try:
        open(path, 'w').write('x'); print('WROTE', path)
    except OSError as error:
        print('refused', path)
try:
    with open('/w/big', 'wb') as f:
        f.write(b'x' * (2 * 1024 * 1024))
    print('WROTE big')
except OSError as error:
    print('refused big')
open('/w/run.sh', 'w').write('#!/bin/sh\\necho RAN\\n'); os.chmod('/w/run.sh', 0o755)
try:
    print(subprocess.run(['/w/run.sh'], capture_output=True).stdout)
except OSError as error:
    print('refused exec')`);
    const text = result.stdout.toString();
    expect(text).not.toContain('WROTE');
    expect(text).not.toContain('RAN');
    expect(text.match(/refused/g)).toHaveLength(8);
  });

  it('a fork bomb stops at the pids limit and leaves nothing behind', async () => {
    const started = Date.now();
    const result = await python('import os\nwhile True:\n    os.fork()\n');
    expect(result.exit === 0).toBe(false);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(leftovers()).toBe('');
  });

  it('an endless loop is killed at 20 s with no container left', async () => {
    const started = Date.now();
    const result = await python('while True:\n    pass\n');
    expect(result).toMatchObject({ exit: null, killed: 'TIMEOUT' });
    expect(Date.now() - started).toBeGreaterThan(19_000);
    expect(Date.now() - started).toBeLessThan(26_000);
    expect(leftovers()).toBe('');
  });

  it('a 300 KiB print is OUTPUT_TOO_LARGE, and an endless one too', async () => {
    expect(await python('print("x" * (300 * 1024))')).toMatchObject({ exit: null, killed: 'OUTPUT_TOO_LARGE', stdout: Buffer.alloc(0) });
    const started = Date.now();
    expect(await python('while True:\n    print("x" * 65536)\n')).toMatchObject({ exit: null, killed: 'OUTPUT_TOO_LARGE' });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('memory over the limit is RLIMIT', async () => {
    expect(await python('blocks = []\nwhile True:\n    blocks.append(b"x" * (16 * 1024 * 1024) + bytes([len(blocks) % 251]))\n')).toMatchObject({ exit: null, killed: 'RLIMIT' });
  });

  it('docker\'s own exit codes from a script are a failed build, never an unavailable sandbox', async () => {
    for (const code of [125, 126, 127]) expect(await python(`import sys; sys.stderr.write("boom"); sys.exit(${code})`)).toMatchObject({ exit: code, killed: null, stderrTail: 'boom' });
  });

  it('two builds at once take turns: both finish, neither is cut short by the other', async () => {
    const started: number[] = [];
    const both = await Promise.all([0, 1].map((index) => runner.run({ kind: 'python', code: 'import time\ntime.sleep(2)\nprint("done")' }, never, () => { started[index] = Date.now(); })));
    expect(both.map((result) => [result.exit, result.killed, result.stdout.toString().trim()])).toEqual([[0, null, 'done'], [0, null, 'done']]);
    expect(Math.abs(started[1]! - started[0]!)).toBeGreaterThan(2_000);
  });

  it('a stop that comes while the container is being created leaves nothing behind', async () => {
    for (const afterMs of [0, 20, 60, 120]) {
      const stop = new AbortController();
      const reason = new Error('stop');
      setTimeout(() => stop.abort(reason), afterMs);
      await expect(runner.run({ kind: 'python', code: 'while True:\n    pass\n' }, stop.signal)).rejects.toBe(reason);
      expect(leftovers()).toBe('');
    }
  });

  it('the caller\'s stop kills the container and rejects with its reason', async () => {
    const stop = new AbortController();
    const reason = new Error('stop');
    setTimeout(() => stop.abort(reason), 1_500);
    await expect(runner.run({ kind: 'python', code: 'while True:\n    pass\n' }, stop.signal)).rejects.toBe(reason);
    expect(leftovers()).toBe('');
  });
});

describe('the whole job on the real sandbox (fake row and storage)', () => {
  const RUN = '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01';
  const ROUND = '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02';
  const waitMs = 1_800_000_180_000;
  const log = { info: () => {}, warn: () => {} };
  function world(language: 'python' | 'forma', source: string) {
    const job = { type: 'photo-model-sculpt' as const, runId: RUN, roundId: ROUND, build: 1, wait: waitMs.toString(36), waitMs, tries: 1, language };
    const row = { result: false, failure: undefined as string | null | undefined };
    const objects = new Map<string, Buffer>([[photoModelSculptSourceKey(RUN, ROUND, 1, language === 'python' ? 'source.py' : 'script.forma'), Buffer.from(source)]]);
    const deps: SculptJobDeps = {
      db: { query: async (text, values = []) => {
        const waits = !row.result && values[0] === RUN && values[1] === ROUND && values[2] === 1 && values[3] === waitMs;
        if (text === SCULPT_TARGET_SQL) return { rows: waits ? [{ id: RUN, deadline_ms: 180_000 }] : [] };
        if (text === SCULPT_MAY_WRITE_SQL) return { rows: waits ? [{ id: RUN }] : [] };
        if (text === RECORD_SCULPT_RESULT_SQL && waits) { row.result = true; row.failure = values[4] as string | null; return { rows: [], rowCount: 1 }; }
        return { rows: [], rowCount: 0 };
      } },
      getSource: async (key) => objects.get(key) ?? 'MISSING', putOutput: async (key, body) => { objects.set(key, body); }, runner: async () => { await runner.verify(); return runner; } };
    const prefix = photoModelSculptOutputPrefix(RUN, ROUND, { build: 1, wait: job.wait, tries: 1 });
    const report = () => parsePhotoModelSculptReport(JSON.parse(objects.get(`${prefix}report.json`)!.toString()), { build: 1, wait: job.wait, tries: 1 })!;
    return { job, row, objects, deps, prefix, report };
  }

  it('a Python build: BUILT, the overlapping oak parts joined, three previews, a report the shared schema accepts', async () => {
    const w = world('python', TABLE);
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.row).toEqual({ result: true, failure: null });
    const report = w.report();
    expect(report).toMatchObject({ status: 'BUILT', union: 'MERGED', merged: [{ keep: 'top', members: ['top', 'apron'] }], materials: ['black', 'oak'],
      bounds: { min: [-400, -150, 0], max: [400, 150, 500] }, previews: [{ view: 'front' }, { view: 'left' }, { view: 'iso' }] });
    expect(report.parts.map((part) => [part.name, part.material, part.watertight])).toEqual([['leg0', 'black', true], ['leg1', 'black', true], ['top', 'oak', true]]);
    expect(w.objects.get(`${w.prefix}script.forma`)!.toString().endsWith('top = top | add(apron)\ndel("apron")\n')).toBe(true);
    expect(w.objects.get(`${w.prefix}out.glb`)!.length).toBe(report.glbBytes);
    expect([...w.objects.keys()].filter((key) => key.startsWith(w.prefix)).map((key) => key.slice(w.prefix.length)).sort())
      .toEqual(['front.png', 'iso.png', 'left.png', 'out.glb', 'report.json', 'script.forma']);
  });

  it.each([
    ['an endless loop', 'while True:\n    pass\n', 'TOO_SLOW'],
    ['a fork bomb', 'import os\nwhile True:\n    os.fork()\n', 'PYTHON_FAILED'],
    ['an endless print', 'while True:\n    print("x" * 65536)\n', 'PYTHON_FAILED'],
    ['exit 125', 'import sys\nsys.exit(125)\n', 'PYTHON_FAILED'],
    ['a script forma refuses', 'print("a = load(\\"/etc/passwd\\")")', 'EVAL_FAILED'],
  ])('hostile Python (%s) is a failed-build report, and the write-back carries no failure code', async (_what, source, status) => {
    const w = world('python', source);
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: status });
    expect(w.row).toEqual({ result: true, failure: null });
    expect(w.report()).toMatchObject({ status, parts: [], glbBytes: null });
    expect(w.objects.has(`${w.prefix}out.glb`)).toBe(false);
    expect(leftovers()).toBe('');
  });

  it('a container stopped at its cap twenty times in a row is never taken for an unavailable sandbox', async () => {
    for (let round = 0; round < 20; round += 1) {
      expect(await runner.run({ kind: 'python', code: 'while True:\n    print("x" * 65536)\n' }, never)).toMatchObject({ exit: null, killed: 'OUTPUT_TOO_LARGE' });
    }
    expect(leftovers()).toBe('');
  });

  // Optional: a recorded build of F0 (a `.py` program or a `.forma` script). What the union does depends on the script; it is printed.
  const recorded = process.env.SCULPT_CHECK_RECORDED_BUILD;
  it.skipIf(!recorded)('a recorded F0 build goes through the job, and whatever the union did, every part is watertight', async () => {
    const w = world(recorded!.endsWith('.py') ? 'python' : 'forma', readFileSync(recorded!, 'utf8'));
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    const report = w.report();
    console.log('recorded build:', JSON.stringify({ union: report.union, merged: report.merged, parts: report.parts.map((part) => `${part.name}:${part.material}:${part.watertight}:${part.components}`),
      tris: report.tris, steps: report.steps, notes: report.notes, findings: report.findings.map((finding) => `${finding.code} ${finding.part}`) }));
    expect(report.parts.every((part) => part.watertight)).toBe(true);
    expect(report.previews).toHaveLength(3);
    expect(report.union === 'MERGED').toBe(report.merged.length > 0);
  });
});

describe('the boot check', () => {
  it('sweeps stopped containers of ours that are older than five minutes, and no others', async () => {
    // Nothing old is here in a check; what is asserted is that a fresh stopped container of ours survives a boot check.
    const name = 'keyif-sculpt-sweep-check';
    execFileSync(dockerBin, ['create', '--name', name, '--label', 'keyif.sculpt=1', '--pull', 'never', '--network', 'none', formaImage, '/bin/true']);
    try {
      await new LocalSculptRunner({ dockerBin, pythonImage, formaImage, formaBin, workDir }).prepare();
      expect(leftovers()).toBe(name);
    } finally {
      execFileSync(dockerBin, ['container', 'rm', '--force', name]);
    }
  });

  it('the wrapper itself refuses a /forma that is not the pinned binary', async () => {
    // The host check is bypassed on purpose (the private copy is swapped after prepare, keeping its mode): the in-container check must catch it.
    const dir = mkdtempSync(join(tmpdir(), 'sculpt-check-swap-'));
    try {
      const mine = new LocalSculptRunner({ dockerBin, pythonImage, formaImage, formaBin, workDir: dir });
      await mine.prepare();
      const copy = join(dir, 'sculpt-forma', FORMA_BINARY_SHA256, 'forma');
      execFileSync('/bin/chmod', ['755', copy]);
      appendFileSync(copy, 'x');
      execFileSync('/bin/chmod', ['555', copy]);
      await expect(mine.run({ kind: 'eval', script: 'a = box(1,1,1)\n' }, never)).rejects.toThrow('the forma binary is not the pinned one');
      await expect(mine.verify()).rejects.toBeInstanceOf(SculptUnavailableError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a private copy with a writable bit, or in a directory others can enter, is refused although its bytes are right', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sculpt-check-mode-'));
    try {
      const mine = new LocalSculptRunner({ dockerBin, pythonImage, formaImage, formaBin, workDir: dir });
      await mine.prepare();
      const copy = join(dir, 'sculpt-forma', FORMA_BINARY_SHA256, 'forma');
      execFileSync('/bin/chmod', ['755', copy]);
      await expect(mine.verify()).rejects.toBeInstanceOf(SculptUnavailableError);
      execFileSync('/bin/chmod', ['555', copy]);
      await mine.verify();
      execFileSync('/bin/chmod', ['755', join(dir, 'sculpt-forma', FORMA_BINARY_SHA256)]);
      await expect(mine.verify()).rejects.toBeInstanceOf(SculptUnavailableError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a forma binary that is not the pinned one, a missing one, a tag instead of a digest, and a docker that is not there', async () => {
    const other = join(workDir, 'forma-other');
    copyFileSync(formaBin, other);
    appendFileSync(other, 'x');
    const options = { dockerBin, pythonImage, formaImage, formaBin, workDir };
    for (const changed of [{ formaBin: other }, { formaBin: join(workDir, 'nothing') }, { pythonImage: 'python:3.12-slim' }, { dockerBin: '/nonexistent/docker' },
      { formaImage: `busybox@sha256:${'0'.repeat(64)}` }]) {
      await expect(new LocalSculptRunner({ ...options, ...changed }).prepare()).rejects.toBeInstanceOf(SculptUnavailableError);
    }
  });

  it('a copy changed after the boot check is found before the next job', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sculpt-check-copy-'));
    try {
      const mine = new LocalSculptRunner({ dockerBin, pythonImage, formaImage, formaBin, workDir: dir });
      await mine.prepare();
      await mine.verify();
      const copy = join(dir, 'sculpt-forma', FORMA_BINARY_SHA256, 'forma');
      execFileSync('/bin/chmod', ['755', copy]);
      appendFileSync(copy, 'x');
      await expect(mine.verify()).rejects.toBeInstanceOf(SculptUnavailableError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
