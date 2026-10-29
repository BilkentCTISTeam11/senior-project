"""CV2-05f controller tests: synthetic world, fake container executor, no Docker, no server, no network."""
import copy
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unittest
import unittest.mock

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
import fixture_cv2_05f as kit  # noqa: E402

runner, base = kit.runner, kit.runner.base
ROOT = HERE.parent.parent
A_TOOLS = kit.A_TOOLS


class WorldCase(unittest.TestCase):
    def setUp(self):
        self.w = kit.World()
        self.addCleanup(self.w.close)


class ToolsAndArgv(WorldCase):
    def test_tools_list_pins_exact_file_set(self):
        sha = runner.check_tools_list(self.w.tools, self.w.tools_sha)
        self.assertEqual(sha, self.w.tools_sha)
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.check_tools_list(self.w.tools, '0' * 64)
        (self.w.tools / 'run-cv2-05f.py').write_bytes((HERE / 'run-cv2-05f.py').read_bytes())
        (self.w.tools / 'extra.txt').write_text('x')
        with self.assertRaisesRegex(ValueError, 'tools_file_set_mismatch'):
            runner.check_tools_list(self.w.tools, self.w.tools_sha)
        (self.w.tools / 'extra.txt').unlink()
        (self.w.tools / 'front-features.mjs').write_text('tampered')
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.check_tools_list(self.w.tools, self.w.tools_sha)

    def test_imported_sibling_modules_must_be_the_pinned_bytes(self):
        staged = self.w.tools / 'cv2-05f-screens.py'
        staged.write_bytes(staged.read_bytes() + b'\n# a different copy\n')
        (self.w.tools / runner.TOOLS_LIST).write_text(runner.make_tools_list(self.w.tools, self.w.tools))
        with self.assertRaisesRegex(ValueError, 'sibling_module_mismatch'):
            runner.check_tools_list(self.w.tools, kit.sha((self.w.tools / runner.TOOLS_LIST).read_bytes()))

    def test_policy_output_cap_must_match_the_runner(self):
        self.w.select()
        self.w.policy['limits'] = dict(self.w.policy['limits'], outputCapBytes=1024)
        with self.assertRaisesRegex(ValueError, 'policy_output_cap_mismatch'):
            runner.BaseCtx(self.w.base, self.w.tools_sha, policy=self.w.policy)

    def test_runner_run_from_another_copy_is_refused(self):
        other = self.w.tools / 'run-cv2-05f.py'
        other.write_bytes(other.read_bytes() + b'\n# edited copy\n')
        # the tools-list pin no longer matches the staged file: refused before the self-hash comparison matters
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.check_tools_list(self.w.tools, self.w.tools_sha)

    def test_tools_list_covers_a_and_b_tools_and_the_05a7_runner_by_pin(self):
        names = {line.split('  ')[1] for line in (self.w.tools / runner.TOOLS_LIST).read_text().splitlines() if line and not line.startswith('#')}
        self.assertEqual(names, set(runner.A_TOOL_NAMES) | set(runner.B_TOOL_NAMES))
        self.assertIn('run-cv2-05a7.py', names)
        self.assertEqual(base.digest((HERE / 'run-cv2-05a7.py').read_bytes()), runner.BASE05A7_SHA)
        with self.assertRaisesRegex(ValueError, 'pinned_module_hash_mismatch'):
            runner.load_module(HERE / 'run-cv2-05f.py', 'x', runner.BASE05A7_SHA)

    def test_a_tool_pins_are_those_of_05a7(self):
        for name, sha in base.TOOLS.items():
            if name in runner.A_TOOL_NAMES and name != 'keyif-a01-runtime.json':
                self.assertEqual(base.digest((A_TOOLS / name).read_bytes()), sha, name)

    def argv_pair(self, a01=False, blkio=False):
        ctx = getattr(self, '_ctx', None) or self.w.full()
        self._ctx = ctx
        writable = self.w.base / 'argv-out'
        writable.mkdir(exist_ok=True)
        inputs = [self.w.base / 'control-v1/candidates-v1.jsonl']
        old, old_name, old_timeout = runner.ORIG_ARGV(ctx.tools, writable, inputs, 'node', ['x.mjs'], a01=a01, roots=ctx.roots)
        runner._CALL.timeout, runner._CALL.blkio = 7500, blkio
        try:
            new, new_name, new_timeout = base.container_argv(ctx.tools, writable, inputs, 'node', ['x.mjs'], a01=a01, roots=ctx.roots)
        finally:
            runner._CALL.timeout = runner._CALL.blkio = None
        return old, old_name, old_timeout, new, new_name, new_timeout

    def test_argv_equals_05a7_except_name_prefix_watchdog_and_f8_flags(self):
        for a01 in (False, True):
            old, old_name, old_timeout, new, new_name, new_timeout = self.argv_pair(a01, blkio=True)
            self.assertEqual((old_timeout, new_timeout), (180, 7500))
            self.assertTrue(old_name.startswith('cv2-05a7-') and new_name.startswith('cv2-05f-'))
            stripped = [('<NAME>' if x == new_name else x) for x in new if x not in ('--cpu-shares=128', '--blkio-weight=10')]
            expected = [('<NAME>' if x == old_name else x) for x in old]
            self.assertEqual(stripped, expected)
            self.assertIn('--cpu-shares=128', new)
            self.assertIn('--blkio-weight=10', new)
            self.assertEqual(new.index('--blkio-weight=10'), new.index('--cpu-shares=128') + 1)
            self.assertEqual(new[new.index('--memory') + 1] if '--memory' in new else [x for x in new if x.startswith('--memory=')][0], '--memory=' + ('3g' if a01 else '2g'))

    def test_blkio_flag_dropped_when_unsupported_and_hardening_flags_present(self):
        _, _, _, new, _, _ = self.argv_pair(blkio=False)
        self.assertIn('--cpu-shares=128', new)
        self.assertNotIn('--blkio-weight=10', new)
        for flag in ('--network=none', '--ipc=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pull=never', '--cpus=2', '--pids-limit=128'):
            self.assertIn(flag, new)
        self.assertNotIn('--privileged', new)
        self.assertFalse(any('docker.sock' in part for part in new))
        envs = [new[i + 1] for i, a in enumerate(new[:-1]) if a in ('--env', '-e')]
        self.assertEqual(envs, ['HOME=/tmp'])
        self.assertEqual(new[new.index('--user') + 1], f'{os.getuid()}:{os.getgid()}')

    def test_computed_watchdog_for_a_250_item_shard_is_not_180(self):
        self.assertEqual(runner.watchdog_seconds('s1', 250, 2), 7500)
        self.assertEqual(runner.watchdog_seconds('s4', 250, 4), 3780)
        self.assertEqual(runner.watchdog_seconds('s3', 250, 2), 180)       # one container per item keeps 180 s
        self.assertEqual(runner.watchdog_seconds('s1', 3, 2), 180)         # floor
        self.assertNotEqual(runner.watchdog_seconds('s1', 250, 2), 180)
        with self.assertRaises(ValueError):
            runner.watchdog_seconds('s1', 10, 0)
        self.assertEqual(base.MAX_CONTAINER_OUTPUT, 8 * 1024 * 1024)

    def test_kill_path_still_runs_with_the_05f_name(self):
        ctx = self.w.full()
        executor = kit.FakeDocker(self.w, fail_on=lambda argv: True)
        ctx.execute = executor
        (self.w.base / 'argv-out').mkdir()
        with self.assertRaisesRegex(ValueError, 'container_timeout'):
            runner.run_c(ctx, 'node', ['x'], self.w.base / 'argv-out', [self.w.base / 'control-v1/candidates-v1.jsonl'], stage='s1', items=250)
        run, stop, kill = [c for c in executor.calls if c[0][0] == 'docker'][-3:]
        name = run[0][run[0].index('--name') + 1]
        self.assertTrue(name.startswith('cv2-05f-'))
        self.assertEqual(run[1], 7500)
        self.assertEqual(stop[0], ['docker', 'stop', '--time', '5', name])
        self.assertEqual(kill[0], ['docker', 'kill', name])

    def test_output_cap_is_enforced(self):
        old = base.MAX_CONTAINER_OUTPUT
        base.MAX_CONTAINER_OUTPUT = 1000
        try:
            with self.assertRaisesRegex(ValueError, 'container_output_limit'):
                base.bounded_execute([sys.executable, '-c', 'print("x" * 5000)'], check=True, capture_output=True, timeout=20)
        finally:
            base.MAX_CONTAINER_OUTPUT = old

    def test_sources_and_inputs_are_rehashed_around_each_container(self):
        ctx = self.w.full()
        target = self.w.base / 'control-v1/candidates-v1.jsonl'
        raw = target.read_bytes()
        flip = kit.FakeDocker(self.w)
        original = flip.__call__

        def mutate(argv, **kw):
            if argv[:2] == ['docker', 'run']:
                target.write_bytes(raw + b' ')
            return original(argv, **kw)
        ctx.execute = mutate
        (self.w.base / 'argv-out').mkdir()
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.run_c(ctx, 'node', ['x'], self.w.base / 'argv-out', [target], stage='s1')


class Select(WorldCase):
    def test_set_arithmetic_and_reasons(self):
        out = self.w.select(expect=dict(candidates=16, excludedFamilyMembers=1, siblingsNonPerde=1))
        counts = out['counts']
        self.assertEqual(counts['candidates'], 16)             # 18 mapped - seeded - owner-dropped
        self.assertEqual(counts['prequarantine'], dict(owner_drop_family=1, role_unsupported=1, budget_failed=1, file_missing=1))
        self.assertEqual(counts['siblingsTotal'], 1)
        rows = {r['id']: r for r in base.rows((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes())}
        self.assertNotIn('B000000001', rows)
        self.assertNotIn('B0000000D1', rows)
        self.assertTrue(rows['B0000000A4']['siblingOfSeeded'])
        self.assertEqual(rows['B0000000AC']['source_class'], 'repaired')
        self.assertIn('retry53-results-v1', rows['B0000000AC']['primary']['path'])
        self.assertEqual(rows['B0000000A8']['prequarantine'], 'owner_drop_family')
        self.assertEqual(sorted(rows), list(rows))               # sorted by id
        self.assertEqual(json.loads((self.w.base / 'control-v1/sibling_of_seeded.json').read_text())['modelIds'], ['B0000000A4'])

    def test_tripwires_and_subset_assertions_stop(self):
        with self.assertRaisesRegex(ValueError, 'tripwire_candidates_16_expected_7299'):
            self.w.select(expect=dict(candidates=7299))
        mapped = [dict(r) for r in self.w.mapped]
        families = {f'{m["slug"]}|{m["id"]}': [m['id']] for m in mapped}
        with self.assertRaisesRegex(ValueError, 'seeded_not_subset_of_final_v1'):
            runner.compute_candidates(mapped, families, ['B000000001'], [], kit.ROLES, {}, {}, runner.stat_server)
        with self.assertRaisesRegex(ValueError, 'families_do_not_partition_mapped'):
            runner.compute_candidates(mapped, {'x|y': ['B000000001']}, ['B000000001'], ['B000000001'], kit.ROLES, {}, {}, runner.stat_server)

    def test_committed_excluded_families_must_match(self):
        families = dict(kit.FAMILIES)
        for m in self.w.mapped:
            if not any(m['id'] in v for v in families.values()):
                families[f'{m["slug"]}|{m["id"]}'] = [m['id']]
        result = runner.compute_candidates(self.w.mapped, families, kit.SEEDED, kit.FINAL_ABO, kit.ROLES, {r['id']: r for r in self.w.manifest}, self.w.retry, runner.stat_server, abo_root=str(self.w.abo))
        with self.assertRaisesRegex(ValueError, 'excluded_families_differ_from_committed'):
            runner.write_select(self.w.base, result, dict(families={}))

    def test_shards_and_pilot(self):
        self.w.select(shard_size=5)
        shards = json.loads((self.w.base / 'control-v1/shards-v1.json').read_text())
        self.assertEqual([len(s['ids']) for s in shards['shards']], [5, 5, 5, 1])
        self.assertEqual(sum((s['ids'] for s in shards['shards']), []), sorted(sum((s['ids'] for s in shards['shards']), [])))
        cands = [dict(id=f'X{i}', slug=['a', 'b', 'c'][i % 3], prequarantine=None) for i in range(30)] + [dict(id='P', slug='perde', prequarantine='role_unsupported')]
        pick = runner.pilot_subset(cands, 8, ['X1'], 'a' * 64)
        self.assertEqual(pick, runner.pilot_subset(cands, 8, ['X1'], 'a' * 64))
        self.assertEqual(len(pick), 8)
        self.assertIn('X1', pick)
        self.assertEqual({cands[int(i[1:])]['slug'] for i in pick}, {'a', 'b', 'c'})
        self.assertNotIn('P', pick)
        with self.assertRaises(ValueError):
            runner.pilot_subset(cands, 8, ['P'], 'a' * 64)


class Drive(WorldCase):
    def test_full_drive_stage_exit_semantics_and_reconcile(self):
        ctx = self.w.full()
        ran = runner.drive(ctx, 's4')
        self.assertEqual([s for s, _ in ran], list(runner.STAGE_ORDER))
        summary = runner.verify(ctx, 's4')
        self.assertEqual((summary['items'], summary['passed'], summary['failed']), (16, 9, 7))
        self.assertEqual(sum(summary['reasons'].values()), summary['failed'])
        items = json.loads((self.w.base / 's4-v1/shard-000/SUMMARY.json').read_text())['items']
        # quarantined outcomes are outcomes (the stage finished and wrote its SUMMARY); import_ready stays false everywhere
        self.assertEqual(items['abo-B0000000A5']['status'], 'validation_failure')
        self.assertEqual(items['abo-B0000000A6']['codes'], ['UNSUPPORTED_EXTENSION'])
        self.assertEqual(items['abo-B0000000A1']['last_stage'], 's4')
        self.assertEqual(set(items['abo-B0000000A1']['receipts']), {'s1', 's1f', 's1f_images', 's2', 's3', 's4'})
        self.assertFalse(json.loads((self.w.base / 's4-v1/shard-000/SUMMARY.json').read_text())['import_ready'])
        self.assertEqual(runner.drive(ctx, 's4'), [])         # complete shards are skipped
        # every pinned container ran as 05f; a batch stage per shard, S3 one container per item
        runs = ctx.execute.runs
        self.assertTrue(all(any(x.startswith('cv2-05f-') for x in argv) for argv, _ in runs))
        a04 = [(argv, t) for argv, t in runs if 'normalize-origin.mjs' in ' '.join(argv) and '--worker-module' in argv]
        self.assertEqual(len(a04), 11)
        self.assertEqual({t for _, t in a04}, {180})

    def test_stage_s1_uses_inspect_and_s4_repair_and_pinned_flags(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        joined = [' '.join(argv) for argv, _ in ctx.execute.runs]
        self.assertTrue(any('prepare.mjs' in j and '--mode inspect' in j for j in joined))
        self.assertTrue(any('prepare.mjs' in j and '--mode repair' in j for j in joined))
        self.assertTrue(all('--network=none' in j and '--privileged' not in j for j in joined))
        timeouts = [(a, t) for a, t in ctx.execute.runs if 'prepare.mjs' in ' '.join(a)]
        # S1 ran 12 live items, S4 nine: the computed watchdog (not a fixed 180 s) bounds each batch container
        self.assertEqual({t for _, t in timeouts}, {runner.watchdog_seconds('s1', 12, 2), runner.watchdog_seconds('s4', 9, 2)})

    def test_chain_stops_on_tampered_summary_and_log(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        path = self.w.base / 's3-v1/shard-000/SUMMARY.json'
        original = path.read_bytes()
        path.write_bytes(original.replace(b'staged', b'stagex', 1))
        with self.assertRaisesRegex(ValueError, 'previous_summary_hash_mismatch'):
            runner.verify_chain(ctx, 's4')
        with self.assertRaises(ValueError):
            runner.drive(ctx, 's4')
        path.write_bytes(original)
        runner.verify_chain(ctx, 's4')
        log = self.w.base / 'observations.jsonl'
        lines = log.read_bytes().splitlines()
        log.write_bytes(b'\n'.join([lines[0], lines[2], *lines[3:]]) + b'\n')
        with self.assertRaisesRegex(ValueError, 'observations_chain_broken'):
            runner.verify_chain(ctx, 's4')

    def test_state_without_the_previous_stage_is_a_gap(self):
        ctx = self.w.full()
        runner.drive(ctx, 's2')
        state = runner.load_state(ctx)
        state['stages']['s3'] = {'0': state['stages']['s2']['0']}
        runner.save_state(ctx, state)
        with self.assertRaises(ValueError):
            runner.verify_chain(ctx, 's4')

    def test_incomplete_shard_is_archived_whole_not_trusted(self):
        ctx = self.w.full()
        runner.drive(ctx, 's3')
        ctx.execute = kit.FakeDocker(self.w, fail_on=lambda argv: '--mode repair' in ' '.join(argv))
        with self.assertRaisesRegex(ValueError, 'container_timeout'):
            runner.run_stage(ctx, 's4', 0)
        partial = self.w.base / 's4-v1/shard-000'
        self.assertTrue(partial.is_dir() and not (partial / 'SUMMARY.json').exists())
        marker = partial / 'work/PARTIAL.txt'
        marker.write_text('half done')
        ctx.execute = kit.FakeDocker(self.w)
        runner.drive(ctx, 's4')
        archived = self.w.base / 's4-v1/shard-000-failed-attempt-1'
        self.assertTrue((archived / 'work/PARTIAL.txt').is_file())   # moved whole, never deleted
        self.assertTrue((self.w.base / 's4-v1/shard-000/SUMMARY.json').is_file())
        self.assertFalse((self.w.base / 's4-v1/shard-000/work/PARTIAL.txt').exists())
        self.assertIn('archived_incomplete', [e['event'] for e in runner.read_observations(self.w.base)])
        # a complete shard is never touched or re-run
        with self.assertRaisesRegex(ValueError, 'stage_complete'):
            runner.prepare_stage_dir(ctx, 's4', 0)

    def test_a_failing_item_container_is_quarantined_after_a_bounded_retry_not_a_shard_stop(self):
        ctx = self.w.full()
        bad = lambda argv: 'B0000000A1' in ' '.join(argv) and '--worker-module' in argv and 'normalize-origin.mjs' in ' '.join(argv)
        ctx.execute = kit.FakeDocker(self.w, fail_on=bad)
        runner.drive(ctx, 's4')
        items = json.loads((self.w.base / 's3-v1/shard-000/SUMMARY.json').read_text())['items']
        self.assertEqual((items['abo-B0000000A1']['status'], items['abo-B0000000A1']['codes']), ('quarantined', ['CONTAINER_FAILED']))
        self.assertTrue(items['abo-B0000000A2']['passed'])                         # the other items of the shard completed
        failures = [e for e in runner.read_observations(self.w.base) if e['event'] == 'item_container_failed']
        self.assertEqual([(e['item'], e['attempt']) for e in failures], [('abo-B0000000A1', 0), ('abo-B0000000A1', 1)])   # one retry
        self.assertTrue(Path(items['abo-B0000000A1']['receipts']['s3_failure']['path']).is_file())
        self.assertEqual(runner.verify(ctx, 's4')['perToolCode']['s3:CONTAINER_FAILED'], 1)

    def s3_failing(self, ids, code=1, stderr=b'boom'):
        wanted = set(ids)
        return kit.FakeDocker(self.w, fail_on=lambda argv: 'normalize-origin.mjs' in ' '.join(argv) and '--worker-module' in argv and any(i in ' '.join(argv) for i in wanted), fail_code=code, fail_stderr=stderr)

    def test_every_container_failing_stops_the_shard_and_chains_nothing(self):
        ctx = self.w.full()
        runner.drive(ctx, 's2')
        ctx.execute = kit.FakeDocker(self.w, fail_on=lambda argv: 'normalize-origin.mjs' in ' '.join(argv) and '--worker-module' in argv, fail_code=1, fail_stderr=b'worker crashed')
        with self.assertRaisesRegex(ValueError, 'container_failures_systemic 11>5'):
            runner.drive(ctx, 's4')
        self.assertFalse((self.w.base / 's3-v1/shard-000/SUMMARY.json').exists())
        self.assertNotIn('s3', runner.load_state(ctx)['stages'])
        # the next run archives the incomplete shard whole and, with a healthy platform, completes it
        ctx.execute = kit.FakeDocker(self.w)
        runner.drive(ctx, 's4')
        self.assertTrue((self.w.base / 's3-v1/shard-000-failed-attempt-1').is_dir())
        self.assertEqual(runner.verify(ctx, 's4')['items'], 16)

    def test_threshold_is_max_5_or_two_percent_of_the_shard(self):
        ids = ['B0000000A1', 'B0000000A2', 'B0000000A3', 'B0000000A4', 'B0000000A6', 'B0000000A7']
        ctx = self.w.full()
        runner.drive(ctx, 's2')
        ctx.execute = self.s3_failing(ids[:5])                           # 5 poison items: allowed (limit max(5, 2% of 16))
        runner.drive(ctx, 's3')
        items = json.loads((self.w.base / 's3-v1/shard-000/SUMMARY.json').read_text())['items']
        self.assertEqual(sum(1 for i in items.values() if i['codes'] == ['CONTAINER_FAILED']), 5)
        other = kit.World()
        self.addCleanup(other.close)
        ctx2 = other.full()
        runner.drive(ctx2, 's2')
        ctx2.execute = kit.FakeDocker(other, fail_on=lambda argv: 'normalize-origin.mjs' in ' '.join(argv) and '--worker-module' in argv and any(i in ' '.join(argv) for i in ids), fail_code=1)
        with self.assertRaisesRegex(ValueError, 'container_failures_systemic 6>5'):   # the sixth failing item stops the shard
            runner.drive(ctx2, 's3')
        self.assertFalse((other.base / 's3-v1/shard-000/SUMMARY.json').exists())

    def test_infrastructure_faults_are_fatal_without_retry_or_quarantine(self):
        for code, stderr in ((125, b'docker: Error response from daemon: x'), (126, b''), (127, b''), (1, b'docker: Cannot connect to the Docker daemon'), (1, b'Cannot connect to the Docker daemon at unix:///var/run/docker.sock'),
                             (1, b'Unable to find image'), (1, b'write: No space left on device')):
            world = kit.World()
            self.addCleanup(world.close)
            ctx = world.full()
            runner.drive(ctx, 's2')
            executor = kit.FakeDocker(world, fail_on=lambda argv: 'B0000000A1' in ' '.join(argv) and 'normalize-origin.mjs' in ' '.join(argv) and '--worker-module' in argv, fail_code=code, fail_stderr=stderr)
            ctx.execute = executor
            with self.assertRaisesRegex(ValueError, 'container_infrastructure_fault', msg=f'{code} {stderr}'):
                runner.drive(ctx, 's3')
            attempts = [c for c in executor.runs if 'B0000000A1' in ' '.join(c[0]) and '--worker-module' in c[0]]
            self.assertEqual(len(attempts), 1, f'{code}: no retry')
            self.assertFalse([e for e in runner.read_observations(world.base) if e['event'] == 'item_container_failed'])
            self.assertFalse((world.base / 's3-v1/shard-000/SUMMARY.json').exists())
        # a failing exit code without a platform signature is an item outcome
        self.assertTrue(runner.infrastructure_fault('container_failed stderr_tail=x exit=125'))
        self.assertFalse(runner.infrastructure_fault('container_failed stderr_tail=oom exit=137'))
        self.assertFalse(runner.infrastructure_fault('container_timeout'))

    def test_integrity_errors_in_s3_stay_fatal(self):
        ctx = self.w.full()
        runner.drive(ctx, 's2')
        target = self.w.abo / 'out/glb/B0000000A1.glb'
        original = ctx.execute.__call__

        def corrupt(argv, **kw):
            if argv[:2] == ['docker', 'run'] and 'normalize-origin.mjs' in ' '.join(argv) and '--worker-module' in argv:
                target.write_bytes(b'tampered')
            return original(argv, **kw)
        ctx.execute = corrupt
        with self.assertRaises(ValueError):
            runner.run_stage(ctx, 's3', 0)

    def test_second_instance_is_refused_and_running_containers_block_a_start(self):
        ctx = self.w.full()
        with runner.locked(self.w.base):
            proc = subprocess.run([sys.executable, '-I', '-B', str(HERE / 'run-cv2-05f.py'), 'drive', '--base', str(self.w.base)], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 1)
        self.assertIn('another_instance_running', proc.stderr)
        runner.drive(ctx, 's1')                                    # the lock was released with the context
        busy = kit.FakeDocker(self.w)
        original = busy.__call__
        busy.__call__ = None
        ctx.execute = lambda argv, **kw: subprocess.CompletedProcess(argv, 0, b'abc123\n', b'') if argv[:2] == ['docker', 'ps'] else original(argv, **kw)
        with self.assertRaisesRegex(ValueError, 'cv2_05f_containers_running'):
            runner.drive(ctx, 's4')

    def test_sources_and_images_are_rehashed_before_and_after_every_stage(self):
        ctx = self.w.full()
        runner.drive(ctx, 's1')
        image = self.w.abo / 'out/img/B0000000A1-1.jpg'
        image.write_bytes(image.read_bytes() + b'x')
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.run_stage(ctx, 's1f', 0)                          # before the stage
        self.assertFalse((self.w.base / 's1f-v1').exists())
        image.write_bytes(kit.jpeg('B0000000A1-0'))                  # restore (same bytes as originally written)
        ctx2 = self.w.ctx()
        original = ctx2.execute.__call__

        def mutate(argv, **kw):
            result = original(argv, **kw)
            if argv[:2] == ['docker', 'run'] and 'front-features.mjs' in ' '.join(argv):
                (self.w.abo / 'out/glb/B0000000A3.glb').write_bytes(b'changed during the stage')
            return result
        ctx2.execute = mutate
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.run_stage(ctx2, 's1f', 0)                         # after the stage

    def test_crash_windows_have_a_repair_path(self):
        ctx = self.w.full()
        # (a) crash between the SUMMARY and the stage_done observation
        real = runner.observe

        def crash(c, event, **kw):
            if event == 'stage_done':
                raise OSError('disk full')
            return real(c, event, **kw)
        runner.observe = crash
        try:
            with self.assertRaises(OSError):
                runner.run_stage(ctx, 's1', 0)
        finally:
            runner.observe = real
        self.assertTrue((self.w.base / 's1-v1/shard-000/SUMMARY.json').is_file())
        with self.assertRaisesRegex(ValueError, 'stage_complete_not_in_state_run_repair'):
            runner.drive(ctx, 's1')
        self.assertEqual(runner.repair(ctx), [dict(action='summary_adopted', stage='s1', shard=0, observation_added=True)])
        # (b) crash between the observation and the STATE write
        real_save = runner.save_state

        def crash_save(c, state):
            raise OSError('killed')
        runner.save_state = crash_save
        try:
            with self.assertRaises(OSError):
                runner.run_stage(ctx, 's1f', 0)
        finally:
            runner.save_state = real_save
        self.assertEqual(runner.repair(ctx), [dict(action='summary_adopted', stage='s1f', shard=0, observation_added=False)])
        # (c) torn last log line
        with (self.w.base / 'observations.jsonl').open('ab') as stream:
            stream.write(b'{"event":"stage_st')
        with self.assertRaisesRegex(ValueError, 'observations_torn_run_repair'):
            runner.verify_chain(ctx, 's4')
        actions = runner.repair(ctx)
        self.assertEqual(actions[0]['action'], 'torn_log_moved')
        self.assertEqual((self.w.base / 'observations.jsonl.torn-1').read_bytes(), b'{"event":"stage_st')
        # the run continues and ends complete; nothing was deleted
        runner.drive(ctx, 's4')
        self.assertEqual(runner.verify(ctx, 's4')['items'], 16)
        self.assertEqual(runner.repair(ctx), [])

    def test_atomic_exclusive_writes_whole_or_nothing(self):
        target = self.w.base / 'x.json'
        runner.atomic_exclusive(target, b'{"a":1}\n')
        self.assertEqual(target.read_bytes(), b'{"a":1}\n')
        self.assertEqual([p.name for p in self.w.base.iterdir() if '.tmp-' in p.name], [])
        with self.assertRaises(FileExistsError):
            runner.atomic_exclusive(target, b'other')
        self.assertEqual([p.name for p in self.w.base.iterdir() if '.tmp-' in p.name], [])

    def test_load_and_disk_guards_pause_and_log_between_items(self):
        sleeps, loads = [], iter([9.0, 7.0, 0.1] + [0.1] * 10**4)
        ctx = self.w.full()
        ctx.hooks = self.w.hooks(sleep=sleeps.append, loadavg=lambda: next(loads))
        runner.guard(ctx, 's1')
        self.assertEqual(sleeps, [30, 30])
        pauses = [e for e in runner.read_observations(self.w.base) if e['event'] == 'pause']
        self.assertEqual([(p['reason'], p['waited_seconds']) for p in pauses], [('load', 0)])      # first pause logged, then every 600 s
        # a pause that never clears stops the run with a clear reason instead of sitting silently
        ctx.hooks = self.w.hooks(sleep=lambda s: None, loadavg=lambda: 99.0)
        with self.assertRaisesRegex(ValueError, 'guard_pause_limit_load'):
            runner.guard(ctx, 's1')
        logged = [e for e in runner.read_observations(self.w.base) if e['event'] == 'pause']
        self.assertEqual(len(logged), 1 + 1 + 21600 // 600)
        free = iter([10 * 1024**3, 500 * 1024**3] + [500 * 1024**3] * 10**4)
        ctx.hooks = self.w.hooks(sleep=sleeps.append, disk_free=lambda p: next(free))
        runner.guard(ctx, 's1')
        self.assertEqual([e['reason'] for e in runner.read_observations(self.w.base) if e['event'] == 'pause'][-1], 'disk')
        # a paused runner never starts a container: the executor is untouched while paused
        calls = []
        loads = iter([9.0, 0.1] + [0.1] * 10**4)
        ctx.hooks = self.w.hooks(sleep=lambda s: calls.append(len(ctx.execute.runs)), loadavg=lambda: next(loads))
        before = len(ctx.execute.runs)
        (self.w.base / 'argv-out').mkdir()
        runner.run_c(ctx, 'node', ['x'], self.w.base / 'argv-out', [self.w.base / 'control-v1/candidates-v1.jsonl'], stage='s1')
        self.assertEqual(calls, [before])

    def test_control_pins_are_rehashed_and_checked(self):
        ctx = self.w.full()
        (self.w.base / 'control-v1/cv2-05f-policy.json').write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            runner.run_stage(ctx, 's1', 0)
        with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
            self.w.ctx()
        control = json.loads((self.w.base / 'control-v1/control.json').read_text())
        self.assertEqual(control['workerImage'], base.WORKER)

    def test_concurrency_and_images_are_pinned(self):
        self.w.full()
        with self.assertRaisesRegex(ValueError, 'concurrency_range'):
            self.w.ctx(concurrency=9)
        bad = json.loads((self.w.base / 'control-v1/control.json').read_text())
        bad['workerImage'] = 'sha256:' + '1' * 64
        raw = base.encode(bad)
        (self.w.base / 'control-v1/control.json').write_bytes(raw)
        with self.assertRaisesRegex(ValueError, 'control_image_pin'):
            runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control.json', kit.sha(raw), execute=kit.FakeDocker(self.w))


class Misc(WorldCase):
    def test_s2_contract_rows_carry_numeric_evidence_only(self):
        ctx = self.w.full()
        runner.drive(ctx, 's2')
        rows = base.rows(next((self.w.base / 's2-v1/shard-000/in').iterdir()).read_bytes())
        self.assertTrue(rows)
        for row in rows:
            self.assertRegex(row['front_evidence']['reviewer'], r'^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$')
            self.assertEqual(row['front_evidence']['reviewer'], ctx.reviewer)
            self.assertEqual(row['origin_policy'], 'editor_bbox_bottom_center')
        tablo = next(r for r in rows if r['source_id'] == 'abo-B0000000B1')
        self.assertEqual(tablo['anchor'], 'WALL')

    def test_discover_and_preflight(self):
        ctx = self.w.full()
        info = runner.discover(self.w.base, self.w.abo, self.w.catalog, execute=ctx.execute, hooks=self.w.hooks(), meminfo=str(self.w.root / 'nomem'))
        self.assertEqual(info['cores'], 8)
        self.assertTrue(info['blkio'])
        self.assertEqual(info['manifest']['rows'], len(kit.WORLD))
        self.assertEqual(info['manifest']['statuses'], {'ok': 16, 'error': 2})
        self.assertIsNone(info['final_v1'])
        result = runner.preflight(self.w.base, self.w.tools_sha, execute=ctx.execute)
        self.assertTrue(result['success'])
        self.assertEqual(result['worker'], dict(image=runner.WORKER_IMAGE_ID, revision='e1190a9fed86', glbSha256=base.WORKER_SHA, exports=9, runtime=dict(node='22.0.0', v8='12.4', openssl='3.0.0')))
        class WrongImage(kit.FakeDocker):
            def __call__(self, argv, **kw):
                if argv[:3] == ['docker', 'image', 'inspect']:
                    return subprocess.CompletedProcess(argv, 0, b'sha256:other\n', b'')
                return super().__call__(argv, **kw)
        with self.assertRaisesRegex(ValueError, 'container_image_pin'):
            runner.preflight(self.w.base, self.w.tools_sha, execute=WrongImage(self.w))

        class NoBlkio(kit.FakeDocker):
            def __call__(self, argv, **kw):
                if argv[:2] == ['docker', 'info']:
                    return subprocess.CompletedProcess(argv, 0, json.dumps(dict(Warnings=['WARNING: No blkio weight support'])).encode(), b'')
                return super().__call__(argv, **kw)
        self.assertFalse(runner.probe_blkio(NoBlkio(self.w)))

    def test_calibration_writes_reference_only_receipt(self):
        self.w.select()
        control = self.w.base / 'control-v1'
        refs = []
        for n in range(12):
            glb = self.w.abo / 'out/glb' / f'ref{n}.glb'
            glb.write_bytes(f'ref{n}'.encode())
            images = []
            for k in range(2):
                img = self.w.abo / 'out/img' / f'ref{n}-{k}.jpg'
                img.write_bytes(kit.jpeg(f'ref{n}-{k}'))
                images.append(dict(path=str(img), sha256=kit.sha(img.read_bytes()), width=1200, height=1200))
            refs.append(dict(id=f'R{n}', category='sehpa', family=f'f{n}', ext=[.6, .5, .4], pt='TABLE', primary=dict(path=str(glb), sha256=kit.sha(glb.read_bytes())), images=images))
        raw = b''.join(base.encode(r) for r in refs)
        (control / 'references-v1.jsonl').write_bytes(raw)
        (control / 'cv2-05f-policy.json').write_bytes(base.encode(self.w.policy))
        bctx = runner.BaseCtx(self.w.base, self.w.tools_sha, execute=kit.FakeDocker(self.w), hooks=self.w.hooks(), policy=self.w.policy)
        out = runner.calibrate(bctx, control / 'references-v1.jsonl', kit.sha(raw), 'seed')
        value = json.loads((control / 'calibration-v1.json').read_text())
        self.assertEqual(out['references'], 12)
        self.assertTrue(out['control']['passed'] and out['referenceFlagRate']['passed'])
        self.assertTrue(value['table']['sehpa']['consensus'])
        self.assertEqual(value['dhash']['pairs'], 12)
        self.assertGreaterEqual(value['dhash']['maxSafeThreshold'], self.w.policy['images']['dhashHammingThreshold'])
        self.assertEqual(sorted(value['ptSlugs']), ['TABLE'])

    def calibrate_refs(self, mutate, dhashes=None, threshold=None):
        if not (self.w.base / 'control-v1/candidates-v1.jsonl').exists():
            self.w.select()
        control = self.w.base / 'control-v1'
        refs = []
        for n in range(12):
            glb = self.w.abo / 'out/glb' / f'ref{n}.glb'
            glb.write_bytes(f'ref{n}'.encode())
            images = []
            for k in range(2):
                img = self.w.abo / 'out/img' / f'ref{n}-{k}.jpg'
                img.write_bytes(kit.jpeg(f'ref{n}-{k}'))
                images.append(dict(path=str(img), sha256=kit.sha(img.read_bytes()), width=1200, height=1200))
            refs.append(dict(id=f'R{n}', category='sehpa', family=f'f{n}', ext=[.6, .5, .4], pt='TABLE', primary=dict(path=str(glb), sha256=kit.sha(glb.read_bytes())), images=images))
        mutate(refs)
        raw = b''.join(base.encode(r) for r in refs)
        (control / 'references-v1.jsonl').write_bytes(raw)
        (control / 'cv2-05f-policy.json').write_bytes(base.encode(self.w.policy))
        docker = kit.FakeDocker(self.w)
        docker.dhash_override = {str(self.w.abo / 'out/img' / f'ref{n}-{k}.jpg'): h for (n, k), h in (dhashes or {}).items()}
        policy = copy.deepcopy(self.w.policy)
        if threshold is not None:
            policy['images']['dhashHammingThreshold'] = threshold
        (control / 'cv2-05f-policy.json').write_bytes(base.encode(policy))
        bctx = runner.BaseCtx(self.w.base, self.w.tools_sha, execute=docker, hooks=self.w.hooks(), policy=policy)
        return runner.calibrate(bctx, control / 'references-v1.jsonl', kit.sha(raw), 'seed'), json.loads((control / 'calibration-v1.json').read_text())

    def test_calibration_dhash_ignores_byte_identical_and_sub_800_px_images(self):
        def mutate(refs):
            same = refs[0]['images'][0]
            refs[0]['images'].append(dict(same))                                    # byte-identical duplicate (distance 0)
            refs[1]['images'].append(dict(refs[1]['images'][0], path=str(self.w.abo / 'out/img/ref1-0.jpg'), width=640, height=480, sha256='9' * 64))   # sub-800 px
        out, value = self.calibrate_refs(mutate)
        self.assertEqual(value['dhash']['excludedImages'], 2)
        self.assertEqual(value['dhash']['pairs'], 12)                              # one eligible pair per reference
        self.assertGreaterEqual(value['dhash']['closestPair']['distance'], 1)
        # a record without sizes cannot be calibrated
        with self.assertRaisesRegex(ValueError, 'reference_image_size_missing'):
            self.w.base.joinpath('calibration-work-v1').rename(self.w.base / 'calibration-work-old')
            os.remove(self.w.base / 'control-v1/calibration-v1.json')
            self.calibrate_refs(lambda refs: refs[0]['images'][0].pop('width'))

    def test_calibration_is_record_level_a_re_encoded_pair_no_longer_fails_and_is_listed(self):
        # 3 images; ref0-0 and ref0-1 are the same photo re-encoded (distance 0), ref0-2 differs: the pair-level rule failed here, the record-level rule passes
        def mutate(refs):
            refs[0]['images'].append(dict(refs[0]['images'][0], path=str(self.w.abo / 'out/img/ref0-2.jpg'), sha256=kit.sha(kit.jpeg('ref0-2'))))
            (self.w.abo / 'out/img/ref0-2.jpg').write_bytes(kit.jpeg('ref0-2'))
        out, value = self.calibrate_refs(mutate, dhashes={(0, 0): '0' * 16, (0, 1): '0' * 16, (0, 2): 'f' * 16}, threshold=4)
        self.assertEqual(value['dhash']['criterion'], 'record_level_min_distinct')
        self.assertEqual(value['dhash']['pairLevelMaxSafeThreshold'], -1)           # the old rule would have refused everything but -1
        self.assertGreaterEqual(value['dhash']['maxSafeThreshold'], 4)
        self.assertEqual(len(value['dhash']['droppedDuplicates']), 1)
        dropped = value['dhash']['droppedDuplicates'][0]
        self.assertEqual((dropped['record'], dropped['distance']), ('R0', 0))
        self.assertNotEqual(dropped['sha256'], dropped['keptSha256'])

    def test_calibration_steps_the_threshold_down_for_a_record_that_would_fall_below_two(self):
        # R0 has two images 3 bits apart: distinct at threshold <= 2, one image from 3 on. The template value 4 must be refused, and 2 accepted
        dh = {(0, 0): '0' * 16, (0, 1): '0' * 15 + '7'}
        with self.assertRaisesRegex(ValueError, 'dhash_threshold_breaks_reference_record_largest_safe_2'):
            self.calibrate_refs(lambda refs: None, dhashes=dh, threshold=4)
        os.remove(self.w.base / 'control-v1/calibration-v1.json') if (self.w.base / 'control-v1/calibration-v1.json').exists() else None
        shutil.rmtree(self.w.base / 'calibration-work-v1')
        out, value = self.calibrate_refs(lambda refs: None, dhashes=dh, threshold=2)
        self.assertEqual(value['dhash']['maxSafeThreshold'], 2)
        self.assertEqual(value['dhash']['droppedDuplicates'], [])                    # nothing is dropped at 2

    def test_calibration_uses_its_own_min_informative_and_reports_verdict_coverage(self):
        out, value = self.calibrate_refs(lambda refs: None)
        self.assertEqual(self.w.policy['frontScreen']['calibrationMinInformative'], 4)
        self.assertLess(self.w.policy['frontScreen']['calibrationMinInformative'], 10)
        self.assertEqual(out['coverage'], dict(categories=1, withVerdict=1, referencesInVerdictCategories=12))
        self.assertTrue(value['table']['sehpa']['consensus'])

    def test_references_builder_uses_abo_mapped_category_and_distinct_eligible_images(self):
        mapped = [dict(id='B1', item_id='B1', slug='sehpa', pt='TABLE', ext=[.5, .5, .5]), dict(id='B2', item_id='B2', slug='tablo', pt='ART', ext=[.5, .5, .1])]
        families = {'sehpa|a': ['B1'], 'tablo|b': ['B2']}
        files = {'/c/p1.glb': b'p1', '/c/p2.glb': b'p2', '/a/out/img/x.jpg': b'x', '/a/out/img/y.jpg': b'y', '/a/out/img/z.jpg': b'z', '/a/out/img/w.jpg': b'x'}
        final = {'abo-B1': dict(primary=dict(root='catalog', path='p1.glb', sha256=kit.sha(b'p1'))), 'abo-B2': dict(primary=dict(root='catalog', path='p2.glb', sha256=kit.sha(b'p2')))}
        manifest = {'B1': dict(images=[dict(file='x.jpg'), dict(file='w.jpg'), dict(file='y.jpg'), dict(file='z.jpg')]), 'B2': dict(images=[])}
        sizes = {b'x': (1200, 1200), b'y': (700, 900), b'z': (1000, 800)}

        def read_file(path, sha):
            raw = files[path]
            assert sha is None or kit.sha(raw) == sha
            return raw
        refs = runner.build_references(mapped, families, ['B1', 'B2'], final, manifest, dict(catalog='/c', abo='/a'), read_file, lambda raw: sizes[raw])
        self.assertEqual([r['category'] for r in refs], ['sehpa', 'tablo'])          # the abo-mapped slug
        # byte-identical x/w collapse to one image, y is under 800 px, z is kept
        self.assertEqual(len(refs[0]['images']), 2)
        self.assertEqual(sorted(i['width'] for i in refs[0]['images']), [1000, 1200])
        self.assertNotIn(700, [i['width'] for i in refs[0]['images']])
        self.assertEqual(refs[0]['primary'], dict(path='/c/p1.glb', sha256=kit.sha(b'p1')))
        self.assertEqual(refs[1]['images'], [])
        with self.assertRaisesRegex(ValueError, 'reference_unknown_id'):
            runner.build_references(mapped, families, ['B3'], final, manifest, dict(catalog='/c', abo='/a'), read_file, lambda raw: (1, 1))

    def test_pilot_report_is_read_only_and_applies_the_go_no_go_numbers(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        before = (self.w.base / 'observations.jsonl').read_bytes()
        report = runner.pilot_report(ctx, risky_ids=['B0000000A2'])
        self.assertEqual((self.w.base / 'observations.jsonl').read_bytes(), before)
        self.assertEqual(report['nonRiskyLiveItems'], 11)                           # 12 live items minus the risky one
        self.assertAlmostEqual(report['passThroughS1toS4'], 8 / 11)
        self.assertEqual(report['containerFailureItems'], 0)
        self.assertEqual(set(report['secondsPerItem']), set(runner.STAGE_ORDER))
        self.assertIn('go', report)
        self.assertGreaterEqual(report['projectedWallSeconds'], 0)

    def test_render_sample_uses_pinned_blender_and_900s(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        # make one primary a real (tiny) GLB with the meshopt extension so the decode container runs first
        state = runner.load_state(ctx)
        item = runner.verified_summary(ctx, state, 's4', 0)['items']['abo-B0000000A1']
        s4 = json.loads(Path(item['receipts']['s4']['path']).read_text())
        out = runner.render_sample(ctx, ['B0000000A1', 'B0000000A3'])
        self.assertEqual(sorted(out), ['abo-B0000000A1', 'abo-B0000000A3'])
        blender = [(argv, t) for argv, t in ctx.execute.runs if kit.base.BLENDER in argv]
        self.assertEqual(len(blender), 2)
        self.assertTrue(all(t == 900 for _, t in blender))
        self.assertTrue(all('--factory-startup' in a and '--disable-autoexec' in a and '--network=none' in a for a, _ in blender))
        self.assertIn('render-evidence.py', ' '.join(blender[0][0]))
        with self.assertRaisesRegex(ValueError, 'sample_item_not_passed'):
            runner.render_sample(ctx, ['B0000000A5'], out_name='render-v2')

    def test_cli_requires_pins(self):
        self.w.full()
        err = subprocess.run([sys.executable, '-I', '-B', str(HERE / 'run-cv2-05f.py'), 'verify', '--base', str(self.w.base)], capture_output=True, text=True)
        self.assertEqual(err.returncode, 1)
        self.assertIn('"success": false', err.stderr)


OLD_ID = 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'
NEW_ID = 'sha256:a1b959f9c1c20bce1916e1118ff6386aa7dbdb108532edee44838ca575006a12'
NINE = ['buildMobileDerivative', 'buildParametricBox', 'computeBounds', 'computeHeightMap', 'inspectGlb', 'normalizeGlb', 'readGlb', 'validateGlb', 'writeGlb']


class ReplacementWorkerImage(WorldCase):
    """The 05a7 worker image is gone; the rebuild of e1190a9 runs by id and is verified fail-closed (run log, "Rebuild of the pinned worker image")."""

    def preflight(self, docker):
        return runner.preflight(self.w.base, self.w.tools_sha, execute=docker)

    def test_constants_split_the_running_image_from_the_receipt_lineage_label(self):
        self.assertEqual(runner.RECEIPT_IMAGE_ID, OLD_ID)
        self.assertEqual(runner.WORKER_IMAGE_ID, NEW_ID)
        self.assertEqual(base.WORKER, NEW_ID)
        self.assertEqual(runner.WORKER_REVISION, 'e1190a9fed86')
        self.assertEqual(list(runner.WORKER_EXPORTS), NINE)
        self.assertEqual(base.WORKER_SHA, '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9')
        # the pinned 05a7 runner bytes and A's receipt pin are unchanged
        self.assertEqual(base.digest((HERE / 'run-cv2-05a7.py').read_bytes()), runner.BASE05A7_SHA)
        self.assertEqual(runner.ORIG_TOOLS['keyif-a01-runtime.json'], '5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84')
        self.assertNotIn(OLD_ID, (HERE / 'run-cv2-05f.py').read_text())  # the runner never spells the old id; RECEIPT_IMAGE_ID is taken from the pinned 05a7 module

    def test_every_container_runs_by_the_full_rebuild_id_never_by_tag_or_old_id(self):
        ctx = self.w.full()
        runner.run_stage(ctx, 's1', 0)
        self.assertTrue(ctx.execute.runs)
        for argv, _ in ctx.execute.runs:
            image = argv[argv.index('--entrypoint') + 2]
            self.assertEqual(image, NEW_ID)
            self.assertNotIn(OLD_ID, argv)
        writable = self.w.base / 'argv-out'
        writable.mkdir(exist_ok=True)
        inputs = [self.w.base / 'control-v1/candidates-v1.jsonl']
        # Y2: the guard compares with the module constant, so a stray assignment to base.WORKER (even to a well-formed foreign id) is refused
        for bad in ('renoda/cv2-05f-runtime:e1190a9-rebuild', 'sha256:short', 'sha256:' + '1' * 64):
            with unittest.mock.patch.object(base, 'WORKER', bad):
                with self.assertRaisesRegex(ValueError, 'container_image_not_a_pinned_id'):
                    base.container_argv(ctx.tools, writable, inputs, 'node', ['x.mjs'], roots=ctx.roots)

    def test_blender_containers_are_allowed_by_their_pinned_id(self):
        ctx = self.w.full()
        writable = self.w.base / 'argv-out2'
        writable.mkdir(exist_ok=True)
        argv, _, _ = base.container_argv(ctx.tools, writable, [], 'blender', ['x.py'], roots=ctx.roots)
        self.assertEqual(argv[argv.index('--entrypoint') + 2], base.BLENDER)

    def test_preflight_reports_the_verified_worker_facts_and_probes_hardened(self):
        docker = kit.FakeDocker(self.w)
        result = self.preflight(docker)
        self.assertEqual(result['worker']['image'], NEW_ID)
        probes = [argv for argv, _ in docker.runs]
        self.assertEqual(len(probes), 1)
        argv = probes[0]
        self.assertEqual(argv[argv.index('--entrypoint') + 1:argv.index('--entrypoint') + 3], ['node', NEW_ID])
        for flag in ('--rm', '--pull=never', '--network=none', '--ipc=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges'):
            self.assertIn(flag, argv)
        self.assertNotIn('--privileged', argv)
        self.assertFalse(any('docker.sock' in part or part == '-v' or part == '--volume' for part in argv))

    def test_preflight_refuses_a_wrong_revision_label(self):
        docker = kit.FakeDocker(self.w)
        docker.revision = '7f7b5ede87c6'
        with self.assertRaisesRegex(ValueError, 'worker_revision_label_mismatch'):
            self.preflight(docker)
        docker.revision = ''
        with self.assertRaisesRegex(ValueError, 'worker_revision_label_mismatch'):
            self.preflight(docker)

    def test_preflight_refuses_a_different_glb_module(self):
        for sha in ('b87cb5404694948394760844624c64a01e9a941bd73d36b9dd4700b3e21f411b', '9743a3cbcb87cc2fcfeeed37baa1148f6a131ace53130586b08095e7cc4379e8', '', None):
            docker = kit.FakeDocker(self.w)
            docker.probe = dict(sha256=sha, exports=NINE)
            with self.assertRaisesRegex(ValueError, 'worker_module_sha_mismatch'):
                self.preflight(docker)

    def test_preflight_refuses_a_different_export_list(self):
        for exports in (NINE[:-1], NINE + ['extraExport'], [], [x.upper() for x in NINE]):
            docker = kit.FakeDocker(self.w)
            docker.probe = dict(sha256=base.WORKER_SHA, exports=exports)
            with self.assertRaisesRegex(ValueError, 'worker_exports_mismatch'):
                self.preflight(docker)

    def test_preflight_refuses_a_different_image_id_or_a_tag(self):
        class OtherId(kit.FakeDocker):
            def __call__(self, argv, **kw):
                if argv[:3] == ['docker', 'image', 'inspect'] and any('Labels' in a for a in argv):
                    return subprocess.CompletedProcess(argv, 0, b'sha256:' + b'0' * 64 + b'\te1190a9fed86\n', b'')
                return super().__call__(argv, **kw)
        with self.assertRaisesRegex(ValueError, 'container_image_pin'):
            self.preflight(OtherId(self.w))
        with unittest.mock.patch.object(base, 'WORKER', 'renoda/cv2-05f-runtime:e1190a9-rebuild'):
            with self.assertRaisesRegex(ValueError, 'worker_image_not_a_pinned_id'):
                runner.worker_identity(kit.FakeDocker(self.w))

    def test_preflight_still_requires_a_receipt_with_the_lineage_id(self):
        receipt = self.w.tools / 'keyif-a01-runtime.json'
        value = json.loads(receipt.read_bytes())
        self.assertEqual(value['imageId'], OLD_ID)
        with unittest.mock.patch.object(runner, 'RECEIPT_IMAGE_ID', NEW_ID):  # a receipt that names the new id is NOT what A's tools accept
            with self.assertRaisesRegex(ValueError, 'runtime_identity'):
                self.preflight(kit.FakeDocker(self.w))

    def test_probe_script_really_runs_under_node_and_hashes_before_importing(self):
        module = self.w.root / 'probe-module.mjs'
        module.write_text("export const b = 1;\nexport const a = 2;\nconsole.log('noise from the module');\n")
        done = subprocess.run(['node', '-e', runner.probe_script(str(module))], check=True, capture_output=True, timeout=60)
        lines = done.stdout.decode().strip().splitlines()
        facts = json.loads(lines[-1])
        self.assertEqual(facts['sha256'], kit.sha(module.read_bytes()))
        self.assertEqual(facts['exports'], ['a', 'b'])
        self.assertIn('node', facts['versions'])
        self.assertEqual(lines[0], 'noise from the module')   # the module ran only after the hash was taken; the verdict is the LAST line
        # a module that tampers with fs.readFileSync after the hash cannot change the hash already taken
        module.write_text("import fs from 'node:fs';\nfs.readFileSync = () => Buffer.from('lie');\nexport const a = 1;\n")
        done = subprocess.run(['node', '-e', runner.probe_script(str(module))], check=True, capture_output=True, timeout=60)
        self.assertEqual(json.loads(done.stdout.decode().strip().splitlines()[-1])['sha256'], kit.sha(module.read_bytes()))

    def test_default_probe_script_names_the_pinned_module(self):
        self.assertEqual(runner.PROBE_SCRIPT, runner.probe_script(base.WORKER_MODULE))
        self.assertIn(json.dumps(base.WORKER_MODULE), runner.PROBE_SCRIPT)

    def test_a_timed_out_probe_container_is_stopped_and_killed(self):
        class Hang(kit.FakeDocker):
            def __call__(self, argv, **kw):
                if argv[:2] == ['docker', 'run']:
                    self.calls.append((list(argv), kw.get('timeout')))
                    raise subprocess.TimeoutExpired(argv, kw.get('timeout'))
                return super().__call__(argv, **kw)
        docker = Hang(self.w)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.preflight(docker)
        run = next(a for a, _ in docker.calls if a[:2] == ['docker', 'run'])
        name = run[run.index('--name') + 1]
        self.assertTrue(name.startswith('cv2-05f-probe-'))
        later = [a for a, _ in docker.calls if a[:2] in (['docker', 'stop'], ['docker', 'kill'])]
        self.assertEqual(later, [['docker', 'stop', '--time', '5', name], ['docker', 'kill', name]])

    def test_control_is_written_only_after_the_worker_identity_passed_and_records_it(self):
        self.w.select()
        docker = kit.FakeDocker(self.w)
        docker.revision = 'wrong'
        control = self.w.base / 'control-v1/control.json'
        with self.assertRaisesRegex(ValueError, 'worker_revision_label_mismatch'):
            runner.make_control(self.w.base, self.w.tools_sha, 2, False, {}, execute=docker)
        self.assertFalse(control.exists())
        self.w.finish_control(2)
        value = json.loads(control.read_text())
        self.assertEqual(value['workerIdentity'], dict(image=NEW_ID, revision='e1190a9fed86', glbSha256=base.WORKER_SHA, exports=9, runtime=dict(node='22.0.0', v8='12.4', openssl='3.0.0')))

    def test_stages_refuse_a_control_without_the_attested_worker_identity(self):
        self.w.full()
        control = self.w.base / 'control-v1/control.json'
        good = json.loads(control.read_text())
        for mutate in (lambda v: v.pop('workerIdentity'), lambda v: v['workerIdentity'].update(revision='7f7b5ede87c6'),
                       lambda v: v['workerIdentity'].update(glbSha256='0' * 64), lambda v: v['workerIdentity'].update(exports=8), lambda v: v['workerIdentity'].update(image=OLD_ID)):
            bad = copy.deepcopy(good)
            mutate(bad)
            raw = base.encode(bad)
            control.write_bytes(raw)
            with self.assertRaisesRegex(ValueError, 'worker_identity_not_attested'):
                runner.Ctx(self.w.base, self.w.tools_sha, control, kit.sha(raw), execute=kit.FakeDocker(self.w))

    def test_probe_script_reads_the_pinned_module_and_prints_sha_and_sorted_exports(self):
        self.assertIn(base.WORKER_MODULE, runner.PROBE_SCRIPT)
        self.assertIn('createHash(\'sha256\')', runner.PROBE_SCRIPT)
        self.assertIn('Object.keys(m).sort()', runner.PROBE_SCRIPT)


class StaticData(unittest.TestCase):
    roles = json.loads((ROOT / 'packages/catalog-manifest/data/category-roles.json').read_text())
    defaults = json.loads((HERE / 'bulk-mount-defaults.json').read_text())

    def test_mount_defaults_reviewed_against_a_table_and_role_table(self):
        a_script = (A_TOOLS / 'build-a04-cohort-contracts.py').read_text()
        grab = lambda name: set(re.findall(r"'([a-z-]+)'", re.search(name + r' = \{([^}]*)\}', a_script).group(1)))
        ceiling, wall, hint = grab('CEILING'), grab('WALL'), grab('SURFACE_HINT')
        cats = self.defaults['categories']
        self.assertEqual(len(cats), 46)
        self.assertEqual({c for c, v in cats.items() if v['a04Anchor'] == 'CEILING'}, ceiling)
        self.assertEqual({c for c, v in cats.items() if v['a04Anchor'] == 'WALL' and c != 'perde'}, wall)
        self.assertEqual({c for c, v in cats.items() if v.get('surfaceHint')}, hint)
        self.assertEqual(set(self.defaults['itemOverrides']), set(re.findall(r"'(abo-[A-Z0-9]+)'", re.search(r'WALL_IDS = \{([^}]*)\}', a_script).group(1))))
        self.assertEqual(cats['yatak-basligi'], dict(a04Anchor='FLOOR', mount='floor'))

    def test_mount_default_conflict_count_is_zero(self):
        conflicts = [c for c, v in self.defaults['categories'].items() if v['mount'] not in self.roles[c]['mounts']]
        self.assertEqual(conflicts, [])
        for c, v in self.defaults['categories'].items():
            self.assertIn(c, self.roles)
            self.assertEqual(v.get('unsupported') == 'role_unsupported', self.roles[c]['role'] != 'object', c)
            self.assertIn(v['a04Anchor'], ('FLOOR', 'WALL', 'CEILING'))
            # surface-only roles emit mount 'surface'; every other default equals the anchor family
            expected = 'surface' if self.roles[c]['mounts'] == ['surface'] or c == 'kirlent' else {'FLOOR': 'floor', 'WALL': 'wall', 'CEILING': 'ceiling'}[v['a04Anchor']]  # kirlent: owner decision 2026-10-29
            self.assertEqual(v['mount'], expected, c)

    def test_committed_tools_list_is_current(self):
        pins = {}
        for line in (HERE / 'cv2-05f-tools.sha256').read_text().splitlines():
            if line and not line.startswith('#'):
                sha, name = line.split('  ')
                pins[name] = sha
        self.assertEqual(set(pins), set(runner.A_TOOL_NAMES) | set(runner.B_TOOL_NAMES))
        for name in runner.B_TOOL_NAMES:
            self.assertEqual(pins[name], base.digest((HERE / name).read_bytes()), f'{name}: regenerate cv2-05f-tools.sha256')
        for name in runner.A_TOOL_NAMES:
            self.assertEqual(pins[name], runner.ORIG_TOOLS[name], name)

    def test_excluded_families_file_shape(self):
        data = json.loads((HERE / 'excluded-families.json').read_text())
        self.assertEqual(sorted(data['droppedModelIds']), ['B07B4Z9BS4', 'B07WBYQQ8F', 'B0857JPHNF'])
        members = {m for v in data['families'].values() for m in v} - set(data['droppedModelIds'])
        self.assertEqual(len(members), 9)

    def test_reason_codes_exist_in_the_catalog_manifest_vocabularies(self):
        source = (ROOT / 'packages/catalog-manifest/src/a09-adapter.ts').read_text()
        vocab = {}
        for name in ('A09_REVIEW_REASONS', 'A09_BUDGET_REASONS', 'A09_EVIDENCE_REASONS'):
            block = re.search(name + r': readonly string\[\] = Object\.freeze\(\[(.*?)\]\);', source, re.S).group(1)
            vocab[name] = set(re.findall(r"'([a-z][a-z0-9_]*)'", block))
        every = set().union(*vocab.values())
        self.assertGreater(len(every), 80)
        table = json.loads((HERE / 'reason-codes.json').read_text())
        self.assertEqual(sorted(table['codes']), list(table['codes']))
        for code, reason in {**table['codes'], **table['statuses']}.items():
            self.assertIn(reason, every, f'{code} -> {reason}')
        for reason in table['builderReasons']:
            self.assertIn(reason, every, reason)
        for flag in table['informationFlags']:
            self.assertRegex(flag, r'^[a-z][a-z0-9_]*$')
        self.assertTrue(set(table['builderReasons']) <= set(table['precedence']))
        self.assertTrue(set(table['precedence']) <= every)
        # the adapter's bulk flag dispositions know every information flag
        for flag in table['informationFlags']:
            self.assertIn(flag, source)

    def test_every_code_of_the_pinned_a_tools_is_mapped(self):
        table = json.loads((HERE / 'reason-codes.json').read_text())
        origin = (A_TOOLS / 'normalize-origin.mjs').read_text()
        a04 = set(re.findall(r"fail\('([A-Z_]+)'\)", origin)) | set(re.findall(r"return '([A-Z_]+)'", origin))
        prepare = (A_TOOLS / 'prepare.mjs').read_text()
        s1 = set(re.findall(r"errors\.push\('([A-Z_]+)'\)", prepare)) | {'INVALID_GEOMETRY', 'WORKER_FAILURE', 'LOCKED_BORDER_TOPOLOGY', 'MOBILE_DERIVATIVE_FAILED', 'MOBILE_VALIDATION'}
        for code in a04 | s1:
            self.assertIn(code, table['codes'], code)
        statuses = set(re.findall(r"status:'([a-z_]+)'", prepare)) - {'numeric_pass'}
        for status in statuses:
            self.assertIn(status, table['statuses'], status)
        # the controller's own codes
        for code in ('PRIMARY_CHANGED', 'MOBILE_DERIVATIVE_FAILED', 'MOBILE_VALIDATION'):
            self.assertIn(code, table['codes'])
        for status in ('decode_failure', 'quarantined'):
            self.assertIn(status, table['statuses'])


if __name__ == '__main__':
    unittest.main()
