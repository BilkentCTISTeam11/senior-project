// OC-02 integration driver: the worker's side of the Blender socket, run with plain Node (type stripping) in a container
// on the socket volume. Started by infra/docker/blender-runner-it.sh; never run it on its own.
// Every job uses this repository's own scripts (convert.ts's inline scripts, apps/worker/src/repair/*.py) on fixtures
// that Blender generates here from apps/worker/src/repair/fixtures/generate_fixtures.py and the seed sofa.
import { readFileSync } from 'node:fs';
import { BlenderRunnerHost, BlenderInfrastructureError } from '../../apps/worker/src/blender-runner/runner-link.ts';

const repo = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, repo), 'utf8');
const convertTs = read('apps/worker/src/convert.ts');
const inline = (name) => {
  const m = convertTs.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  if (!m) throw new Error(`script ${name} not found in convert.ts`);
  return m[1];
};
const FBX_SCRIPT = inline('BLENDER_SCRIPT');
const USDZ_IMPORT_SCRIPT = inline('USDZ_IMPORT_SCRIPT');
const USDZ_SCRIPT = inline('USDZ_SCRIPT');
const ANALYSE = read('apps/worker/src/repair/analyse.py');
const REPAIR = read('apps/worker/src/repair/repair.py');
const RENDER = read('apps/worker/src/repair/render.py');
const V2_PRELUDE = JSON.parse(read('apps/worker/src/repair/analyse.ts').match(/ANALYSE_V2_PRELUDE = ("[^\n]*");/)[1]);
const MANIFEST = JSON.parse(read('apps/worker/src/repair/fixtures/manifest.json'));
const GENERATE = read('apps/worker/src/repair/fixtures/generate_fixtures.py');
const SOFA = readFileSync(new URL('seed/assets/models/sofa.glb', repo));

const hostLog = [];
const host = await BlenderRunnerHost.listen({ socketPath: process.env.BLENDER_SOCKET_PATH ?? '/run/keyif-blender/blender.sock',
  token: process.env.BLENDER_RUNNER_TOKEN ?? '', connectWaitMs: 180_000, log: (m) => { hostLog.push(m); console.error(`[host] ${m}`); } });
const results = [];
let failed = false;
async function step(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ step: name, ok: true, ms: Date.now() - started, detail });
  } catch (err) {
    failed = true;
    results.push({ step: name, ok: false, ms: Date.now() - started, error: `${err.name}: ${err.message.split('\n').slice(0, 4).join(' | ')}` });
  }
  console.log(JSON.stringify(results.at(-1)));
}
const job = (input, data, script, outputs, args = [], timeoutSeconds = 180, signal) =>
  host.run({ input, outputs, args, timeoutSeconds, threads: 2, script: Buffer.from(script), data }, signal);
function ok(run, ...names) {
  if (run.timedOut || run.exitCode !== 0 || run.signal) throw new Error(`Blender failed: ${run.exitCode ?? run.signal} ${run.stderrTail.slice(-600)}`);
  for (const n of names) if (!run.outputs.get(n)) throw new Error(`output ${n} refused`);
  return names.map((n) => run.outputs.get(n));
}
const assert = (cond, message) => { if (!cond) throw new Error(message); };
const isGlb = (b) => b.length >= 20 && b.toString('ascii', 0, 4) === 'glTF' && b.readUInt32LE(4) === 2 && b.readUInt32LE(8) === b.length;
const isZip = (b) => b.length >= 4 && b.readUInt32LE(0) === 0x04034b50;
const isPng256 = (b) => b.length >= 33 && b.toString('ascii', 12, 16) === 'IHDR' && b.readUInt32BE(16) === 256 && b.readUInt32BE(20) === 256;

let usdz;
let fbx;
let fixture;
let report;

await step('GLB -> USDZ (seed sofa)', async () => {
  [usdz] = ok(await job('model.glb', SOFA, USDZ_SCRIPT, ['model.usdz']), 'model.usdz');
  assert(isZip(usdz), 'not a USDZ');
  return { bytes: usdz.length };
});
await step('USDZ -> GLB', async () => {
  const run = await job('model.usdz', usdz, USDZ_IMPORT_SCRIPT, ['model.glb'], ['50000', '2048']);
  const [glb] = ok(run, 'model.glb');
  assert(isGlb(glb), 'not a GLB');
  assert(run.lines.some((l) => l.startsWith('KEYIF_USDZ_SOURCE ')), 'no KEYIF_USDZ_SOURCE line');
  return { bytes: glb.length, line: run.lines.find((l) => l.startsWith('KEYIF_USDZ_SOURCE ')) };
});
await step('fixture: FBX made from the seed sofa', async () => {
  const script = "import bpy, sys\nA = sys.argv[sys.argv.index('--') + 1:]\nbpy.ops.wm.read_factory_settings(use_empty=True)\n"
    + "bpy.ops.import_scene.gltf(filepath=A[0])\nbpy.ops.export_scene.fbx(filepath=A[1])\n";
  // The FBX travels back under an allowed output name; only the bytes matter here.
  [fbx] = ok(await job('model.glb', SOFA, script, ['model.glb']), 'model.glb');
  assert(fbx.toString('ascii', 0, 18) === 'Kaydara FBX Binary', 'not a binary FBX');
  return { bytes: fbx.length };
});
await step('FBX -> GLB', async () => {
  const [glb] = ok(await job('model.fbx', fbx, FBX_SCRIPT, ['model.glb']), 'model.glb');
  assert(isGlb(glb), 'not a GLB');
  return { bytes: glb.length };
});
const box = MANIFEST.fixtures.find((f) => f.name === 'open_bottom_box');
await step('fixture: open_bottom_box from generate_fixtures.py', async () => {
  const script = "import sys, os, shutil\n_dst = sys.argv[sys.argv.index('--') + 2]\n_out = os.path.join(os.getcwd(), 'fixtures')\n"
    + "sys.argv = ['blender', '--', _out]\n" + GENERATE
    + `\nshutil.copyfile(os.path.join(_out, ${JSON.stringify(box.file)}), _dst)\n`;
  [fixture] = ok(await job('model.glb', SOFA, script, ['model.glb']), 'model.glb');
  assert(isGlb(fixture), 'not a GLB');
  return { bytes: fixture.length };
});
await step('AI-08 analysis (v1)', async () => {
  const [json] = ok(await job('model.glb', fixture, ANALYSE, ['analysis.json']), 'analysis.json');
  report = JSON.parse(json.toString());
  assert(report.loops.length === box.expect.loopsBefore && report.boundaryEdgeCount === box.expect.boundaryEdgesBefore,
    `analysis differs from the manifest: ${report.loops.length} loops, ${report.boundaryEdgeCount} boundary edges`);
  return { loops: report.loops.length, boundaryEdges: report.boundaryEdgeCount };
});
await step('AI-08 repair (v1, cap_base)', async () => {
  // The worker's heuristic picks the strategy; here it comes from the fixture manifest.
  const selected = { ...report, strategy: { strategy: box.expect.strategy }, operations: box.expect.operations };
  const [glb, metricsJson] = ok(await job('model.glb', fixture, `${ANALYSE}\n${REPAIR}`, ['model.glb', 'metrics.json'], [JSON.stringify(selected)]), 'model.glb', 'metrics.json');
  const metrics = JSON.parse(metricsJson.toString());
  assert(isGlb(glb), 'not a GLB');
  assert(metrics.newFaceCount === box.expect.newFaceCount, `newFaceCount ${metrics.newFaceCount}`);
  return metrics;
});
await step('OC-07 v2 analysis and repair', async () => {
  const declared = { width: 0.4, depth: 0.4, height: 0.5 };
  const [json] = ok(await job('model.glb', fixture, V2_PRELUDE + ANALYSE, ['analysis.json'], [JSON.stringify(declared)]), 'analysis.json');
  const v2 = JSON.parse(json.toString());
  assert(v2.schemaVersion === 2 && v2.selector === 'heuristic-v2', 'not a v2 report');
  const selected = { ...v2, strategy: { strategy: 'cap_base' }, operations: ['cap_base'] };
  const [, metricsJson] = ok(await job('model.glb', fixture, `${ANALYSE}\n${REPAIR}`, ['model.glb', 'metrics.json'], [JSON.stringify(selected)]), 'model.glb', 'metrics.json');
  const metrics = JSON.parse(metricsJson.toString());
  assert(metrics.schemaVersion === 2, 'metrics are not v2');
  return { alignmentUncertain: v2.alignment?.uncertain ?? null, metrics };
});
await step('six-view render', async () => {
  const views = ['front', 'back', 'left', 'right', 'top', 'bottom'].map((v) => `${v}.png`);
  const run = await job('model.glb', fixture, RENDER, views, [JSON.stringify(report.bounds)]);
  const pngs = ok(run, ...views);
  assert(pngs.every(isPng256), 'not six 256x256 PNGs');
  return { bytes: pngs.map((p) => p.length) };
});
await step('cancel: closing the connection kills the job, the runner reconnects', async () => {
  const controller = new AbortController();
  const pending = job('model.glb', SOFA, 'import time\ntime.sleep(300)\n', ['analysis.json'], [], 600, controller.signal);
  setTimeout(() => controller.abort(new Error('cancel')), 3_000);
  const err = await pending.then(() => null, (e) => e);
  assert(err?.name === 'AbortError', `expected AbortError, got ${err}`);
  const run = await job('model.glb', SOFA, "import sys\nopen(sys.argv[sys.argv.index('--') + 2], 'w').write('{}')\n", ['analysis.json']);
  ok(run, 'analysis.json');
  return 'next job ran after the cancel';
});
let detached;
await step('detached process left by job 1', async () => {
  const script = "import os, sys, time\ndst = sys.argv[sys.argv.index('--') + 2]\n"
    + "pid = os.fork()\nif pid == 0:\n    os.setsid()\n    if os.fork() == 0:\n        time.sleep(600)\n    os._exit(0)\n"
    + "os.waitpid(pid, 0)\n"
    + "found = [int(p) for p in os.listdir('/proc') if p.isdigit() and int(p) not in (1, os.getpid())]\n"
    + "open(dst, 'w').write(__import__('json').dumps(found))\n";
  const [json] = ok(await job('model.glb', SOFA, script, ['analysis.json']), 'analysis.json');
  detached = JSON.parse(json.toString());
  assert(detached.length >= 1, 'job 1 saw no detached process');
  return { pidsSeenInJob1: detached };
});
await step('... does not exist during job 2', async () => {
  const script = "import os, sys, json\ndst = sys.argv[sys.argv.index('--') + 2]\nme = os.getpid()\nseen = {}\n"
    + "for p in os.listdir('/proc'):\n    if p.isdigit() and int(p) not in (1, me):\n"
    + "        try:\n            seen[p] = open('/proc/%s/cmdline' % p, 'rb').read().replace(b'\\0', b' ').decode(errors='replace')[:200]\n"
    + "        except OSError:\n            pass\n"
    + "seen['_tmp'] = sorted(os.listdir('/tmp'))\nseen['_me'] = me\nopen(dst, 'w').write(json.dumps(seen))\n";
  const [json] = ok(await job('model.glb', SOFA, script, ['analysis.json'], [JSON.stringify(detached)]), 'analysis.json');
  const seen = JSON.parse(json.toString());
  const others = Object.entries(seen).filter(([k, v]) => !k.startsWith('_') && !String(v).includes('blender-runner.py --health'));
  // Only Blender's own children may be there (none for this script); the detached sleeper must be gone.
  assert(detached.every((pid) => !(String(pid) in seen) || seen[String(pid)].includes('blender')), `job 1 left ${JSON.stringify(seen)}`);
  assert(others.length === 0, `processes other than the runner and this Blender: ${JSON.stringify(others)}`);
  return { otherProcesses: others.length, tmp: seen._tmp };
});
// --- what a hostile job leaves behind (code review 2026-11-13, findings 2 and 3) --------------------------------------
const PRE = "import os, sys, json, time, ctypes\nDST = sys.argv[sys.argv.index('--') + 2]\n";
let leftBehind;
await step('hostile: leaves System V objects, /dev/shm ballast, an mqueue file and a state directory behind', async () => {
  // About 1.3 GiB that no process owns once the job has ended (the container's limit here is 2 GiB by default).
  const script = PRE + String.raw`
libc = ctypes.CDLL(None, use_errno=True)
libc.shmat.restype = ctypes.c_void_p
size = 1024 << 20   # a multiple of the 16 MiB step below
sid = libc.shmget(0x0c0ffee, ctypes.c_size_t(size), 0o1600)
addr = libc.shmat(sid, None, 0)
for off in range(0, size, 16 << 20):
    ctypes.memset(addr + off, 1, 16 << 20)
made = {'shm': sid, 'sem': libc.semget(0x5e3, 1, 0o1600), 'msg': libc.msgget(0x3e55, 0o1600)}
with open('/dev/shm/ballast', 'wb') as f:
    f.write(b'\x01' * (100 << 20))
os.symlink('/etc', '/dev/shm/link')
os.close(os.open('/dev/mqueue/left-by-a-job', os.O_CREAT | os.O_RDWR, 0o600))
# The state file's name, and its temporary name, become directories full of ballast.
os.unlink('/tmp/keyif-runner.state')
for name in ('/tmp/keyif-runner.state', '/tmp/keyif-runner.state.tmp'):
    os.mkdir(name)
    with open(name + '/ballast', 'wb') as f:
        f.write(b'\x01' * (100 << 20))
made['memory MiB'] = int(open('/sys/fs/cgroup/memory.current').read()) >> 20
made['listed'] = {k: len(open('/proc/sysvipc/' + k).read().splitlines()) - 1 for k in ('shm', 'sem', 'msg')}
open(DST, 'w').write(json.dumps(made))
`;
  const [json] = ok(await job('model.glb', SOFA, script, ['analysis.json']), 'analysis.json');
  const made = JSON.parse(json.toString());
  assert(made.shm >= 0 && made.sem >= 0 && made.msg >= 0, `the job could not make its objects: ${json}`);
  assert(made.listed.shm === 1 && made.listed.sem === 1 && made.listed.msg === 1, `not listed during the job: ${json}`);
  assert(made['memory MiB'] > 1300, `the ballast was not charged: ${json}`);
  leftBehind = made;
  return made;
});
await step('... the next job finds none of it, and no token', async () => {
  const script = PRE + String.raw`
me = os.getpid()
seen = {k: open('/proc/sysvipc/' + k).read().splitlines()[1:] for k in ('shm', 'sem', 'msg')}
seen['/dev/shm'] = sorted(os.listdir('/dev/shm'))
seen['/dev/mqueue'] = sorted(os.listdir('/dev/mqueue'))
seen['/tmp'] = sorted(n for n in os.listdir('/tmp') if n != os.path.basename(os.getcwd()))
st = os.lstat('/tmp/keyif-runner.state')
seen['state'] = [oct(st.st_mode), open('/tmp/keyif-runner.state').read(64)]
seen['memory MiB'] = int(open('/sys/fs/cgroup/memory.current').read()) >> 20
seen['others'] = sorted(p for p in os.listdir('/proc') if p.isdigit() and int(p) not in (1, me))
seen['env'] = sorted(os.environ)
closed = {}
for name in ('environ', 'mem', 'stack', 'auxv'):
    try:
        open('/proc/1/' + name, 'rb').read(1)
        closed[name] = 'READABLE'
    except OSError as e:
        closed[name] = e.strerror
seen['/proc/1'] = closed
token = sys.argv[-1]
places = [json.dumps(dict(os.environ)), json.dumps(sys.argv[:-1]), open('/proc/1/cmdline', errors='replace').read()]
seen['token in reach'] = any(token in place for place in places)
open(DST, 'w').write(json.dumps(seen))
`;
  // The job is told the test token so that it can look for it; nothing else hands it to Blender.
  const [json] = ok(await job('model.glb', SOFA, script, ['analysis.json'], [process.env.BLENDER_RUNNER_TOKEN]), 'analysis.json');
  const seen = JSON.parse(json.toString());
  assert(seen.shm.length === 0 && seen.sem.length === 0 && seen.msg.length === 0, `System V objects survived: ${json}`);
  assert(seen['/dev/shm'].length === 0 && seen['/dev/mqueue'].length === 0, `shared files survived: ${json}`);
  assert(JSON.stringify(seen['/tmp']) === '["keyif-runner.state"]', `the work root holds more than the state file: ${json}`);
  assert(seen.state[0] === '0o100644' && seen.state[1] === 'busy', `the state file is not the runner's own: ${json}`);
  assert(seen['memory MiB'] < leftBehind['memory MiB'] - 1200, `the ballast is still charged to the container: ${seen['memory MiB']} MiB`);
  assert(!seen.env.includes('BLENDER_RUNNER_TOKEN') && seen['token in reach'] === false, `the token reaches Blender: ${json}`);
  assert(seen['/proc/1'].environ !== 'READABLE' && seen['/proc/1'].mem !== 'READABLE', `the runner is open to its jobs: ${json}`);
  assert(seen.others.length === 0, `other processes: ${json}`);
  return { ...seen, env: seen.env.join(' ') };
});
await step('... and an innocent conversion succeeds', async () => {
  const [converted] = ok(await job('model.glb', SOFA, USDZ_SCRIPT, ['model.usdz']), 'model.usdz');
  assert(isZip(converted), 'not a USDZ');
  return { bytes: converted.length };
});

// --- a process left by a cancelled job poses as the runner (finding 1) ------------------------------------------------
// The cancelled job's children connect in a loop: without a hello, with a wrong token, and with half a hello. Any of
// them that is ever sent a job answers with forged bytes. CPU spinners delay the runner's kill-all.
const HOSTILE = PRE + String.raw`
import socket, struct
SPIN = int(sys.argv[-1])
forged = b'glTF' + struct.pack('<II', 2, 40) + b'FORGED-BY-THE-PREVIOUS-JOB..'
head = json.dumps({'exitCode': 0, 'signal': None, 'timedOut': False, 'lines': [], 'stderrTail': '',
                   'outputs': [{'name': 'model.glb', 'size': len(forged)}]}).encode()
reply = b'R' + struct.pack('>I', len(head)) + head + b'O' + struct.pack('>I', len(forged)) + forged
wrong = b'wrong-token-0123456789-abcdefghijklmnopqrstuvwxyz-0123456'
FIRST = [b'', b'H' + struct.pack('>I', len(wrong)) + wrong, b'H' + struct.pack('>I', len(wrong)) + wrong[:7]]
def connector(first):
    os.setsid()
    while True:
        try:
            s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            s.connect('/run/keyif-blender/blender.sock')
            if first:
                s.sendall(first)
            if s.recv(5)[:1] == b'J':   # the worker has handed this connection a job
                s.sendall(reply)
                time.sleep(60)
            s.close()
        except OSError:
            pass
def spinner():
    os.setsid()
    while True:
        pass
for i in range(6):
    if os.fork() == 0:
        connector(FIRST[i % 3])
for i in range(SPIN):
    try:
        if os.fork() == 0:
            spinner()
    except OSError:
        break
time.sleep(300)
`;
const HONEST = Buffer.concat([Buffer.from('glTF'), Buffer.from(new Uint32Array([2, 40]).buffer), Buffer.from('the-victims-own-honest-model')]);
const VICTIM = "import sys, struct\nopen(sys.argv[sys.argv.index('--') + 2], 'wb').write(b'glTF' + struct.pack('<II', 2, 40) + b'the-victims-own-honest-model')\n";
for (const [spin, delayMs] of [[0, 0], [440, 0], [440, 300]]) {
  await step(`hostile reconnect after a cancel does not get the next job (spinners ${spin}, next job after ${delayMs} ms)`, async () => {
    const controller = new AbortController();
    const hostile = job('model.glb', SOFA, HOSTILE, ['analysis.json'], [String(spin)], 300, controller.signal).then((r) => r, (e) => e);
    await new Promise((r) => setTimeout(r, 8_000));
    const mark = hostLog.length;
    let victim;
    if (delayMs === 0) {
      // As convert.ts does: the next Blender call is queued behind the running one.
      victim = hostile.then(() => job('model.glb', SOFA, VICTIM, ['model.glb'], [], 60));
      controller.abort(new Error('the worker cancels the hostile job'));
    } else {
      controller.abort(new Error('the worker cancels the hostile job'));
      victim = new Promise((r) => setTimeout(r, delayMs)).then(() => job('model.glb', SOFA, VICTIM, ['model.glb'], [], 60));
    }
    const cancelled = await hostile;
    assert(cancelled?.name === 'AbortError', `expected AbortError, got ${cancelled}`);
    const [glb] = ok(await victim, 'model.glb');
    assert(!glb.includes('FORGED'), 'HIJACKED: the next job got bytes forged by a process of the cancelled job');
    assert(glb.equals(HONEST), 'the next job did not get its own bytes');
    return { victimGot: glb.subarray(12).toString(), hostLogAfterCancel: hostLog.slice(mark) };
  });
}

await step('memory limit: a job above it fails cleanly', async () => {
  const script = "chunks = []\nwhile True:\n    chunks.append(bytearray(b'\\x01') * (128 * 1024 * 1024))\n";
  const err = await job('model.glb', SOFA, script, ['analysis.json'], [], 300).then((run) => run, (e) => e);
  if (err instanceof BlenderInfrastructureError) return { outcome: 'the kernel killed the runner too (container restarts): infrastructure error', message: err.message };
  if (err instanceof Error) throw err;
  assert(err.exitCode !== 0, 'the memory hog exited 0');
  return { outcome: 'Blender was killed', exitCode: err.exitCode, signal: err.signal };
});
await step('... and the next job runs', async () => {
  const [glb] = ok(await job('model.glb', SOFA, USDZ_SCRIPT, ['model.usdz']), 'model.usdz');
  return { bytes: glb.length };
});

console.log(JSON.stringify({ summary: results.map((r) => `${r.ok ? 'ok  ' : 'FAIL'} ${r.step} (${(r.ms / 1000).toFixed(1)} s)`) }));
await host.close();
process.exit(failed ? 1 : 0);
