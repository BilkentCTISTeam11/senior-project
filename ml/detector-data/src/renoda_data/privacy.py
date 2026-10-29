"""Fail closed before private IO. Never log exception values or private content."""

import contextlib
import ctypes
import json
import os
import pwd
import resource
import secrets
import socket
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch


def real_temp_base():
    # Neither TMPDIR nor HOME can widen the encryption-test exception.
    # CPython omits this Darwin name from confstr_names on some builds; the SDK defines 65537.
    key = os.confstr_names.get('CS_DARWIN_USER_TEMP_DIR', 65537)
    return Path(os.confstr(key) if sys.platform == 'darwin' else '/tmp').resolve()


def real_home():
    return Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()


class PrivacyError(ValueError):
    """An unsafe root or private path; CLI exits with code 3."""


class PrivateRoot:
    def __init__(self, root=None, *, sysfs=Path('/sys/dev/block')):
        candidate = Path(root or os.environ.get('RENODA_PRIVATE_ROOT', '~/renoda-veri'))
        candidate = candidate.expanduser().absolute()
        if any(p.is_symlink() for p in (candidate, *candidate.parents)):
            raise PrivacyError('SymlinkRoot')
        self.root = candidate.resolve(strict=True)
        self.dev = dev = os.stat(self.root).st_dev
        test_mode = os.environ.get('RENODA_TEST_UNENCRYPTED_ROOT') == '1'
        dm = Path(sysfs) / f'{os.major(dev)}:{os.minor(dev)}' / 'dm'
        try:
            encrypted = (dm / 'uuid').read_text().strip().startswith('CRYPT-LUKS')
            named = (dm / 'name').read_text().strip() == (os.environ.get('RENODA_CRYPT_NAME', 'renoda-veri') if test_mode else 'renoda-veri')
        except OSError:
            encrypted = named = False
        bypass = (
            test_mode
            and self.root.is_relative_to(real_temp_base())
            and not self.root.is_relative_to(real_home())
            and self.root != real_home() / 'renoda-veri'
        )
        if not (encrypted and named) and not bypass:
            raise PrivacyError('EncryptedRootRequired')
        if not self.root.is_dir():
            raise PrivacyError('DirectoryRequired')

    def path(self, *parts):
        candidate = self.root.joinpath(*parts).absolute()
        if not candidate.is_relative_to(self.root):
            raise PrivacyError('OutsideRoot')
        # Check lexical components too: resolving a symlink back into the root is unsafe.
        for parent in (candidate, *candidate.parents):
            if parent == self.root:
                break
            if parent.is_symlink():
                raise PrivacyError('SymlinkPath')
        resolved = candidate.resolve()
        if not resolved.is_relative_to(self.root):
            raise PrivacyError('OutsideRoot')
        existing = resolved
        while not existing.exists():
            existing = existing.parent
        if existing.stat().st_dev != self.dev:
            raise PrivacyError('CrossDevicePath')
        return resolved

    def check_tree(self, path):
        path = self.path(path)
        for directory, dirs, files in os.walk(path, followlinks=False):
            for name in dirs + files:
                self.path(Path(directory) / name)
        return path

    def mkdir(self, *parts):
        path = self.path(*parts)
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        return self.path(path)

    def read_json(self, *parts, default=None):
        path = self.path(*parts)
        return json.loads(path.read_text()) if path.exists() else default

    @contextlib.contextmanager
    def create_file(self, path, *, binary=False):
        path = self.path(path)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'wb' if binary else 'w') as file:
            yield file
            file.flush()
            os.fsync(file.fileno())

    @contextlib.contextmanager
    def atomic_file(self, path, *, binary=False):
        path = self.path(path)
        temp = self.path(path.parent / f'.{path.name}-{secrets.token_hex(12)}.tmp')
        created = False
        try:
            with self.create_file(temp, binary=binary) as file:
                created = True
                yield file
            os.replace(temp, self.path(path))
        finally:
            if created:
                temp.unlink(missing_ok=True)

    def write_json(self, path, value):
        with self.atomic_file(path) as file:
            json.dump(value, file, separators=(',', ':'), allow_nan=False)

    def write_text(self, path, text):
        with self.atomic_file(path) as file:
            file.write(text)

    def write_rows(self, name, rows):
        self.mkdir('ledger')
        with self.atomic_file(self.path('ledger', name)) as file:
            for row in rows:
                file.write(json.dumps(row, separators=(',', ':'), allow_nan=False) + '\n')

    def rows(self, name):
        path = self.path('ledger', name)
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]

    def append_row(self, name, row):
        self.write_rows(name, self.rows(name) + [row])

    def startup(self):
        temp = self.mkdir('.tmp')
        os.environ['TMPDIR'] = str(temp)
        tempfile.tempdir = str(temp)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if sys.platform == 'linux':
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE
                raise PrivacyError('DumpableGuardFailed')
        for name, leaf in {
            'HF_HOME': 'hf', 'HF_HUB_CACHE': 'hf/hub',
            'TRANSFORMERS_CACHE': 'hf/transformers', 'XDG_CACHE_HOME': 'cache',
            'TORCH_HOME': 'torch', 'OPENCV_DOWNLOAD_PATH': 'opencv',
            'MPLCONFIGDIR': 'matplotlib', 'PYTHONPYCACHEPREFIX': 'pycache',
        }.items():
            os.environ[name] = str(self.mkdir('.tmp', leaf))
        os.environ['OPENCV_LOG_LEVEL'] = 'SILENT'
        os.environ['PYTORCH_ENABLE_MPS_FALLBACK'] = '1'
        os.environ['HF_HUB_OFFLINE'] = '1'
        os.environ['TRANSFORMERS_OFFLINE'] = '1'
        os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'


@contextlib.contextmanager
def offline():
    """No outbound sockets, including loopback; review may only bind/listen/accept."""
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'

    def refuse(*args, **kwargs):
        raise PrivacyError('NetworkDisabled')

    def local_only(original):
        # Unix-domain sockets are local IPC (PyTorch DataLoader workers share tensors through them), not network.
        def guarded(self, *args, **kwargs):
            if getattr(socket, 'AF_UNIX', None) is not None and self.family == socket.AF_UNIX:
                return original(self, *args, **kwargs)
            raise PrivacyError('NetworkDisabled')
        return guarded

    with contextlib.ExitStack() as stack:
        for target in (
            'socket.create_connection', 'socket.getaddrinfo', 'socket.gethostbyname',
            'socket.gethostbyname_ex', 'socket.gethostbyaddr',
        ):
            stack.enter_context(patch(target, refuse))
        for name in ('connect', 'connect_ex', 'sendto'):
            stack.enter_context(patch.object(socket.socket, name, local_only(getattr(socket.socket, name))))
        yield


@contextlib.contextmanager
def pipeline_lock(private):
    """Serialize mutations and review startup/forget across processes on Linux and Mac."""
    import fcntl

    path = private.path('.pipeline.lock')
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        fd = os.open(private.path(path), os.O_WRONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'w') as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError('PipelineBusy') from error
        try:
            yield
        finally:
            fcntl.flock(file, fcntl.LOCK_UN)


def clear_review_lock(private, target):
    """Caller holds the pipeline lock. A malformed or inaccessible PID fails closed."""
    path = private.path(target / '.review.lock')
    if not path.exists():
        return
    try:
        pid = int(path.read_text().strip())
        if pid <= 0:
            raise ValueError('InvalidPid')
        os.kill(pid, 0)
    except ProcessLookupError:
        private.path(target / '.review-token').unlink(missing_ok=True)
        path.unlink()
        return
    except (ValueError, OSError) as error:
        raise ValueError('ReviewLocked') from error
    raise ValueError('ReviewLocked')
