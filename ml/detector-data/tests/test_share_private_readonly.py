"""Disposable synthetic metadata/ACL tests; never uses the authorized data root."""

import contextlib
import copy
import errno
import importlib.util
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import mock_open, patch

SPEC = importlib.util.spec_from_file_location(
    'share_private_readonly', Path(__file__).parents[1] / 'tools/share_private_readonly.py')
helper = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(helper)
UO, U, GO, G, M, OTHER = 1, 2, 4, 8, 16, 32
BASE = [[UO, None, 6], [GO, None, 0], [OTHER, None, 0]]
TARGET = 31415
RETIRED = 27181


def effective(entries):
    mask = next((bits for tag, _, bits in entries if tag == M), 7)
    return {(tag, who): bits & mask if tag in (U, GO, G) else bits
            for tag, who, bits in entries if tag != M}


class TransformTests(unittest.TestCase):
    def test_mask_expansion_preserves_every_unrelated_effective_right(self):
        for mask in range(8):
            for bits in range(8):
                entries = [[UO, None, 7], [U, 27182, bits], [G, TARGET, 7],
                           [GO, None, bits], [G, 27182, bits], [M, None, mask], [OTHER, None, 5]]
                for desired in (1, 4, 5):
                    updated = helper.grant(entries, G, TARGET, desired)
                    rights = effective(updated)
                    self.assertEqual(rights[G, TARGET], desired)
                    self.assertFalse(rights[G, TARGET] & 2)
                    for key, value in effective(entries).items():
                        if key != (G, TARGET):
                            self.assertEqual(rights[key], value)
                    self.assertEqual(helper.grant(updated, G, TARGET, desired), updated)

    def test_basic_acl_and_home_traverse_only(self):
        updated = helper.grant(BASE, G, TARGET, 1)
        self.assertEqual(effective(updated)[G, TARGET], 1)
        self.assertEqual(effective(updated)[UO, None], 6)
        self.assertEqual(effective(updated)[OTHER, None], 0)

    def test_basic_acl_mask_only_unions_existing_group_and_target_rights(self):
        for group in range(8):
            original = [[UO, None, 7], [GO, None, group], [OTHER, None, 0]]
            for desired in (1, 4, 5):
                updated = helper.grant(original, G, TARGET, desired)
                self.assertEqual(next(bits for tag, _, bits in updated if tag == M), group | desired)
                rights = effective(updated)
                self.assertEqual(rights[GO, None], group)
                self.assertEqual(rights[G, TARGET], desired)
                self.assertEqual(helper.grant(updated, G, TARGET, desired), updated)

    def test_absent_default_does_not_inherit_unrelated_named_rights(self):
        access = BASE + [[U, 27182, 7], [M, None, 7]]
        template = helper.default_template(access)
        self.assertEqual(template, BASE)
        default = helper.grant(template, G, TARGET, 5)
        self.assertEqual(effective(default)[GO, None], 0)
        self.assertNotIn((U, 27182), effective(default))

    def test_tag_aware_grant_does_not_replace_same_id_named_user(self):
        entries = BASE + [[U, TARGET, 2], [M, None, 2]]
        after = helper.grant(entries, G, TARGET, 4)
        self.assertEqual(effective(after)[U, TARGET], 2)
        self.assertEqual(effective(after)[G, TARGET], 4)


class RetirementTransformTests(unittest.TestCase):
    def test_exact_bits_only_and_mask_unchanged(self):
        for desired in (1, 4, 5):
            for bits in range(8):
                with self.subTest(desired=desired, bits=bits):
                    original = helper.canonical(BASE + [[U, RETIRED, bits], [U, 27182, 7],
                        [G, TARGET, 5], [M, None, 5]])
                    result, outcome = helper.retire(original, RETIRED, TARGET, desired, user_groups={TARGET}, owning_gid=1000)
                    self.assertEqual(outcome, 'retired' if bits == desired else 'kept')
                    self.assertEqual([entry for entry in result if entry[0] == M], [[M, None, 5]])
                    self.assertIn([U, 27182, 7], result)
                    self.assertIn([G, TARGET, 5], result)
                    if bits == desired:
                        self.assertNotIn((U, RETIRED), effective(result))
                    else:
                        self.assertIn([U, RETIRED, bits], result)

    def test_group_and_mask_must_cover_all_retired_bits_without_gap(self):
        for group, mask in ((0, 7), (4, 7), (5, 4), (None, 7)):
            entries = BASE + [[U, RETIRED, 5], [M, None, mask]]
            if group is not None:
                entries.append([G, TARGET, group])
            with self.subTest(group=group, mask=mask):
                result, outcome = helper.retire(entries, RETIRED, TARGET, 5, user_groups={TARGET}, owning_gid=1000)
                self.assertEqual(outcome, 'kept_nogroup')
                self.assertEqual(result, helper.canonical(entries))

    def test_account_membership_must_include_team_for_no_gap(self):
        entries = BASE + [[U, RETIRED, 4], [G, TARGET, 4], [M, None, 4]]
        result, outcome = helper.retire(entries, RETIRED, TARGET, 4,
                                       user_groups={2000}, owning_gid=1000)
        self.assertEqual(outcome, 'kept_nogroup')
        self.assertEqual(result, helper.canonical(entries))

    def test_missing_target_is_noop_and_write_deny_or_inexact_read_stay(self):
        result, outcome = helper.retire(BASE, RETIRED, TARGET, 5, user_groups={TARGET}, owning_gid=1000)
        self.assertIsNone(outcome)
        self.assertEqual(result, helper.canonical(BASE))
        for bits in (0, 2, 4, 6, 7):
            entries = BASE + [[U, RETIRED, bits], [G, TARGET, 7], [M, None, 7]]
            result, outcome = helper.retire(entries, RETIRED, TARGET, 5, user_groups={TARGET}, owning_gid=1000)
            self.assertEqual(outcome, 'kept')
            self.assertIn([U, RETIRED, bits], result)

    def test_removing_overriding_user_cannot_expose_effective_group_write(self):
        for writable, group in ((GO, 1000), (G, 27182), (G, TARGET)):
            for member in (False, True):
                groups = {TARGET} | ({group} if member else set())
                entries = [[UO, None, 7], [U, RETIRED, 4],
                           [GO, None, 6 if writable == GO else 0],
                           [G, TARGET, 6 if group == TARGET else 4], [M, None, 6], [OTHER, None, 0]]
                if writable == G and group != TARGET:
                    entries.append([G, group, 6])
                with self.subTest(writable=writable, group=group, member=member):
                    result, outcome = helper.retire(entries, RETIRED, TARGET, 4,
                        user_groups=groups, owning_gid=1000)
                    expected = 'kept' if group in groups else 'retired'
                    self.assertEqual(outcome, expected)
                    if expected == 'kept':
                        self.assertEqual(result, helper.canonical(entries))
                    else:
                        self.assertNotIn((U, RETIRED), effective(result))

    def test_masked_group_write_and_owner_write_do_not_block_safe_retirement(self):
        for mask, extra in ((5, [[G, 27182, 6], [GO, None, 6]]),
                            (7, [[GO, None, 0]])):
            entries = [[UO, None, 7], [U, RETIRED, 4], [G, TARGET, 4],
                       [M, None, mask], [OTHER, None, 0], *extra]
            with self.subTest(mask=mask):
                result, outcome = helper.retire(entries, RETIRED, TARGET, 4,
                    user_groups={TARGET, 27182, 1000}, owning_gid=1000)
                self.assertEqual(outcome, 'retired')
                self.assertNotIn((U, RETIRED), effective(result))
                self.assertEqual([entry for entry in result if entry[0] == M], [[M, None, mask]])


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
                                gid=TARGET, owner=os.getuid())
        self.desired = helper.grant(BASE, G, TARGET, 4)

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

    def test_interrupted_write_retry_restores_original_without_false_conflict(self):
        for stage in ('grant', 'retire'):
            for code in (6, 4):
                with self.subTest(stage=stage, code=code):
                    acl, journal = FakeACL(), MemoryJournal()
                    original = helper.canonical(BASE + [[U, RETIRED, 4], [M, None, 4]])
                    acl.current = copy.deepcopy(original)
                    guard = SimpleNamespace(check=lambda fd: 42)
                    work = helper.Pass(acl, journal, guard, self.fd,
                                       gid=TARGET, owner=os.getuid())
                    desired = helper.grant(original, G, TARGET, 4)
                    if stage == 'retire':
                        work.update(self.fd, helper.ACCESS, desired, [])
                        desired, outcome = helper.retire(desired, RETIRED, TARGET, 4, user_groups={TARGET}, owning_gid=os.fstat(self.fd).st_gid)
                        self.assertEqual(outcome, 'retired')
                    before = copy.deepcopy(acl.current)
                    write = acl.write

                    def interrupt(*args):
                        raise helper.Refused(code)

                    # Both failures occur after the durable journal store and
                    # before any ACL mutation; the inode still has `from`.
                    if code == 6:
                        guard.check = interrupt
                    else:
                        acl.write = interrupt
                    with self.assertRaises(helper.Refused) as error:
                        work.update(self.fd, helper.ACCESS, desired, [])
                    self.assertEqual(error.exception.code, code)
                    self.assertEqual(acl.current, before)
                    record = journal.record[str(helper.ACCESS)]
                    self.assertEqual(record['from'], before)
                    self.assertEqual(record['last'], desired)
                    self.assertEqual(record['original'], original)
                    self.assertFalse(record['conflict'])
                    guard.check, acl.write = lambda fd: 42, write
                    work.update(self.fd, helper.ACCESS, desired, [])
                    self.assertEqual(acl.current, desired)
                    self.assertFalse(journal.record[str(helper.ACCESS)]['conflict'])
                    self.assertEqual(journal.record[str(helper.ACCESS)]['original'], original)
                    work.restore = True
                    work.update(self.fd, helper.ACCESS, desired, [])
                    self.assertEqual(acl.current, original)
                    self.assertEqual(work.counts['conflicts'], 0)
                    work.update(self.fd, helper.ACCESS, desired, [])
                    self.assertEqual(work.counts['conflicts'], 1)
                    self.assertEqual(acl.current, original)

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

    def test_grant_retire_journal_chain_restores_pre_migration_user_acl(self):
        original = helper.canonical(BASE + [[U, RETIRED, 4], [M, None, 4]])
        self.acl.current = copy.deepcopy(original)
        granted = helper.grant(original, G, TARGET, 4)
        self.work.update(self.fd, helper.ACCESS, granted, [])
        retired, outcome = helper.retire(granted, RETIRED, TARGET, 4, user_groups={TARGET}, owning_gid=os.fstat(self.fd).st_gid)
        self.assertEqual(outcome, 'retired')
        self.work.update(self.fd, helper.ACCESS, retired, [])
        record = self.journal.record[str(helper.ACCESS)]
        self.assertEqual(record['original'], original)
        self.assertEqual(record['last'], retired)
        self.assertFalse(record['conflict'])
        self.work.restore = True
        self.work.update(self.fd, helper.ACCESS, retired, [])
        self.assertEqual(self.acl.current, original)

    def test_retirement_chain_carries_prior_conflict_forward(self):
        original = helper.canonical(BASE + [[U, RETIRED, 4], [M, None, 4]])
        self.acl.current = copy.deepcopy(original)
        granted = helper.grant(original, G, TARGET, 4)
        self.work.update(self.fd, helper.ACCESS, granted, [])
        self.journal.record[str(helper.ACCESS)]['conflict'] = True
        retired, _ = helper.retire(granted, RETIRED, TARGET, 4, user_groups={TARGET}, owning_gid=os.fstat(self.fd).st_gid)
        self.work.update(self.fd, helper.ACCESS, retired, [])
        self.assertTrue(self.journal.record[str(helper.ACCESS)]['conflict'])
        self.work.restore = True
        self.work.update(self.fd, helper.ACCESS, retired, [])
        self.assertEqual(self.acl.current, retired)
        self.assertEqual(self.work.counts['conflicts'], 1)

    def test_file_visit_retirement_uses_same_journal_and_numeric_counters(self):
        original = helper.canonical(BASE + [[U, RETIRED, 4], [G, TARGET, 4], [M, None, 4]])
        self.acl.current = original
        work = helper.Pass(self.acl, self.journal, self.guard, self.fd,
                           gid=TARGET, owner=os.getuid(), retire_groups={RETIRED: {TARGET}})
        with patch.object(helper, 'mount_id', return_value=42):
            work.visit(self.fd, [])
        self.assertNotIn((U, RETIRED), effective(self.acl.current))
        self.assertEqual(work.counts['retired'], 1)
        self.assertEqual(set(work.counts), {'scanned', 'retired', 'kept', 'kept_nogroup',
                                           'skipped', 'conflicts', 'errors'})
        self.assertEqual(self.journal.record[str(helper.ACCESS)]['original'], original)

    def test_retire_snapshot_race_preserves_new_user_write_or_lost_group_coverage(self):
        for changed_tag, changed_id, bits in ((U, RETIRED, 6), (G, TARGET, 0), (M, None, 0)):
            with self.subTest(tag=changed_tag):
                acl, journal, reads = FakeACL(), MemoryJournal(), []
                acl.current = helper.canonical(BASE + [[U, RETIRED, 4], [G, TARGET, 4], [M, None, 4]])
                read = acl.read
                def drift(fd, kind):
                    reads.append(1)
                    if len(reads) == 2:
                        for entry in acl.current:
                            if entry[:2] == [changed_tag, changed_id]:
                                entry[2] = bits
                    return read(fd, kind)
                acl.read = drift
                work = helper.Pass(acl, journal, self.guard, self.fd,
                                   gid=TARGET, owner=os.getuid(), retire_groups={RETIRED: {TARGET}})
                with patch.object(helper, 'mount_id', return_value=42), self.assertRaises(helper.Refused) as error:
                    work.visit(self.fd, [])
                self.assertEqual(error.exception.code, 6)
                self.assertEqual(acl.writes, [])
                self.assertEqual(journal.stores, 0)
                self.assertIn([U, RETIRED, 6 if changed_tag == U else 4], acl.current)

    def test_distinct_uid_memberships_are_threaded_through_home_access_and_default_changes(self):
        owning_gid = os.fstat(self.fd).st_gid
        memberships = {RETIRED: {TARGET}, RETIRED + 1: {TARGET, owning_gid}}
        for case, kind, bits in (('home', helper.ACCESS, 1), ('file', helper.ACCESS, 4),
                                  ('directory-default', helper.DEFAULT, 5)):
            acl, journal = FakeACL(), MemoryJournal()
            acl.current = helper.canonical([[UO, None, 7], [GO, None, 7], [OTHER, None, 0],
                [U, RETIRED, bits], [U, RETIRED + 1, bits], [G, TARGET, bits], [M, None, 7]])
            work = helper.Pass(acl, journal, self.guard, self.fd, gid=TARGET,
                               owner=os.getuid(), retire_groups=memberships)
            with self.subTest(case=case), patch.object(helper, 'retire', wraps=helper.retire) as retired:
                work.change(self.fd, kind, acl.current, bits, [], owning_gid=owning_gid)
            self.assertEqual(retired.call_count, 2)
            for call in retired.call_args_list:
                self.assertEqual(call.args[-2], memberships[call.args[1]])
                self.assertEqual(call.args[-1], owning_gid)
            self.assertNotIn((U, RETIRED), effective(acl.current))
            self.assertIn((U, RETIRED + 1), effective(acl.current))
            self.assertEqual(work.counts['retired'], 1)
            self.assertEqual(work.counts['kept'], 1)

    def test_gid_race_before_snapshot_or_prewrite_never_mutates_acl(self):
        original_stat = os.fstat(self.fd)
        for stage in ('initial-update', 'prewrite'):
            with self.subTest(stage=stage):
                acl, journal, changed = FakeACL(), MemoryJournal(), [False]
                acl.current = helper.canonical(BASE + [[U, RETIRED, 4], [G, TARGET, 4], [M, None, 4]])
                work = helper.Pass(acl, journal, self.guard, self.fd, gid=TARGET,
                                   owner=os.getuid(), retire_groups={RETIRED: {TARGET}})
                def fstat(fd):
                    if changed[0]:
                        return SimpleNamespace(st_dev=original_stat.st_dev, st_ino=original_stat.st_ino,
                            st_uid=original_stat.st_uid, st_mode=original_stat.st_mode,
                            st_nlink=original_stat.st_nlink, st_gid=original_stat.st_gid + 1)
                    return original_stat
                if stage == 'initial-update':
                    changed[0] = True
                else:
                    work.guard = SimpleNamespace(check=lambda fd: changed.__setitem__(0, True))
                with patch.object(helper.os, 'fstat', side_effect=fstat), self.assertRaises(helper.Refused) as error:
                    work.change(self.fd, helper.ACCESS, acl.current, 4, [], owning_gid=original_stat.st_gid)
                self.assertEqual(error.exception.code, 6)
                self.assertEqual(acl.writes, [])
                self.assertIn([U, RETIRED, 4], acl.current)
                self.assertEqual(journal.stores, 0 if stage == 'initial-update' else 1)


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


class RecipientTests(unittest.TestCase):
    def setUp(self):
        # Process-status fixtures below never inspect the host's /proc mount.
        visibility = patch.object(helper, 'check_proc_visibility', return_value=None)
        visibility.start()
        self.addCleanup(visibility.stop)

    def group(self, name='renoda-team', gid=TARGET, members=()):
        return SimpleNamespace(gr_name=name, gr_gid=gid, gr_mem=list(members))

    def lookup(self, group, aliases=None):
        def find(name):
            if name == 'renoda-team':
                return group
            if aliases and name in aliases:
                return self.group(name, aliases[name])
            raise KeyError(name)
        return find

    def test_group_gid_is_resolved_without_hard_coding(self):
        group = self.group(gid=41592)
        with patch.object(helper.grp, 'getgrnam', side_effect=self.lookup(group)):
            self.assertIs(helper.resolve_group('renoda-team', 1000), group)

    def test_refuse_missing_low_owner_forbidden_name_or_privileged_gid_alias(self):
        for requested, group, aliases in [
            ('renoda-team', None, None), ('renoda-team', self.group(gid=0), None),
            ('renoda-team', self.group(gid=999), None),
            ('renoda-team', self.group(gid=1000), None),
            ('sudo', self.group(), None), ('adm', self.group(), None),
            ('root', self.group(), None), ('other', self.group(), None),
            ('renoda-team', self.group(name='sudo'), None),
            ('renoda-team', self.group(), {'sudo': TARGET}),
            ('renoda-team', self.group(), {'adm': TARGET}),
            ('renoda-team', self.group(), {'root': TARGET})]:
            def lookup(name):
                if group is None:
                    raise KeyError(name)
                return self.lookup(group, aliases)(name)
            with self.subTest(requested=requested, group=group, aliases=aliases), patch.object(
                helper.grp, 'getgrnam', side_effect=lookup
            ), self.assertRaises(helper.Refused) as error:
                helper.resolve_group(requested, 1000)
            self.assertEqual(error.exception.code, 2)

    def test_retirement_requires_membership_supports_primary_gid_and_checks_processes(self):
        group = self.group(members=['synthetic-a'])
        users = {'synthetic-a': SimpleNamespace(pw_uid=RETIRED, pw_gid=2000, pw_name='synthetic-a'),
                 'synthetic-b': SimpleNamespace(pw_uid=RETIRED + 1, pw_gid=TARGET, pw_name='synthetic-b')}
        with patch.object(helper.pwd, 'getpwnam', side_effect=users.__getitem__), patch.object(
            helper, 'check_process_groups'
        ) as processes, patch.object(helper.os, 'getgrouplist', side_effect=lambda name, primary:
            [TARGET, 54321] if name == 'synthetic-a' else []) as group_list:
            result = helper.retirement_users(list(users), group)
        expected = {RETIRED: {2000, TARGET, 54321}, RETIRED + 1: {TARGET}}
        self.assertEqual(result, expected)
        processes.assert_called_once_with(expected, TARGET)
        self.assertEqual(group_list.call_count, 2)

    def test_retire_refuses_unknown_owner_and_nonmember_before_process_check(self):
        group = self.group()
        for user in (None, SimpleNamespace(pw_uid=helper.OWNER, pw_gid=TARGET, pw_name='ulas'),
                     SimpleNamespace(pw_uid=RETIRED, pw_gid=2000, pw_name='outsider')):
            def lookup(name):
                if user is None:
                    raise KeyError(name)
                return user
            with (self.subTest(user=user), patch.object(helper.pwd, 'getpwnam', side_effect=lookup), patch.object(
                helper, 'check_process_groups'
            ) as processes, patch.object(helper.os, 'getgrouplist', side_effect=AssertionError(
                'invalid user must not query host membership')),
                self.assertRaises(helper.Refused) as error):
                helper.retirement_users(['synthetic-user'], group)
            self.assertEqual(error.exception.code, 2)
            processes.assert_not_called()

    def test_group_lookup_error_or_team_absence_refuses_before_process_scan(self):
        group = self.group(members=['synthetic-a'])
        user = SimpleNamespace(pw_uid=RETIRED, pw_gid=2000, pw_name='synthetic-a')
        for membership in (OSError('synthetic lookup failure'), [2000], [TARGET, -1]):
            with (self.subTest(membership=membership),
                  patch.object(helper.pwd, 'getpwnam', return_value=user),
                  patch.object(helper.os, 'getgrouplist', **(
                      {'side_effect': membership} if isinstance(membership, Exception)
                      else {'return_value': membership})),
                  patch.object(helper, 'check_process_groups') as processes,
                  self.assertRaises(helper.Refused) as error):
                helper.retirement_users(['synthetic-a'], group)
            self.assertEqual(error.exception.code, 2)
            processes.assert_not_called()

    def test_duplicate_uid_with_inconsistent_alias_memberships_refuses(self):
        group = self.group(members=['synthetic-a', 'synthetic-alias'])
        user = SimpleNamespace(pw_uid=RETIRED, pw_gid=2000)
        with (patch.object(helper.pwd, 'getpwnam', return_value=user),
              patch.object(helper.os, 'getgrouplist', side_effect=[[TARGET], [TARGET, 3000]]),
              patch.object(helper, 'check_process_groups') as processes,
              self.assertRaises(helper.Refused) as error):
            helper.retirement_users(['synthetic-a', 'synthetic-alias'], group)
        self.assertEqual(error.exception.code, 2)
        processes.assert_not_called()

    def check_process_text(self, text, memberships):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'synthetic-status'
            path.write_text(text)
            real_open = os.open
            def opened(proc_path, flags):
                self.assertEqual(proc_path, '/proc/123/status')
                return real_open(path, flags)
            with (patch.object(helper.os, 'scandir', return_value=contextlib.nullcontext(iter([
                    SimpleNamespace(name='self'), SimpleNamespace(name='123')]))),
                  patch.object(helper.os, 'open', side_effect=opened)):
                helper.check_process_groups(memberships, TARGET)

    def test_runtime_groups_may_be_dropped_but_cannot_include_unknown_membership(self):
        known = {RETIRED: {1000, TARGET, 3000}}
        valid = f'Uid:\t{RETIRED} {RETIRED} {RETIRED} {RETIRED}\nGid:\t1000 1000 1000 1000\nGroups:\t{TARGET}\n'
        self.check_process_text(valid, known)  # Missing account supplementary gid 3000 is safe.
        for text in (valid.replace(f'Groups:\t{TARGET}', f'Groups:\t{TARGET} 4000'),
                     valid.replace('Gid:\t1000 1000 1000 1000', 'Gid:\t1000 4000 1000 1000'),
                     valid.replace('Gid:\t1000 1000 1000 1000', 'Gid:\t1000 1000 4000 1000'),
                     valid.replace('Gid:\t1000 1000 1000 1000', 'Gid:\t1000 1000 1000 4000'),
                     valid.replace('Gid:\t1000 1000 1000 1000\n', ''),
                     valid.replace('Gid:\t1000 1000 1000 1000', 'Gid:\t1000 1000 1000'),
                     valid.replace(f'Groups:\t{TARGET}', f'Groups:\t{TARGET} -1')):
            with self.subTest(text=text), self.assertRaises(helper.Refused) as error:
                self.check_process_text(text, known)
            self.assertEqual(error.exception.code, 2)

    def test_any_matching_uid_field_uses_its_own_membership_set(self):
        text = f'Uid:\t99999 {RETIRED} 99999 99999\nGid:\t1000 1000 1000 1000\nGroups:\t{TARGET}\n'
        self.check_process_text(text, {RETIRED: {1000, TARGET}})
        with self.assertRaises(helper.Refused):
            self.check_process_text(text, {RETIRED: {TARGET}, RETIRED + 1: {1000, TARGET}})

    def test_process_groups_are_checked_for_every_live_target_uid(self):
        with tempfile.TemporaryDirectory() as temp:
            paths = {}
            for pid, uid, groups in ((101, RETIRED, f'1000 {TARGET}'),
                                     (102, RETIRED + 1, f'{TARGET}'), (103, 99999, '1000')):
                path = Path(temp) / str(pid)
                path.write_text(f'Name:\tsynthetic\nUid:\t{uid} {uid} {uid} {uid}\nGid:\t{TARGET} {TARGET} {TARGET} {TARGET}\nGroups:\t{groups}\n')
                paths[f'/proc/{pid}/status'] = path
            real_open = os.open
            def opened(path, flags, *args, **kwargs):
                self.assertEqual(flags & os.O_ACCMODE, os.O_RDONLY)
                self.assertTrue(flags & os.O_NOFOLLOW)
                self.assertTrue(flags & os.O_CLOEXEC)
                return real_open(paths[str(path)], flags, *args, **kwargs)
            def scanned(path):
                self.assertEqual(str(path), '/proc')
                return contextlib.nullcontext(iter([SimpleNamespace(name=str(pid)) for pid in (101, 102, 103)]))
            with patch.object(helper.os, 'scandir', side_effect=scanned), patch.object(
                helper.os, 'open', side_effect=opened
            ):
                helper.check_process_groups({RETIRED: {1000, TARGET}, RETIRED + 1: {TARGET}}, TARGET)
                paths['/proc/102/status'].write_text(
                    f'Uid:\t{RETIRED + 1} {RETIRED + 1} {RETIRED + 1} {RETIRED + 1}\nGid:\t{TARGET} {TARGET} {TARGET} {TARGET}\nGroups:\t1000\n')
                with self.assertRaises(helper.Refused) as error:
                    helper.check_process_groups({RETIRED: {1000, TARGET}, RETIRED + 1: {TARGET}}, TARGET)
                self.assertEqual(error.exception.code, 2)

    def test_no_processes_or_exited_process_pass_but_unreadable_status_refuses(self):
        with patch.object(helper.os, 'scandir', return_value=contextlib.nullcontext(iter([]))):
            helper.check_process_groups({RETIRED: {TARGET}}, TARGET)
        for exception, refused in ((FileNotFoundError(errno.ENOENT, 'exited'), False),
                                   (PermissionError(errno.EACCES, 'unreadable'), True)):
            with self.subTest(exception=type(exception).__name__), patch.object(
                helper.os, 'scandir', return_value=contextlib.nullcontext(iter([SimpleNamespace(name='123')]))
            ), patch.object(helper.os, 'open', side_effect=exception):
                if refused:
                    with self.assertRaises(helper.Refused) as error:
                        helper.check_process_groups({RETIRED: {TARGET}}, TARGET)
                    self.assertEqual(error.exception.code, 2)
                else:
                    helper.check_process_groups({RETIRED: {TARGET}}, TARGET)


class VisibilityTests(unittest.TestCase):
    @staticmethod
    def row(*, root=b'/', filesystem=b'proc', mount_options=b'rw', super_options=b'rw'):
        return b'35 23 0:5 ' + root + b' /proc ' + mount_options + b' - ' + filesystem + b' proc ' + super_options + b'\n'

    def test_unfiltered_proc_and_explicit_off_are_allowed_from_metadata_bytes(self):
        for mount_options, super_options in ((b'rw', b'rw'), (b'rw,hidepid=0', b'rw'),
                                              (b'rw', b'rw,hidepid=off')):
            info = self.row(mount_options=mount_options, super_options=super_options)
            with self.subTest(options=(mount_options, super_options)), patch(
                'builtins.open', mock_open(read_data=info)
            ) as opened:
                helper.check_proc_visibility()
                opened.assert_called_once_with('/proc/self/mountinfo', 'rb')

    def test_hidepid_filtered_proc_rejected_before_any_process_scan(self):
        for option in (b'hidepid=1', b'hidepid=2', b'hidepid=invisible', b'hidepid=ptraceable'):
            for field in ('mount_options', 'super_options'):
                info = self.row(**{field: b'rw,' + option})
                with self.subTest(option=option, field=field), patch(
                    'builtins.open', mock_open(read_data=info)
                ), patch.object(helper.os, 'scandir') as scanned, self.assertRaises(helper.Refused) as error:
                    helper.check_process_groups({RETIRED: {TARGET}}, TARGET)
                self.assertEqual(error.exception.code, 2)
                scanned.assert_not_called()

    def test_missing_ambiguous_nonproc_subtree_or_malformed_mount_rejected(self):
        for info in (b'', self.row() * 2, self.row(filesystem=b'ext4'), self.row(root=b'/subtree'),
                     b'35 23 0:5 / /proc\n', b'35 23 0:5 / /proc rw\n'):
            with self.subTest(info=info), patch('builtins.open', mock_open(read_data=info)), self.assertRaises(
                helper.Refused
            ) as error:
                helper.check_proc_visibility()
            self.assertEqual(error.exception.code, 2)

    def test_unreadable_mount_metadata_fails_closed_before_scanning(self):
        with patch('builtins.open', side_effect=PermissionError()), patch.object(
            helper.os, 'scandir'
        ) as scanned, self.assertRaises(helper.Refused) as error:
            helper.check_process_groups({RETIRED: {TARGET}}, TARGET)
        self.assertEqual(error.exception.code, 2)
        scanned.assert_not_called()


class OldWatcherLockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.states = [Path(self.temp.name) / name for name in ('utku', 'kagan')]
        for state in self.states:
            state.mkdir(mode=0o700)
            lock = state / 'helper.lock'
            lock.write_text('')
            lock.chmod(0o600)
        self.addCleanup(patch.stopall)
        patch.object(helper, 'OLD_STATES', tuple(self.states)).start()
        @contextlib.contextmanager
        def directory(path):
            fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
            try:
                yield fd
            finally:
                os.close(fd)
        patch.object(helper, 'absolute_directory', directory).start()

    def test_old_locks_held_until_exit_and_only_exact_lock_files_opened(self):
        opened, real_open = [], os.open
        def tracked(path, flags, *args, **kwargs):
            if str(path) == 'helper.lock':
                opened.append(flags)
                self.assertEqual(flags & os.O_ACCMODE, os.O_RDONLY)
                self.assertFalse(flags & os.O_CREAT)
                self.assertTrue(flags & os.O_NOFOLLOW)
                self.assertTrue(flags & os.O_CLOEXEC)
            else:
                self.assertIn(Path(path), self.states)
            return real_open(path, flags, *args, **kwargs)
        with patch.object(helper.os, 'open', side_effect=tracked), helper.old_watcher_locks():
            for state in self.states:
                fd = real_open(state / 'helper.lock', os.O_RDONLY)
                try:
                    with self.assertRaises(BlockingIOError):
                        helper.fcntl.flock(fd, helper.fcntl.LOCK_EX | helper.fcntl.LOCK_NB)
                finally:
                    os.close(fd)
        self.assertEqual(len(opened), 2)
        with helper.old_watcher_locks():
            pass  # All descriptors/locks from the prior context were released.

    def test_held_old_watcher_refuses_retirement(self):
        fd = os.open(self.states[1] / 'helper.lock', os.O_RDONLY)
        try:
            helper.fcntl.flock(fd, helper.fcntl.LOCK_EX | helper.fcntl.LOCK_NB)
            with self.assertRaises(helper.Refused) as error:
                with helper.old_watcher_locks():
                    self.fail('held old watcher lock accepted')
            self.assertEqual(error.exception.code, 7)
        finally:
            os.close(fd)

    def test_missing_old_lock_is_ignored_without_creating_or_reading_other_files(self):
        (self.states[0] / 'helper.lock').unlink()
        marker = self.states[0] / 'do-not-open.json'
        marker.write_text('synthetic-private-state')
        real_open = os.open
        def tracked(path, flags, *args, **kwargs):
            self.assertIn(str(path), ('helper.lock', *(str(state) for state in self.states)))
            return real_open(path, flags, *args, **kwargs)
        with patch.object(helper.os, 'open', side_effect=tracked), helper.old_watcher_locks():
            pass
        self.assertFalse((self.states[0] / 'helper.lock').exists())
        self.assertEqual(set(self.states[0].iterdir()), {marker})

    def test_unsafe_old_lock_permissions_refused(self):
        (self.states[0] / 'helper.lock').chmod(0o644)
        with self.assertRaises(helper.Refused) as error:
            with helper.old_watcher_locks():
                self.fail('world-readable old lock accepted')
        self.assertEqual(error.exception.code, 5)


class CLITests(unittest.TestCase):
    def test_non_linux_fails_closed_numeric_only(self):
        output = io.StringIO()
        with patch.object(helper.sys, 'platform', 'darwin'), contextlib.redirect_stdout(output):
            self.assertEqual(helper.main(['--root', str(helper.ROOT), '--group', 'renoda-team']), 8)
        self.assertEqual(json.loads(output.getvalue()), {'errors': 1, 'code': 8})

    def test_watch_retries_replacements_and_waits_for_remount(self):
        @contextlib.contextmanager
        def directory(*args, **kwargs):
            yield 123
        output = io.StringIO()
        owner = SimpleNamespace(pw_uid=1000, pw_gid=1000, pw_dir='/home/ulas')
        target = SimpleNamespace(gr_gid=TARGET, gr_name='renoda-team', gr_mem=[])
        def group(name):
            if name != 'renoda-team':
                raise KeyError(name)
            return target
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(helper.sys, 'platform', 'linux'))
            stack.enter_context(patch.object(helper.pwd, 'getpwnam', return_value=owner))
            stack.enter_context(patch.object(helper.grp, 'getgrnam', side_effect=group))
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
            self.assertEqual(helper.main(['--root', str(helper.ROOT), '--group', 'renoda-team', '--watch']), 0)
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

    def test_retire_is_mutually_exclusive_with_watch_and_restore(self):
        for mode in ('--watch', '--restore'):
            output = io.StringIO()
            with self.subTest(mode=mode), contextlib.redirect_stdout(output), self.assertRaises(SystemExit) as error:
                helper.main(['--root', str(helper.ROOT), '--group', 'renoda-team',
                             '--retire-user', 'synthetic-user', mode])
            self.assertEqual(error.exception.code, 2)
            self.assertEqual(json.loads(output.getvalue()), {'errors': 1, 'code': 2})

    def test_team_singleton_refuses_retire_before_old_state_or_user_checks(self):
        @contextlib.contextmanager
        def directory(*args, **kwargs):
            yield 123
        @contextlib.contextmanager
        def busy(*args, **kwargs):
            raise helper.Refused(7)
            yield
        owner = SimpleNamespace(pw_uid=1000, pw_gid=1000, pw_dir=str(helper.HOME))
        target = SimpleNamespace(gr_gid=TARGET, gr_name='renoda-team', gr_mem=[])
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            for obj, name, value in ((helper.sys, 'platform', 'linux'),):
                stack.enter_context(patch.object(obj, name, value))
            stack.enter_context(patch.object(helper.os, 'getuid', return_value=1000))
            stack.enter_context(patch.object(helper.os, 'geteuid', return_value=1000))
            stack.enter_context(patch.object(helper.pwd, 'getpwnam', return_value=owner))
            stack.enter_context(patch.object(helper, 'resolve_group', return_value=target))
            stack.enter_context(patch.object(helper, 'ACL'))
            stack.enter_context(patch.object(helper, 'Mount'))
            stack.enter_context(patch.object(helper, 'absolute_directory', directory))
            stack.enter_context(patch.object(helper, 'singleton', busy))
            old = stack.enter_context(patch.object(helper, 'old_watcher_locks'))
            users = stack.enter_context(patch.object(helper, 'retirement_users'))
            stack.enter_context(patch.object(helper.os, 'fstat', return_value=SimpleNamespace(
                st_uid=1000, st_mode=stat.S_IFDIR | 0o700)))
            stack.enter_context(patch.object(helper.os, 'open', return_value=456))
            stack.enter_context(patch.object(helper.os, 'close'))
            stack.enter_context(contextlib.redirect_stdout(output))
            self.assertEqual(helper.main(['--root', str(helper.ROOT), '--group', 'renoda-team',
                                          '--retire-user', 'synthetic-user']), 7)
        old.assert_not_called()
        users.assert_not_called()
        self.assertEqual(json.loads(output.getvalue()), {'errors': 1, 'code': 7})


class LauncherTests(unittest.TestCase):
    def test_tmux_stub_started_running_creation_race_dead_and_prerequisite_failure(self):
        launcher = Path(__file__).parents[1] / 'tools/team-access-start.sh'
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            state = directory / 'state'
            test_launcher = directory / 'launcher.sh'
            # Run the production shell logic with only its fixed deployment path
            # redirected to a disposable fixture; no production path override exists.
            test_launcher.write_text(launcher.read_text().replace(
                '/home/ulas/.renoda-team-access', str(state)))
            stub = directory / 'tmux'
            stub.write_text('''#!/bin/sh
printf '%s\\n' "$*" >> "$TMUX_TEST_LOG"
case "$TMUX_TEST_SCENARIO:$1" in
  running:has-session) exit 0 ;;
  started:has-session) test -f "$TMUX_TEST_MARKER" ;;
  started:new-session) touch "$TMUX_TEST_MARKER"; exit 0 ;;
  dead:new-session) exit 0 ;;
  race:new-session) touch "$TMUX_TEST_MARKER"; exit 1 ;;
  race:has-session) test -f "$TMUX_TEST_MARKER" ;;
  *) exit 1 ;;
esac
''')
            stub.chmod(0o700)
            sleeper = directory / 'sleep'
            sleeper.write_text('#!/bin/sh\nprintf "sleep %s\\n" "$*" >> "$TMUX_TEST_LOG"\n')
            sleeper.chmod(0o700)
            for scenario, expected, code in (('running', 'running', 0), ('started', 'started', 0),
                                              ('race', 'running', 0), ('failure', '{"errors":1,"code":8}', 8),
                                              ('dead', '{"errors":1,"code":8}', 8),
                                              ('missing-state', '{"errors":1,"code":8}', 8),
                                              ('state-file', '{"errors":1,"code":8}', 8),
                                              ('missing-helper', '{"errors":1,"code":8}', 8),
                                              ('helper-directory', '{"errors":1,"code":8}', 8)):
                with self.subTest(scenario=scenario):
                    # Each scenario has its own fresh deployment prerequisites.
                    state = directory / scenario / 'state'
                    state.parent.mkdir()
                    if scenario == 'state-file':
                        state.write_text('synthetic')
                    elif scenario != 'missing-state':
                        state.mkdir(mode=0o700)
                        if scenario == 'helper-directory':
                            (state / 'share_private_readonly.py').mkdir()
                        elif scenario != 'missing-helper':
                            (state / 'share_private_readonly.py').write_text('# synthetic placeholder\n')
                    test_launcher.write_text(launcher.read_text().replace(
                        '/home/ulas/.renoda-team-access', str(state)))
                    log = directory / f'{scenario}.log'
                    env = dict(os.environ, PATH=f'{directory}:/usr/bin:/bin',
                               TMUX_TEST_SCENARIO=scenario, TMUX_TEST_LOG=str(log),
                               TMUX_TEST_MARKER=str(directory / f'{scenario}-marker'))
                    result = subprocess.run(['/bin/sh', str(test_launcher)], env=env,
                                            capture_output=True, text=True, timeout=5)
                    self.assertEqual(result.returncode, code)
                    self.assertEqual(result.stdout, expected + '\n')
                    calls = log.read_text().splitlines()
                    self.assertEqual(calls[0], 'has-session -t =renoda-team-access')
                    if scenario == 'running':
                        self.assertEqual(len(calls), 1)
                    elif scenario in ('missing-state', 'state-file', 'missing-helper', 'helper-directory'):
                        self.assertEqual(calls, ['has-session -t =renoda-team-access'])
                    else:
                        self.assertIn('--group renoda-team --watch', calls[1])
                        self.assertIn(str(state / 'watch.log'), calls[1])
                        if scenario in ('started', 'dead'):
                            self.assertEqual(calls[2:], ['sleep 1', 'has-session -t =renoda-team-access'])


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

    def run_pass(self, restore=False, retire_groups=None):
        work = helper.Pass(self.acl, helper.Journal(self.state_fd, 'synthetic'), self.guard,
                           self.root_fd, gid=TARGET, owner=os.getuid(), restore=restore,
                           retire_groups=retire_groups)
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
        self.assertEqual(effective(self.read(self.file))[G, TARGET], 4)
        self.assertEqual(effective(self.read(self.root))[G, TARGET], 5)
        self.assertEqual(effective(self.read(self.root, helper.DEFAULT))[G, TARGET], 5)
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
                    self.acl.write(fd, helper.ACCESS, helper.grant(original, G, TARGET, desired))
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
        entries = [[UO, None, 7], [G, TARGET, 7], [U, 27182, 7],
                   [GO, None, 7], [G, 27182, 7], [M, None, 2], [OTHER, None, 0]]
        self.acl.write(self.root_fd, helper.ACCESS, entries)
        self.acl.write(self.root_fd, helper.DEFAULT, entries)
        self.run_pass()
        for kind in (helper.ACCESS, helper.DEFAULT):
            after = effective(self.read(self.root, kind))
            self.assertEqual(after[G, TARGET], 5)
            for key, value in effective(entries).items():
                if key != (G, TARGET):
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
        self.assertNotIn((G, TARGET), effective(self.read(outside)))

    def test_atomic_replacement_mode600_and_new_mode700_directory_repaired(self):
        self.run_pass()
        replacement = self.base / 'replacement'
        replacement.write_bytes(b'new synthetic inode')
        replacement.chmod(0o600)
        os.replace(replacement, self.file)
        child = self.root / 'new-directory'
        child.mkdir(mode=0o700)
        self.assertNotEqual(effective(self.read(child)).get((G, TARGET), 0), 5)
        self.run_pass()
        self.assertEqual(effective(self.read(self.file))[G, TARGET], 4)
        self.assertEqual(effective(self.read(child))[G, TARGET], 5)

    def test_restore_original_and_remove_added_default(self):
        original = self.read(self.file)
        self.run_pass()
        self.run_pass(restore=True)
        self.assertEqual(self.read(self.file), original)
        self.assertEqual(self.read(self.root, helper.DEFAULT), [])

    def test_home_grant_is_traverse_only_without_defaults_or_children(self):
        before = self.read(self.file)
        work = helper.Pass(self.acl, helper.Journal(self.state_fd, 'synthetic'), self.guard,
                           self.root_fd, gid=TARGET, owner=os.getuid())
        work.visit(self.root_fd, [], home=True)
        self.assertEqual(effective(self.read(self.root))[G, TARGET], 1)
        self.assertEqual(self.read(self.root, helper.DEFAULT), [])
        self.assertEqual(self.read(self.file), before)

    def test_grant_retire_restore_journal_chain_on_real_access_and_defaults(self):
        root_original = helper.canonical(self.read(self.root) + [[U, RETIRED, 5], [M, None, 5]])
        file_original = helper.canonical(self.read(self.file) + [[U, RETIRED, 4], [M, None, 4]])
        self.acl.write(self.root_fd, helper.ACCESS, root_original)
        self.acl.write(self.root_fd, helper.DEFAULT, root_original)
        file_fd = os.open(self.file, helper.path_flags())
        try:
            self.acl.write(file_fd, helper.ACCESS, file_original)
        finally:
            os.close(file_fd)
        self.run_pass()
        retired = self.run_pass(retire_groups={RETIRED: {TARGET}})
        self.assertEqual(retired['retired'], 3)
        self.assertEqual(retired['errors'], 0)
        self.assertEqual(retired['conflicts'], 0)
        for path, kind in ((self.root, helper.ACCESS), (self.root, helper.DEFAULT),
                           (self.file, helper.ACCESS)):
            after = self.read(path, kind)
            self.assertNotIn((U, RETIRED), effective(after))
            self.assertIn((G, TARGET), effective(after))
        self.run_pass(restore=True)
        self.assertEqual(self.read(self.root), root_original)
        self.assertEqual(self.read(self.root, helper.DEFAULT), root_original)
        self.assertEqual(self.read(self.file), file_original)

    def test_retirement_without_group_grant_keeps_user_and_mask(self):
        original = helper.canonical(self.read(self.file) + [[U, RETIRED, 4], [M, None, 4]])
        fd = os.open(self.file, helper.path_flags())
        try:
            self.acl.write(fd, helper.ACCESS, original)
        finally:
            os.close(fd)
        counts = self.run_pass(retire_groups={RETIRED: {TARGET}})
        self.assertEqual(counts['kept_nogroup'], 1)
        self.assertEqual(counts['retired'], 0)
        self.assertEqual(self.read(self.file), original)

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
