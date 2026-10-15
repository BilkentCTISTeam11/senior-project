"""Disposable synthetic metadata/ACL tests; never uses the authorized data root."""

import contextlib
import copy
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import mock_open, patch


SPEC = importlib.util.spec_from_file_location(
    'share_private_readonly', Path(__file__).parents[1] / 'tools/share_private_readonly.py')
helper = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(helper)
UO, U, GO, G, M, O = 1, 2, 4, 8, 16, 32
BASE = [[UO, None, 6], [GO, None, 0], [O, None, 0]]
TARGET = 31415


def effective(entries):
    mask = next((bits for tag, _, bits in entries if tag == M), 7)
    return {(tag, who): bits & mask if tag in (U, GO, G) else bits
            for tag, who, bits in entries if tag != M}


class TransformTests(unittest.TestCase):
    def test_mask_expansion_preserves_every_unrelated_effective_right(self):
        for mask in range(8):
            for bits in range(8):
                entries = [[UO, None, 7], [U, 27182, bits], [U, TARGET, 7],
                           [GO, None, bits], [G, 27182, bits], [M, None, mask], [O, None, 5]]
                for desired in (1, 4, 5):
                    updated = helper.grant(entries, TARGET, desired)
                    rights = effective(updated)
                    self.assertEqual(rights[U, TARGET], desired)
                    self.assertFalse(rights[U, TARGET] & 2)
                    for key, value in effective(entries).items():
                        if key != (U, TARGET):
                            self.assertEqual(rights[key], value)
                    self.assertEqual(helper.grant(updated, TARGET, desired), updated)

    def test_basic_acl_and_home_traverse_only(self):
        updated = helper.grant(BASE, TARGET, 1)
        self.assertEqual(effective(updated)[U, TARGET], 1)
        self.assertEqual(effective(updated)[UO, None], 6)
        self.assertEqual(effective(updated)[O, None], 0)

    def test_basic_acl_mask_only_unions_existing_group_and_target_rights(self):
        for group in range(8):
            original = [[UO, None, 7], [GO, None, group], [O, None, 0]]
            for desired in (1, 4, 5):
                updated = helper.grant(original, TARGET, desired)
                self.assertEqual(next(bits for tag, _, bits in updated if tag == M), group | desired)
                rights = effective(updated)
                self.assertEqual(rights[GO, None], group)
                self.assertEqual(rights[U, TARGET], desired)
                self.assertEqual(helper.grant(updated, TARGET, desired), updated)

    def test_absent_default_does_not_inherit_unrelated_named_rights(self):
        access = BASE + [[U, 27182, 7], [M, None, 7]]
        template = helper.default_template(access)
        self.assertEqual(template, BASE)
        default = helper.grant(template, TARGET, 5)
        self.assertEqual(effective(default)[GO, None], 0)
        self.assertNotIn((U, 27182), effective(default))


class FakeACL:
    def __init__(self):
        self.current = copy.deepcopy(BASE)
        self.writes = []

    def read(self, fd, kind):
        return copy.deepcopy(self.current)

    def write(self, fd, kind, entries):
        self.writes.append(copy.deepcopy(entries))
        self.current = copy.deepcopy(entries)


class MemoryJournal:
    def __init__(self):
        self.record, self.stores = {}, 0

    def load(self, fd):
        return 'synthetic', copy.deepcopy(self.record)

    def store(self, name, record):
        self.stores += 1
        self.record = copy.deepcopy(record)


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.file = tempfile.NamedTemporaryFile()
        self.addCleanup(self.file.close)
        self.fd = self.file.fileno()
        self.acl, self.journal = FakeACL(), MemoryJournal()
        self.guard = SimpleNamespace(check=lambda fd: 42)
        self.work = helper.Pass(self.acl, self.journal, self.guard, self.fd,
                                uid=TARGET, owner=os.getuid())
        self.desired = helper.grant(BASE, TARGET, 4)

    def apply(self):
        self.work.update(self.fd, helper.ACCESS, self.desired, [])

    def test_write_ahead_and_idempotence(self):
        self.acl.write = lambda fd, kind, entries: self.assertEqual(
            self.journal.record[str(kind)]['last'], entries)
        with self.assertRaises(helper.Refused):  # Stub never changes the ACL.
            self.apply()
        self.acl = FakeACL()
        self.work.acl = self.acl
        self.apply()
        self.assertEqual(self.journal.record[str(helper.ACCESS)]['original'], BASE)
        stores = self.journal.stores
        self.apply()
        self.assertEqual(len(self.acl.writes), 1)
        self.assertEqual(self.journal.stores, stores)

    def test_restore_only_exact_last_and_preserve_later_changes(self):
        self.apply()
        self.work.restore = True
        self.acl.current[0][2] = 7
        self.apply()
        self.assertEqual(self.work.counts['conflicts'], 1)
        self.assertEqual(len(self.acl.writes), 1)
        self.acl.current = copy.deepcopy(self.desired)
        self.apply()
        self.assertEqual(self.acl.current, BASE)

    def test_repair_after_external_change_keeps_original_and_marks_restore_conflict(self):
        self.apply()
        self.acl.current[0][2] = 7
        self.apply()
        record = self.journal.record[str(helper.ACCESS)]
        self.assertEqual(record['original'], BASE)
        self.assertTrue(record['conflict'])
        self.work.restore = True
        self.apply()
        self.assertEqual(self.acl.current, self.desired)
        self.assertEqual(self.work.counts['conflicts'], 1)

    def test_mount_change_aborts_before_acl_mutation(self):
        def refuse(fd):
            raise helper.Unmounted()
        self.guard.check = refuse
        with self.assertRaises(helper.Unmounted):
            self.apply()
        self.assertEqual(self.acl.writes, [])

    def test_owner_mismatch_aborts_before_acl_mutation(self):
        self.work.owner = os.getuid() + 1
        with self.assertRaises(helper.Refused):
            self.apply()
        self.assertEqual(self.acl.writes, [])

    def test_acl_drift_aborts_before_mutation(self):
        read = self.acl.read
        calls = []
        def drift(fd, kind):
            calls.append(1)
            result = read(fd, kind)
            if len(calls) == 2:
                result[0][2] = 7
            return result
        self.acl.read = drift
        with self.assertRaises(helper.Refused):
            self.apply()
        self.assertEqual(self.acl.writes, [])


class MountTests(unittest.TestCase):
    def check(self, *, filesystem='ext4', name='renoda-veri', uuid='CRYPT-LUKS2-synthetic-renoda-veri', mounted=True):
        @contextlib.contextmanager
        def directory(path):
            yield 123
        dev = os.makedev(7, 2)
        device = f'{os.major(dev)}:{os.minor(dev)}'
        info = f'42 10 {device} / {helper.ROOT if mounted else "/elsewhere"} rw - {filesystem} /dev/dm-0 rw\n'
        with patch.object(helper, 'absolute_directory', directory), patch.object(
            helper, 'identity', return_value=(dev, 1, helper.OWNER, stat.S_IFDIR)
        ), patch.object(helper, 'mount_id', return_value=42), patch.object(
            helper.os, 'fstat', return_value=SimpleNamespace(st_dev=dev)
        ), patch('builtins.open', mock_open(read_data=info)), patch.object(
            Path, 'read_text', side_effect=[uuid, name]
        ):
            return helper.Mount(helper.ROOT).check(123)

    def test_expected_ext4_luks_identity(self):
        self.assertEqual(self.check(), 42)

    def test_underlying_unmounted_directory_refused(self):
        with self.assertRaises(helper.Unmounted):
            self.check(mounted=False)

    def test_wrong_filesystem_device_name_or_uuid_refused(self):
        for values in ({'filesystem': 'tmpfs'}, {'name': 'other'}, {'uuid': 'plain'},
                       {'uuid': 'CRYPT-LUKS2-synthetic-other'}):
            with self.subTest(values=values), self.assertRaises(helper.Refused):
                self.check(**values)


class CLITests(unittest.TestCase):
    def test_non_linux_fails_closed_numeric_only(self):
        output = io.StringIO()
        with patch.object(helper.sys, 'platform', 'darwin'), contextlib.redirect_stdout(output):
            self.assertEqual(helper.main(['--root', str(helper.ROOT), '--user', 'utku']), 8)
        self.assertEqual(json.loads(output.getvalue()), {'errors': 1, 'code': 8})

    def test_watch_retries_replacements_and_waits_for_remount(self):
        @contextlib.contextmanager
        def directory(*args, **kwargs):
            yield 123
        output = io.StringIO()
        owner = SimpleNamespace(pw_uid=1000, pw_dir='/home/ulas')
        target = SimpleNamespace(pw_uid=1002)
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(helper.sys, 'platform', 'linux'))
            stack.enter_context(patch.object(helper.pwd, 'getpwnam', side_effect=[owner, target]))
            stack.enter_context(patch.object(helper.os, 'getuid', return_value=1000))
            stack.enter_context(patch.object(helper.os, 'geteuid', return_value=1000))
            stack.enter_context(patch.object(helper, 'ACL'))
            stack.enter_context(patch.object(helper, 'Mount'))
            stack.enter_context(patch.object(helper, 'absolute_directory', directory))
            stack.enter_context(patch.object(helper, 'singleton', directory))
            stack.enter_context(patch.object(helper.os, 'fstat', return_value=SimpleNamespace(st_uid=1000, st_mode=stat.S_IFDIR | 0o700)))
            stack.enter_context(patch.object(helper.os, 'open', return_value=456))
            stack.enter_context(patch.object(helper.os, 'close'))
            passes = stack.enter_context(patch.object(helper, 'run_pass', side_effect=[
                FileNotFoundError(), helper.Refused(6), helper.Unmounted(), {'changed': 2, 'errors': 0}]))
            stack.enter_context(patch.object(helper.time, 'sleep', side_effect=[None, None, None, KeyboardInterrupt()]))
            stack.enter_context(contextlib.redirect_stdout(output))
            self.assertEqual(helper.main(['--root', str(helper.ROOT), '--user', 'utku', '--watch']), 0)
        self.assertEqual(passes.call_count, 4)
        self.assertEqual([json.loads(line) for line in output.getvalue().splitlines()], [
            {'retry': 1, 'errors': 0}, {'retry': 1, 'errors': 0},
            {'waiting': 1, 'errors': 0}, {'changed': 2, 'errors': 0}])

    def test_singleton_and_owner_only_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
            try:
                with helper.singleton(fd), self.assertRaises(helper.Refused) as error:
                    with helper.singleton(fd):
                        self.fail('second singleton acquired')
                self.assertEqual(error.exception.code, 7)
                os.chmod(Path(directory) / 'helper.lock', 0o644)
                with self.assertRaises(helper.Refused):
                    with helper.singleton(fd):
                        self.fail('unsafe lock accepted')
            finally:
                os.close(fd)


@unittest.skipUnless(sys.platform == 'linux', 'Linux O_PATH/libacl required; run on synthetic Linux fixtures before deployment')
class LinuxACLTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root = self.base / 'data'
        self.root.mkdir(mode=0o700)
        self.state = self.base / 'state'
        self.state.mkdir(mode=0o700)
        self.file = self.root / 'synthetic'
        self.file.write_bytes(b'synthetic only')
        self.file.chmod(0o600)
        self.acl = helper.ACL()
        self.root_fd = os.open(self.root, helper.path_flags() | os.O_DIRECTORY)
        self.state_fd = os.open(self.state, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.root_fd)
        self.addCleanup(os.close, self.state_fd)
        self.guard = SimpleNamespace(uuid='synthetic', check=lambda fd: helper.mount_id(self.root_fd))

    def run_pass(self, restore=False):
        work = helper.Pass(self.acl, helper.Journal(self.state_fd, 'synthetic'), self.guard,
                           self.root_fd, uid=TARGET, owner=os.getuid(), restore=restore)
        work.visit(self.root_fd, [])
        return work.counts

    def read(self, path, kind=helper.ACCESS):
        fd = os.open(path, helper.path_flags())
        try:
            return self.acl.read(fd, kind)
        finally:
            os.close(fd)

    def test_file_directory_default_no_write_and_idempotent_timestamps(self):
        self.run_pass()
        self.assertEqual(effective(self.read(self.file))[U, TARGET], 4)
        self.assertEqual(effective(self.read(self.root))[U, TARGET], 5)
        self.assertEqual(effective(self.read(self.root, helper.DEFAULT))[U, TARGET], 5)
        before = [(p.stat().st_ctime_ns, p.stat().st_atime_ns) for p in (self.root, self.file)]
        state_before = {p.name: p.stat().st_mtime_ns for p in self.state.iterdir()}
        self.assertEqual(self.run_pass()['changed'], 0)
        self.assertEqual([(p.stat().st_ctime_ns, p.stat().st_atime_ns) for p in (self.root, self.file)], before)
        self.assertEqual({p.name: p.stat().st_mtime_ns for p in self.state.iterdir()}, state_before)

    def test_basic_directory_grant_remains_acceptable_to_absolute_directory(self):
        real_open = os.open
        for name, mode, desired in [('owner-only', 0o700, 5), ('home-like', 0o750, 1)]:
            with self.subTest(name=name):
                directory = self.base / name
                directory.mkdir(mode=mode)
                directory.chmod(mode)
                fd = real_open(directory, helper.path_flags() | os.O_DIRECTORY)
                try:
                    original = self.acl.read(fd, helper.ACCESS)
                    self.assertFalse(any(tag == M for tag, _, _ in original))
                    self.acl.write(fd, helper.ACCESS, helper.grant(original, TARGET, desired))
                    self.assertFalse(os.fstat(fd).st_mode & 0o022)
                    self.assertEqual(effective(self.acl.read(fd, helper.ACCESS))[GO, None],
                                     effective(original)[GO, None])

                    # Replace only the safe '/' ancestor with our private fixture.
                    # The granted directory and its real fstat validation are unmocked;
                    # no /tmp (1777) exemption is added to production validation.
                    def synthetic_ancestor(path, flags, *args, **kwargs):
                        if path == '/' and 'dir_fd' not in kwargs:
                            return real_open(self.base, flags, *args, **kwargs)
                        return real_open(path, flags, *args, **kwargs)
                    with patch.object(helper.os, 'open', side_effect=synthetic_ancestor):
                        for _ in range(2):
                            with helper.absolute_directory(Path('/') / name) as checked:
                                self.assertEqual(helper.identity(checked), helper.identity(fd))
                finally:
                    os.close(fd)

    def test_existing_target_write_and_unrelated_masked_access_and_default(self):
        entries = [[UO, None, 7], [U, TARGET, 7], [U, 27182, 7],
                   [GO, None, 7], [G, 27182, 7], [M, None, 2], [O, None, 0]]
        self.acl.write(self.root_fd, helper.ACCESS, entries)
        self.acl.write(self.root_fd, helper.DEFAULT, entries)
        self.run_pass()
        for kind in (helper.ACCESS, helper.DEFAULT):
            after = effective(self.read(self.root, kind))
            self.assertEqual(after[U, TARGET], 5)
            for key, value in effective(entries).items():
                if key != (U, TARGET):
                    self.assertEqual(after[key], value)

    def test_symlink_special_hardlink_and_mount_crossing_skipped(self):
        outside = self.base / 'outside'
        outside.write_bytes(b'synthetic outside')
        outside.chmod(0o600)
        (self.root / 'escape').symlink_to(outside)
        os.mkfifo(self.root / 'fifo', 0o600)
        os.link(outside, self.root / 'hardlink')
        mounted = self.root / 'mock-mount'
        mounted.mkdir()
        real_id = helper.mount_id
        def mount_id(fd):
            return real_id(fd) + 1 if os.fstat(fd).st_ino == mounted.stat().st_ino else real_id(fd)
        before = outside.stat().st_ctime_ns
        with patch.object(helper, 'mount_id', side_effect=mount_id):
            self.assertEqual(self.run_pass()['skipped'], 4)
        self.assertEqual(outside.stat().st_ctime_ns, before)
        self.assertNotIn((U, TARGET), effective(self.read(outside)))

    def test_atomic_replacement_mode600_and_new_mode700_directory_repaired(self):
        self.run_pass()
        replacement = self.base / 'replacement'
        replacement.write_bytes(b'new synthetic inode')
        replacement.chmod(0o600)
        os.replace(replacement, self.file)
        child = self.root / 'new-directory'
        child.mkdir(mode=0o700)
        self.assertNotEqual(effective(self.read(child)).get((U, TARGET), 0), 5)
        self.run_pass()
        self.assertEqual(effective(self.read(self.file))[U, TARGET], 4)
        self.assertEqual(effective(self.read(child))[U, TARGET], 5)

    def test_restore_original_and_remove_added_default(self):
        original = self.read(self.file)
        self.run_pass()
        self.run_pass(restore=True)
        self.assertEqual(self.read(self.file), original)
        self.assertEqual(self.read(self.root, helper.DEFAULT), [])

    def test_regular_files_only_opened_opath_directory_enumeration_noatime(self):
        opened = []
        real_open = os.open
        def tracked(path, flags, *args, **kwargs):
            fd = real_open(path, flags, *args, **kwargs)
            opened.append((path, flags, os.fstat(fd).st_mode))
            return fd
        with patch.object(helper.os, 'open', side_effect=tracked):
            self.run_pass()
        for path, flags, mode in opened:
            if stat.S_ISREG(mode) and not str(path).endswith('.json') and not str(path).startswith('pending-'):
                self.assertTrue(flags & os.O_PATH)
            if stat.S_ISDIR(mode) and not flags & os.O_PATH:
                self.assertTrue(flags & os.O_DIRECTORY)
                self.assertTrue(flags & os.O_NOATIME)


if __name__ == '__main__':
    unittest.main()
