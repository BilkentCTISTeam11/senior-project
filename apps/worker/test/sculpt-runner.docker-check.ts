/**
 * OC-17 part B2 against the real `sculpt` sidecar: the worker's `runner` adapter (`src/photo-model/sculpt-runner-adapter.ts`)
 * over the Unix socket, a real Python -> forma build, and what hostile model-written code can and cannot do inside the
 * sidecar (spec §8's sidecar test list, and B1's hostile suite ported to it). No network, no storage, no database, no paid
 * call. Started by infra/docker/sculpt-it.sh, which runs the `sculpt` service of infra/docker-compose.prod.yml (its
 * hardening as it is) with a fixed test token, a canary variable, and the socket directory on the host:
 *
 *   infra/docker/sculpt-it.sh            # build oc17-b2-sculpt:it, run this file, remove the container and the directory
 */
import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parsePhotoModelSculptReport, photoModelSculptOutputPrefix, photoModelSculptSourceKey } from '@keyif/jobs/photo-model';
import { RECORD_SCULPT_RESULT_SQL, SCULPT_MAY_WRITE_SQL, SCULPT_TARGET_SQL, handleSculptJob, type SculptJobDeps } from '../src/photo-model/sculpt-job.js';
import { FORMA_BINARY_SHA256 } from '../src/photo-model/sculpt-local.js';
import { glbMaterials, parseObservation, planUnion, unionEpilogue } from '../src/photo-model/sculpt-report.js';
import { SidecarSculptRunner, encodeFrame } from '../src/photo-model/sculpt-runner-adapter.js';
import { SculptUnavailableError } from '../src/photo-model/sculpt-types.js';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (run infra/docker/sculpt-it.sh)`);
  return value;
};
const socketPath = need('SCULPT_CHECK_SOCKET');
const token = need('SCULPT_CHECK_TOKEN');
const container = need('SCULPT_CHECK_CONTAINER');
const canary = need('SCULPT_CHECK_CANARY');
const dockerBin = process.env.SCULPT_CHECK_DOCKER_BIN ?? '/usr/bin/docker';

const never = new AbortController().signal;
const runner = new SidecarSculptRunner({ socketPath, token });
const python = (code: string) => runner.run({ kind: 'python', code }, never);
const docker = (args: string[]): string => execFileSync(dockerBin, args, { encoding: 'utf8' }).trim();
/** The container's processes, read from outside it (`docker top`, never `docker exec`). */
const processes = (): string[] => docker(['top', container, '-eo', 'pid,uid,args']).split('\n').slice(1);
const life = (): string => docker(['inspect', '--format', '{{.State.StartedAt}} {{.RestartCount}} {{.State.Running}}', container]);
let startedAs = '';
/** Only the runner is left. The sidecar cleans up before it answers, and before it accepts the next connection. */
const onlyTheRunner = (): void => { expect(processes()).toHaveLength(1); };
/** After a step: the next step works (so the sidecar has finished with the one before), only the runner is left, no restart. */
async function clean(): Promise<void> {
  expect(await python('print("next")')).toMatchObject({ exit: 0, killed: null, stdout: Buffer.from('next\n') });
  onlyTheRunner();
  expect(life()).toBe(startedAs);
}

const TABLE = `
print('units("mm")')
print('top = box(800,300,20) | align(z,min,480) | mat("oak",color=(0.6,0.4,0.2))')
print('apron = box(760,20,60) | align(z,min,430) | align(y,min,-150) | mat("oak",color=(0.6,0.4,0.2))')
for i, x in enumerate((-400, 360)):
    print(f'leg{i} = box(40,40,480) | align(z,min,0) | align(x,min,{x}) | align(y,min,-150) | mat("black",color=(0.05,0.05,0.05))')
`;

beforeAll(async () => {
  startedAs = life();
  expect(startedAs).toMatch(/ 0 true$/);
  await runner.prepare();
});
afterAll(() => {
  onlyTheRunner();
  expect(life()).toBe(startedAs);
});

describe('the container as compose runs it', () => {
  it('has no network, a read-only root, no capability but SETUID/SETGID/KILL, no-new-privileges, no /dev/shm, its limits, and no Docker socket', () => {
    const host = JSON.parse(docker(['inspect', '--format', '{{json .HostConfig}}', container])) as Record<string, unknown>;
    expect(host).toMatchObject({ NetworkMode: 'none', ReadonlyRootfs: true, CapDrop: ['ALL'], IpcMode: 'none', PidsLimit: 64, Memory: 2 * 1024 ** 3, MemorySwap: 2 * 1024 ** 3, NanoCpus: 1e9, Privileged: false });
    expect([...(host.CapAdd as string[])].map((cap) => cap.replace(/^CAP_/, '')).sort()).toEqual(['KILL', 'SETGID', 'SETUID']);
    expect(host.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(JSON.stringify(host)).not.toContain('docker.sock');
    const env = JSON.parse(docker(['inspect', '--format', '{{json .Config.Env}}', container])) as string[];
    // The token, the check's canary, and the image's PATH: nothing else (no env_file).
    expect(env.map((entry) => entry.split('=')[0]).sort()).toEqual(['PATH', 'SCULPT_CHECK_CANARY', 'SCULPT_RUNNER_TOKEN']);
    expect(processes()[0]).toMatch(/^\s*\d+\s+10003\s+\/usr\/bin\/python3 -I -S -B \/opt\/keyif\/sculpt-runner.py/);
  });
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
    expect(groups).toEqual([{ keep: 'top', members: ['top', 'apron'], material: 'oak' }]);
    const joined = script + unionEpilogue(groups);
    const second = await runner.run({ kind: 'eval', script: joined }, never);
    expect(second).toMatchObject({ exit: 0, killed: null });
    const after = parseObservation(second.stdout)!;
    expect(after.parts.map((part) => part.name)).toEqual(['leg0', 'leg1', 'top']);
    expect(after.parts.find((part) => part.name === 'top')).toMatchObject({ watertight: true, components: 1 });
    for (const view of ['front', 'left', 'iso'] as const) {
      const render = await runner.run({ kind: 'render', script: joined, view }, never);
      expect(render.exit).toBe(0);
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

describe('hostile model-written Python in the sidecar', () => {
  it('is uid 10031 with no group, no capability and a two-variable environment; the runner is 10003, non-dumpable, with only its three', async () => {
    const result = await python(`
import os, json
def status(pid):
    return {k: v.strip() for k, v in (l.split(':', 1) for l in open('/proc/%s/status' % pid)) if k in ('Uid', 'Gid', 'CapEff', 'CapPrm', 'CapInh', 'CapAmb', 'NoNewPrivs', 'Seccomp')}
def readable(path):
    try:
        open(path, 'rb').read(); return True
    except OSError:
        return False
print(json.dumps({'env': dict(os.environ), 'uid': os.getuid(), 'gid': os.getgid(), 'groups': os.getgroups(), 'net': sorted(os.listdir('/sys/class/net')),
  'me': status('self'), 'runner': status(1), 'environ1': readable('/proc/1/environ'), 'mem1': readable('/proc/1/mem'), 'sock': os.path.exists('/var/run/docker.sock'),
  'cwd': os.getcwd(), 'oom': open('/proc/self/oom_score_adj').read().strip(), 'runnerOom': open('/proc/1/oom_score_adj').read().strip(), 'pids': sorted(int(n) for n in os.listdir('/proc') if n.isdigit()) == sorted([1, os.getpid()])}))`);
    expect(result).toMatchObject({ exit: 0, killed: null });
    const seen = JSON.parse(result.stdout.toString()) as Record<string, unknown>;
    expect(seen).toMatchObject({ env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, uid: 10031, gid: 10031, groups: [], net: ['lo'], environ1: false, mem1: false, sock: false, cwd: '/work', pids: true, oom: '1000', runnerOom: '0' });
    expect(seen.me).toMatchObject({ Uid: '10031\t10031\t10031\t10031', CapEff: '0000000000000000', CapPrm: '0000000000000000', CapInh: '0000000000000000', CapAmb: '0000000000000000', NoNewPrivs: '1', Seccomp: '2' });
    expect(seen.runner).toMatchObject({ Uid: '10003\t10003\t10003\t10003', CapEff: '00000000000000e0', CapPrm: '00000000000000e0', CapAmb: '0000000000000000', NoNewPrivs: '1' });
  });

  it('finds neither the token nor the canary anywhere it can read in /proc', async () => {
    const result = await python(`
import os
found = []
for pid in [n for n in os.listdir('/proc') if n.isdigit()] + ['self', 'thread-self']:
    for name in ('environ', 'cmdline', 'mem', 'maps', 'stat', 'status', 'auxv', 'fd'):
        path = '/proc/%s/%s' % (pid, name)
        try:
            data = b''.join(open(os.path.join(path, f), 'rb').read() for f in os.listdir(path)) if name == 'fd' else open(path, 'rb').read(1 << 20)
        except OSError:
            continue
        found.append(path)
        if ${JSON.stringify(token)}.encode() in data or ${JSON.stringify(canary)}.encode() in data:
            print('LEAK', path)
print('read', len(found))`);
    expect(result.exit).toBe(0);
    const text = result.stdout.toString();
    expect(text).not.toContain('LEAK');
    expect(text).toMatch(/read \d+/);
  });

  it('cannot open a network connection, nor reach the sidecar\'s own socket', async () => {
    const result = await python(`
import os, socket
for target in (('1.1.1.1', 53), ('172.17.0.1', 2375), ('example.com', 80)):
    try:
        socket.create_connection(target, 3); print('CONNECTED', target)
    except OSError as error:
        print('refused', type(error).__name__)
try:
    os.listdir('/run/keyif-sculpt'); print('LISTED')
except OSError:
    print('refused dir')
s = socket.socket(socket.AF_UNIX)
try:
    s.connect('/run/keyif-sculpt/sculpt.sock'); print('CONNECTED unix')
except OSError as error:
    print('refused unix', type(error).__name__)`);
    expect(result.exit).toBe(0);
    const text = result.stdout.toString();
    expect(text).not.toMatch(/CONNECTED|LISTED/);
    expect(text.match(/refused/g)).toHaveLength(5);
    expect(text).toContain('refused unix PermissionError');
  });

  it('cannot write outside /work, nor more than 1 MiB into it, nor run a file from it, nor touch forma', async () => {
    const result = await python(`
import os, subprocess
for path in ('/etc/x', '/x', '/usr/local/x', '/tmp/x', '/dev/shm/x', '/opt/forma/x', '/opt/keyif/x', '/run/keyif-sculpt/x', '/proc/sys/kernel/hostname'):
    try:
        open(path, 'w').write('x'); print('WROTE', path)
    except OSError as error:
        print('refused', path)
for path in ('/opt/forma/forma', '/opt/keyif/sculpt-runner.py'):
    try:
        os.open(path, os.O_WRONLY); print('OPENED', path)
    except OSError:
        print('refused', path)
    try:
        os.chmod(path, 0o777); print('CHMOD', path)
    except OSError:
        print('refused chmod')
try:
    with open('/work/big', 'wb') as f:
        f.write(b'x' * (2 * 1024 * 1024))
    print('WROTE big')
except OSError as error:
    print('refused big')
open('/work/run.sh', 'w').write('#!/bin/sh\\necho RAN\\n'); os.chmod('/work/run.sh', 0o755)
try:
    print(subprocess.run(['/work/run.sh'], capture_output=True).stdout)
except OSError as error:
    print('refused exec')
st = os.stat('/opt/forma/forma')
print('forma', st.st_uid, oct(st.st_mode & 0o7777))`);
    const text = result.stdout.toString();
    expect(text).not.toMatch(/WROTE|OPENED|CHMOD|RAN/);
    expect(text.match(/refused/g)).toHaveLength(15);
    expect(text).toContain('forma 0 0o555');
  });

  it('what a step leaves behind (a detached process, unreadable nested directories, a System V segment) is gone before the next one', async () => {
    const result = await python(`
import ctypes, os, time
libc = ctypes.CDLL(None)
print('shm', libc.shmget(0, 1 << 20, 0o1600))
d = '/work'
for i in range(40):
    d = os.path.join(d, 'n%d' % i); os.mkdir(d)
open(os.path.join(d, 'f'), 'w').write('x')
os.chmod('/work/n0', 0)
if os.fork() == 0:
    os.setsid()
    if os.fork() == 0:
        time.sleep(1000)
    os._exit(0)
time.sleep(0.2)
print('left')`);
    expect(result).toMatchObject({ exit: 0, killed: null });
    expect(result.stdout.toString()).toMatch(/shm \d+\nleft/);
    await clean();
    const after = await python('import os\nprint(os.listdir("/work"), open("/proc/sysvipc/shm").read().splitlines()[1:])');
    expect(after.stdout.toString().trim()).toBe('[] []');
  });

  it('a fork bomb stops at the process limit and leaves nothing behind', async () => {
    const started = Date.now();
    const result = await python('import os\nwhile True:\n    os.fork()\n');
    expect(result.exit === 0).toBe(false);
    expect(Date.now() - started).toBeLessThan(25_000);
    await clean();
  });

  it('an endless loop is killed at 20 s with no process left', async () => {
    const started = Date.now();
    const result = await python('while True:\n    pass\n');
    expect(result).toMatchObject({ exit: null, killed: 'TIMEOUT' });
    expect(Date.now() - started).toBeGreaterThan(19_500);
    expect(Date.now() - started).toBeLessThan(23_000);
    await clean();
  });

  it('a 300 KiB print is OUTPUT_TOO_LARGE, and an endless one too', async () => {
    expect(await python('print("x" * (300 * 1024))')).toMatchObject({ exit: null, killed: 'OUTPUT_TOO_LARGE', stdout: Buffer.alloc(0) });
    const started = Date.now();
    expect(await python('while True:\n    print("x" * 65536)\n')).toMatchObject({ exit: null, killed: 'OUTPUT_TOO_LARGE' });
    expect(Date.now() - started).toBeLessThan(5_000);
    await clean();
  });

  it('memory over the address-space limit fails the step (Python\'s MemoryError, exit 1), and so does mmap past it', async () => {
    const grow = await python('blocks = []\nwhile True:\n    blocks.append(b"x" * (16 * 1024 * 1024) + bytes([len(blocks) % 251]))\n');
    expect(grow).toMatchObject({ exit: 1, killed: null });
    expect(grow.stderrTail).toContain('MemoryError');
    const map = await python('import mmap\nm = mmap.mmap(-1, 1 << 30)\nprint("MAPPED")');
    expect(map.exit).toBe(1);
    expect(map.stdout.toString()).not.toContain('MAPPED');
    await clean();
  });

  it('a flood of empty files stops at the work root\'s inode limit: no restart, nothing left', async () => {
    const started = Date.now();
    const result = await python("import os\ni = 0\nwhile True:\n    try:\n        os.close(os.open('/work/f%d' % i, os.O_CREAT | os.O_WRONLY)); i += 1\n    except OSError as error:\n        print(i, error.errno); break\n");
    expect(result).toMatchObject({ exit: 0, killed: null });
    // ENOSPC after about the tmpfs's 1024 inodes.
    expect(result.stdout.toString()).toMatch(/^10\d\d 28\n$/);
    expect(Date.now() - started).toBeLessThan(5_000);
    await clean();
  });

  it('processes that together want more memory than the container has: the kernel kills steps, never the runner', async () => {
    const result = await python(`
import os, time
kids = []
for _ in range(8):
    pid = os.fork()
    if pid == 0:
        block = bytearray(400 * 1024 * 1024)
        for i in range(0, len(block), 4096):
            block[i] = 1
        time.sleep(30)
        os._exit(0)
    kids.append(pid)
print([os.waitpid(pid, 0)[1] for pid in kids])`);
    expect(result.exit === 0 || result.killed !== null).toBe(true);
    if (result.exit === 0) expect(result.stdout.toString()).toContain('9');
    await clean();
  });

  it('a file over its size limit kills a process that does not ignore SIGXFSZ: RLIMIT', async () => {
    const result = await python('import signal, os\nsignal.signal(signal.SIGXFSZ, signal.SIG_DFL)\nf = os.open("/work/big", os.O_WRONLY | os.O_CREAT)\nwhile True:\n    os.write(f, b"x" * 65536)\n');
    expect(result).toMatchObject({ exit: null, killed: 'RLIMIT' });
  });

  it('exit codes of a script, signals included, are a failed build, never an unavailable sandbox', async () => {
    for (const code of [1, 125, 126, 127, 137]) expect(await python(`import sys; sys.stderr.write("boom"); sys.exit(${code})`)).toMatchObject({ exit: code, killed: null, stderrTail: 'boom' });
    expect(await python('import os, signal\nos.kill(os.getpid(), signal.SIGSEGV)')).toMatchObject({ exit: 139, killed: null });
  });

  it('two builds at once take turns: both finish, neither is cut short by the other', async () => {
    const started: number[] = [];
    const both = await Promise.all([0, 1].map((index) => runner.run({ kind: 'python', code: 'import time\ntime.sleep(2)\nprint("done")' }, never, () => { started[index] = Date.now(); })));
    expect(both.map((result) => [result.exit, result.killed, result.stdout.toString().trim()])).toEqual([[0, null, 'done'], [0, null, 'done']]);
    expect(Math.abs(started[1]! - started[0]!)).toBeGreaterThan(2_000);
  });

  it('the caller\'s stop closes the connection: the step is killed, nothing is left, the next step runs', async () => {
    for (const afterMs of [0, 30, 1_500]) {
      const stop = new AbortController();
      const reason = new Error('stop');
      setTimeout(() => stop.abort(reason), afterMs);
      await expect(runner.run({ kind: 'python', code: 'import os\nif os.fork() == 0:\n    os.setsid()\nwhile True:\n    pass\n' }, stop.signal)).rejects.toBe(reason);
      await clean();
    }
  });
});

describe('who may talk to the sidecar', () => {
  /** A raw connection that sends `bytes` and reports what came back before the sidecar closed it. */
  const forge = (bytes: Buffer): Promise<{ received: number; ms: number }> => new Promise((resolvePromise, reject) => {
    const at = Date.now();
    let received = 0;
    const socket = connect({ path: socketPath }, () => { if (bytes.length) socket.write(bytes); });
    socket.on('data', (chunk: Buffer) => { received += chunk.length; });
    // Closed with our bytes unread is a reset: the same answer, nothing.
    socket.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') reject(error); });
    socket.on('close', () => resolvePromise({ received, ms: Date.now() - at }));
    setTimeout(() => { socket.destroy(); reject(new Error('the sidecar kept a forged connection open')); }, 10_000);
  });

  it('a wrong token, a step without a hello, a hello too short or too long, and silence are dropped with nothing sent', async () => {
    const step = Buffer.concat([encodeFrame('J', Buffer.from('{"kind":"python","wallMs":1000}')), encodeFrame('S', Buffer.from('print(1)'))]);
    for (const bytes of [encodeFrame('H', Buffer.from('x'.repeat(token.length))), step, encodeFrame('H', Buffer.from('short')), Buffer.concat([Buffer.from('H'), Buffer.from([0, 0, 1, 1])]),
      Buffer.concat([encodeFrame('H', Buffer.from(token.slice(0, -1) + (token.endsWith('x') ? 'y' : 'x'))), step])]) {
      expect((await forge(bytes)).received).toBe(0);
    }
    const silent = await forge(Buffer.alloc(0));
    expect(silent.received).toBe(0);
    expect(silent.ms).toBeGreaterThan(4_000);
    await clean();
  });

  it('a wrong token on the worker\'s side is SCULPT_UNAVAILABLE, never a result', async () => {
    const wrong = new SidecarSculptRunner({ socketPath, token: token.replace(/.$/, (last) => (last === 'a' ? 'b' : 'a')) });
    await expect(wrong.run({ kind: 'python', code: 'print(1)' }, never)).rejects.toBeInstanceOf(SculptUnavailableError);
    await expect(new SidecarSculptRunner({ socketPath: `${socketPath}.missing`, token }).run({ kind: 'python', code: 'print(1)' }, never)).rejects.toBeInstanceOf(SculptUnavailableError);
  });

  it('the hello answer reports the pinned forma, as the sidecar hashed it', async () => {
    const answer = await new Promise<string>((resolvePromise, reject) => {
      const socket = connect({ path: socketPath }, () => socket.write(encodeFrame('H', Buffer.from(token))));
      let got = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => { got = Buffer.concat([got, chunk]); if (got.length >= 5 && got.length >= 5 + got.readUInt32BE(1)) { socket.destroy(); resolvePromise(got.subarray(5).toString()); } });
      socket.on('error', reject);
    });
    expect(JSON.parse(answer)).toEqual({ protocol: 1, forma: { version: '0.4.6', sha256: FORMA_BINARY_SHA256 }, python: expect.stringMatching(/^3\.\d+\.\d+$/) });
    await clean();
  });
});

describe('the whole job on the sidecar (fake row and storage)', () => {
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
      getSource: async (key) => objects.get(key) ?? 'MISSING', putOutput: async (key, body) => { objects.set(key, body); }, runner: async () => runner };
    const prefix = photoModelSculptOutputPrefix(RUN, ROUND, { build: 1, wait: job.wait, tries: 1 });
    const report = () => parsePhotoModelSculptReport(JSON.parse(objects.get(`${prefix}report.json`)!.toString()), { build: 1, wait: job.wait, tries: 1 })!;
    return { job, row, objects, deps, prefix, report };
  }

  it('a Python build: BUILT, the overlapping oak parts joined, three previews', async () => {
    const w = world('python', TABLE);
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: 'BUILT' });
    expect(w.row).toEqual({ result: true, failure: null });
    expect(w.report()).toMatchObject({ status: 'BUILT', union: 'MERGED', materials: ['black', 'oak'], previews: [{ view: 'front' }, { view: 'left' }, { view: 'iso' }] });
  });

  it.each([
    ['an endless loop', 'while True:\n    pass\n', 'TOO_SLOW'],
    ['a fork bomb', 'import os\nwhile True:\n    os.fork()\n', 'PYTHON_FAILED'],
    ['an endless print', 'while True:\n    print("x" * 65536)\n', 'PYTHON_FAILED'],
    ['a script forma refuses', 'print("a = load(\\"/etc/passwd\\")")', 'EVAL_FAILED'],
  ])('hostile Python (%s) is a failed-build report, and the write-back carries no failure code', async (_what, source, status) => {
    const w = world('python', source);
    expect(await handleSculptJob(w.job, log, w.deps)).toMatchObject({ status: 'WRITTEN', build: status });
    expect(w.row).toEqual({ result: true, failure: null });
    expect(w.report()).toMatchObject({ status, parts: [], glbBytes: null });
    await clean();
  });

  it('a step stopped at its cap twenty times in a row never restarts the sidecar', async () => {
    for (let round = 0; round < 20; round += 1) {
      expect(await python('while True:\n    print("x" * 65536)\n')).toMatchObject({ exit: null, killed: 'OUTPUT_TOO_LARGE' });
    }
    await clean();
  });
});
