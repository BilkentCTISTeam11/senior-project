"""Blender runner (OC-02): runs one Blender job at a time for the worker, over a Unix socket.

The worker listens on the socket; this program connects to it and waits for a job. A job arrives as three frames
(header, script, input); the runner writes script and input into a fresh directory, runs Blender headless there,
and, once Blender has ended, kills every other process it can see, removes what processes leave behind in the
kernel (System V IPC objects, files in /dev/shm and /dev/mqueue), reads the outputs without following links or
blocking and sends back a result header and the output bytes. Then it empties its work root, the state file
included, and writes the state afresh. A closed connection cancels the job; the runner then tears down and
reconnects. If anything cannot be removed, the runner exits instead of serving another job in that state (the
container is started again with fresh mounts and a fresh IPC namespace).

Who the runner is: any process in this container can connect to the worker's socket, so the first frame of every
connection is a hello carrying the secret BLENDER_RUNNER_TOKEN (32 to 256 bytes). The runner takes it from its
environment at start and refuses to start without it. Blender never gets it: its environment is built from
scratch, and this process is non-dumpable, which closes /proc/<runner>/environ and mem to its own uid. Any other
process started in the container from outside (`docker exec`, a Docker healthcheck) carries the container's
environment and is open to a running job for a moment, which is why the compose service has no healthcheck and
nobody should exec into the container while jobs can run.

Frames, in both directions: one ASCII byte (the kind), a 4-byte big-endian length, the payload. Every length is
checked against the cap of its kind before anything is read.
  runner -> worker:  H hello (the secret), once, first on every connection
  worker -> runner:  J job header (JSON, <= 64 kB), S script (<= 1 MB), I input (<= 60 MiB)
  runner -> worker:  R result header (JSON), then one O frame per output whose size is not null, in order

Run by the Python inside Blender, standard library only, Python 3.9 or later:
  blender-python -I blender-runner.py --socket /run/keyif-blender/blender.sock
  blender-python -I blender-runner.py --health          (exit 0 when connected to the worker)

kill(-1, SIGKILL) is only ever called when this process is PID 1 on Linux, i.e. the init process of its own
container. Anywhere else (a developer's machine, a unit test) only the process group of the Blender it started is
signalled, the work root must be a directory this process creates itself, and IPC objects, /dev/shm and
/dev/mqueue are left alone (they are not this program's there).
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
# The same closed list as RUNNER_OUTPUTS in apps/worker/src/blender-runner/runner-link.ts. The last four are the
# photo model's diagonal views (OC-10a part 3b).
OUTPUTS = ('model.glb', 'model.usdz', 'analysis.json', 'metrics.json',
           'front.png', 'back.png', 'left.png', 'right.png', 'top.png', 'bottom.png',
           'front_left.png', 'front_right.png', 'top_front.png', 'back_left.png')
# The views only a photo-model render asks for (RUNNER_VIEW_OUTPUTS in runner-link.ts): a job that names one is a
# 768 px job, and only in such a job may a PNG be as large as PNG_CAP (RUNNER_PNG_BYTES). In every other job a PNG is a
# 256 px preview and keeps the cap it always had, PREVIEW_PNG_CAP (RUNNER_PREVIEW_PNG_BYTES).
VIEW_OUTPUTS = ('front_left.png', 'front_right.png', 'top_front.png', 'back_left.png')
PNG_CAP = 1536 * 1024
PREVIEW_PNG_CAP = 1024 * 1024
JOB_KEYS = frozenset(('input', 'outputs', 'args', 'timeoutSeconds', 'threads'))
STATE_FILE = 'keyif-runner.state'
STATES = (b'waiting', b'connected', b'busy')
TOKEN_ENV = 'BLENDER_RUNNER_TOKEN'
TOKEN_MIN = 32
TOKEN_MAX = 256
# What kill(-1) does not free: System V IPC objects and the files of these two mounts outlive their processes.
SYSV_PROC = '/proc/sysvipc'
SHARED_DIRS = ('/dev/shm', '/dev/mqueue')
IPC_RMID = 0
# The runner cannot get back to a clean state: it exits and the container is started again.
EXIT_UNCLEAN = 70
FRAME_HEAD = struct.Struct('>cI')
CHILD_PATH = '/usr/local/bin:/usr/bin:/bin'
PIPE_GRACE_SECONDS = 0.5
FRAME_TIMEOUT_SECONDS = 300


def output_cap(name: str, outputs=()) -> int:
    """The cap of one output; `outputs` are all the outputs of its job (see VIEW_OUTPUTS)."""
    if name.endswith('.json'):
        return 2 * 1024 * 1024
    if name.endswith('.png'):
        return PNG_CAP if any(o in VIEW_OUTPUTS for o in outputs) else PREVIEW_PNG_CAP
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
    """Close /proc/<runner>/mem and environ (it holds the token) to processes of the same uid (Linux)."""
    if not sys.platform.startswith('linux'):
        return
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE = 4
        raise OSError(ctypes.get_errno(), 'prctl(PR_SET_DUMPABLE, 0) failed')
    if libc.prctl(3, 0, 0, 0, 0) != 0:  # PR_GET_DUMPABLE = 3
        raise OSError(0, 'the process is still dumpable')


def take_token(environ=None):
    """The secret from the environment, removed from it; None when it is missing or not TOKEN_MIN..TOKEN_MAX bytes."""
    environ = os.environ if environ is None else environ
    token = environ.pop(TOKEN_ENV, '').encode('utf-8', errors='surrogateescape')
    return token if TOKEN_MIN <= len(token) <= TOKEN_MAX else None


def child_environment(tmp: str) -> dict:
    """Blender's whole environment, built from scratch: nothing of the runner's own (the token least of all)."""
    return {'PATH': CHILD_PATH, 'HOME': '/nonexistent', 'TMPDIR': tmp}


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

_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | getattr(os, 'O_CLOEXEC', 0)


def remove_tree(path: str) -> None:
    """Remove a file or directory without following links; directories a job made unwritable are opened up first.

    A job decides how deep a tree is: it can nest directories far past Python's recursion limit and, by walking down
    with chdir, past the longest path the kernel takes. So this walks the tree with one directory handle and names
    relative to it, never a recursion and never a full path below `path`."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return
    if not stat.S_ISDIR(st.st_mode):
        os.unlink(path)
        return
    try:
        os.chmod(path, 0o700)
    except OSError:
        pass
    fd = os.open(path, _DIRECTORY | os.O_NOFOLLOW)
    below = []  # the names that lead from `path` down to the directory `fd` is
    try:
        while True:
            child = None
            with os.scandir(fd) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False):
                        child = entry.name
                        break
                    os.unlink(entry.name, dir_fd=fd)
            if child is not None:
                try:
                    os.chmod(child, 0o700, dir_fd=fd)
                except OSError:
                    pass
                down = os.open(child, _DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                os.close(fd)
                fd = down
                below.append(child)
                continue
            if not below:
                break
            up = os.open('..', _DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = up
            os.rmdir(below.pop(), dir_fd=fd)
    finally:
        os.close(fd)
    os.rmdir(path)


def empty_directory(root: str) -> bool:
    """Remove every entry of root, whatever its name or type, without following links; True when nothing is left.

    No name is exempt: a job runs under this uid and can put anything anywhere in a directory it can write to.
    A root that does not exist has nothing in it."""
    try:
        entries = list(os.scandir(root))
    except FileNotFoundError:
        return True
    except OSError as err:
        log('could not list %s: %s' % (root, err))
        return False
    for entry in entries:
        try:
            remove_tree(entry.path)
        except OSError as err:
            log('could not remove %s: %s' % (entry.path, err))
    try:
        return not os.listdir(root)
    except OSError:
        return False


# --- what processes leave behind in the kernel ---------------------------------------------------------------------

def sysv_ids(path: str) -> list:
    """The ids in one file of /proc/sysvipc: a header line, then one object per line with its id in the second
    column. A missing file means the kernel has none of that kind."""
    try:
        with open(path) as f:
            rows = f.read().splitlines()[1:]
    except FileNotFoundError:
        return []
    return [int(row.split()[1]) for row in rows if row.strip()]


def remove_sysv_objects(proc_dir: str, libc=None) -> list:
    """Remove every System V shared memory segment, semaphore set and message queue of this IPC namespace.

    They belong to this uid (only the runner and its jobs live in the namespace), so no capability is needed.
    Returns what is still listed afterwards; the lists are read again instead of trusting return values."""
    if libc is None:
        import ctypes
        libc = ctypes.CDLL(None, use_errno=True)
    removers = (('shm', lambda ident: libc.shmctl(ident, IPC_RMID, None)),
                ('sem', lambda ident: libc.semctl(ident, 0, IPC_RMID)),
                ('msg', lambda ident: libc.msgctl(ident, IPC_RMID, None)))
    left = []
    for kind, remove in removers:
        path = os.path.join(proc_dir, kind)
        try:
            for ident in sysv_ids(path):
                remove(ident)
            left += ['System V %s %d' % (kind, ident) for ident in sysv_ids(path)]
        except (OSError, ValueError, IndexError) as err:
            left.append('System V %s list unreadable (%s)' % (kind, err))
    return left


def reclaim_kernel_objects(proc_dir: str, dirs, libc=None) -> list:
    """Free what outlives the processes of a job: System V IPC objects, and every file in the given mounts
    (/dev/shm, /dev/mqueue; a missing one is skipped). Returns what could not be freed, empty when all is clean.

    Only ever called with the real paths by the init process of a container (Runner.reclaim)."""
    left = remove_sysv_objects(proc_dir, libc)
    for path in dirs:
        if not empty_directory(path):
            left.append('%s is not empty' % path)
    return left


# --- the runner ----------------------------------------------------------------------------------------------------

class Runner:
    def __init__(self, socket_path: str, work_root: str, blender: str, token: bytes, retry_seconds: float = 1.0):
        self.socket_path = socket_path
        self.token = token
        self.work_root = os.path.realpath(work_root)
        self.blender = blender
        self.retry_seconds = retry_seconds
        self.state_path = os.path.join(self.work_root, STATE_FILE)
        self.proc = None

    def set_state(self, state: str) -> None:
        """Write the state file for --health. It is only ever written when no job is running, into a work root that
        was emptied since the last one, so a failure means the root is not fit to serve from: the runner exits."""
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
            log('could not write the state file (%s); exiting' % err)
            sys.exit(EXIT_UNCLEAN)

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
        # Nothing of an earlier life of this container may be left (a restart brings fresh mounts; this makes sure).
        self.cleanup()
        connected_at = None
        while True:
            self.set_state('waiting')
            if connected_at is not None:
                # A worker that closes the connection at once (a wrong token, a job still running on an older
                # connection) is asked again after the usual pause, not in a tight loop.
                time.sleep(max(0.0, self.retry_seconds - (time.monotonic() - connected_at)))
            sock = self.connect()
            connected_at = time.monotonic()
            try:
                # The first frame of every connection: without it the worker sends this connection nothing.
                sock.settimeout(FRAME_TIMEOUT_SECONDS)
                sock.sendall(frame(b'H', self.token))
                log('connected')
                self.set_state('connected')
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
        env = child_environment(tmp)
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
            # Kill every other process (or the job's group) and reap them before any output is opened, then free what
            # they left in the kernel: a large shared memory segment would otherwise count against the next job.
            teardown_processes(proc)
            self.proc = None
            self.reclaim()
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
                data = read_output(os.path.join(job_dir, name), output_cap(name, outputs))
                if data is not None and total + len(data) > TOTAL_OUTPUT_CAP:
                    data = None
                if data is not None:
                    total += len(data)
                    payloads.append(data)
                result['outputs'].append({'name': name, 'size': None if data is None else len(data)})
        return result, payloads

    def reclaim(self) -> None:
        """As the init process of a container: free the kernel objects jobs can leave behind, or exit.

        Anywhere else (a developer's machine, a unit test) the IPC namespace and /dev/shm are not this program's."""
        if not may_kill_all():
            return
        left = reclaim_kernel_objects(SYSV_PROC, SHARED_DIRS)
        if left:
            # A restart of the container brings a fresh IPC namespace and fresh mounts.
            log('could not reclaim: %s; exiting' % ', '.join(left[:8]))
            sys.exit(EXIT_UNCLEAN)

    def cleanup(self) -> None:
        """Kill a job still running, free what it left in the kernel, then delete every entry of the work root.

        The state file goes too (a job can replace it with anything); the caller writes it afresh."""
        if self.proc is not None:
            teardown_processes(self.proc)
            self.proc = None
        elif may_kill_all():
            teardown_processes(None)
        self.reclaim()
        if not empty_directory(self.work_root):
            # A fresh tmpfs comes with a restart of the container; anywhere else this is a hard stop too.
            log('the work root could not be emptied; exiting')
            sys.exit(EXIT_UNCLEAN)


def health(work_root: str) -> int:
    """Exit status 0 when the state file says the runner is connected to the worker.

    The file is opened without following a link, must be a regular file and is read up to a few bytes. Blender runs
    under the runner's uid, so a job can forge the file while it runs; the runner rewrites it after every job.
    Run this by hand only (`docker exec`), and not while a job of unknown origin runs: see the note on the
    environment at the top of this file."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0)
    try:
        fd = os.open(os.path.join(work_root, STATE_FILE), flags)
    except OSError:
        return 1
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > 32:
            return 1
        state = os.read(fd, 33)
    except OSError:
        return 1
    finally:
        os.close(fd)
    if state not in STATES:
        return 1
    print(state.decode('ascii'))
    return 0 if state in (b'connected', b'busy') else 1


def main(argv=None) -> int:
    # Before anything else: this process's environment holds the token, and Blender will run under the same uid.
    set_nondumpable()
    parser = argparse.ArgumentParser(description='Blender runner for the Keyif worker (OC-02).')
    parser.add_argument('--socket', default='/run/keyif-blender/blender.sock')
    parser.add_argument('--work-root', default='/tmp')
    parser.add_argument('--blender', default='/usr/local/bin/blender')
    parser.add_argument('--retry-seconds', type=float, default=1.0)
    parser.add_argument('--health', action='store_true')
    args = parser.parse_args(argv)
    if args.health:
        return health(args.work_root)
    token = take_token()
    if token is None:
        log('%s must be set to %d to %d bytes; refusing to start' % (TOKEN_ENV, TOKEN_MIN, TOKEN_MAX))
        return 2
    if may_kill_all():
        # The container's init: the work root is its own tmpfs.
        if not os.path.isdir(args.work_root):
            log('work root %s missing' % args.work_root)
            return 2
    else:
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
    runner = Runner(args.socket, args.work_root, args.blender, token, args.retry_seconds)
    try:
        runner.serve_forever()
    finally:
        if runner.proc is not None:
            teardown_processes(runner.proc)
    return 0


if __name__ == '__main__':
    sys.exit(main())
