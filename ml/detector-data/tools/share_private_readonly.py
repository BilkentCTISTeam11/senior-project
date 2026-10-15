#!/usr/bin/env python3
"""Owner-run Linux ACL maintenance. Never opens regular dataset files for reading.

Runtime output is numeric JSON only. --help describes error codes and operation.
There is deliberately no production test-mode or root/identity bypass.
"""

import argparse
import contextlib
import ctypes
import fcntl
import json
import os
from pathlib import Path
import pwd
import secrets
import stat
import sys
import time


ROOT = Path('/home/ulas/renoda-veri')
HOME = ROOT.parent
STATE = Path('/home/ulas/.utku-read-access')
OWNER, RECIPIENT = 1000, 1002
USER_OBJ, USER, GROUP_OBJ, GROUP, MASK, OTHER = 1, 2, 4, 8, 16, 32
ACCESS, DEFAULT = 0x8000, 0x4000


class Refused(Exception):
    def __init__(self, code):
        self.code = code


class Unmounted(Refused):
    def __init__(self):
        super().__init__(3)


def canonical(entries):
    return sorted([list(e) for e in entries], key=lambda e: (e[0], e[1] or 0))


def grant(entries, uid, permissions):
    """Expand the mask only after removing previously masked unrelated rights."""
    old = {(tag, who): bits for tag, who, bits in entries}
    # A basic ACL's group mode bits are GROUP_OBJ, not an implicit rwx mask.
    mask = old.get((MASK, None), old[GROUP_OBJ, None])
    for key in old:
        if key[0] in (GROUP_OBJ, USER, GROUP):
            old[key] &= mask
    old[USER, uid] = permissions  # Removes existing target write/execute on files.
    old[MASK, None] = mask | permissions
    return canonical((tag, who, bits) for (tag, who), bits in old.items())


def default_template(access):
    # With no prior default, do not introduce inheritance for unrelated users.
    owner = next(bits for tag, _, bits in access if tag == USER_OBJ)
    return [[USER_OBJ, None, owner], [GROUP_OBJ, None, 0], [OTHER, None, 0]]


class ACL:
    def __init__(self):
        self.lib = ctypes.CDLL('libacl.so.1', use_errno=True)
        ptr, integer, text = ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p
        bindings = {
            'acl_get_file': ([text, integer], ptr),
            'acl_get_entry': ([ptr, integer, ctypes.POINTER(ptr)], integer),
            'acl_get_tag_type': ([ptr, ctypes.POINTER(integer)], integer),
            'acl_get_qualifier': ([ptr], ptr),
            'acl_get_permset': ([ptr, ctypes.POINTER(ptr)], integer),
            'acl_get_perm': ([ptr, integer], integer),
            'acl_from_text': ([text], ptr), 'acl_valid': ([ptr], integer),
            'acl_set_file': ([text, integer, ptr], integer),
            'acl_delete_def_file': ([text], integer), 'acl_free': ([ptr], integer),
        }
        for name, (args, result) in bindings.items():
            fn = getattr(self.lib, name)
            fn.argtypes, fn.restype = args, result

    @staticmethod
    def path(fd):
        return f'/proc/self/fd/{fd}'.encode('ascii')

    def read(self, fd, kind):
        acl = self.lib.acl_get_file(self.path(fd), kind)
        if not acl:
            raise Refused(4)
        try:
            result, entry, first = [], ctypes.c_void_p(), True
            while True:
                found = self.lib.acl_get_entry(acl, 0 if first else 1, ctypes.byref(entry))
                first = False
                if found == 0:
                    return canonical(result)
                if found != 1:
                    raise Refused(4)
                tag, perms = ctypes.c_int(), ctypes.c_void_p()
                if self.lib.acl_get_tag_type(entry, ctypes.byref(tag)) or self.lib.acl_get_permset(entry, ctypes.byref(perms)):
                    raise Refused(4)
                who = None
                if tag.value in (USER, GROUP):
                    qualifier = self.lib.acl_get_qualifier(entry)
                    if not qualifier:
                        raise Refused(4)
                    try:
                        who = ctypes.cast(qualifier, ctypes.POINTER(ctypes.c_uint)).contents.value
                    finally:
                        self.lib.acl_free(qualifier)
                bits = 0
                for bit in (4, 2, 1):
                    present = self.lib.acl_get_perm(perms, bit)
                    if present not in (0, 1):
                        raise Refused(4)
                    bits |= bit if present else 0
                result.append([tag.value, who, bits])
        finally:
            self.lib.acl_free(acl)

    def write(self, fd, kind, entries):
        if not entries and kind == DEFAULT:
            if self.lib.acl_delete_def_file(self.path(fd)):
                raise Refused(4)
            return
        tags = {USER_OBJ: 'u', USER: 'u', GROUP_OBJ: 'g', GROUP: 'g', MASK: 'm', OTHER: 'o'}
        lines = []
        for tag, who, bits in entries:
            perms = ''.join(char if bits & bit else '-' for char, bit in zip('rwx', (4, 2, 1)))
            lines.append(f'{tags[tag]}:{who if who is not None else ""}:{perms}')
        acl = self.lib.acl_from_text(','.join(lines).encode('ascii'))
        if not acl:
            raise Refused(4)
        try:
            if self.lib.acl_valid(acl) or self.lib.acl_set_file(self.path(fd), kind, acl):
                raise Refused(4)
        finally:
            self.lib.acl_free(acl)


def identity(fd):
    s = os.fstat(fd)
    return s.st_dev, s.st_ino, s.st_uid, stat.S_IFMT(s.st_mode)


def mount_id(fd):
    with open(f'/proc/self/fdinfo/{fd}', encoding='ascii') as file:
        for line in file:
            if line.startswith('mnt_id:'):
                return int(line.split()[1])
    raise Refused(3)


def path_flags():
    return os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC


@contextlib.contextmanager
def absolute_directory(path, create=False):
    if not path.is_absolute() or any(p in ('.', '..') for p in path.parts):
        raise Refused(2)
    with contextlib.ExitStack() as stack:
        fd = os.open('/', path_flags() | os.O_DIRECTORY)
        stack.callback(os.close, fd)
        for part in path.parts[1:]:
            if create:
                try:
                    os.mkdir(part, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            fd = os.open(part, path_flags() | os.O_DIRECTORY, dir_fd=fd)
            stack.callback(os.close, fd)
            s = os.fstat(fd)
            if s.st_uid not in (0, os.getuid()) or s.st_mode & 0o022:
                raise Refused(2)
        yield fd


def check_links(links):
    for parent, name, fd in links:
        current = os.open(name, path_flags(), dir_fd=parent)
        try:
            if identity(current) != identity(fd) or mount_id(current) != mount_id(fd):
                raise Refused(6)
        finally:
            os.close(current)


class Mount:
    def __init__(self, root):
        self.root, self.uuid = root, None

    def check(self, fd):
        with absolute_directory(self.root) as active:
            if identity(active) != identity(fd) or mount_id(active) != mount_id(fd):
                raise Unmounted()
        s = os.fstat(fd)
        with open('/proc/self/mountinfo', encoding='utf-8') as file:
            rows = [line.split() for line in file]
        rows = [row for row in rows if int(row[0]) == mount_id(fd) and row[4] == str(self.root)]
        if not rows:
            raise Unmounted()
        row = rows[0]
        if row[2] != f'{os.major(s.st_dev)}:{os.minor(s.st_dev)}' or row[3] != '/' or row[row.index('-') + 1] != 'ext4':
            raise Refused(3)
        dm = Path('/sys/dev/block') / row[2] / 'dm'
        uuid = (dm / 'uuid').read_text(encoding='ascii').strip()
        if (dm / 'name').read_text(encoding='ascii').strip() != 'renoda-veri' or not uuid.startswith('CRYPT-LUKS') or not uuid.endswith('-renoda-veri'):
            raise Refused(3)
        if self.uuid is not None and self.uuid != uuid:
            raise Refused(3)
        self.uuid = uuid
        return mount_id(fd)


def private_file(fd):
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077 or s.st_nlink != 1:
        raise Refused(5)


class Journal:
    def __init__(self, directory, uuid):
        self.directory, self.uuid = directory, uuid

    def load(self, fd):
        dev, ino, uid, _ = identity(fd)
        name = f'{dev}-{ino}.json'
        header = {'device': dev, 'inode': ino, 'owner': uid, 'uuid': self.uuid}
        try:
            saved = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=self.directory)
        except FileNotFoundError:
            return name, dict(header)
        with os.fdopen(saved, encoding='ascii') as file:
            private_file(file.fileno())
            if os.fstat(file.fileno()).st_size > 100_000:
                raise Refused(5)
            record = json.load(file)
        if any(record.get(key) != value for key, value in header.items()):
            raise Refused(5)
        return name, record

    def store(self, name, record):
        temp = 'pending-' + secrets.token_hex(12)
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=self.directory)
        try:
            with os.fdopen(fd, 'w', encoding='ascii') as file:
                json.dump(record, file, separators=(',', ':'))
                file.flush()
                os.fsync(file.fileno())
            os.replace(temp, name, src_dir_fd=self.directory, dst_dir_fd=self.directory)
            os.fsync(self.directory)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(temp, dir_fd=self.directory)


class Pass:
    def __init__(self, acl, journal, guard, root_fd, uid=RECIPIENT, owner=OWNER, restore=False):
        self.acl, self.journal, self.guard, self.root_fd = acl, journal, guard, root_fd
        self.uid, self.owner, self.restore = uid, owner, restore
        self.mount = guard.check(root_fd)
        self.counts = dict(scanned=0, changed=0, skipped=0, conflicts=0, waiting=0, errors=0)

    def update(self, fd, kind, desired, links):
        current = self.acl.read(fd, kind)
        name, record = self.journal.load(fd)
        key = str(kind)
        previous = record.get(key)
        if self.restore:
            if not previous:
                return
            if previous.get('conflict') or current != previous['last']:
                self.counts['conflicts'] += 1
                return
            desired = previous['original']
        if current == desired:
            return
        before = identity(fd)
        if not self.restore:
            record[key] = {
                'original': previous['original'] if previous else current,
                'last': desired,
                'conflict': bool(previous and (previous.get('conflict') or current != previous['last'])),
            }
            # Write ahead: interruption must not create an untracked grant.
            self.journal.store(name, record)
        self.guard.check(self.root_fd)
        check_links(links)
        if self.acl.read(fd, kind) != current:
            raise Refused(6)
        s = os.fstat(fd)
        if identity(fd) != before or before[2] != self.owner or (stat.S_ISREG(s.st_mode) and s.st_nlink != 1):
            raise Refused(6)
        self.acl.write(fd, kind, desired)
        if self.acl.read(fd, kind) != desired:
            raise Refused(4)
        self.counts['changed'] += 1

    def visit(self, fd, links, home=False):
        s = os.fstat(fd)
        directory = stat.S_ISDIR(s.st_mode)
        if s.st_uid != self.owner or (not directory and (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1)) or (not home and (s.st_dev != os.fstat(self.root_fd).st_dev or mount_id(fd) != self.mount)):
            self.counts['skipped'] += 1
            return
        self.counts['scanned'] += 1
        access = self.acl.read(fd, ACCESS)
        self.update(fd, ACCESS, grant(access, self.uid, 1 if home else 5 if directory else 4), links)
        if directory and not home:
            default = self.acl.read(fd, DEFAULT)
            self.update(fd, DEFAULT, grant(default or default_template(access), self.uid, 5), links)
            # O_PATH cannot list; this descriptor can enumerate directories only.
            listing = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NOATIME | os.O_CLOEXEC, dir_fd=fd)
            try:
                if identity(listing) != identity(fd) or mount_id(listing) != mount_id(fd):
                    raise Refused(6)
                check_links(links)
                for name in os.listdir(listing):
                    try:
                        child = os.open(name, path_flags(), dir_fd=fd)
                    except FileNotFoundError:
                        self.counts['skipped'] += 1
                        continue
                    try:
                        self.visit(child, links + [(fd, name, child)])
                    finally:
                        os.close(child)
            finally:
                os.close(listing)


@contextlib.contextmanager
def singleton(directory):
    # The state/listing descriptor is directory-only, never a dataset file.
    fd = os.open('helper.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=directory)
    try:
        private_file(fd)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Refused(7) from None
        yield
    finally:
        os.close(fd)


def run_pass(acl, directory, mount, restore=False):
    try:
        with absolute_directory(HOME) as home:
            if os.fstat(home).st_uid != OWNER:
                raise Refused(2)
            try:
                root = os.open(ROOT.name, path_flags() | os.O_DIRECTORY, dir_fd=home)
            except FileNotFoundError:
                raise Unmounted() from None
            try:
                mount.check(root)
                if os.fstat(root).st_uid != OWNER:
                    raise Refused(2)
                journal = Journal(directory, mount.uuid)
                work = Pass(acl, journal, mount, root, restore=restore)
                work.visit(home, [], home=True)
                work.visit(root, [(home, ROOT.name, root)])
                mount.check(root)
                return work.counts
            finally:
                os.close(root)
    except Unmounted:
        raise


def emit(**counts):
    print(json.dumps(counts, separators=(',', ':')), flush=True)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        emit(errors=1, code=2)
        raise SystemExit(2)


def main(argv=None):
    parser = Parser(description=__doc__, epilog='Codes: 2 identity/path; 3 mount; 4 ACL; 5 state; 6 concurrent change; 7 already running; 8 IO/platform. Restore skips changed ACLs. Watch polls every 10 seconds. Filesystem read-only only: shared review tokens still permit labelling.')
    parser.add_argument('--root', required=True, help='Must be /home/ulas/renoda-veri')
    parser.add_argument('--user', required=True, help='Must be utku (uid 1002); run as ulas (uid 1000)')
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--watch', action='store_true')
    modes.add_argument('--restore', action='store_true', help='Conditionally restore recorded original ACLs')
    args = parser.parse_args(argv)
    try:
        if sys.platform != 'linux':
            raise Refused(8)
        owner, target = pwd.getpwnam('ulas'), pwd.getpwnam('utku')
        if args.root != str(ROOT) or args.user != 'utku' or os.getuid() != OWNER or os.geteuid() != OWNER or owner.pw_uid != OWNER or owner.pw_dir != str(HOME) or target.pw_uid != RECIPIENT:
            raise Refused(2)
        acl, mount = ACL(), Mount(ROOT)
        with absolute_directory(STATE, create=True) as state_path:
            s = os.fstat(state_path)
            if s.st_uid != OWNER or stat.S_IMODE(s.st_mode) != 0o700:
                raise Refused(5)
            directory = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=state_path)
            try:
                with singleton(directory):
                    while True:
                        try:
                            emit(**run_pass(acl, directory, mount, args.restore))
                        except Unmounted:
                            if not args.watch:
                                raise
                            emit(waiting=1, errors=0)
                        except (FileNotFoundError, Refused) as error:
                            if not args.watch or (isinstance(error, Refused) and error.code != 6):
                                raise
                            emit(retry=1, errors=0)
                        if not args.watch:
                            break
                        time.sleep(10)
            finally:
                os.close(directory)
        return 0
    except Refused as error:
        emit(errors=1, code=error.code)
        return error.code
    except Exception:
        emit(errors=1, code=8)
        return 8
    except KeyboardInterrupt:
        return 0


if __name__ == '__main__':
    sys.exit(main())
