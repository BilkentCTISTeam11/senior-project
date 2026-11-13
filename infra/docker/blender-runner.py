"""Blender runner (OC-02): runs one Blender job at a time for the worker, over a Unix socket.

The worker listens on the socket; this program connects to it and waits for a job. A job arrives as three frames
(header, script, input); the runner writes script and input into a fresh directory, runs Blender headless there,
and, once Blender has ended, kills every other process it can see, reads the outputs without following links or
blocking and sends back a result header and the output bytes. Then it deletes the job directory and empties its
work root. A closed connection cancels the job; the runner then tears down and reconnects.

Frames, in both directions: one ASCII byte (the kind), a 4-byte big-endian length, the payload. Every length is
checked against the cap of its kind before anything is read.
  worker -> runner:  J job header (JSON, <= 64 kB), S script (<= 1 MB), I input (<= 60 MiB)
  runner -> worker:  R result header (JSON), then one O frame per output whose size is not null, in order

Run by the Python inside Blender, standard library only, Python 3.9 or later:
  blender-python -I blender-runner.py --socket /run/keyif-blender/blender.sock
  blender-python -I blender-runner.py --health          (exit 0 when connected to the worker)

kill(-1, SIGKILL) is only ever called when this process is PID 1 on Linux, i.e. the init process of its own
container. Anywhere else (a developer's machine, a unit test) only the process group of the Blender it started is
signalled, and the work root must be a directory this process creates itself.
"""
from __future__ import annotations

import argparse
import json
import os
import selectors
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time

PROTOCOL_VERSION = 1
MAX_ARGS = 8
ARG_CAP = 131071
# 64 kB for the header itself plus room for its args: each may be as long as Linux allows one argument to be, and
# JSON escaping can double it (OC-02 says 64 kB and 131 071-byte args, which cannot both hold).
JOB_HEADER_CAP = 64 * 1024 + 2 * MAX_ARGS * ARG_CAP
SCRIPT_CAP = 1024 * 1024
INPUT_CAP = 60 * 1024 * 1024
TOTAL_OUTPUT_CAP = 70 * 1024 * 1024
MAX_LINES = 64
LINE_CAP = 1024
STDERR_TAIL = 4096
INPUTS = ('model.glb', 'model.fbx', 'model.usdz')
OUTPUTS = ('model.glb', 'model.usdz', 'analysis.json', 'metrics.json',
           'front.png', 'back.png', 'left.png', 'right.png', 'top.png', 'bottom.png')
JOB_KEYS = frozenset(('input', 'outputs', 'args', 'timeoutSeconds', 'threads'))
STATE_FILE = 'keyif-runner.state'
FRAME_HEAD = struct.Struct('>cI')
CHILD_PATH = '/usr/local/bin:/usr/bin:/bin'
PIPE_GRACE_SECONDS = 0.5
FRAME_TIMEOUT_SECONDS = 300


def output_cap(name: str) -> int:
    if name.endswith('.json'):
        return 2 * 1024 * 1024
    if name.endswith('.png'):
        return 1024 * 1024
    return 60 * 1024 * 1024


def log(message: str) -> None:
    sys.stderr.write('blender-runner: %s\n' % message)
    sys.stderr.flush()


# --- the kill guard ------------------------------------------------------------------------------------------------

def may_kill_all(pid: int | None = None, platform: str | None = None) -> bool:
    """True only for the init process of a Linux PID namespace (the runner as PID 1 of its container)."""
    pid = os.getpid() if pid is None else pid
    platform = sys.platform if platform is None else platform
    return pid == 1 and platform.startswith('linux')


def kill_leftovers(pgid, pid=None, platform=None, kill=os.kill, killpg=os.killpg, getpgrp=os.getpgrp) -> str:
    """After a job: kill everything else in the container (PID 1 on Linux) or only the job's process group.

    Returns 'all' or 'group'. The functions are parameters so that the unit tests can pass recorders."""
    if may_kill_all(pid, platform):
        try:
            kill(-1, signal.SIGKILL)
        except ProcessLookupError:
            pass
        return 'all'
    if pgid is None:
        return 'none'
    kill_group(pgid, killpg=killpg, getpgrp=getpgrp)
    return 'group'


def kill_group(pgid, killpg=os.killpg, getpgrp=os.getpgrp) -> None:
    """SIGKILL to the process group of the Blender this runner started (its own session), never to any other."""
    if not isinstance(pgid, int) or isinstance(pgid, bool) or pgid <= 1 or pgid == getpgrp():
        raise RuntimeError('refusing to signal process group %r' % (pgid,))
    try:
        killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        # Gone already (macOS answers EPERM for a group whose members are all zombies).
        pass


def reap_all() -> None:
    """PID 1 only: every orphan of the job was re-parented to us; wait until none is left."""
    while True:
        try:
            os.waitpid(-1, 0)
        except ChildProcessError:
            return
        except InterruptedError:
            continue


def other_pids() -> list:
    try:
        return [int(n) for n in os.listdir('/proc') if n.isdigit() and int(n) != 1]
    except OSError:
        return []


def teardown_processes(proc) -> None:
    """Kill and reap the job's processes. As PID 1 on Linux, repeat until no other process is visible."""
    pgid = proc.pid if proc is not None else None
    if may_kill_all():
        for _ in range(50):
            kill_leftovers(pgid)
            reap_all()
            if not other_pids():
                break
            time.sleep(0.02)
        if proc is not None and proc.returncode is None:
            # Reaped by reap_all before Popen saw it (only when the job was cancelled): tell Popen.
            proc.returncode = -signal.SIGKILL
        return
    if proc is None:
        return
    kill_leftovers(pgid)
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        log('Blender did not exit after SIGKILL')


def set_nondumpable() -> None:
    """Close /proc/<runner>/mem and environ to processes of the same uid (Linux)."""
    if not sys.platform.startswith('linux'):
        return
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE = 4
        raise OSError(ctypes.get_errno(), 'prctl(PR_SET_DUMPABLE, 0) failed')


# --- frames --------------------------------------------------------------------------------------------------------

class ProtocolError(Exception):
    pass


class ConnectionClosed(Exception):
    pass


def recv_exact(sock, n: int) -> bytes:
    buf = bytearray(n)
    view = memoryview(buf)
    got = 0
    while got < n:
        k = sock.recv_into(view[got:], n - got)
        if k == 0:
            raise ConnectionClosed()
        got += k
    return bytes(buf)


def read_frame_head(sock, kind: bytes, cap: int) -> int:
    head = recv_exact(sock, FRAME_HEAD.size)
    got_kind, length = FRAME_HEAD.unpack(head)
    if got_kind != kind:
        raise ProtocolError('expected frame %r, got %r' % (kind, got_kind))
    if length > cap:
        raise ProtocolError('frame %r of %d bytes exceeds %d' % (kind, length, cap))
    return length


def read_frame(sock, kind: bytes, cap: int) -> bytes:
    return recv_exact(sock, read_frame_head(sock, kind, cap))


def read_frame_to_file(sock, kind: bytes, cap: int, path: str) -> None:
    length = read_frame_head(sock, kind, cap)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        remaining = length
        buf = bytearray(1024 * 1024)
        view = memoryview(buf)
        while remaining:
            k = sock.recv_into(view, min(remaining, len(buf)))
            if k == 0:
                raise ConnectionClosed()
            _write_all(fd, view[:k])
            remaining -= k
    finally:
        os.close(fd)


def _write_all(fd: int, data) -> None:
    data = memoryview(data)
    while data:
        n = os.write(fd, data)
        data = data[n:]


def frame(kind: bytes, payload: bytes) -> bytes:
    return FRAME_HEAD.pack(kind, len(payload)) + payload


def _is_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def parse_job_header(raw: bytes) -> dict:
    """The worker's job header, exactly as OC-02 'What the runner accepts' says; anything else is a ProtocolError."""
    try:
        header = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        raise ProtocolError('job header is not JSON')
    if not isinstance(header, dict) or set(header) != JOB_KEYS:
        raise ProtocolError('job header has the wrong fields')
    if header['input'] not in INPUTS:
        raise ProtocolError('input name not allowed')
    outputs = header['outputs']
    if (not isinstance(outputs, list) or not 1 <= len(outputs) <= len(OUTPUTS)
            or any(not isinstance(o, str) or o not in OUTPUTS for o in outputs) or len(set(outputs)) != len(outputs)):
        raise ProtocolError('outputs not allowed')
    args = header['args']
    if not isinstance(args, list) or len(args) > MAX_ARGS:
        raise ProtocolError('too many args')
    for a in args:
        if not isinstance(a, str) or '\0' in a:
            raise ProtocolError('arg is not a string')
        try:
            encoded = a.encode('utf-8')
        except UnicodeEncodeError:
            raise ProtocolError('arg is not valid UTF-8')
        if len(encoded) > ARG_CAP:
            raise ProtocolError('arg too long')
    if not _is_int(header['timeoutSeconds']) or not 1 <= header['timeoutSeconds'] <= 600:
        raise ProtocolError('timeoutSeconds out of range')
    if not _is_int(header['threads']) or not 1 <= header['threads'] <= 16:
        raise ProtocolError('threads out of range')
    return header


# --- outputs and logs ----------------------------------------------------------------------------------------------

def read_output(path: str, cap: int, _after_fstat=None):
    """The bytes of a finished output, or None: opened without following links or blocking, checked on the handle
    (regular file, one link, within the cap) and read up to its size; a file that changes size is refused."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0)
    try:
        fd = os.open(path, flags)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > cap:
            return None
        if _after_fstat is not None:
            _after_fstat()
        size = st.st_size
        chunks = []
        got = 0
        while got < size:
            chunk = os.read(fd, min(size - got, 1024 * 1024))
            if not chunk:
                return None  # shrank
            chunks.append(chunk)
            got += len(chunk)
        if os.read(fd, 1):
            return None  # grew
        if os.fstat(fd).st_size != size:
            return None
        return b''.join(chunks)
    except OSError:
        return None
    finally:
        os.close(fd)


def clean_text(data: bytes) -> str:
    text = data.decode('utf-8', errors='replace')
    return ''.join(ch if ch in '\n\t' or ord(ch) >= 32 and ord(ch) != 127 else '?' for ch in text)


class LineCollector:
    """KEYIF_-prefixed stdout lines: at most MAX_LINES lines of at most LINE_CAP bytes; longer lines are dropped."""

    def __init__(self):
        self.lines = []
        self.partial = bytearray()
        self.overflow = False

    def feed(self, data: bytes) -> None:
        start = 0
        while True:
            nl = data.find(b'\n', start)
            piece = data[start:] if nl < 0 else data[start:nl]
            if not self.overflow:
                if len(self.partial) + len(piece) > LINE_CAP:
                    self.overflow = True
                    self.partial = bytearray()
                else:
                    self.partial += piece
            if nl < 0:
                return
            self._finish()
            start = nl + 1

    def _finish(self) -> None:
        line = bytes(self.partial).rstrip(b'\r')
        if not self.overflow and line.startswith(b'KEYIF_') and len(self.lines) < MAX_LINES:
            self.lines.append(clean_text(line))
        self.partial = bytearray()
        self.overflow = False

    def close(self) -> None:
        if self.partial:
            self._finish()


class Tail:
    def __init__(self, cap: int):
        self.cap = cap
        self.data = bytearray()

    def feed(self, data: bytes) -> None:
        self.data += data[-self.cap:]
        if len(self.data) > self.cap:
            del self.data[:len(self.data) - self.cap]

    def text(self) -> str:
        return clean_text(bytes(self.data))


# --- files ---------------------------------------------------------------------------------------------------------

def remove_tree(path: str) -> None:
    """Remove a file or directory without following links; directories a job made unwritable are opened up first."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return
    if stat.S_ISDIR(st.st_mode):
        try:
            os.chmod(path, 0o700)
        except OSError:
            pass
        for entry in os.scandir(path):
            remove_tree(entry.path)
        os.rmdir(path)
    else:
        os.unlink(path)


def empty_directory(root: str, keep: str) -> bool:
    """Remove everything in root except `keep`; True when nothing else is left."""
    for entry in os.scandir(root):
        if entry.name == keep:
            continue
        try:
            remove_tree(entry.path)
        except OSError as err:
            log('could not remove %s: %s' % (entry.name, err))
    return all(name == keep for name in os.listdir(root))


# --- the runner ----------------------------------------------------------------------------------------------------

class Runner:
    def __init__(self, socket_path: str, work_root: str, blender: str, retry_seconds: float = 1.0):
        self.socket_path = socket_path
        self.work_root = os.path.realpath(work_root)
        self.blender = blender
        self.retry_seconds = retry_seconds
        self.state_path = os.path.join(self.work_root, STATE_FILE)
        self.proc = None

    def set_state(self, state: str) -> None:
        tmp = self.state_path + '.tmp'
        try:
            try:
                os.unlink(tmp)
            except FileNotFoundError:
                pass
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
            try:
                _write_all(fd, state.encode('ascii'))
            finally:
                os.close(fd)
            os.replace(tmp, self.state_path)
        except OSError as err:
            log('could not write state: %s' % err)

    def connect(self):
        while True:
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                sock.connect(self.socket_path)
                return sock
            except OSError:
                sock.close()
                time.sleep(self.retry_seconds)

    def serve_forever(self) -> None:
        while True:
            self.set_state('waiting')
            sock = self.connect()
            log('connected')
            self.set_state('connected')
            try:
                self.serve_connection(sock)
            except ConnectionClosed:
                log('the worker closed the connection')
            except ProtocolError as err:
                log('protocol error, closing: %s' % err)
            except OSError as err:
                log('connection error: %s' % err)
            finally:
                sock.close()
                self.cleanup()

    def serve_connection(self, sock) -> None:
        while True:
            sock.settimeout(None)
            first = sock.recv(1, socket.MSG_PEEK)
            if not first:
                raise ConnectionClosed()
            sock.settimeout(FRAME_TIMEOUT_SECONDS)
            job_dir = tempfile.mkdtemp(prefix='job-', dir=self.work_root)
            try:
                header = parse_job_header(read_frame(sock, b'J', JOB_HEADER_CAP))
                script_path = os.path.join(job_dir, 'convert.py')
                input_path = os.path.join(job_dir, header['input'])
                read_frame_to_file(sock, b'S', SCRIPT_CAP, script_path)
                read_frame_to_file(sock, b'I', INPUT_CAP, input_path)
                self.set_state('busy')
                result, payloads = self.run_job(sock, job_dir, header, script_path, input_path)
                sock.settimeout(FRAME_TIMEOUT_SECONDS)
                sock.sendall(frame(b'R', json.dumps(result, ensure_ascii=True).encode('ascii')))
                for payload in payloads:
                    sock.sendall(frame(b'O', payload))
            finally:
                self.cleanup()
            self.set_state('connected')

    def run_job(self, sock, job_dir, header, script_path, input_path):
        tmp = os.path.join(job_dir, 'tmp')
        os.mkdir(tmp, 0o700)
        outputs = header['outputs']
        argv = [self.blender, '--background', '--factory-startup', '--threads', str(header['threads']),
                '--python-exit-code', '1', '--python', script_path, '--', input_path,
                os.path.join(job_dir, outputs[0])] + list(header['args'])
        env = {'PATH': CHILD_PATH, 'HOME': '/nonexistent', 'TMPDIR': tmp}
        lines = LineCollector()
        tail = Tail(STDERR_TAIL)
        timed_out = False
        self.proc = proc = subprocess.Popen(argv, cwd=job_dir, env=env, stdin=subprocess.DEVNULL,
                                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                            start_new_session=True, close_fds=True)
        deadline = time.monotonic() + header['timeoutSeconds']
        sel = selectors.DefaultSelector()
        try:
            for pipe, sink in ((proc.stdout, lines), (proc.stderr, tail)):
                os.set_blocking(pipe.fileno(), False)
                sel.register(pipe, selectors.EVENT_READ, sink)
            sel.register(sock, selectors.EVENT_READ, None)
            open_pipes = 2
            exited_at = None
            while True:
                now = time.monotonic()
                if exited_at is None and proc.poll() is not None:
                    exited_at = now
                    kill_group(proc.pid)
                if exited_at is not None and (open_pipes == 0 or now - exited_at > PIPE_GRACE_SECONDS):
                    break
                if exited_at is None and now >= deadline:
                    timed_out = True
                    kill_group(proc.pid)
                    proc.wait()
                    continue
                wait = 0.1 if exited_at is None else max(0.0, PIPE_GRACE_SECONDS - (now - exited_at))
                for key, _ in sel.select(timeout=min(wait, max(0.0, deadline - now)) if exited_at is None else wait):
                    if key.data is None:
                        # The worker side: nothing may arrive during a job; EOF or data both end it.
                        try:
                            peek = sock.recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT)
                        except BlockingIOError:
                            continue
                        raise ConnectionClosed() if not peek else ProtocolError('data during a job')
                    try:
                        chunk = os.read(key.fileobj.fileno(), 65536)
                    except BlockingIOError:
                        continue
                    if chunk:
                        key.data.feed(chunk)
                    else:
                        sel.unregister(key.fileobj)
                        open_pipes -= 1
        finally:
            sel.close()
            proc.stdout.close()
            proc.stderr.close()
            # Kill every other process (or the job's group) and reap them before any output is opened.
            teardown_processes(proc)
            self.proc = None
        lines.close()
        rc = proc.returncode
        result = {
            'exitCode': None if timed_out or rc is None or rc < 0 else rc,
            'signal': 'SIGKILL' if timed_out else (signal.Signals(-rc).name if rc is not None and rc < 0 else None),
            'timedOut': timed_out,
            'lines': lines.lines,
            'stderrTail': tail.text(),
            'outputs': [],
        }
        payloads = []
        if not timed_out and rc == 0:
            total = 0
            for name in outputs:
                data = read_output(os.path.join(job_dir, name), output_cap(name))
                if data is not None and total + len(data) > TOTAL_OUTPUT_CAP:
                    data = None
                if data is not None:
                    total += len(data)
                    payloads.append(data)
                result['outputs'].append({'name': name, 'size': None if data is None else len(data)})
        return result, payloads

    def cleanup(self) -> None:
        """Kill a job still running, then delete everything in the work root but the state file."""
        if self.proc is not None:
            teardown_processes(self.proc)
            self.proc = None
        elif may_kill_all():
            teardown_processes(None)
        if not empty_directory(self.work_root, STATE_FILE):
            # A fresh tmpfs comes with a restart of the container; anywhere else this is a hard stop too.
            log('the work root could not be emptied; exiting')
            sys.exit(70)


def health(work_root: str) -> int:
    try:
        fd = os.open(os.path.join(work_root, STATE_FILE), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return 1
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return 1
        state = os.read(fd, 32)
    finally:
        os.close(fd)
    print(state.decode('ascii', errors='replace'))
    return 0 if state in (b'connected', b'busy') else 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Blender runner for the Keyif worker (OC-02).')
    parser.add_argument('--socket', default='/run/keyif-blender/blender.sock')
    parser.add_argument('--work-root', default='/tmp')
    parser.add_argument('--blender', default='/usr/local/bin/blender')
    parser.add_argument('--retry-seconds', type=float, default=1.0)
    parser.add_argument('--health', action='store_true')
    args = parser.parse_args(argv)
    if args.health:
        return health(args.work_root)
    if may_kill_all():
        # The container's init: the work root is its own tmpfs.
        set_nondumpable()
        if not os.path.isdir(args.work_root):
            log('work root %s missing' % args.work_root)
            return 2
    else:
        set_nondumpable()
        # Anywhere else the runner only ever empties a directory it created itself.
        try:
            os.mkdir(args.work_root, 0o700)
        except FileExistsError:
            log('outside a container the work root must not exist yet: %s' % args.work_root)
            return 2

    def stop(signum, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    runner = Runner(args.socket, args.work_root, args.blender, args.retry_seconds)
    try:
        runner.serve_forever()
    finally:
        if runner.proc is not None:
            teardown_processes(runner.proc)
    return 0


if __name__ == '__main__':
    sys.exit(main())
