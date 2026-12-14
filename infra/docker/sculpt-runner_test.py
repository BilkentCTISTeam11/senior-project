"""Unit tests of infra/docker/sculpt-runner.py (OC-17 part B2), standard library only, no container, no forma.

Run: python3 -I infra/docker/sculpt-runner_test.py  (also part of `pnpm --filter @keyif/worker test`, sculpt-runner-python.test.ts).

The runner is used here outside a container (not PID 1, not root): steps run under the test's own uid with their rlimits,
only the step's process group is signalled, and no RLIMIT_NPROC is set. The forma binary is a small shell script whose
sha256 is put in place of the pin for these tests only. The container's own behaviour (three uids, kill(-1), the sweep,
the hostile suite) is checked by infra/docker/sculpt-it.sh.
"""
import hashlib
import importlib.util
import json
import os
import shutil
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('sculpt_runner', os.path.join(HERE, 'sculpt-runner.py'))
sr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sr)

TOKEN = b'unit-test-token-0123456789abcdefghijklmnop'
H = struct.Struct('>cI')

FAKE_FORMA = """#!/bin/sh
# Stand-in for forma: prints its arguments as JSON-ish text and writes the --out file as the test asks (via the script).
out=''
prev=''
for a in "$@"; do
  if [ "$prev" = --out ]; then out="$a"; fi
  prev="$a"
done
script="$(cat)"
case "$script" in
  symlink) ln -s /etc/passwd "$out" ;;
  big) head -c 17000000 /dev/zero > "$out" ;;
  *) printf 'glTF-bytes' > "$out" ;;
esac
printf '{"args":"%s"}' "$*"
"""


def frame(kind, payload):
    return H.pack(kind, len(payload)) + payload


def read_frame(sock):
    head = b''
    while len(head) < 5:
        chunk = sock.recv(5 - len(head))
        if not chunk:
            return None
        head += chunk
    kind, length = H.unpack(head)
    body = b''
    while len(body) < length:
        chunk = sock.recv(length - len(body))
        if not chunk:
            raise EOFError('short frame')
        body += chunk
    return kind, body


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='sculpt-runner-test-')
        self.work = os.path.join(self.dir, 'work')
        os.mkdir(self.work, 0o700)
        self.forma = os.path.join(self.dir, 'forma')
        with open(self.forma, 'w') as f:
            f.write(FAKE_FORMA)
        os.chmod(self.forma, 0o555)
        with open(self.forma, 'rb') as f:
            self.saved = (sr.FORMA_SHA256, sr.PYTHON)
            sr.FORMA_SHA256 = hashlib.sha256(f.read()).hexdigest()
        sr.PYTHON = sys.executable
        self.runner = sr.Runner(os.path.join(self.dir, 's.sock'), self.work, TOKEN, confined=False, forma=self.forma)

    def tearDown(self):
        sr.FORMA_SHA256, sr.PYTHON = self.saved
        shutil.rmtree(self.dir, ignore_errors=True)

    def converse(self, send, after=None):
        """Runs one connection of the runner against `send` (bytes the worker sends); returns (frames received, outcome)."""
        ours, theirs = socket.socketpair()
        outcome = {}

        def serve():
            try:
                outcome['value'] = self.runner.serve_connection(theirs)
            except Exception as err:  # noqa: BLE001 - the test inspects it
                outcome['error'] = err
            finally:
                theirs.close()
                if self.runner.dirty:
                    self.runner.cleanup()
        thread = threading.Thread(target=serve)
        thread.start()
        ours.sendall(send)
        if after:
            after(ours)
        frames = []
        try:
            while True:
                got = read_frame(ours)
                if got is None:
                    break
                frames.append(got)
        except (ConnectionResetError, EOFError):
            pass
        thread.join(60)
        ours.close()
        return frames, outcome

    def step(self, kind, data, wall=None, view=None, token=TOKEN):
        header = {'kind': kind, 'wallMs': wall or sr.LIMITS[kind]['wall'] * 1000}
        if view:
            header['view'] = view
        return self.converse(frame(b'H', token) + frame(b'J', json.dumps(header).encode()) + frame(b'S', data))

    def result(self, frames):
        self.assertEqual(frames[0][0], b'V')
        hello = json.loads(frames[0][1])
        self.assertEqual(hello['forma'], {'version': '0.4.6', 'sha256': sr.FORMA_SHA256})
        self.assertEqual(frames[1][0], b'R')
        return json.loads(frames[1][1]), [body for kind, body in frames[2:]]

    def test_python_step_and_its_environment(self):
        frames, outcome = self.step('python', b'import os, json\nprint(json.dumps(dict(os.environ)))\n')
        self.assertEqual(outcome, {'value': True})
        result, outputs = self.result(frames)
        self.assertEqual(result, {'exit': 0, 'killed': None, 'stdout': len(outputs[0]), 'file': None, 'stderrTail': ''})
        self.assertEqual(json.loads(outputs[0]), {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        self.assertEqual(os.listdir(self.work), [])

    def test_a_step_is_the_oom_killers_first_choice(self):
        result, outputs = self.result(self.step('python', b'print(open("/proc/self/oom_score_adj").read().strip())\n')[0])
        self.assertEqual((result['exit'], outputs[0]), (0, b'1000\n'))

    def test_a_step_whose_oom_score_cannot_be_written_does_not_start(self):
        apply = sr.step_limits('python', False)
        real_open = open

        def refuse(path, *args, **kwargs):
            if path == '/proc/self/oom_score_adj':
                raise PermissionError(13, 'refused')
            return real_open(path, *args, **kwargs)
        sr.open = refuse
        try:
            with self.assertRaises(PermissionError):
                apply()
        finally:
            del sr.open

    def trickle(self, first, rest, every=0.3):
        def after(sock):
            for byte in rest:
                time.sleep(every)
                try:
                    sock.sendall(bytes([byte]))
                except OSError:
                    return
        started = time.monotonic()
        frames, outcome = self.converse(first, after=after)
        return frames, outcome, time.monotonic() - started

    def test_each_input_frame_has_one_deadline_in_total(self):
        saved = sr.FRAME_SECONDS, sr.HELLO_SECONDS
        sr.FRAME_SECONDS, sr.HELLO_SECONDS = 1.0, 1.0
        try:
            step = frame(b'J', b'{"kind":"python","wallMs":1000}')
            # A step header sent a byte every 0.3 s: each recv is quick, the frame as a whole is not.
            frames, outcome, took = self.trickle(frame(b'H', TOKEN), step)
            self.assertEqual([kind for kind, _ in frames], [b'V'])
            self.assertIsInstance(outcome.get('error'), sr.ProtocolError)
            self.assertLess(took, 3.5)
            # The hello too.
            hello = frame(b'H', TOKEN)
            frames, outcome, took = self.trickle(hello[:1], hello[1:])
            self.assertEqual((frames, outcome), ([], {'value': False}))
            self.assertLess(took, 3.5)
        finally:
            sr.FRAME_SECONDS, sr.HELLO_SECONDS = saved

    def test_input_larger_than_a_pipe_buffer_is_written_whole(self):
        code = b'#' + b'x' * (200 * 1024) + b'\nprint("the end")\n'
        result, outputs = self.result(self.step('python', code)[0])
        self.assertEqual(result['exit'], 0)
        self.assertEqual(outputs[0], b'the end\n')

    def test_exit_codes_and_signals(self):
        result, _ = self.result(self.step('python', b'import sys\nsys.stderr.write("boom")\nsys.exit(3)\n')[0])
        self.assertEqual((result['exit'], result['killed'], result['stderrTail']), (3, None, 'boom'))
        result, _ = self.result(self.step('python', b'import os, signal\nos.kill(os.getpid(), signal.SIGSEGV)\n')[0])
        self.assertEqual((result['exit'], result['killed']), (139, None))
        result, outputs = self.result(self.step('python', b'import os, signal\nsignal.signal(signal.SIGXFSZ, signal.SIG_DFL)\n'
                                                          b'f = os.open("big", os.O_WRONLY | os.O_CREAT)\nwhile True:\n    os.write(f, b"x" * 65536)\n')[0])
        self.assertEqual((result['exit'], result['killed'], outputs), (None, 'RLIMIT', []))

    def test_output_flood_is_killed_and_hands_nothing_on(self):
        started = time.monotonic()
        result, outputs = self.result(self.step('python', b'while True:\n    print("x" * 65536)\n')[0])
        self.assertEqual((result['exit'], result['killed'], result['stdout'], outputs), (None, 'OUTPUT_TOO_LARGE', 0, []))
        self.assertLess(time.monotonic() - started, 5)

    def test_wall_limit(self):
        started = time.monotonic()
        result, outputs = self.result(self.step('python', b'import os\nif os.fork() == 0:\n    os.setsid()\nwhile True:\n    pass\n', wall=700)[0])
        self.assertEqual((result['exit'], result['killed'], outputs), (None, 'TIMEOUT', []))
        self.assertLess(time.monotonic() - started, 5)

    def test_address_space_limit(self):
        result, _ = self.result(self.step('python', b'x = bytearray(600 * 1024 * 1024)\n')[0])
        self.assertEqual(result['exit'], 1)
        self.assertIn('MemoryError', result['stderrTail'])

    def test_eval_hands_on_its_file_and_render_its_view(self):
        result, outputs = self.result(self.step('eval', b'a = box(1,1,1)\n')[0])
        self.assertEqual((result['exit'], result['file']), (0, len(b'glTF-bytes')))
        self.assertEqual(outputs[1], b'glTF-bytes')
        self.assertIn('eval --scene --strict --critique --no-fs --json --unit mm --out %s/out.glb -' % self.runner.work, outputs[0].decode())
        result, outputs = self.result(self.step('render', b'a\n', view='iso')[0])
        self.assertIn('render --scene --no-fs --view iso --size 768 --out %s/out.png -' % self.runner.work, outputs[0].decode())
        self.assertEqual(os.listdir(self.work), [])

    def test_a_file_that_is_a_link_or_too_large_is_not_handed_on(self):
        for script in (b'symlink', b'big'):
            result, outputs = self.result(self.step('eval', script)[0])
            self.assertEqual((result['exit'], result['file'], len(outputs)), (0, None, 1))

    def test_refusals_send_nothing(self):
        wrong = TOKEN[:-1] + (b'y' if TOKEN.endswith(b'x') else b'x')
        for send in (frame(b'H', wrong) + frame(b'J', b'{}'), frame(b'J', b'{"kind":"python","wallMs":1000}'), frame(b'H', b'short'),
                     H.pack(b'H', 1 << 20), frame(b'H', TOKEN + b'x' * 300)):
            frames, outcome = self.converse(send)
            self.assertEqual(frames, [])
            self.assertEqual(outcome, {'value': False})

    def test_step_headers_are_closed_lists(self):
        for header in ({'kind': 'shell', 'wallMs': 1}, {'kind': 'python', 'wallMs': 0}, {'kind': 'python', 'wallMs': 20001},
                       {'kind': 'python', 'wallMs': True}, {'kind': 'python', 'wallMs': 10, 'view': 'iso'},
                       {'kind': 'render', 'wallMs': 10}, {'kind': 'render', 'wallMs': 10, 'view': '../x'}, [], 'x'):
            with self.assertRaises(sr.ProtocolError):
                sr.parse_step_header(json.dumps(header).encode())
        with self.assertRaises(sr.ProtocolError):
            sr.parse_step_header(b'\xff')
        self.assertEqual(sr.parse_step_header(b'{"kind":"render","wallMs":20000,"view":"left"}')['view'], 'left')

    def test_oversized_input_is_a_protocol_error_before_anything_runs(self):
        frames, outcome = self.converse(frame(b'H', TOKEN) + frame(b'J', b'{"kind":"python","wallMs":1000}') + H.pack(b'S', sr.INPUT_CAP + 1))
        self.assertEqual([kind for kind, _ in frames], [b'V'])
        self.assertIsInstance(outcome.get('error'), sr.ProtocolError)
        self.assertFalse(self.runner.dirty)

    def test_the_worker_closing_the_connection_cancels_the_step(self):
        marker = os.path.join(self.dir, 'ran')

        def close_soon(sock):
            time.sleep(0.5)
            sock.shutdown(socket.SHUT_WR)
        code = ('import time\ntime.sleep(3)\nopen(%r, "w").write("late")\n' % marker).encode()
        started = time.monotonic()
        frames, outcome = self.converse(frame(b'H', TOKEN) + frame(b'J', b'{"kind":"python","wallMs":20000}') + frame(b'S', code), after=close_soon)
        self.assertIsInstance(outcome.get('error'), sr.Cancelled)
        self.assertLess(time.monotonic() - started, 2.5)
        time.sleep(3)
        self.assertFalse(os.path.exists(marker))

    def test_token_and_killed_reasons(self):
        env = {sr.TOKEN_ENV: 'a' * 32, 'OTHER': '1'}
        self.assertEqual(sr.take_token(env), b'a' * 32)
        self.assertNotIn(sr.TOKEN_ENV, env)
        self.assertIsNone(sr.take_token({sr.TOKEN_ENV: 'short'}))
        self.assertIsNone(sr.take_token({sr.TOKEN_ENV: 'b' * 257}))
        self.assertEqual(sr.killed_reason(0), (0, None))
        self.assertEqual(sr.killed_reason(-9), (None, 'RLIMIT'))
        self.assertEqual(sr.killed_reason(-24), (None, 'RLIMIT'))
        self.assertEqual(sr.killed_reason(-11), (139, None))

    def test_forma_check(self):
        self.assertEqual(sr.forma_sha256(self.forma, confined=False), sr.FORMA_SHA256)
        # In the container it must also be root's and not writable: a file of the test's uid is refused.
        self.assertIsNone(sr.forma_sha256(self.forma, confined=True))
        link = os.path.join(self.dir, 'link')
        os.symlink(self.forma, link)
        self.assertIsNone(sr.forma_sha256(link, confined=False))
        self.assertIsNone(sr.forma_sha256(os.path.join(self.dir, 'none'), confined=False))

    def test_main_refuses_without_token_with_another_forma_or_an_existing_work_root(self):
        os.environ.pop(sr.TOKEN_ENV, None)
        self.assertEqual(sr.main(['--socket', os.path.join(self.dir, 'a.sock'), '--work', os.path.join(self.dir, 'w1'), '--forma', self.forma]), sr.EXIT_REFUSED)
        os.environ[sr.TOKEN_ENV] = TOKEN.decode()
        other = os.path.join(self.dir, 'other')
        shutil.copy(self.forma, other)
        os.chmod(other, 0o755)
        with open(other, 'a') as f:
            f.write('#')
        self.assertEqual(sr.main(['--socket', os.path.join(self.dir, 'a.sock'), '--work', os.path.join(self.dir, 'w2'), '--forma', other]), sr.EXIT_REFUSED)
        os.environ[sr.TOKEN_ENV] = TOKEN.decode()
        self.assertEqual(sr.main(['--socket', os.path.join(self.dir, 'a.sock'), '--work', self.work, '--forma', self.forma]), sr.EXIT_REFUSED)
        os.environ.pop(sr.TOKEN_ENV, None)
        # main() made this test process non-dumpable, which every later step would inherit (its /proc/self would be root's).
        import ctypes
        ctypes.CDLL(None).prctl(4, 1, 0, 0, 0)

    def test_remove_tree_takes_unreadable_deep_trees(self):
        d = self.work
        for i in range(300):
            d = os.path.join(d, 'n')
            os.mkdir(d)
        os.chmod(os.path.join(self.work, 'n'), 0)
        self.assertTrue(sr.empty_directory(self.work))


if __name__ == '__main__':
    unittest.main()
