"""Synthetic A08b contracts and mocked subprocesses only: no real assets/Docker/network."""
import contextlib
import copy
import importlib.util
import io
import json
from pathlib import Path
import struct
import subprocess
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


b = load('builder08b', 'build-a08b-pilot-contracts.py')
f = load('final08b', 'run-a08b-final-a01.py')
a04 = b.load_a04()


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(value if isinstance(value, bytes) else json.dumps(value).encode())
    return b.sha(path)


def jsonl(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    return b.sha(path)


def glb():
    raw = json.dumps(dict(asset=dict(version='2.0', generator='synthetic'), nodes=[], accessors=[])).encode()
    raw += b' ' * (-len(raw) % 4)
    return struct.pack('<IIIII', 0x46546C67, 2, 20 + len(raw), len(raw), 0x4E4F534A) + raw


class CompletionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='a08b-test-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / 'catalog-assets'
        self.root.mkdir()
        self.pins = copy.deepcopy(b.PINS)
        snapshot = []
        for sid, pin in self.pins.items():
            primary = self.root / pin['primary']
            pin['primary_sha'] = write(primary, glb())
            bounds = dict(min=[-1, 0, -1], max=[1, 2, 1])
            stats = dict(bounds=bounds, size=dict(width=2, height=2, depth=2))
            receipt = dict(source_id=sid, status='numeric_pass', terminal=True, import_ready=False,
                           primary=dict(path=str(primary), sha256=pin['primary_sha'], stats=stats),
                           metadata=dict(schema_version=1, source_id=sid, source_kind='fixture' if sid == b.DOOR else 'sam',
                                         import_ready=False, legacy_metadata=dict(keep='original')))
            pin['a01_sha'] = write(self.root / pin['a01'], receipt)
            views = []
            for i in range(3):
                image = (self.root / pin['render']).parent / f'{i}.png'
                views.append(dict(path=str(image), sha256=write(image, b'fake image'), width=1000, height=1000))
            render = dict(source_id=sid, source=dict(path=str(primary), sha256=pin['primary_sha']),
                          kind='final_glb_visual_evidence', status='evidence_only', terminal=True,
                          source_hash_unchanged=True, import_ready=False, visual_pass=False,
                          expected_bounds_gltf=bounds, views=views)
            pin['render_sha'] = write(self.root / pin['render'], render)
            snapshot.append(dict(source_id=sid, a01_receipt_path=str(b.SERVER_ROOT / pin['a01']),
                                 a01_receipt_sha256=pin['a01_sha'], source_asset_generator='synthetic'))
        self.snapshot = self.root / 'inputs.json'
        snapshot_sha = write(self.snapshot, snapshot)
        for obj, key, value in ((b, 'PINS', self.pins), (b, 'SNAPSHOT_SHA', snapshot_sha), (f, 'helpers', lambda: b)):
            p = patch.object(obj, key, value)
            p.start()
            self.addCleanup(p.stop)
        self.base = self.root / 'a08b-20261025'
        self.base.mkdir()
        self.run = self.root / 'a04-20261024/pilot-v5'
        self.run.mkdir(parents=True)
        self.tools = self.root / 'a01-20261023/tools-reviewed-r5'
        self.tools04 = self.root / 'a04-20261024/tools-reviewed-v5'
        runtime = dict(a04.PIN, imageTag='synthetic-tag')
        runtime_sha = write(self.tools / 'keyif-a01-runtime.json', runtime)
        prepare_sha = write(self.tools / 'prepare.mjs', b'fake prepare')
        for key, value in (('RUNTIME_SHA', runtime_sha), ('PREPARE_SHA', prepare_sha)):
            p = patch.object(b, key, value)
            p.start()
            self.addCleanup(p.stop)
        write(self.tools04 / 'keyif-a01-runtime.json', runtime)
        write(self.tools04 / 'run-a04-pilot.py', (HERE / 'run-a04-pilot.py').read_bytes())
        write(self.tools04 / 'normalize-origin.mjs', (HERE / 'normalize-origin.mjs').read_bytes())
        pending = b.build(self.root, self.snapshot)
        self.approved = [dict(r, root_approval='approved') for r in pending]
        self.contracts = self.base / 'approved.jsonl'
        contract_sha = jsonl(self.contracts, self.approved)
        jsonl(self.tools04 / 'approved-contracts.jsonl', self.approved)
        observations = []
        for row in self.approved:
            sid = row['source_id']
            rp = self.run / sid / 'receipt.json'
            opening = sid == b.DOOR
            receipt = dict(schema_version=1, recipe_version=a04.VERSION, source_id=sid, terminal=True,
                           import_ready=False, visual_pass=False, provenance_pass=False, source_hash_unchanged=True,
                           tool_sha256=b.A04_TOOL_SHA, metadata=a04.activate_contract(row),
                           source=dict(path=row['source_path'], sha256=row['input_sha256']), runtime=runtime,
                           status=row['pilot_expected_status'], action=row['pilot_expected_action'],
                           source_asset_generator='synthetic', output_asset_generator=None if opening else 'synthetic',
                           reason='UNRESOLVED_OR_EXCLUDED_BINDING' if opening else None,
                           translation=None if opening else [0, 0, 0], output=None)
            if not opening:
                staged = self.run / sid / 'staged.glb'
                data = Path(row['source_path']).read_bytes()
                write(staged, data)
                receipt.update(output=dict(path=str(staged), sha256=b.sha(staged), bytes=len(data)), dropped_texture_names=[])
                fields = dict(dropped_identity_trs=0, dropped_near_identity_trs=[], position_range_float32_normalized=0, spec_default_fields_added=[], preserved_residual=[0, 0, 0])
                receipt.update(fields)
                receipt['proof'] = dict(fields, original_residual=[0, 0, 0], dropped_texture_names=[])
            write(rp, receipt)
            result = a04.verify_result(dict(sources={sid: Path(row['source_path'])}, pin=runtime),
                                      dict(output=self.run, activated={sid: a04.activate_contract(row)}), row, b.A04_TOOL_SHA)
            observations.append(dict(result, source_hash_unchanged=True))
        obs_sha = jsonl(self.run / 'observations.jsonl', observations)
        summary_sha = write(self.run / 'SUMMARY.json', dict(cohort=True, run_label='v5', explicit_candidates=3,
                            statuses=dict(staged=2, quarantined=1), expected_results_match=True,
                            all_originals_unchanged=True, reviewed_tools_unchanged=True, import_ready=0))
        self.args = NS(catalog_root=self.root, a04_run=self.run, output_root=self.base / 'final-v1',
                       tools=self.tools, inputs=self.snapshot, contracts=self.contracts,
                       contracts_sha256=contract_sha, observations_sha256=obs_sha, summary_sha256=summary_sha)

    def preflight(self):
        return f.preflight(self.args)

    def publish(self, plan, *, mobile=False, mutate=None):
        run = plan['output'] / 'results/run-01'
        write(run / 'runtime.json', dict(plan['pin'], mode='repair', recipe_version='a01-v1', actualExports=sorted(plan['pin']['exports'])))
        results = []
        for row in plan['rows']:
            sid = row['source_id']
            primary_path = run / sid / 'primary.glb'
            write(primary_path, Path(row['source_path']).read_bytes())
            source = b.read_json(row['a04_lineage']['original_a01_receipt']['path'])
            primary = dict(path=str(primary_path), sha256=b.sha(primary_path), bytes=primary_path.stat().st_size,
                           errors=[], stats=source['primary']['stats'])
            derivative = None
            if mobile:
                mp = run / sid / 'mobile.glb'
                write(mp, b'mobile bytes')
                derivative = dict(path=str(mp), sha256=b.sha(mp), bytes=mp.stat().st_size, errors=[],
                                  stats=dict(triangleCount=4, maxTextureSize=1024, hasDefaultScene=True,
                                             primitivesWithoutNormals=0, bounds=source['primary']['stats']['bounds']))
            receipt = dict(schema_version=1, source_id=sid, status='numeric_pass', terminal=True, mode='repair',
                           recipe_version='a01-v1', recipe='preserve', input_sha256=row['input_sha256'],
                           metadata=copy.deepcopy(row), runtime=copy.deepcopy(plan['pin']), tool_sha256=b.PREPARE_SHA,
                           import_ready=False, visual_pass=False, provenance_pass=False,
                           primary=primary, mobile=derivative,
                           warnings=[] if mobile else [dict(code='MOBILE_DERIVATIVE_FAILED')])
            if mutate:
                mutate(receipt)
            write(run / sid / 'receipt.json', receipt)
            results.append(receipt)
        jsonl(run / 'results.jsonl', results)

    def execute(self, plan, callback):
        with contextlib.redirect_stdout(io.StringIO()):
            code = f.execute(plan, runner=callback)
        return code, b.read_json(plan['output'] / 'SUMMARY.json')

    def test_imports_do_not_create_files_or_execute_commands(self):
        with patch('subprocess.run', side_effect=AssertionError('subprocess on import')), \
             patch.object(Path, 'mkdir', side_effect=AssertionError('mkdir on import')), \
             patch.object(Path, 'write_bytes', side_effect=AssertionError('write on import')):
            load('no_io_builder', 'build-a08b-pilot-contracts.py')
            load('no_io_final', 'run-a08b-final-a01.py')

    def test_pending_contract_semantic_mismatch_and_wrong_partition(self):
        for change in ('pending', 'bounds', 'wrong_id'):
            altered = copy.deepcopy(self.approved)
            if change == 'pending': altered[0]['root_approval'] = 'pending'
            if change == 'bounds': altered[0]['expected_dimensions']['height'] = 99
            if change == 'wrong_id': altered[0]['source_id'] = 'other'
            args = copy.copy(self.args)
            args.contracts_sha256 = jsonl(self.contracts, altered)
            jsonl(self.tools04 / 'approved-contracts.jsonl', altered)
            with self.assertRaises(ValueError):
                f.preflight(args)
            self.assertFalse(args.output_root.exists())
        jsonl(self.contracts, self.approved)
        jsonl(self.tools04 / 'approved-contracts.jsonl', self.approved)

    def test_broken_output_symlink_and_non_preserved_actual_bytes(self):
        link = self.args.output_root
        link.symlink_to(self.base / 'missing')
        with self.assertRaisesRegex(ValueError, 'SYMLINK'):
            self.preflight()
        link.unlink()
        plan = self.preflight()
        def runner(cmd, **kw):
            self.publish(plan)
            (plan['output'] / 'results/run-01' / b.ORDINARY[0] / 'primary.glb').write_bytes(b'changed primary')
            return NS(returncode=0)
        code, summary = self.execute(plan, runner)
        self.assertEqual(code, 1)
        self.assertFalse(summary['complete'])

    def test_builder_missing_input_leaves_output_absent(self):
        source = self.root / self.pins[b.ORDINARY[0]]['primary']
        source.unlink()
        output = self.base / 'pending.jsonl'
        argv = ['builder', '--catalog-root', str(self.root), '--inputs', str(self.snapshot), '--output', str(output)]
        with patch('sys.argv', argv), patch('subprocess.run', side_effect=AssertionError('unexpected execution')), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(b.main(), 1)
        self.assertFalse(output.exists())

    def test_observation_partition_and_a04_receipt_digest_refuse(self):
        path = self.run / 'observations.jsonl'
        original = b.read_rows(path)
        for mutation in ('duplicate', 'receipt_hash', 'wrong_status'):
            rows = copy.deepcopy(original)
            if mutation == 'duplicate': rows[1] = rows[0]
            if mutation == 'receipt_hash': rows[0]['receipt_sha256'] = '0' * 64
            if mutation == 'wrong_status': rows[0]['status'] = 'quarantined'
            args = copy.copy(self.args)
            args.observations_sha256 = jsonl(path, rows)
            with self.assertRaises(ValueError):
                f.preflight(args)
            self.assertFalse(args.output_root.exists())
        jsonl(path, original)

    def test_r1_late_mutation_never_becomes_watcher_baseline(self):
        plan = self.preflight()
        exact = b.exact
        # Exercise every authenticated watched class, including non-GLB evidence.
        # This is the former gap: final row validation has succeeded, but the old
        # implementation has not yet constructed its late observed-hash baseline.
        for filename in plan['originals']:
            path = Path(filename)
            original = path.read_bytes()
            fired = []
            def mutate_after_validation(rows, ids=b.IDS):
                result = exact(rows, ids)
                if ids == b.ORDINARY:
                    path.write_bytes(original + b'\n')
                    fired.append(True)
                return result
            try:
                with self.subTest(path=filename), patch.object(b, 'exact', mutate_after_validation), \
                     patch('subprocess.run', side_effect=AssertionError('must not execute')):
                    with self.assertRaisesRegex(ValueError, 'PREFLIGHT_CHANGED|HASH_MISMATCH'):
                        self.preflight()
                    self.assertEqual(fired, [True])
                    self.assertFalse(self.args.output_root.exists())
            finally:
                path.write_bytes(original)

    def test_r1_retained_expectations_survive_plan_and_execution(self):
        plan = self.preflight()
        expected = dict(plan['originals'])
        sid = b.ORDINARY[0]
        self.assertEqual(expected[str(self.root / b.PINS[sid]['primary'])], b.PINS[sid]['primary_sha'])
        self.assertEqual(expected[str(self.snapshot)], b.SNAPSHOT_SHA)
        self.assertEqual(expected[str(self.run / 'SUMMARY.json')], self.args.summary_sha256)
        self.assertEqual(expected[str(self.run / 'observations.jsonl')], self.args.observations_sha256)
        self.assertEqual(expected[str(self.contracts)], self.args.contracts_sha256)
        required = {str(self.run / 'SUMMARY.json'), str(self.run / 'observations.jsonl'),
                    str(self.contracts), str(self.snapshot)}
        for directory, names in ((self.tools, ('prepare.mjs', 'keyif-a01-runtime.json')),
                                 (self.tools04, ('approved-contracts.jsonl', 'run-a04-pilot.py',
                                                 'normalize-origin.mjs', 'keyif-a01-runtime.json'))):
            required.update(str(directory / name) for name in names)
        for item in b.IDS:
            pin = b.PINS[item]
            required.update(str(self.root / pin[key]) for key in ('primary', 'a01', 'render'))
            render = b.read_json(self.root / pin['render'])
            required.update(v['path'] for v in render['views'])
            required.add(str(self.run / item / 'receipt.json'))
            if item in b.ORDINARY:
                required.add(str(self.run / item / 'staged.glb'))
        self.assertEqual(set(expected), required)
        self.assertEqual(len(required), 33)
        for filename in expected:
            path = Path(filename)
            original = path.read_bytes()
            try:
                path.write_bytes(original + b'\n')
                self.assertFalse(f.unchanged(plan), filename)
                with self.assertRaisesRegex(ValueError, 'PREFLIGHT_CHANGED'), \
                     patch('subprocess.run', side_effect=AssertionError('must not execute')):
                    f.execute(plan)
                self.assertFalse(self.args.output_root.exists())
                self.assertEqual(plan['originals'], expected)
            finally:
                path.write_bytes(original)

    def test_r1_metadata_is_parsed_from_the_authenticated_bytes(self):
        # A read/check followed by a second unvalidated JSON read would adopt
        # a replacement. Retained original stats also avoid postflight rereads.
        plan = self.preflight()
        expected_stats = copy.deepcopy(plan['primary_stats'])
        def runner(cmd, **kw):
            self.publish(plan)
            source_receipt = Path(plan['rows'][0]['a04_lineage']['original_a01_receipt']['path'])
            source_receipt.write_bytes(source_receipt.read_bytes() + b'\n')
            return NS(returncode=0)
        code, summary = self.execute(plan, runner)
        self.assertEqual(code, 1)
        self.assertFalse(summary['success'])
        self.assertFalse(summary['originals_unchanged'])
        self.assertEqual(plan['primary_stats'], expected_stats)
        self.assertEqual(summary['original_hashes'], plan['originals'])

    def test_exact_set_duplicate_missing_extra(self):
        for rows in ([dict(source_id=x) for x in b.IDS[:-1]], [dict(source_id=b.IDS[0])] * 3,
                     [dict(source_id=x) for x in (*b.IDS, 'extra')]):
            with self.assertRaisesRegex(ValueError, 'EXACT_ID_SET'):
                b.exact(rows)

    def test_fixed_door_and_pending_only_compatible_schema(self):
        rows = b.build(self.root, self.snapshot)
        a04.validate_rows(rows, require_approval=False, cohort=True)
        self.assertTrue(all(r['root_approval'] == 'pending' and not r['import_ready'] for r in rows))
        self.assertTrue(all(not r[k]['approved'] for r in rows for k in ('front_evidence', 'placement_evidence')))
        door = b.exact(rows)[b.DOOR]
        self.assertIn('/fix3-results-v1/', door['source_path'])
        self.assertIn('/render-fix3-v1/', door['front_evidence']['view_receipt_path'])
        self.assertEqual((door['binding_class'], door['pilot_expected_status']), ('opening', 'quarantined'))
        with self.assertRaises(a04.PilotError):
            a04.validate_rows(rows, cohort=True)

    def test_source_receipt_render_and_snapshot_pins_fail_before_output(self):
        for path in (self.root / self.pins[b.ORDINARY[0]]['primary'], self.root / self.pins[b.DOOR]['a01'],
                     self.root / self.pins[b.DOOR]['render'], self.snapshot):
            raw = path.read_bytes()
            path.write_bytes(raw + b' ')
            with self.assertRaises(ValueError):
                self.preflight()
            path.write_bytes(raw)
            self.assertFalse(self.args.output_root.exists())

    def test_summary_observation_contract_hash_pins(self):
        for key in ('summary_sha256', 'observations_sha256', 'contracts_sha256'):
            args = copy.copy(self.args)
            setattr(args, key, '0' * 64)
            with self.assertRaisesRegex(ValueError, 'HASH_MISMATCH'):
                f.preflight(args)
        self.assertFalse(self.args.output_root.exists())

    def test_opening_never_has_output(self):
        write(self.run / b.DOOR / 'staged.glb', b'forbidden')
        with self.assertRaisesRegex(ValueError, 'QUARANTINE'):
            self.preflight()

    def test_existing_partial_symlink_ancestor_and_overlap(self):
        for target in (self.base, self.run, self.root / 'a01-20261023'):
            args = copy.copy(self.args)
            args.output_root = target
            with self.assertRaises(ValueError):
                f.preflight(args)
        self.args.output_root.mkdir()
        with self.assertRaisesRegex(ValueError, 'EXCLUSIVE'):
            self.preflight()
        self.args.output_root.rmdir()
        link = self.base / 'link'
        link.symlink_to(self.tools, target_is_directory=True)
        args = copy.copy(self.args)
        args.output_root = link / 'new'
        with self.assertRaisesRegex(ValueError, 'SYMLINK'):
            f.preflight(args)

    def test_readonly_resources_no_credentials_and_180s_child(self):
        plan = self.preflight()
        cmd = f.command(plan, 'synthetic-name')
        for arg in ('--network=none', '--read-only', '--cpus=2', '--memory=3g', '--pids-limit=128', '/tmp:rw,size=256m', '--pull=never'):
            self.assertIn(arg, cmd)
        mounts = [cmd[i + 1] for i, arg in enumerate(cmd) if arg == '--mount']
        self.assertEqual(len(mounts), 4)
        self.assertEqual(sum(m.endswith(',readonly') for m in mounts), 3)
        self.assertIn(str(plan['output'] / 'results'), next(m for m in mounts if not m.endswith(',readonly')))
        self.assertNotIn(str(Path.home()), ' '.join(mounts))
        self.assertIn('timeoutMs=180000', (HERE / 'prepare.mjs').read_text())
        self.assertEqual(cmd[-4:], ['--concurrency', '2', '--mode', 'repair'])

    def test_preserved_nullable_mobile_success_and_inputs_unchanged(self):
        plan = self.preflight()
        def runner(cmd, **kw):
            self.assertEqual(kw['timeout'], 1200)
            self.publish(plan)
            return NS(returncode=0)
        code, summary = self.execute(plan, runner)
        self.assertEqual(code, 0)
        self.assertTrue(summary['success'] and summary['complete'] and summary['originals_unchanged'])
        self.assertEqual((summary['actual_results'], summary['primary_preserved'], summary['mobile_null'], summary['import_ready']), (2, 2, 2, 0))
        self.assertTrue(all(e['warnings'] for e in summary['evidence']))
        with self.assertRaises(ValueError):
            f.execute(plan, runner=runner)

    def test_mobile_built_success(self):
        plan = self.preflight()
        def runner(cmd, **kw):
            self.publish(plan, mobile=True)
            return NS(returncode=0)
        code, summary = self.execute(plan, runner)
        self.assertEqual((code, summary['mobile_built'], summary['mobile_null']), (0, 2, 0))

    def test_command_failure_does_not_accept_two_results(self):
        plan = self.preflight()
        def runner(cmd, **kw):
            self.publish(plan)
            return NS(returncode=9)
        code, summary = self.execute(plan, runner)
        self.assertEqual((code, summary['actual_results']), (1, 2))
        self.assertFalse(summary['complete'])
        self.assertEqual(summary['failure_reason'], 'COMMAND_FAILURE')

    def test_timeout_stops_named_container_and_publishes_failure(self):
        plan, calls = self.preflight(), []
        def runner(cmd, **kw):
            calls.append(cmd)
            if cmd[1] == 'run':
                raise subprocess.TimeoutExpired(cmd, kw['timeout'])
            return NS(returncode=0)
        code, summary = self.execute(plan, runner)
        self.assertEqual(code, 1)
        self.assertEqual(summary['failure_reason'], 'COMMAND_TIMEOUT')
        self.assertEqual(calls[1][:4], ['docker', 'stop', '--time', '5'])
        self.assertEqual(calls[0][calls[0].index('--name') + 1], calls[1][-1])

    def test_changed_original_fails_even_with_complete_results(self):
        plan = self.preflight()
        def runner(cmd, **kw):
            self.publish(plan)
            Path(plan['rows'][0]['source_path']).write_bytes(b'changed')
            return NS(returncode=0)
        code, summary = self.execute(plan, runner)
        self.assertEqual(code, 1)
        self.assertFalse(summary['originals_unchanged'])

    def test_bad_final_receipts_fail_closed(self):
        cases = [lambda r: r.update(recipe='worker-50000-1024'),
                 lambda r: r.update(terminal=False), lambda r: r.update(warnings=[]),
                 lambda r: r['metadata'].update(input_sha256='0'*64),
                 lambda r: r['runtime'].update(imageId='bad'),
                 lambda r: r['primary'].update(sha256='0'*64)]
        for i, mutate in enumerate(cases):
            plan = self.preflight()
            plan['output'] = self.base / f'bad-{i}'
            def runner(cmd, **kw):
                self.publish(plan, mutate=mutate)
                return NS(returncode=0)
            code, summary = self.execute(plan, runner)
            self.assertEqual(code, 1, i)
            self.assertFalse(summary['success'], i)

    def test_missing_duplicate_extra_and_result_receipt_mismatch(self):
        for kind in ('missing', 'duplicate', 'extra', 'disk_mismatch', 'mobile_bytes'):
            plan = self.preflight()
            plan['output'] = self.base / kind
            def runner(cmd, **kw):
                self.publish(plan, mobile=kind == 'mobile_bytes')
                run = plan['output'] / 'results/run-01'
                rows = b.read_rows(run / 'results.jsonl')
                if kind == 'missing': rows.pop()
                if kind == 'duplicate': rows[1] = rows[0]
                if kind == 'extra': rows.append(dict(rows[0], source_id='extra'))
                if kind == 'disk_mismatch': rows[0]['recipe'] = 'bad'
                if kind == 'mobile_bytes': (run / b.ORDINARY[0] / 'mobile.glb').write_bytes(b'corrupt')
                jsonl(run / 'results.jsonl', rows)
                return NS(returncode=0)
            code, summary = self.execute(plan, runner)
            self.assertEqual(code, 1, kind)
            self.assertFalse(summary['complete'], kind)


if __name__ == '__main__':
    unittest.main()
