"""Sculpt runner (OC-17 part B2): runs forma and the agent's Python for the worker, one step at a time, over a Unix socket.

What it runs is hostile by assumption: the agent's Python is model-written code, and forma's script is shaped by vendor
photos. The runner is the init process (PID 1) of the locked-down `sculpt` container (infra/docker-compose.prod.yml:
no network, no credentials but its token, a read-only root, no-new-privileges). Every step is a child process under a
third uid with rlimits; afterwards every other process in the container is killed and the step's files are removed.

Who is who (three uids):
  - The container starts this program as root with exactly CAP_SETUID, CAP_SETGID and CAP_KILL (compose `cap_drop: ALL`
    plus those three). Before it reads its token or anything else it becomes uid/gid 10003 (`SERVER_UID`), keeping only
    those three capabilities (PR_SET_KEEPCAPS + capset), and makes itself non-dumpable.
  - Each step runs as uid/gid 10031 (`STEP_UID`), no supplementary groups. Its capabilities end at execve (no file
    capabilities, no ambient set, no-new-privileges), so the step has none. It cannot signal, ptrace or read the memory
    of the runner (another uid, non-dumpable), cannot reach the socket (its directory is 0750 for uid 10003 and the
    worker's group only), and has no descriptor of it (close_fds).
  - CAP_SETUID/SETGID exist only so that steps (and the sweep) can be started as 10031; CAP_KILL only so that the runner
    can kill every leftover process of a step (kill(-1), as PID 1).

The socket: this program listens on `--socket` (in the small tmpfs volume `sculpt-socket`, owned by uid 10003, group of
the worker, 0750). It accepts ONE connection at a time; the next waits in the backlog until the current one is done.
Each connection carries exactly one step:
  worker -> runner:  H hello (the token, 32..256 bytes)     -- checked (constant time) before anything else is read
  runner -> worker:  V hello answer (JSON: protocol, forma version and sha256 as hashed now, python version)
  worker -> runner:  J step header (JSON {kind, wallMs[, view]}, <= 1 KiB), S input (<= 256 KiB)
  runner -> worker:  R result header (JSON), then O frames: the step's stdout, then its file (out.glb / out.png) if any
Frames: one ASCII byte (the kind), a 4-byte big-endian length, the payload; every length is checked against the cap of the
frame expected next before a byte of it is read. A wrong token or a wrong first frame closes the connection with nothing
sent. A connection the worker closes during a step cancels it (the step is killed). Then the runner cleans up and
accepts the next connection.

After every step, before its answer is sent: kill(-1, SIGKILL) and reap until /proc shows no process but the runner (then
the output file is read); then a sweep (this file with --sweep, run as the step uid) removes every entry of the work root,
POSIX message queues and System V IPC objects; then the runner checks that nothing is left. If anything is, the runner
exits (EXIT_UNCLEAN) and the container is restarted with fresh mounts. A cancelled step is cleaned up the same way before
the next connection is accepted.

Outside a container (unit tests: not PID 1 and not root) the runner runs steps under its own uid, signals only the step's
process group, sets no RLIMIT_NPROC (it counts per uid, host-wide) and only ever empties a work root it created itself.

Standard library only, Python 3.9 or later:
  python3 -I -S -B sculpt-runner.py --socket /run/keyif-sculpt/sculpt.sock --work /work
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import platform
import resource
import selectors
import signal
import socket
import stat
import struct
import subprocess
import sys
import time

PROTOCOL_VERSION = 1

FORMA = '/opt/forma/forma'
FORMA_VERSION = '0.4.6'
# The member `forma` of the release tarball forma-linux-x86_64-musl.tar.gz, sha256 28716daf…cd4 (infra/vendor/forma/SOURCE.md).
# The same constant as FORMA_BINARY_SHA256 in apps/worker/src/photo-model/sculpt-local.ts.
FORMA_SHA256 = 'e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b'
FORMA_MAX_BYTES = 64 * 1024 * 1024
PYTHON = '/usr/bin/python3'

SERVER_UID = 10003
STEP_UID = 10031
# CAP_KILL (5), CAP_SETGID (6), CAP_SETUID (7): what the runner keeps when it leaves root. Nothing else.
KEPT_CAPS = (1 << 5) | (1 << 6) | (1 << 7)

TOKEN_ENV = 'SCULPT_RUNNER_TOKEN'
TOKEN_MIN = 32
TOKEN_MAX = 256

KIB = 1024
MIB = 1024 * KIB
GIB = 1024 * MIB
HEADER_CAP = 1024
INPUT_CAP = 256 * KIB
STDERR_CAP = 64 * KIB
PREVIEW_SIZE = 768
VIEWS = ('front', 'left', 'iso')
NOFILE = 32
# How much later than the wall clock RLIMIT_CPU fires: a single-threaded loop is always a TIMEOUT (the wall), never a race
# between the two; a process that burns several cores at once still meets the CPU limit first (RLIMIT).
CPU_GRACE_SECONDS = 5

# Spec §8's table, the same as SCULPT_LIMITS in apps/worker/src/photo-model/sculpt-types.ts (a worker test compares them).
# `file`: the one output a step may hand back and its cap (PHOTO_MODEL_SCULPT_FILE_MAX_BYTES of packages/jobs).
LIMITS = {
    'python': {'wall': 20, 'cpu': 20, 'address': 512 * MIB, 'fsize': 1 * MIB, 'stdout': 256 * KIB, 'file': None, 'nproc': 16},
    'eval': {'wall': 45, 'cpu': 45, 'address': 1536 * MIB, 'fsize': 64 * MIB, 'stdout': 1 * MIB,
             'file': ('out.glb', 16 * MIB), 'nproc': 32},
    'render': {'wall': 20, 'cpu': 20, 'address': 1536 * MIB, 'fsize': 16 * MIB, 'stdout': 64 * KIB,
               'file': ('out.png', 2 * MIB), 'nproc': 32},
}

CHILD_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}
HELLO_SECONDS = 5.0
FRAME_SECONDS = 15.0
SEND_SECONDS = 30.0
PIPE_GRACE_SECONDS = 0.5
SWEEP_SECONDS = 15.0
LISTEN_BACKLOG = 4
REFUSAL_LOG_SECONDS = 10.0
FRAME_HEAD = struct.Struct('>cI')
SYSV_PROC = '/proc/sysvipc'
MQUEUE_DIR = '/dev/mqueue'
IPC_RMID = 0
# The runner cannot get back to a clean state: it exits and the container is started again.
EXIT_UNCLEAN = 70
EXIT_REFUSED = 2


def log(message: str) -> None:
    sys.stderr.write('sculpt-runner: %s\n' % message)
    sys.stderr.flush()


# --- who this process is -------------------------------------------------------------------------------------------

def _libc():
    import ctypes
    return ctypes.CDLL(None, use_errno=True)


def set_nondumpable() -> None:
    """Close /proc/<runner>/mem and environ (the token) and ptrace to other processes, the same uid included (Linux)."""
    if not sys.platform.startswith('linux'):
        return
    libc = _libc()
    if libc.prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE = 4
        raise OSError('prctl(PR_SET_DUMPABLE, 0) failed')
    if libc.prctl(3, 0, 0, 0, 0) != 0:  # PR_GET_DUMPABLE = 3
        raise OSError('the process is still dumpable')


def _capset(effective: int, permitted: int) -> None:
    import ctypes

    class Header(ctypes.Structure):
        _fields_ = [('version', ctypes.c_uint32), ('pid', ctypes.c_int)]

    class Data(ctypes.Structure):
        _fields_ = [('effective', ctypes.c_uint32), ('permitted', ctypes.c_uint32), ('inheritable', ctypes.c_uint32)]

    header = Header(0x20080522, 0)  # _LINUX_CAPABILITY_VERSION_3
    data = (Data * 2)()
    data[0].effective = effective
    data[0].permitted = permitted
    if _libc().capset(ctypes.byref(header), ctypes.byref(data)) != 0:
        raise OSError(ctypes.get_errno(), 'capset failed')


def capabilities(pid: str = 'self') -> dict:
    """CapEff/CapPrm/CapInh/CapAmb of a process, as integers (from /proc/<pid>/status)."""
    caps = {}
    with open('/proc/%s/status' % pid) as f:
        for line in f:
            if line.startswith('Cap'):
                name, value = line.split(':', 1)
                caps[name] = int(value.strip(), 16)
    return caps


def leave_root(uid: int = SERVER_UID) -> None:
    """From root with CAP_SETUID/SETGID/KILL to `uid` with exactly those three, effective. Anything else is an error."""
    libc = _libc()
    if libc.prctl(8, 1, 0, 0, 0) != 0:  # PR_SET_KEEPCAPS = 8
        raise OSError('prctl(PR_SET_KEEPCAPS, 1) failed')
    os.setgroups([])
    os.setresgid(uid, uid, uid)
    os.setresuid(uid, uid, uid)
    if libc.prctl(8, 0, 0, 0, 0) != 0:
        raise OSError('prctl(PR_SET_KEEPCAPS, 0) failed')
    _capset(KEPT_CAPS, KEPT_CAPS)
    caps = capabilities()
    if (os.getuid(), os.geteuid(), os.getgid(), os.getegid(), os.getgroups()) != (uid, uid, uid, uid, []):
        raise OSError('the ids did not change')
    if caps.get('CapEff') != KEPT_CAPS or caps.get('CapPrm') != KEPT_CAPS or caps.get('CapInh') or caps.get('CapAmb'):
        raise OSError('unexpected capabilities %r' % caps)


def take_token(environ=None):
    """The secret from the environment, removed from it; None when it is missing or not TOKEN_MIN..TOKEN_MAX bytes."""
    environ = os.environ if environ is None else environ
    token = environ.pop(TOKEN_ENV, '').encode('utf-8', errors='surrogateescape')
    return token if TOKEN_MIN <= len(token) <= TOKEN_MAX else None


def forma_sha256(path: str = FORMA, confined: bool = True):
    """The sha256 of the forma binary, or None when it is not a regular file of the expected shape. In the container it
    must also be root's and nobody's to write (the image installs it 0555)."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0)
    try:
        fd = os.open(path, flags)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or not 0 < st.st_size <= FORMA_MAX_BYTES:
            return None
        if confined and (st.st_uid != 0 or st.st_mode & 0o222):
            return None
        digest = hashlib.sha256()
        while True:
            chunk = os.read(fd, MIB)
            if not chunk:
                break
            digest.update(chunk)
        return digest.hexdigest()
    finally:
        os.close(fd)


# --- frames --------------------------------------------------------------------------------------------------------

class ProtocolError(Exception):
    pass


class ConnectionClosed(Exception):
    pass


def recv_exact(sock, n: int, deadline=None) -> bytes:
    """n bytes; with `deadline` (time.monotonic()) all of them by then, however the peer spaces them (socket.timeout)."""
    buf = bytearray(n)
    view = memoryview(buf)
    got = 0
    while got < n:
        if deadline is not None:
            left = deadline - time.monotonic()
            if left <= 0:
                raise socket.timeout('frame deadline')
            sock.settimeout(left)
        k = sock.recv_into(view[got:], n - got)
        if k == 0:
            raise ConnectionClosed()
        got += k
    return bytes(buf)


def read_frame(sock, kind: bytes, cap: int, seconds: float = None) -> bytes:
    """One frame, head and payload within `seconds` in total (not per recv: a peer that trickles a byte at a time still
    meets the deadline)."""
    deadline = None if seconds is None else time.monotonic() + seconds
    try:
        got_kind, length = FRAME_HEAD.unpack(recv_exact(sock, FRAME_HEAD.size, deadline))
        if got_kind != kind:
            raise ProtocolError('expected frame %r, got %r' % (kind, got_kind))
        if length > cap:
            raise ProtocolError('frame %r of %d bytes exceeds %d' % (kind, length, cap))
        return recv_exact(sock, length, deadline)
    except socket.timeout:
        raise ProtocolError('frame %r not complete within %s s' % (kind, seconds))


def frame(kind: bytes, payload: bytes) -> bytes:
    return FRAME_HEAD.pack(kind, len(payload)) + payload


def _is_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def parse_step_header(raw: bytes) -> dict:
    """{kind, wallMs} or {kind: 'render', wallMs, view}, exactly; anything else is a ProtocolError."""
    try:
        header = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        raise ProtocolError('step header is not JSON')
    if not isinstance(header, dict) or header.get('kind') not in LIMITS:
        raise ProtocolError('step kind not allowed')
    kind = header['kind']
    keys = {'kind', 'wallMs', 'view'} if kind == 'render' else {'kind', 'wallMs'}
    if set(header) != keys:
        raise ProtocolError('step header has the wrong fields')
    if kind == 'render' and header['view'] not in VIEWS:
        raise ProtocolError('view not allowed')
    if not _is_int(header['wallMs']) or not 1 <= header['wallMs'] <= LIMITS[kind]['wall'] * 1000:
        raise ProtocolError('wallMs out of range')
    return header


def step_argv(header: dict, work: str, forma: str = FORMA) -> list:
    """Constants, the work root and a closed-list view only: no text of the model is ever an argument."""
    kind = header['kind']
    if kind == 'python':
        return [PYTHON, '-I', '-S', '-B', '-']
    if kind == 'eval':
        return [forma, 'eval', '--scene', '--strict', '--critique', '--no-fs', '--json', '--unit', 'mm',
                '--out', os.path.join(work, 'out.glb'), '-']
    return [forma, 'render', '--scene', '--no-fs', '--view', header['view'], '--size', str(PREVIEW_SIZE),
            '--out', os.path.join(work, 'out.png'), '-']


def step_limits(kind: str, nproc: bool, step_uid=None):
    """What the child does between fork and exec (preexec_fn), in this order: its OOM score, then (in the container) the
    step uid, then its limits.

    The OOM score is written while the child is still the runner's uid: after the uid change the process is non-dumpable
    and /proc/self/oom_score_adj belongs to root, so the write would fail. 1000 makes a step's processes the kernel's
    first choice when the container's memory runs out, before the runner (whose score stays 0). The step could set its
    own back down to 0 (the floor without CAP_SYS_RESOURCE); that only puts it level with the runner, and the runner is
    the far smaller process. A failed write raises: the step does not start (the worker gets SCULPT_UNAVAILABLE)."""
    lim = LIMITS[kind]
    libc = _libc() if step_uid is not None else None

    def apply() -> None:
        if libc is not None:
            # The child inherits the runner's non-dumpable flag, which makes its /proc/self root's: dumpable again, as uid
            # 10003, for the write (no other process of that uid exists but the runner). The uid change just below resets
            # the flag (fs.suid_dumpable), so the step is non-dumpable again before anything of it runs.
            if libc.prctl(4, 1, 0, 0, 0) != 0:  # PR_SET_DUMPABLE = 4
                raise OSError('prctl(PR_SET_DUMPABLE, 1) failed')
        with open('/proc/self/oom_score_adj', 'w') as f:
            f.write('1000')
        if step_uid is not None:
            os.setgroups([])
            os.setresgid(step_uid, step_uid, step_uid)
            os.setresuid(step_uid, step_uid, step_uid)
        os.umask(0o022)
        resource.setrlimit(resource.RLIMIT_AS, (lim['address'], lim['address']))
        resource.setrlimit(resource.RLIMIT_CPU, (lim['cpu'] + CPU_GRACE_SECONDS, lim['cpu'] + CPU_GRACE_SECONDS + 1))
        resource.setrlimit(resource.RLIMIT_FSIZE, (lim['fsize'], lim['fsize']))
        resource.setrlimit(resource.RLIMIT_NOFILE, (NOFILE, NOFILE))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_MEMLOCK, (0, 0))
        if hasattr(resource, 'RLIMIT_MSGQUEUE'):
            resource.setrlimit(resource.RLIMIT_MSGQUEUE, (0, 0))
        if nproc:
            resource.setrlimit(resource.RLIMIT_NPROC, (lim['nproc'], lim['nproc']))
    return apply


def killed_reason(returncode: int):
    """(exit, killed) of a step that ended on its own: a signal of a limit is RLIMIT; another signal is 128 + its number."""
    if returncode >= 0:
        return returncode, None
    sig = -returncode
    if sig in (signal.SIGKILL, signal.SIGXCPU, signal.SIGXFSZ):
        return None, 'RLIMIT'
    return 128 + sig, None


# --- outputs -------------------------------------------------------------------------------------------------------

def read_output(path: str, cap: int):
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
        chunks = []
        got = 0
        while got < st.st_size:
            chunk = os.read(fd, min(st.st_size - got, MIB))
            if not chunk:
                return None
            chunks.append(chunk)
            got += len(chunk)
        if os.read(fd, 1) or os.fstat(fd).st_size != st.st_size:
            return None
        return b''.join(chunks)
    except OSError:
        return None
    finally:
        os.close(fd)


def clean_text(data: bytes) -> str:
    text = data.decode('utf-8', errors='replace')
    return ''.join(ch if ch in '\n\t' or ord(ch) >= 32 and ord(ch) != 127 else '?' for ch in text)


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


# --- files and kernel objects --------------------------------------------------------------------------------------

_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | getattr(os, 'O_CLOEXEC', 0)


def remove_tree(path: str) -> None:
    """Remove a file or directory without following links and without recursion; directories a step made unreadable are
    opened up first (the sweep owns them). The same walk as blender-runner.py's remove_tree."""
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
    below = []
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
                    os.chmod(child, 0o700, dir_fd=fd, follow_symlinks=False)
                except (OSError, NotImplementedError):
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
    """Remove every entry of root without following links; True when nothing is left."""
    try:
        names = os.listdir(root)
    except FileNotFoundError:
        return True
    except OSError as err:
        log('could not list %s: %s' % (root, err))
        return False
    for name in names:
        try:
            remove_tree(os.path.join(root, name))
        except OSError as err:
            log('could not remove an entry of %s: %s' % (root, err))
    try:
        return not os.listdir(root)
    except OSError:
        return False


def sysv_ids(path: str) -> list:
    try:
        with open(path) as f:
            rows = f.read().splitlines()[1:]
    except FileNotFoundError:
        return []
    return [int(row.split()[1]) for row in rows if row.strip()]


def remove_sysv_objects(proc_dir: str = SYSV_PROC) -> list:
    """Remove the System V objects this uid owns (the sweep runs as the step uid); returns what is still listed."""
    libc = _libc()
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


def sweep(work: str) -> int:
    """`--sweep`: run as the step uid after every step, when no process of the step is left. Exit 0 when all is gone."""
    ok = empty_directory(work)
    if os.path.isdir(MQUEUE_DIR) and not empty_directory(MQUEUE_DIR):
        ok = False
    if remove_sysv_objects():
        ok = False
    return 0 if ok else 1


def leftovers(work: str) -> list:
    """What the runner itself can see is not clean: another process, an entry of the work root, a kernel object."""
    left = []
    pids = other_pids()
    if pids:
        left.append('%d other processes' % len(pids))
    try:
        if os.listdir(work):
            left.append('the work root is not empty')
    except OSError as err:
        left.append('the work root cannot be listed (%s)' % err)
    try:
        if os.path.isdir(MQUEUE_DIR) and os.listdir(MQUEUE_DIR):
            left.append('a message queue is left')
    except OSError:
        left.append('the message queues cannot be listed')
    for kind in ('shm', 'sem', 'msg'):
        try:
            if sysv_ids(os.path.join(SYSV_PROC, kind)):
                left.append('a System V %s object is left' % kind)
        except (OSError, ValueError, IndexError):
            left.append('the System V %s list is unreadable' % kind)
    return left


# --- processes -----------------------------------------------------------------------------------------------------

def other_pids() -> list:
    me = os.getpid()
    try:
        return [int(n) for n in os.listdir('/proc') if n.isdigit() and int(n) != me]
    except OSError:
        return []


def reap() -> None:
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        except InterruptedError:
            continue
        if pid == 0:
            return


def kill_everything_else() -> bool:
    """PID 1 with CAP_KILL: kill(-1) and reap until /proc shows no other process (a fork bomb races the first rounds)."""
    for _ in range(200):
        try:
            os.kill(-1, signal.SIGKILL)
        except ProcessLookupError:
            pass
        time.sleep(0.005)
        reap()
        if not other_pids():
            return True
    return False


def kill_group(pgid) -> None:
    if not _is_int(pgid) or pgid <= 1 or pgid == os.getpgrp():
        raise RuntimeError('refusing to signal process group %r' % (pgid,))
    try:
        os.killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


# --- the runner ----------------------------------------------------------------------------------------------------

class Cancelled(Exception):
    """The worker closed the connection (or sent something) during a step."""


class Runner:
    def __init__(self, socket_path: str, work: str, token: bytes, confined: bool, forma: str = FORMA):
        self.socket_path = socket_path
        self.work = os.path.realpath(work)
        self.token = token
        self.confined = confined
        self.forma = forma
        self.self_path = os.path.realpath(__file__)
        self.refused_logged_at = 0.0
        self.proc = None
        # A step was started since the last cleanup.
        self.dirty = False

    def hello_answer(self, sha: str) -> bytes:
        return json.dumps({'protocol': PROTOCOL_VERSION, 'forma': {'version': FORMA_VERSION, 'sha256': sha},
                           'python': platform.python_version()}, ensure_ascii=True, sort_keys=True).encode('ascii')

    def listen(self):
        try:
            st = os.lstat(self.socket_path)
            if not stat.S_ISSOCK(st.st_mode):
                raise OSError('%s exists and is not a socket' % self.socket_path)
            os.unlink(self.socket_path)  # left by an earlier life of this container (the volume outlives it)
        except FileNotFoundError:
            pass
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(self.socket_path)
        # Who may connect is decided by the directory (0750: this uid and the worker's group); the step uid cannot reach it.
        os.chmod(self.socket_path, 0o666)
        server.listen(LISTEN_BACKLOG)
        return server

    def serve_forever(self) -> None:
        self.cleanup()
        server = self.listen()
        log('listening (forma %s, python %s)' % (FORMA_VERSION, platform.python_version()))
        while True:
            conn, _ = server.accept()
            try:
                self.serve_connection(conn)
            except ConnectionClosed:
                pass
            except ProtocolError as err:
                log('protocol error, closing: %s' % err)
            except Cancelled:
                log('the worker closed the connection during a step')
            except OSError as err:
                log('connection error: %s' % err)
            finally:
                conn.close()
                if self.dirty:
                    self.cleanup()

    def refuse(self, why: str) -> bool:
        now = time.monotonic()
        if now - self.refused_logged_at >= REFUSAL_LOG_SECONDS:
            self.refused_logged_at = now
            log('connection refused: %s' % why)
        return False

    def serve_connection(self, conn) -> bool:
        """One step. Returns False when the connection was refused before any step."""
        # The whole hello within HELLO_SECONDS, head and token together.
        deadline = time.monotonic() + HELLO_SECONDS
        try:
            got_kind, length = FRAME_HEAD.unpack(recv_exact(conn, FRAME_HEAD.size, deadline))
        except (socket.timeout, ConnectionClosed):
            return self.refuse('no hello')
        if got_kind != b'H' or not TOKEN_MIN <= length <= TOKEN_MAX:
            return self.refuse('not a hello')
        try:
            presented = recv_exact(conn, length, deadline)
        except (socket.timeout, ConnectionClosed):
            return self.refuse('no hello')
        if not hmac.compare_digest(presented, self.token):
            return self.refuse('wrong token')
        sha = forma_sha256(self.forma, self.confined)
        if sha != FORMA_SHA256:
            log('the forma binary is not the pinned one; exiting')
            sys.exit(EXIT_UNCLEAN)
        conn.settimeout(SEND_SECONDS)
        conn.sendall(frame(b'V', self.hello_answer(sha)))
        header = parse_step_header(read_frame(conn, b'J', HEADER_CAP, FRAME_SECONDS))
        data = read_frame(conn, b'S', INPUT_CAP, FRAME_SECONDS)
        result, payloads = self.run_step(conn, header, data)
        # Nothing of the step outlives it: by the time the worker has the answer, its processes, files and kernel objects
        # are gone (the step's processes were killed before its output was read; this removes what is left).
        self.cleanup()
        conn.settimeout(SEND_SECONDS)
        conn.sendall(frame(b'R', json.dumps(result, ensure_ascii=True, sort_keys=True).encode('ascii')))
        for payload in payloads:
            conn.sendall(frame(b'O', payload))
        return True

    def spawn(self, argv, kind_limits, **extra):
        """A step (its preexec_fn changes the uid itself, after the OOM score) or, without one, the sweep (as the step uid)."""
        kwargs = dict(cwd=self.work, env=dict(CHILD_ENV), close_fds=True, start_new_session=True,
                      preexec_fn=kind_limits, **extra)
        if self.confined and kind_limits is None:
            kwargs.update(user=STEP_UID, group=STEP_UID, extra_groups=[])
        return subprocess.Popen(argv, **kwargs)

    def run_step(self, conn, header, data):
        kind = header['kind']
        lim = LIMITS[kind]
        wall = header['wallMs'] / 1000.0
        out = bytearray()
        tail = Tail(STDERR_CAP)
        killed = None
        self.dirty = True
        try:
            self.proc = proc = self.spawn(step_argv(header, self.work, self.forma),
                                          step_limits(kind, self.confined, STEP_UID if self.confined else None),
                                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        except (OSError, subprocess.SubprocessError) as err:
            # Not the step's doing (it never ran): the connection is closed without an answer.
            raise OSError('the step could not start: %s' % err)
        deadline = time.monotonic() + wall
        sel = selectors.DefaultSelector()
        pending = memoryview(data)
        try:
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                os.set_blocking(pipe.fileno(), False)
            if pending:
                sel.register(proc.stdin, selectors.EVENT_WRITE, 'in')
            else:
                proc.stdin.close()
            sel.register(proc.stdout, selectors.EVENT_READ, 'out')
            sel.register(proc.stderr, selectors.EVENT_READ, 'err')
            sel.register(conn, selectors.EVENT_READ, 'conn')
            open_pipes = 2
            exited_at = None
            while True:
                now = time.monotonic()
                if exited_at is None and proc.poll() is not None:
                    exited_at = now
                if exited_at is not None and (open_pipes == 0 or now - exited_at > PIPE_GRACE_SECONDS):
                    break
                if killed is None and exited_at is None and now >= deadline:
                    killed = 'TIMEOUT'
                    kill_group(proc.pid)
                    proc.wait()
                    break
                wait = min(0.1, max(0.0, deadline - now)) if exited_at is None else 0.05
                for key, _ in sel.select(timeout=wait):
                    if key.data == 'conn':
                        try:
                            peek = conn.recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT)
                        except BlockingIOError:
                            continue
                        raise Cancelled() if not peek else ProtocolError('data during a step')
                    if key.data == 'in':
                        try:
                            n = os.write(proc.stdin.fileno(), pending[:65536])
                            pending = pending[n:]
                        except BlockingIOError:
                            continue
                        except OSError:
                            pending = pending[:0]  # the step ended or closed its input without reading it all
                        if not pending:
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                        continue
                    try:
                        chunk = os.read(key.fileobj.fileno(), 65536)
                    except BlockingIOError:
                        continue
                    if not chunk:
                        sel.unregister(key.fileobj)
                        open_pipes -= 1
                    elif key.data == 'err':
                        tail.feed(chunk)
                    elif len(out) + len(chunk) > lim['stdout']:
                        killed = 'OUTPUT_TOO_LARGE'
                        out = bytearray()
                        kill_group(proc.pid)
                        proc.wait()
                        break
                    else:
                        out += chunk
                if killed is not None:
                    break
        finally:
            sel.close()
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                try:
                    pipe.close()
                except OSError:
                    pass
            self.teardown(proc)
        exit_code = None
        if killed is None:
            exit_code, killed = killed_reason(proc.returncode)
        result = {'exit': exit_code, 'killed': killed, 'stdout': 0, 'file': None, 'stderrTail': tail.text()}
        if killed is not None:
            return result, []
        payloads = [bytes(out)]
        result['stdout'] = len(out)
        if lim['file'] is not None:
            name, cap = lim['file']
            content = read_output(os.path.join(self.work, name), cap)
            if content is not None:
                result['file'] = len(content)
                payloads.append(content)
        return result, payloads

    def teardown(self, proc) -> None:
        """Every process of the step is gone and reaped before any output is opened."""
        if self.confined:
            if not kill_everything_else():
                log('processes survive kill(-1); exiting')
                sys.exit(EXIT_UNCLEAN)
            if proc is not None and proc.returncode is None:
                proc.returncode = -signal.SIGKILL  # reaped by reap() before Popen saw it (killed paths only)
        elif proc is not None:
            kill_group(proc.pid)
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                log('the step did not exit after SIGKILL')
        self.proc = None

    def cleanup(self) -> None:
        """Kill whatever is left, remove what steps left behind, check, or exit (the container is started again)."""
        if self.proc is not None:
            self.teardown(self.proc)
        if not self.confined:
            if not empty_directory(self.work):
                log('the work root could not be emptied; exiting')
                sys.exit(EXIT_UNCLEAN)
            self.dirty = False
            return
        self.teardown(None)
        try:
            helper = self.spawn([PYTHON, '-I', '-S', '-B', self.self_path, '--sweep', '--work', self.work], None,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                helper.wait(timeout=SWEEP_SECONDS)
            except subprocess.TimeoutExpired:
                pass
        except OSError as err:
            log('the sweep could not start: %s' % err)
        self.teardown(None)
        left = leftovers(self.work)
        if left:
            log('could not clean up: %s; exiting' % ', '.join(left[:8]))
            sys.exit(EXIT_UNCLEAN)
        self.dirty = False


def check_work_root(work: str) -> str:
    """In the container the work root is the tmpfs of the compose file: uid 10003, group 10031 (the step uid's), 0770."""
    try:
        st = os.lstat(work)
    except OSError:
        return 'is missing'
    if not stat.S_ISDIR(st.st_mode):
        return 'is not a directory'
    if (st.st_uid, st.st_gid, stat.S_IMODE(st.st_mode)) != (SERVER_UID, STEP_UID, 0o770):
        return 'must be uid %d, gid %d, mode 0770' % (SERVER_UID, STEP_UID)
    return ''


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Sculpt runner for the Keyif worker (OC-17).')
    parser.add_argument('--socket', default='/run/keyif-sculpt/sculpt.sock')
    parser.add_argument('--work', default='/work')
    parser.add_argument('--forma', default=FORMA, help=argparse.SUPPRESS)
    parser.add_argument('--sweep', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.sweep:
        return sweep(args.work)

    pid1 = os.getpid() == 1 and sys.platform.startswith('linux')
    root = os.getuid() == 0
    if pid1 != root:
        # In the container it must be both (started as root to hand steps a uid of their own); outside, neither.
        log('must run as root and PID 1 of its container (or as neither, outside one); refusing to start')
        return EXIT_REFUSED
    confined = pid1
    if confined:
        try:
            leave_root(SERVER_UID)
        except OSError as err:
            log('could not leave root: %s; refusing to start' % err)
            return EXIT_REFUSED
    # Before the token is read: no process of the same uid may read this one's environ or memory.
    set_nondumpable()
    token = take_token()
    if token is None:
        log('%s must be set to %d to %d bytes; refusing to start' % (TOKEN_ENV, TOKEN_MIN, TOKEN_MAX))
        return EXIT_REFUSED
    forma = args.forma if not confined else FORMA
    if forma_sha256(forma, confined) != FORMA_SHA256:
        log('the forma binary is not the pinned one (%s); refusing to start' % FORMA_SHA256[:12])
        return EXIT_REFUSED
    if confined:
        why = check_work_root(args.work)
        if why:
            log('the work root %s; refusing to start' % why)
            return EXIT_REFUSED
    else:
        try:
            os.mkdir(args.work, 0o700)
        except FileExistsError:
            log('outside a container the work root must not exist yet: %s' % args.work)
            return EXIT_REFUSED

    def stop(_signum, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    runner = Runner(args.socket, args.work, token, confined, forma)
    try:
        runner.serve_forever()
    finally:
        if runner.proc is not None:
            runner.teardown(runner.proc)
    return 0


if __name__ == '__main__':
    sys.exit(main())
