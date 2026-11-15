"""Unit tests of blender-runner.py (OC-02), standard library only, Python 3.9+.

    python3 -I infra/docker/blender-runner_test.py        (also run by `pnpm --filter @keyif/worker test`)

The runner is started as a subprocess (never PID 1, so it can only signal the process group of the fake Blender
it started) against a socket this test listens on, with a fake `blender` that runs the job's script as plain
Python. The kill guard is tested in-process with recorder functions only: no test ever calls kill(-1).
"""
import importlib.util
import json
import os
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER_PATH = os.path.join(HERE, 'blender-runner.py')
spec = importlib.util.spec_from_file_location('blender_runner', RUNNER_PATH)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

# The CI runner is shared and slow: PERF_BUDGET_SCALE (set by CI, e.g. 5; unset or below 1 means 1) multiplies the waits and
# timeouts that a loaded machine can overrun. It never shortens a wait, and the checks that expect a timeout are not scaled.
try:
    SCALE = max(1.0, float(os.environ.get('PERF_BUDGET_SCALE', '1')))
except ValueError:
    SCALE = 1.0


def scaled(seconds):
    return seconds * SCALE


HEAD = struct.Struct('>cI')
FAKE_BLENDER = '''#!%s
import os, sys, traceback
argv = sys.argv[1:]
script = argv[argv.index('--python') + 1]
sys.argv = ['blender'] + argv
with open(script) as f:
    code = compile(f.read(), script, 'exec')
try:
    exec(code, {'__name__': '__main__'})
except SystemExit:
    raise
except BaseException:
    traceback.print_exc()
    sys.exit(1)
'''
PRELUDE = 'import os, sys, json, time\nA = sys.argv[sys.argv.index("--") + 1:]\n'
# A test value, never a real secret.
TOKEN = 'unit-test-token-0123456789abcdefghijklmnop'


class Recorder:
    def __init__(self):
        self.calls = []

    def __call__(self, *args):
        self.calls.append(args)


# --- the PID-1 guard of kill(-1): written and tested first ---------------------------------------------------------

class KillGuardTest(unittest.TestCase):
    def test_may_kill_all_only_as_pid_1_on_linux(self):
        self.assertTrue(runner.may_kill_all(pid=1, platform='linux'))
        self.assertFalse(runner.may_kill_all(pid=2, platform='linux'))
        self.assertFalse(runner.may_kill_all(pid=1, platform='darwin'))
        self.assertFalse(runner.may_kill_all(pid=1, platform='win32'))
        self.assertFalse(runner.may_kill_all(), 'this test process is not PID 1')

    def test_not_pid_1_signals_only_the_job_group(self):
        for pid, platform in ((5, 'linux'), (os.getpid(), sys.platform), (1, 'darwin')):
            kill, killpg = Recorder(), Recorder()
            mode = runner.kill_leftovers(4242, pid=pid, platform=platform, kill=kill, killpg=killpg, getpgrp=lambda: 77)
            self.assertEqual(mode, 'group')
            self.assertEqual(kill.calls, [], 'kill(-1) must be unreachable when not PID 1 on Linux')
            self.assertEqual(killpg.calls, [(4242, signal.SIGKILL)])

    def test_pid_1_on_linux_kills_all(self):
        kill, killpg = Recorder(), Recorder()
        self.assertEqual(runner.kill_leftovers(4242, pid=1, platform='linux', kill=kill, killpg=killpg), 'all')
        self.assertEqual(kill.calls, [(-1, signal.SIGKILL)])
        self.assertEqual(killpg.calls, [])

    def test_refuses_any_other_group(self):
        for pgid in (0, 1, -1, True, os.getpgrp(), '12'):
            killpg = Recorder()
            with self.assertRaises(RuntimeError):
                runner.kill_leftovers(pgid, pid=5, platform='linux', kill=Recorder(), killpg=killpg)
            self.assertEqual(killpg.calls, [])
        self.assertEqual(runner.kill_leftovers(None, pid=5, platform='linux', kill=Recorder(), killpg=Recorder()), 'none')

    def test_kill_minus_one_appears_once_behind_the_guard(self):
        with open(RUNNER_PATH) as f:
            source = f.read()
        self.assertEqual(source.count('kill(-1, signal.SIGKILL)'), 1)
        guard = source.index('if may_kill_all(pid, platform):')
        self.assertLess(guard, source.index('kill(-1, signal.SIGKILL)'))
        self.assertNotIn('os.kill(-1', source)

    def test_group_kill_takes_the_whole_job_group(self):
        child = subprocess.Popen([sys.executable, '-c', 'import subprocess,sys,time; '
                                  'p=subprocess.Popen([sys.executable,"-c","import time; time.sleep(60)"]); '
                                  'print(p.pid, flush=True); time.sleep(60)'],
                                 stdout=subprocess.PIPE, start_new_session=True)
        grandchild = int(child.stdout.readline())
        try:
            self.assertEqual(runner.kill_leftovers(child.pid), 'group')
            child.wait(timeout=scaled(5))
            self.assertTrue(wait_gone(grandchild))
        finally:
            child.stdout.close()
            if child.poll() is None:
                child.kill()
                child.wait()


def wait_gone(pid, seconds=scaled(5.0)):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        # A zombie still answers; its parent (not us) reaps it.
        try:
            out = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True).stdout.strip()
            if not out or out.startswith('Z'):
                return True
        except OSError:
            pass
        time.sleep(0.05)
    return False


# --- pure parts ----------------------------------------------------------------------------------------------------

class OutputReadTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='oc02-out-')

    def tearDown(self):
        shutil.rmtree(self.dir)

    def path(self, name, data=None):
        p = os.path.join(self.dir, name)
        if data is not None:
            with open(p, 'wb') as f:
                f.write(data)
        return p

    def test_regular_file(self):
        self.assertEqual(runner.read_output(self.path('a', b'abc'), 10), b'abc')

    def test_refusals(self):
        target = self.path('target', b'x')
        os.symlink(target, self.path('link'))
        os.mkfifo(self.path('fifo'))
        os.mkdir(self.path('dir'))
        os.link(target, self.path('hard'))
        self.path('big', b'x' * 11)
        for name in ('link', 'fifo', 'dir', 'hard', 'big', 'missing'):
            started = time.monotonic()
            self.assertIsNone(runner.read_output(self.path(name), 10), name)
            self.assertLess(time.monotonic() - started, 1.0, name)

    def test_growing_and_shrinking(self):
        p = self.path('grow', b'abc')

        def grow():
            with open(p, 'ab') as f:
                f.write(b'more')

        self.assertIsNone(runner.read_output(p, 100, _after_fstat=grow))
        q = self.path('shrink', b'abcdef')
        self.assertIsNone(runner.read_output(q, 100, _after_fstat=lambda: os.truncate(q, 2)))

    def test_line_collector_bounds(self):
        c = runner.LineCollector()
        c.feed(b'KEYIF_A one\nnoise\nKEYIF_' + b'x' * 2000 + b'\nKEYIF_B \xff\x1b two\r\n')
        for i in range(100):
            c.feed(b'KEYIF_N %d\n' % i)
        c.close()
        self.assertEqual(c.lines[:2], ['KEYIF_A one', 'KEYIF_B \ufffd? two'])
        self.assertEqual(len(c.lines), runner.MAX_LINES)
        self.assertTrue(all(len(line.encode('utf-8')) <= 3 * runner.LINE_CAP for line in c.lines))

    def test_output_caps_by_job(self):
        mib = 1024 * 1024
        preview = ['front.png', 'back.png', 'left.png', 'right.png', 'top.png', 'bottom.png']
        views = ['front.png', 'front_left.png', 'front_right.png', 'left.png', 'top_front.png', 'back_left.png']
        # A 256 px job keeps the cap it always had, also for the two names it shares with the photo model.
        for name in preview:
            self.assertEqual(runner.output_cap(name, preview), mib, name)
        self.assertEqual(runner.output_cap('front.png'), mib)
        self.assertEqual(runner.output_cap('front.png', ['front.png', 'model.glb']), mib)
        # A job that asks for one of the photo model's own views is a 768 px job: 1.5 MiB for each of its PNGs.
        for name in views:
            self.assertEqual(runner.output_cap(name, views), mib + mib // 2, name)
        self.assertEqual(runner.PNG_CAP, mib + mib // 2)
        self.assertEqual(runner.PREVIEW_PNG_CAP, mib)
        self.assertTrue(set(runner.VIEW_OUTPUTS) <= set(runner.OUTPUTS))
        self.assertEqual(runner.output_cap('analysis.json', views), 2 * mib)
        self.assertEqual(runner.output_cap('model.glb', views), 60 * mib)

    def test_job_header_rules(self):
        good = {'input': 'model.glb', 'outputs': ['model.usdz'], 'args': [], 'timeoutSeconds': 180, 'threads': 2}
        runner.parse_job_header(json.dumps(good).encode())
        # The photo model's six views (OC-10a part 3b) are a job the runner takes; a close-up is not.
        views = ['front.png', 'front_left.png', 'front_right.png', 'left.png', 'top_front.png', 'back_left.png']
        self.assertEqual(runner.parse_job_header(json.dumps(dict(good, outputs=views, timeoutSeconds=480)).encode())['outputs'], views)
        with self.assertRaises(runner.ProtocolError):
            runner.parse_job_header(json.dumps(dict(good, outputs=views + ['closeup_0.png'])).encode())
        for bad in bad_headers(good):
            with self.assertRaises(runner.ProtocolError, msg=repr(bad)[:200]):
                runner.parse_job_header(bad if isinstance(bad, bytes) else json.dumps(bad).encode())


def bad_headers(good):
    def w(**kw):
        h = dict(good)
        h.update(kw)
        return h
    extra = dict(good)
    extra['env'] = {}
    missing = dict(good)
    del missing['threads']
    return [
        b'not json', b'\xff', b'[]', extra, missing,
        w(input='model.obj'), w(input='../model.glb'), w(input='/tmp/model.glb'), w(input=1),
        w(outputs=[]), w(outputs=['evil.txt']), w(outputs=['model.glb', 'model.glb']), w(outputs='model.glb'),
        w(outputs=['../model.glb']), w(outputs=list(runner.OUTPUTS) + ['model.glb']),
        w(args=['a'] * 9), w(args=['x' * 131072]), w(args=[1]), w(args='a'), w(args=['a\0b']),
        w(timeoutSeconds=0), w(timeoutSeconds=601), w(timeoutSeconds=True), w(timeoutSeconds=1.5), w(timeoutSeconds='30'),
        w(threads=0), w(threads=17), w(threads=None),
    ]


# --- what a job leaves behind: kernel objects, shared mounts, the state file ---------------------------------------

SYSV_FILES = {
    'shm': '       key      shmid perms                  size  cpid  lpid nattch   uid   gid  cuid  cgid      atime'
           '      dtime      ctime                   rss                  swap\n'
           '         0          3  1600            314572800    17    17      0 10002 10002 10002 10002 1763000000'
           ' 1763000000 1763000000             314572800                     0\n'
           '  12648430         32  1600                 4096    18    18      0 10002 10002 10002 10002 1763000000'
           ' 1763000000 1763000000                  4096                     0\n',
    'sem': '       key      semid perms      nsems   uid   gid  cuid  cgid      otime      ctime\n'
           '      1507          5  1600          1 10002 10002 10002 10002          0 1763000000\n',
    'msg': '       key      msqid perms      cbytes       qnum lspid lrpid   uid   gid  cuid  cgid      stime'
           '      rtime      ctime\n'
           '     15957          7  1600           0          0     0     0 10002 10002 10002 10002          0'
           '          0 1763000000\n',
}


class FakeLibc:
    """Stands in for libc on a fake /proc/sysvipc directory: IPC_RMID drops the row, except for ids in `stuck`."""

    def __init__(self, proc_dir, stuck=()):
        self.proc_dir = proc_dir
        self.stuck = set(stuck)
        self.calls = []

    def _remove(self, kind, ident):
        if (kind, ident) in self.stuck:
            return -1
        path = os.path.join(self.proc_dir, kind)
        with open(path) as f:
            rows = f.read().splitlines()
        with open(path, 'w') as f:
            f.write('\n'.join([rows[0]] + [r for r in rows[1:] if int(r.split()[1]) != ident]) + '\n')
        return 0

    def shmctl(self, ident, cmd, buf):
        self.calls.append(('shmctl', ident, cmd, buf))
        return self._remove('shm', ident)

    def semctl(self, ident, num, cmd):
        self.calls.append(('semctl', ident, num, cmd))
        return self._remove('sem', ident)

    def msgctl(self, ident, cmd, buf):
        self.calls.append(('msgctl', ident, cmd, buf))
        return self._remove('msg', ident)


class ReclaimTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='oc02-ipc-')
        self.proc = os.path.join(self.dir, 'sysvipc')
        os.mkdir(self.proc)
        for name, text in SYSV_FILES.items():
            with open(os.path.join(self.proc, name), 'w') as f:
                f.write(text)
        self.shm = os.path.join(self.dir, 'shm')
        self.mqueue = os.path.join(self.dir, 'mqueue')
        os.mkdir(self.shm)
        os.mkdir(self.mqueue)

    def tearDown(self):
        for root, dirs, _files in os.walk(self.dir):
            for d in dirs:
                os.chmod(os.path.join(root, d), 0o700)
        shutil.rmtree(self.dir)

    def test_every_sysv_object_is_removed_with_ipc_rmid(self):
        libc = FakeLibc(self.proc)
        self.assertEqual(runner.sysv_ids(os.path.join(self.proc, 'shm')), [3, 32])
        self.assertEqual(runner.remove_sysv_objects(self.proc, libc), [])
        self.assertEqual(libc.calls, [('shmctl', 3, 0, None), ('shmctl', 32, 0, None), ('semctl', 5, 0, 0),
                                      ('msgctl', 7, 0, None)])
        self.assertEqual(runner.IPC_RMID, 0)
        for name in SYSV_FILES:
            self.assertEqual(runner.sysv_ids(os.path.join(self.proc, name)), [], name)

    def test_an_object_that_stays_is_reported(self):
        libc = FakeLibc(self.proc, stuck=[('shm', 32), ('msg', 7)])
        self.assertEqual(runner.remove_sysv_objects(self.proc, libc), ['System V shm 32', 'System V msg 7'])
        self.assertEqual(len(libc.calls), 4, 'the other objects are still removed')

    def test_a_missing_list_is_nothing_and_an_unreadable_one_is_reported(self):
        os.unlink(os.path.join(self.proc, 'msg'))
        with open(os.path.join(self.proc, 'sem'), 'w') as f:
            f.write('header\nnot a row\n')
        left = runner.remove_sysv_objects(self.proc, FakeLibc(self.proc))
        self.assertEqual(len(left), 1)
        self.assertIn('System V sem list unreadable', left[0])
        self.assertEqual(runner.remove_sysv_objects(os.path.join(self.dir, 'no-such-proc'), FakeLibc(self.proc)), [])

    def fill(self, root):
        outside = os.path.join(self.dir, 'outside')
        os.makedirs(os.path.join(outside, 'kept'), exist_ok=True)
        with open(os.path.join(outside, 'kept', 'file'), 'w') as f:
            f.write('must survive')
        with open(os.path.join(root, 'ballast'), 'wb') as f:
            f.write(b'\x01' * 4096)
        os.symlink(outside, os.path.join(root, 'link-to-a-directory'))
        os.symlink(os.path.join(outside, 'kept', 'file'), os.path.join(root, 'link-to-a-file'))
        os.mkfifo(os.path.join(root, 'fifo'))
        os.makedirs(os.path.join(root, 'locked', 'deep'))
        with open(os.path.join(root, 'locked', 'deep', 'f'), 'w') as f:
            f.write('x')
        os.chmod(os.path.join(root, 'locked', 'deep'), 0)
        os.chmod(os.path.join(root, 'locked'), 0)
        os.mkdir(os.path.join(root, runner.STATE_FILE))
        with open(os.path.join(root, runner.STATE_FILE, 'ballast'), 'w') as f:
            f.write('x')
        return outside

    def test_shared_mounts_are_emptied_without_following_links(self):
        for root in (self.shm, self.mqueue):
            outside = self.fill(root)
            self.assertTrue(runner.empty_directory(root))
            self.assertEqual(os.listdir(root), [])
            with open(os.path.join(outside, 'kept', 'file')) as f:
                self.assertEqual(f.read(), 'must survive')
        self.assertTrue(runner.empty_directory(os.path.join(self.dir, 'not-mounted')), 'a missing mount is skipped')

    def test_a_tree_deeper_than_any_path_or_recursion_limit_is_removed(self):
        # A job nests directories by walking down, so the tree is deeper than Python's recursion limit and its full
        # path is longer than the kernel takes. One level is closed to its owner as well.
        root = os.path.join(self.dir, 'deep-root')
        os.mkdir(root)
        outside = os.path.join(self.dir, 'outside-deep')
        os.mkdir(outside)
        with open(os.path.join(outside, 'kept'), 'w') as f:
            f.write('must survive')
        # 3000 levels is deeper than the Linux limits this guards (PATH_MAX 4096 is 2048 levels of "d/"), but building that
        # tree is quadratic on macOS (about 70 s on an idle machine, minutes on a loaded CI runner). With PERF_BUDGET_SCALE set
        # (CI) a non-Linux host uses the smallest depth that still exceeds this host's own limits; the assertions are the same.
        depth = 3000
        if SCALE > 1 and sys.platform != 'linux':
            path_max = os.pathconf('/', 'PC_PATH_MAX')
            depth = max(sys.getrecursionlimit(), path_max // 2) + 200
        self.assertGreater(depth, sys.getrecursionlimit())
        self.assertGreater(depth * 2, os.pathconf('/', 'PC_PATH_MAX'), 'the full path must be longer than the kernel takes')
        fd = os.open(root, os.O_RDONLY)
        try:
            for level in range(depth):
                os.mkdir('d', dir_fd=fd)
                if level % 500 == 0:
                    with open(os.open('file', os.O_WRONLY | os.O_CREAT, 0o600, dir_fd=fd), 'w') as f:
                        f.write('x')
                    os.symlink(outside, 'link', dir_fd=fd)
                child = os.open('d', os.O_RDONLY, dir_fd=fd)
                os.close(fd)
                fd = child
            with open(os.open('bottom', os.O_WRONLY | os.O_CREAT, 0o600, dir_fd=fd), 'w') as f:
                f.write('x')
        finally:
            os.close(fd)
        os.chmod(os.path.join(root, 'd'), 0)
        self.assertTrue(runner.empty_directory(root))
        self.assertEqual(os.listdir(root), [])
        with open(os.path.join(outside, 'kept')) as f:
            self.assertEqual(f.read(), 'must survive')
        runner.remove_tree(root)
        self.assertFalse(os.path.exists(root))

    def test_reclaim_reports_what_it_could_not_free(self):
        self.fill(self.shm)
        with open(os.path.join(self.mqueue, 'left-by-a-job'), 'w') as f:
            f.write('x')
        libc = FakeLibc(self.proc)
        dirs = (self.shm, self.mqueue, os.path.join(self.dir, 'not-mounted'))
        self.assertEqual(runner.reclaim_kernel_objects(self.proc, dirs, libc), [])
        self.assertEqual((os.listdir(self.shm), os.listdir(self.mqueue)), ([], []))
        self.assertEqual(len(libc.calls), 4)
        # Something that cannot be removed (here: a directory this user may not write to) is named, not ignored.
        with open(os.path.join(self.mqueue, 'stays'), 'w') as f:
            f.write('x')
        os.chmod(self.mqueue, 0o500)
        try:
            if os.geteuid() != 0:
                self.assertEqual(runner.reclaim_kernel_objects(self.proc, dirs, libc), [self.mqueue + ' is not empty'])
        finally:
            os.chmod(self.mqueue, 0o700)

    def test_the_runner_reclaims_only_as_init_of_a_container(self):
        calls = Recorder()
        original = runner.reclaim_kernel_objects
        runner.reclaim_kernel_objects = lambda *args: calls(*args) or []
        try:
            work = os.path.join(self.dir, 'work')
            os.mkdir(work)
            r = runner.Runner(os.path.join(self.dir, 's'), work, 'blender', TOKEN.encode())
            r.reclaim()
            r.cleanup()
        finally:
            runner.reclaim_kernel_objects = original
        self.assertEqual(calls.calls, [], 'this test process is not PID 1: /dev/shm and the IPC namespace are not ours')
        with open(RUNNER_PATH) as f:
            source = f.read()
        self.assertEqual(source.count('reclaim_kernel_objects(SYSV_PROC, SHARED_DIRS)'), 1)
        guard = source.index('if not may_kill_all():\n            return\n        left = reclaim_kernel_objects(')
        self.assertGreater(guard, 0)
        # Per job the order is: kill and reap, reclaim, and only then read outputs.
        job = source[source.index('    def run_job('):source.index('    def reclaim(')]
        self.assertLess(job.index('teardown_processes(proc)'), job.index('self.reclaim()'))
        self.assertLess(job.index('self.reclaim()'), job.index('read_output('))


class StateFileTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='oc02-state-')
        self.work = os.path.join(self.dir, 'work')
        os.mkdir(self.work)
        self.runner = runner.Runner(os.path.join(self.dir, 's'), self.work, 'blender', TOKEN.encode())
        self.state = os.path.join(self.work, runner.STATE_FILE)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def health(self):
        return subprocess.run([sys.executable, '-I', RUNNER_PATH, '--health', '--work-root', self.work],
                              capture_output=True, timeout=scaled(10))

    def test_a_state_path_replaced_by_a_directory_is_removed_and_rewritten(self):
        self.runner.set_state('connected')
        self.assertEqual(self.health().returncode, 0)
        outside = os.path.join(self.dir, 'outside')
        os.mkdir(outside)
        # What a job can do: the state file's name, and its temporary name, become directories full of ballast.
        os.unlink(self.state)
        for name in (runner.STATE_FILE, runner.STATE_FILE + '.tmp'):
            os.mkdir(os.path.join(self.work, name))
            with open(os.path.join(self.work, name, 'ballast'), 'wb') as f:
                f.write(b'\x01' * 65536)
            os.symlink(outside, os.path.join(self.work, name, 'link'))
        self.assertEqual(self.health().returncode, 1)
        self.runner.cleanup()
        self.assertEqual(os.listdir(self.work), [], 'no name is exempt from the cleanup')
        self.assertTrue(os.path.isdir(outside))
        self.runner.set_state('connected')
        self.assertEqual(os.listdir(self.work), [runner.STATE_FILE])
        self.assertTrue(stat.S_ISREG(os.lstat(self.state).st_mode))
        health = self.health()
        self.assertEqual((health.returncode, health.stdout), (0, b'connected\n'))

    def test_a_state_that_cannot_be_written_stops_the_runner(self):
        os.mkdir(self.state)   # without a cleanup in between
        with open(os.path.join(self.state, 'f'), 'w') as f:
            f.write('x')
        with self.assertRaises(SystemExit) as stopped:
            self.runner.set_state('waiting')
        self.assertEqual(stopped.exception.code, runner.EXIT_UNCLEAN)
        self.assertNotEqual(runner.EXIT_UNCLEAN, 0)

    def test_health_reads_only_a_small_regular_file(self):
        target = os.path.join(self.dir, 'target')
        with open(target, 'w') as f:
            f.write('connected')
        def write(text):
            with open(self.state, 'w') as f:
                f.write(text)

        cases = {
            'a link': lambda: os.symlink(target, self.state),
            'a fifo': lambda: os.mkfifo(self.state),
            'a directory': lambda: os.mkdir(self.state),
            'too large': lambda: write('connected' + ' ' * 4096),
            'unknown': lambda: write('healthy'),
            'waiting': lambda: write('waiting'),
        }
        self.assertEqual(self.health().returncode, 1, 'missing')
        for name, make in cases.items():
            make()
            started = time.monotonic()
            health = self.health()
            self.assertEqual(health.returncode, 1, name)
            self.assertLess(time.monotonic() - started, 5, name)
            self.assertIn(health.stdout, (b'', b'waiting\n'), name)
            runner.remove_tree(self.state)
        for state in ('connected', 'busy'):
            self.runner.set_state(state)
            self.assertEqual(self.health().returncode, 0, state)


class TokenTest(unittest.TestCase):
    def test_the_token_is_taken_out_of_the_environment(self):
        env = {runner.TOKEN_ENV: TOKEN, 'OTHER': 'x'}
        self.assertEqual(runner.take_token(env), TOKEN.encode())
        self.assertEqual(env, {'OTHER': 'x'})

    def test_a_missing_short_or_long_token_is_refused(self):
        for value in (None, '', 'x' * 31, 'x' * 257):
            env = {} if value is None else {runner.TOKEN_ENV: value}
            self.assertIsNone(runner.take_token(env), repr(value)[:20])
            self.assertNotIn(runner.TOKEN_ENV, env)
        self.assertEqual((runner.TOKEN_MIN, runner.TOKEN_MAX), (32, 256))
        self.assertEqual(runner.take_token({runner.TOKEN_ENV: 'x' * 32}), b'x' * 32)
        self.assertEqual(runner.take_token({runner.TOKEN_ENV: 'x' * 256}), b'x' * 256)

    def test_the_child_environment_is_built_from_scratch(self):
        os.environ[runner.TOKEN_ENV] = TOKEN
        try:
            env = runner.child_environment('/tmp/job/tmp')
        finally:
            del os.environ[runner.TOKEN_ENV]
        self.assertEqual(env, {'PATH': runner.CHILD_PATH, 'HOME': '/nonexistent', 'TMPDIR': '/tmp/job/tmp'})
        with open(RUNNER_PATH) as f:
            source = f.read()
        # Blender is started in exactly one place, with that environment and no inherited descriptors.
        self.assertEqual(source.count('subprocess.Popen('), 1)
        self.assertIn('env = child_environment(tmp)', source)
        self.assertIn('subprocess.Popen(argv, cwd=job_dir, env=env,', source)
        self.assertIn('close_fds=True', source)
        # Non-dumpable before anything else, the --health path included.
        main = source[source.index('def main('):]
        self.assertLess(main.index('set_nondumpable()'), main.index('argparse.ArgumentParser('))


# --- the runner as a process ---------------------------------------------------------------------------------------

class RunnerProcessTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='oc02-rt-')
        self.sock_path = os.path.join(self.dir, 's.sock')
        self.work = os.path.join(self.dir, 'work')
        self.side = os.path.join(self.dir, 'side')
        os.mkdir(self.side)
        self.fake = os.path.join(self.dir, 'blender')
        with open(self.fake, 'w') as f:
            f.write(FAKE_BLENDER % sys.executable)
        os.chmod(self.fake, 0o755)
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.listener.bind(self.sock_path)
        self.listener.listen(4)
        self.log = open(os.path.join(self.dir, 'runner.log'), 'wb')
        env = dict(os.environ, KEYIF_SECRET='must-not-reach-blender')
        env[runner.TOKEN_ENV] = TOKEN
        self.proc = subprocess.Popen([sys.executable, '-I', RUNNER_PATH, '--socket', self.sock_path, '--work-root',
                                      self.work, '--blender', self.fake, '--retry-seconds', '0.05'],
                                     stdout=self.log, stderr=self.log, env=env)
        self.conns = []

    def tearDown(self):
        for c in self.conns:
            c.close()
        self.proc.send_signal(signal.SIGTERM)
        try:
            self.proc.wait(timeout=scaled(10))
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        self.listener.close()
        self.log.close()
        # Processes a test script deliberately detached from the job's group (outside a container they survive).
        for name in os.listdir(self.side):
            if name.endswith('.pid'):
                with open(os.path.join(self.side, name)) as f:
                    pid = int(f.read().strip() or 0)
                if pid > 1 and pid != os.getpid():
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
        shutil.rmtree(self.dir, ignore_errors=True)

    def accept(self, timeout=scaled(10.0)):
        """The runner's next connection; its first frame must be the hello with the token."""
        self.listener.settimeout(timeout)
        conn, _ = self.listener.accept()
        conn.settimeout(30)
        self.conns.append(conn)
        self.assertEqual(self.read_frame(conn, b'H'), TOKEN.encode())
        return conn

    def send_job(self, conn, script, data=b'input-bytes', **header):
        h = {'input': 'model.glb', 'outputs': ['analysis.json'], 'args': [], 'timeoutSeconds': 30, 'threads': 2}
        h.update(header)
        body = json.dumps(h).encode()
        script = (PRELUDE + script).encode()
        conn.sendall(HEAD.pack(b'J', len(body)) + body + HEAD.pack(b'S', len(script)) + script
                     + HEAD.pack(b'I', len(data)) + data)

    def read_frame(self, conn, kind):
        got, length = HEAD.unpack(recv_exact(conn, HEAD.size))
        self.assertEqual(got, kind)
        return recv_exact(conn, length)

    def read_result(self, conn):
        header = json.loads(self.read_frame(conn, b'R'))
        self.assertEqual(set(header), {'exitCode', 'signal', 'timedOut', 'lines', 'stderrTail', 'outputs'})
        payloads = {}
        for o in header['outputs']:
            if o['size'] is not None:
                payloads[o['name']] = self.read_frame(conn, b'O')
                self.assertEqual(len(payloads[o['name']]), o['size'])
        return header, payloads

    def assert_closed(self, conn, timeout=scaled(5.0)):
        conn.settimeout(timeout)
        try:
            while conn.recv(65536):
                pass
        except ConnectionResetError:
            pass

    def side_pid(self, name, timeout=scaled(10.0)):
        p = os.path.join(self.side, name + '.pid')
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if os.path.exists(p):
                with open(p) as f:
                    text = f.read().strip()
                if text:
                    return int(text)
            time.sleep(0.02)
        self.fail('no pid file ' + name)

    def work_entries(self, timeout=scaled(5.0)):
        """What is left in the work root once the runner has cleaned up after the last job (it does after replying)."""
        end = time.monotonic() + timeout
        while True:
            left = sorted(n for n in os.listdir(self.work) if n not in (runner.STATE_FILE, runner.STATE_FILE + '.tmp'))
            if not left or time.monotonic() > end:
                return left
            time.sleep(0.02)

    def test_good_job_and_frames(self):
        conn = self.accept()
        script = '''
print('KEYIF_USDZ_SOURCE {"a": 1}')
print('not a keyif line')
sys.stderr.write('some warning\\n')
with open(A[0], 'rb') as f: data = f.read()
info = dict(argv=sys.argv, cwd=os.getcwd(), env=dict(os.environ), args=A[2:], input=data.decode(), dst=A[1])
with open(A[1], 'w') as f: json.dump(info, f)
'''
        self.send_job(conn, script, b'model data', args=['x', '{"y": 2}'], threads=3, outputs=['analysis.json'])
        header, payloads = self.read_result(conn)
        self.assertEqual((header['exitCode'], header['signal'], header['timedOut']), (0, None, False))
        self.assertEqual(header['lines'], ['KEYIF_USDZ_SOURCE {"a": 1}'])
        self.assertIn('some warning', header['stderrTail'])
        info = json.loads(payloads['analysis.json'])
        argv = info['argv']
        self.assertEqual(argv[1:8], ['--background', '--factory-startup', '--threads', '3', '--python-exit-code', '1',
                                     '--python'])
        self.assertEqual(info['args'], ['x', '{"y": 2}'])
        self.assertEqual(info['input'], 'model data')
        self.assertEqual(os.path.realpath(os.path.dirname(info['cwd'])), os.path.realpath(self.work))
        self.assertEqual(os.path.basename(info['dst']), 'analysis.json')
        self.assertEqual(info['env']['HOME'], '/nonexistent')
        self.assertTrue(info['env']['TMPDIR'].startswith(info['cwd']))
        self.assertNotIn('KEYIF_SECRET', info['env'])
        # The token reaches neither Blender's environment nor its command line.
        self.assertNotIn(runner.TOKEN_ENV, info['env'])
        self.assertNotIn(TOKEN, json.dumps(info))
        # The directory is gone before the next job; the runner is ready for it on the same connection.
        self.send_job(conn, 'open(A[1], "w").write("{}")\n')
        self.assertEqual(self.read_result(conn)[1], {'analysis.json': b'{}'})
        self.assertEqual(self.work_entries(), [])

    def test_several_outputs_in_order(self):
        conn = self.accept()
        script = '''
d = os.path.dirname(A[1])
open(A[1], 'wb').write(b'glTF-ish')
open(os.path.join(d, 'metrics.json'), 'w').write('{"m": 1}')
'''
        self.send_job(conn, script, outputs=['model.glb', 'metrics.json'])
        header, payloads = self.read_result(conn)
        self.assertEqual(header['outputs'], [{'name': 'model.glb', 'size': 8}, {'name': 'metrics.json', 'size': 8}])
        self.assertEqual(payloads, {'model.glb': b'glTF-ish', 'metrics.json': b'{"m": 1}'})

    def test_non_zero_exit(self):
        conn = self.accept()
        self.send_job(conn, 'open(A[1], "w").write("{}")\nsys.exit(3)\n')
        header, payloads = self.read_result(conn)
        self.assertEqual((header['exitCode'], header['timedOut'], header['outputs']), (3, False, []))
        self.assertEqual(payloads, {})
        self.send_job(conn, 'raise RuntimeError("bad scan")\n')
        header, _ = self.read_result(conn)
        self.assertEqual(header['exitCode'], 1)
        self.assertIn('bad scan', header['stderrTail'])

    def test_timeout(self):
        conn = self.accept()
        started = time.monotonic()
        self.send_job(conn, 'time.sleep(60)\n', timeoutSeconds=1)
        header, _ = self.read_result(conn)
        self.assertEqual((header['exitCode'], header['signal'], header['timedOut'], header['outputs']),
                         (None, 'SIGKILL', True, []))
        self.assertLess(time.monotonic() - started, 6)

    def test_cancel_by_closing_the_connection(self):
        conn = self.accept()
        self.send_job(conn, 'open(%r, "w").write(str(os.getpid()))\ntime.sleep(60)\n'
                      % os.path.join(self.side, 'job.pid'))
        pid = self.side_pid('job')
        conn.close()
        self.assertTrue(wait_gone(pid), 'the cancelled Blender still runs')
        self.accept(timeout=scaled(5))
        self.assertEqual(self.work_entries(), [])
        os.unlink(os.path.join(self.side, 'job.pid'))

    def test_data_during_a_job_ends_it(self):
        conn = self.accept()
        self.send_job(conn, 'open(%r, "w").write(str(os.getpid()))\ntime.sleep(60)\n'
                      % os.path.join(self.side, 'job.pid'))
        pid = self.side_pid('job')
        conn.sendall(b'J')
        self.assert_closed(conn)
        self.assertTrue(wait_gone(pid))
        self.accept(timeout=scaled(5))
        os.unlink(os.path.join(self.side, 'job.pid'))

    def test_each_rule_closes_the_connection(self):
        good = {'input': 'model.glb', 'outputs': ['model.usdz'], 'args': [], 'timeoutSeconds': 180, 'threads': 2}
        cases = [b.encode() if isinstance(b, str) else b if isinstance(b, bytes) else json.dumps(b).encode()
                 for b in bad_headers(good)]
        conn = self.accept()
        for body in cases:
            conn.sendall(HEAD.pack(b'J', len(body)) + body)
            self.assert_closed(conn)
            conn = self.accept(timeout=scaled(5))
        ok = json.dumps(good).encode()
        frames = [
            HEAD.pack(b'J', runner.JOB_HEADER_CAP + 1),                       # header over the cap, never read
            HEAD.pack(b'X', 2) + b'{}',                                       # wrong kind
            HEAD.pack(b'J', len(ok)) + ok + HEAD.pack(b'S', runner.SCRIPT_CAP + 1),
            HEAD.pack(b'J', len(ok)) + ok + HEAD.pack(b'S', 1) + b'#' + HEAD.pack(b'I', runner.INPUT_CAP + 1),
            HEAD.pack(b'J', len(ok)) + ok + HEAD.pack(b'I', 1) + b'x',       # input before script
        ]
        for data in frames:
            conn.sendall(data)
            self.assert_closed(conn)
            conn = self.accept(timeout=scaled(5))
        self.assertEqual(self.work_entries(), [])

    def test_hostile_outputs(self):
        conn = self.accept()
        script = '''
d = os.path.dirname(A[1])
open(os.path.join(d, 'model.glb'), 'wb').write(b'ok')
os.symlink('/etc/hosts', os.path.join(d, 'analysis.json'))
os.mkfifo(os.path.join(d, 'metrics.json'))
os.mkdir(os.path.join(d, 'front.png'))
open(os.path.join(d, 'shared'), 'wb').write(b'x')
os.link(os.path.join(d, 'shared'), os.path.join(d, 'back.png'))
open(os.path.join(d, 'left.png'), 'wb').write(b'x' * (1024 * 1024 + 1))
'''
        names = ['model.glb', 'analysis.json', 'metrics.json', 'front.png', 'back.png', 'left.png', 'right.png']
        started = time.monotonic()
        self.send_job(conn, script, outputs=names)
        header, payloads = self.read_result(conn)
        self.assertLess(time.monotonic() - started, 10)
        self.assertEqual(header['outputs'], [{'name': 'model.glb', 'size': 2}] +
                         [{'name': n, 'size': None} for n in names[1:]])
        self.assertEqual(payloads, {'model.glb': b'ok'})

    def test_photo_model_views_up_to_their_cap(self):
        conn = self.accept()
        script = '''
d = os.path.dirname(A[1])
open(A[1], 'wb').write(b'a' * (1024 * 1024 + 4096))
open(os.path.join(d, 'front_left.png'), 'wb').write(b'b' * (1536 * 1024))
open(os.path.join(d, 'left.png'), 'wb').write(b'c' * (1536 * 1024 + 1))
open(os.path.join(d, 'back_left.png'), 'wb').write(b'd' * 10)
'''
        names = ['front.png', 'front_left.png', 'left.png', 'back_left.png']
        self.send_job(conn, script, outputs=names)
        header, payloads = self.read_result(conn)
        # Between 1 and 1.5 MiB is taken in a job that asks for a photo-model view; one byte over 1.5 MiB is not.
        self.assertEqual(header['outputs'], [{'name': 'front.png', 'size': 1024 * 1024 + 4096}, {'name': 'front_left.png', 'size': 1536 * 1024},
                                             {'name': 'left.png', 'size': None}, {'name': 'back_left.png', 'size': 10}])
        self.assertEqual(sorted(payloads), ['back_left.png', 'front.png', 'front_left.png'])
        self.assertEqual(len(payloads['front.png']), 1024 * 1024 + 4096)
        self.assertEqual(self.work_entries(), [])

    def test_preview_png_keeps_its_cap(self):
        conn = self.accept()
        script = '''
d = os.path.dirname(A[1])
open(A[1], 'wb').write(b'a' * (1024 * 1024 + 4096))
open(os.path.join(d, 'left.png'), 'wb').write(b'c' * (1024 * 1024))
'''
        self.send_job(conn, script, outputs=['front.png', 'left.png'])
        header, payloads = self.read_result(conn)
        # The same file that a view job would take is refused in a 256 px job.
        self.assertEqual(header['outputs'], [{'name': 'front.png', 'size': None}, {'name': 'left.png', 'size': 1024 * 1024}])
        self.assertEqual(sorted(payloads), ['left.png'])

    def test_growing_output_from_a_detached_writer(self):
        conn = self.accept()
        script = '''
if os.fork() == 0:
    os.setsid()
    open(%r, 'w').write(str(os.getpid()))
    f = open(A[1], 'ab', buffering=0)
    while True:
        f.write(b'x' * 4096)
        time.sleep(0.0005)
else:
    time.sleep(0.5)
''' % os.path.join(self.side, 'writer.pid')
        self.send_job(conn, script)
        header, payloads = self.read_result(conn)
        # Outside a container the detached writer survives the job (the container's kill-all would end it): the
        # runner refuses the output instead of reading an unbounded or changing file.
        self.assertEqual(header['outputs'], [{'name': 'analysis.json', 'size': None}])

    def test_flood_on_stdout_and_stderr(self):
        conn = self.accept()
        script = '''
out, err = sys.stdout.buffer, sys.stderr.buffer
for i in range(200):
    out.write(b'KEYIF_LINE %d\\n' % i)
    out.write(b'KEYIF_' + b'L' * 5000 + b'\\n')
    out.write(b'y' * 100000 + b'\\n')
    err.write(b'e' * 100000)
out.flush(); err.flush()
open(A[1], 'w').write('{}')
'''
        self.send_job(conn, script)
        header, payloads = self.read_result(conn)
        self.assertEqual(header['exitCode'], 0)
        self.assertEqual(len(header['lines']), runner.MAX_LINES)
        self.assertEqual(header['lines'][0], 'KEYIF_LINE 0')
        self.assertTrue(all(len(line) <= runner.LINE_CAP for line in header['lines']))
        self.assertLessEqual(len(header['stderrTail']), runner.STDERR_TAIL)
        self.assertEqual(payloads, {'analysis.json': b'{}'})

    def test_invalid_utf8(self):
        conn = self.accept()
        self.send_job(conn, 'sys.stdout.buffer.write(b"KEYIF_X \\xff\\xfe\\x00 end\\n")\n'
                            'sys.stderr.buffer.write(b"\\xc3\\x28 \\x1b[31m")\nopen(A[1], "w").write("{}")\n')
        header, _ = self.read_result(conn)
        self.assertEqual(header['lines'], ['KEYIF_X \ufffd\ufffd? end'])
        self.assertIn('\ufffd(', header['stderrTail'])
        self.assertNotIn('\x1b', header['stderrTail'])

    def test_double_fork_keeping_stdout_open(self):
        conn = self.accept()
        script = '''
if os.fork() == 0:
    os.setsid()
    if os.fork() == 0:
        open(%r, 'w').write(str(os.getpid()))
        time.sleep(60)
    os._exit(0)
open(A[1], 'w').write('{}')
''' % os.path.join(self.side, 'daemon.pid')
        started = time.monotonic()
        self.send_job(conn, script)
        header, payloads = self.read_result(conn)
        self.assertLess(time.monotonic() - started, 8)
        self.assertEqual((header['exitCode'], payloads), (0, {'analysis.json': b'{}'}))

    def test_two_jobs_the_second_sees_nothing_of_the_first(self):
        conn = self.accept()
        first = '''
root = os.path.dirname(os.getcwd())
open('secret.txt', 'w').write('job 1')
open(os.path.join(root, 'planted.txt'), 'w').write('job 1')
os.mkdir(os.path.join(root, 'locked'))
open(os.path.join(root, 'locked', 'f'), 'w').write('x')
os.chmod(os.path.join(root, 'locked'), 0o500)
open(A[1], 'w').write(json.dumps(os.getcwd()))
'''
        self.send_job(conn, first)
        cwd1 = json.loads(self.read_result(conn)[1]['analysis.json'])
        second = '''
root = os.path.dirname(os.getcwd())
seen = dict(root=sorted(os.listdir(root)), cwd=sorted(os.listdir('.')), me=os.getcwd())
open(A[1], 'w').write(json.dumps(seen))
'''
        self.send_job(conn, second)
        seen = json.loads(self.read_result(conn)[1]['analysis.json'])
        self.assertNotEqual(seen['me'], cwd1)
        self.assertEqual(seen['root'], sorted([runner.STATE_FILE, os.path.basename(seen['me'])]))
        # (Apple's /usr/bin/python3, as the fake Blender, makes a `nonexistent` directory from HOME; Blender does not.)
        self.assertEqual(sorted(set(seen['cwd']) - {'nonexistent'}), ['convert.py', 'model.glb', 'tmp'])

    def test_a_state_file_replaced_by_a_directory_does_not_survive_the_job(self):
        conn = self.accept()
        first = '''
root = os.path.dirname(os.getcwd())
state = os.path.join(root, %r)
os.unlink(state)
for name in (state, state + '.tmp'):
    os.mkdir(name)
    open(os.path.join(name, 'ballast'), 'wb').write(b'\\x01' * 65536)
open(A[1], 'w').write('{}')
''' % runner.STATE_FILE
        self.send_job(conn, first)
        self.assertEqual(self.read_result(conn)[1], {'analysis.json': b'{}'})
        second = '''
root = os.path.dirname(os.getcwd())
state = os.path.join(root, %r)
seen = dict(root=sorted(os.listdir(root)), regular=os.path.isfile(state) and not os.path.islink(state),
            content=open(state).read() if os.path.isfile(state) else None, me=os.path.basename(os.getcwd()))
open(A[1], 'w').write(json.dumps(seen))
''' % runner.STATE_FILE
        self.send_job(conn, second)
        seen = json.loads(self.read_result(conn)[1]['analysis.json'])
        self.assertEqual(seen['root'], sorted([runner.STATE_FILE, seen['me']]))
        self.assertEqual((seen['regular'], seen['content']), (True, 'busy'))
        health = [sys.executable, '-I', RUNNER_PATH, '--health', '--work-root', self.work]
        end = time.monotonic() + scaled(5)
        while subprocess.run(health, capture_output=True).returncode != 0 and time.monotonic() < end:
            time.sleep(0.05)
        self.assertEqual(subprocess.run(health, capture_output=True).stdout, b'connected\n')
        self.assertEqual(self.work_entries(), [])

    def test_every_connection_starts_with_the_hello(self):
        first = self.accept()
        first.close()
        second = self.accept(timeout=scaled(5))
        # Nothing follows the hello until a job arrives.
        second.settimeout(0.3)
        with self.assertRaises(socket.timeout):
            second.recv(1)
        second.settimeout(30)
        self.send_job(second, 'open(A[1], "w").write("{}")\n')
        self.assertEqual(self.read_result(second)[1], {'analysis.json': b'{}'})

    def test_reconnect_and_health(self):
        conn = self.accept()
        health = [sys.executable, '-I', RUNNER_PATH, '--health', '--work-root', self.work]
        self.assertEqual(subprocess.run(health, capture_output=True).returncode, 0)
        conn.close()
        self.accept(timeout=scaled(5))
        self.listener.close()
        self.conns[-1].close()
        end = time.monotonic() + scaled(5)
        while subprocess.run(health, capture_output=True).returncode == 0 and time.monotonic() < end:
            time.sleep(0.05)
        self.assertEqual(subprocess.run(health, capture_output=True).returncode, 1)


class StartupTest(unittest.TestCase):
    def test_outside_a_container_the_work_root_must_be_new(self):
        d = tempfile.mkdtemp(prefix='oc02-st-')
        try:
            r = subprocess.run([sys.executable, '-I', RUNNER_PATH, '--socket', os.path.join(d, 's'), '--work-root', d],
                               capture_output=True, timeout=scaled(10), env=dict(os.environ, **{runner.TOKEN_ENV: TOKEN}))
            self.assertEqual(r.returncode, 2)
            self.assertIn(b'must not exist', r.stderr)
        finally:
            shutil.rmtree(d)

    def test_refuses_to_start_without_a_token(self):
        d = tempfile.mkdtemp(prefix='oc02-st-')
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            listener.bind(os.path.join(d, 's'))
            listener.listen(1)
            listener.settimeout(0.5)
            short = 'too-short-secret-0123456789'
            for value in (None, '', short, 'x' * 257):
                env = {k: v for k, v in os.environ.items() if k != runner.TOKEN_ENV}
                if value is not None:
                    env[runner.TOKEN_ENV] = value
                work = os.path.join(d, 'work')
                r = subprocess.run([sys.executable, '-I', RUNNER_PATH, '--socket', os.path.join(d, 's'), '--work-root',
                                    work], capture_output=True, timeout=scaled(10), env=env)
                self.assertEqual(r.returncode, 2, repr(value)[:20])
                self.assertIn(b'BLENDER_RUNNER_TOKEN must be set to 32 to 256 bytes; refusing to start', r.stderr)
                self.assertNotIn(short.encode(), r.stderr)
                self.assertFalse(os.path.exists(work), 'nothing is touched before the token is checked')
                with self.assertRaises(socket.timeout):
                    listener.accept()
        finally:
            listener.close()
            shutil.rmtree(d)


def recv_exact(conn, n):
    buf = b''
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            raise ConnectionError('closed')
        buf += chunk
    return buf


if __name__ == '__main__':
    if sys.version_info < (3, 9):
        sys.exit('Python 3.9 or later is needed')
    unittest.main(verbosity=2)
