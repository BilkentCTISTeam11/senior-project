"""Pure wrapper regressions. No SSH, Docker, server path or real asset access."""
import copy
import contextlib
import io
import re
import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('pilot_wrapper', Path(__file__).with_name('run-a04-pilot.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


def strict_load(path):
    return json.loads(Path(path).read_text())


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = value if isinstance(value, bytes) else json.dumps(value).encode()
    path.write_bytes(data)
    return p.sha(data)


def glb(generator, accessor_count=2):
    accessors = [dict(type='SCALAR', componentType=5126, count=1) for _ in range(accessor_count)]
    attributes = {}
    if accessor_count:
        accessors[0].update(type='VEC3', min=[-1,-1,-1], max=[1,1,1])
        attributes['POSITION'] = 0
    attributes.update({'_EXTRA_'+str(i):i for i in range(2,accessor_count)})
    primitive = dict(attributes=attributes)
    if accessor_count > 1:primitive['indices'] = 1
    return raw_glb(dict(asset=dict(version='2.0', generator=generator), accessors=accessors,
                        meshes=[dict(primitives=[primitive])] if accessor_count else []))


def raw_glb(value):
    data = json.dumps(value).encode()
    data += b' ' * (-len(data) % 4)
    return struct.pack('<IIIII', 0x46546C67, 2, 28+len(data)+4, len(data), 0x4E4F534A) + data + struct.pack('<II', 4, 0x004E4942) + b'\0'*4


def environment(root):
    a01, a03 = root/'a01-20261023', root/'a03-20261023'
    a01.mkdir(parents=True)
    a03.mkdir()
    incoming = root/'incoming'
    incoming.mkdir()
    rows = []
    for sid, (anchor, status, action) in p.EXPECTED.items():
        source = a01/sid/'primary.glb'
        generator = ('MI2glTF' if sid in ('abo-B07255WMBH', 'abo-B07GFG6JN7') else 'Khronos glTF Blender I/O v4.2.70' if sid.startswith('fixture-') else p.WRITER_GENERATOR)
        source_hash = write(source, glb(generator))
        bounds = dict(min=[-1, 0, -1], max=[1, 2, 1]) if action == 'preserve_bytes' else dict(min=[1, 0, 0], max=[3, 2, 2])
        dims = dict(width=2, depth=2, height=2)
        a01_receipt = source.parent/'receipt.json'
        a01_hash = write(a01_receipt, dict(source_id=sid, status='numeric_pass', terminal=True,
                                         primary=dict(path=str(source), sha256=source_hash,
                                                      stats=dict(bounds=bounds, size=dims))))
        views = []
        for index in range(3):
            view = a03/'render'/sid/f'view-{index}.png'
            views.append(dict(path=str(view), sha256=write(view, b'synthetic-not-pixels'), width=1000, height=1000))
        a03_receipt = a03/'render'/sid/'receipt.json'
        a03_hash = write(a03_receipt, dict(kind='final_glb_visual_evidence', source_id=sid,
            source=dict(path=str(source), sha256=source_hash), source_hash_unchanged=True,
            terminal=True, status='evidence_only', import_ready=False, visual_pass=False, views=views))
        evidence = dict(approved=False, source_sha256=source_hash, view_receipt_path=str(a03_receipt),
                        view_receipt_sha256=a03_hash, reviewer='root', rationale='Synthetic pending contract')
        rows.append(dict(schema_version=1, source_id=sid, root_approval='approved', source_path=str(source),
            input_sha256=source_hash, anchor=anchor, binding_class='ordinary_product' if status == 'staged' else 'builtin_unresolved',
            origin_policy='editor_bbox_bottom_center', expected_bounds=bounds, expected_dimensions=dims,
            pilot_expected_status=status, pilot_expected_action=action, source_asset_generator=generator,
            a01_receipt=dict(path=str(a01_receipt), sha256=a01_hash),
            placement_evidence=dict(evidence, anchor=anchor), front_evidence=dict(evidence, front_basis='+Z')))
    contracts = incoming/'contracts.jsonl'
    contracts.write_text(''.join(json.dumps(row)+'\n' for row in rows))
    tool = incoming/'normalize-origin.mjs'
    tool_hash = write(tool, b'// synthetic tool; never executed\n')
    runtime = a03/'tools'/'keyif-a01-runtime.json'
    runtime_hash = write(runtime, p.PIN)
    args = NS(run_label='v2', contracts=contracts, contracts_sha256=p.hash_file(contracts), tool=tool,
              tool_sha256=tool_hash, runtime_receipt=runtime, runtime_sha256=runtime_hash,
              wrapper_sha256=p.hash_file(Path(p.__file__)))
    return rows, args


def add_r5_fields(receipt, row):
    original = p.residual(row['expected_bounds'])
    fields = dict(dropped_identity_trs=0, dropped_near_identity_trs=[], position_range_float32_normalized=0, spec_default_fields_added=[],
                  preserved_residual=original if receipt['action'] == 'preserve_bytes' else None)
    receipt.update(copy.deepcopy(fields))
    receipt['proof'].update(copy.deepcopy(fields), original_residual=original)


class WrapperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='a04-pilot-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()/'catalog-assets'
        self.rows, self.args = environment(self.root)

    def refresh(self):
        self.args.contracts.write_text(''.join(json.dumps(row)+'\n' for row in self.rows))
        self.args.contracts_sha256 = p.hash_file(self.args.contracts)

    def preflight(self):
        return p.preflight(self.args, catalog_root=self.root)

    def result_fixture(self, row=None):
        plan = self.preflight()
        row = row or self.rows[0]
        index = getattr(self, '_result_number', 0)
        self._result_number = index + 1
        output = self.root/('mock-result-'+str(index))
        directory = output/row['source_id']
        directory.mkdir(parents=True)
        paths = dict(output=output, activated={row['source_id']: p.activate_contract(row)})
        generator = p.WRITER_GENERATOR if row['pilot_expected_action'] == 'translate_parent' else row['source_asset_generator']
        data = glb(generator) if row['pilot_expected_action'] == 'translate_parent' else Path(row['source_path']).read_bytes()
        staged = directory/'staged.glb'
        staged.write_bytes(data)
        receipt = dict(schema_version=1, recipe_version=p.VERSION, source_id=row['source_id'], terminal=True,
            import_ready=False, visual_pass=False, provenance_pass=False, source_hash_unchanged=True,
            tool_sha256=self.args.tool_sha256, metadata=paths['activated'][row['source_id']],
            source=dict(path=row['source_path'], sha256=row['input_sha256']), runtime=p.PIN, status='staged',
            action=row['pilot_expected_action'], source_asset_generator=row['source_asset_generator'], output_asset_generator=generator,
            dropped_texture_names=[], proof=dict(dropped_texture_names=[]),
            translation=[-v if v != 0 else 0 for v in p.residual(row['expected_bounds'])] if row['pilot_expected_action'] == 'translate_parent' else [0, 0, 0],
            output=dict(path=str(staged), sha256=p.sha(data), bytes=len(data)))
        add_r5_fields(receipt, row)
        write(directory/'receipt.json', receipt)
        return plan, paths, row, receipt, staged

    def cohort_tree_row(self):
        """Move one staged row's evidence into an EXTRA_TREES derivative tree (synthetic, cohort only)."""
        for name in p.EXTRA_TREES:
            (self.root/name).mkdir(exist_ok=True)
        row = copy.deepcopy(self.rows[0])
        tree = self.root/p.EXTRA_TREES[0]
        source = tree/'edit-v1'/row['source_id']/'primary.glb'
        source_hash = write(source, Path(row['source_path']).read_bytes())
        a01 = strict_load(Path(row['a01_receipt']['path']))
        a01['primary']['path'] = str(source)
        a01_path = tree/'inspection-v1'/row['source_id']/'receipt.json'
        row['a01_receipt'] = dict(path=str(a01_path), sha256=write(a01_path, a01))
        a03 = strict_load(Path(row['placement_evidence']['view_receipt_path']))
        a03['source']['path'] = str(source)
        a03_path = tree/'render-v1'/row['source_id']/'receipt.json'
        a03_hash = write(a03_path, a03)
        row['source_path'] = str(source)
        for key in ('placement_evidence', 'front_evidence'):
            row[key].update(view_receipt_path=str(a03_path), view_receipt_sha256=a03_hash)
        self.assertEqual(source_hash, row['input_sha256'])
        return row

    def test_cohort_rows_carry_their_own_expectations_and_pilot_mode_is_unchanged(self):
        extra = copy.deepcopy(self.rows[0])
        extra['source_id'] = 'abo-COHORT1'
        rows = copy.deepcopy(self.rows) + [extra]
        p.validate_rows(rows, cohort=True)
        with self.assertRaises(p.PilotError):
            p.validate_rows(rows)
        p.validate_rows(copy.deepcopy(self.rows))
        bad = [lambda r: r[0].update(anchor='SURFACE'),
               lambda r: r[0].update(pilot_expected_status='staged', pilot_expected_action=None),
               lambda r: r[0].update(pilot_expected_status='quarantined', pilot_expected_action='translate_parent'),
               lambda r: r.append(copy.deepcopy(r[0])),
               lambda r: r[0].update(source_id='../escape'),
               lambda r: r[0].update(pilot_expected_action='preserve_bytes'),
               lambda r: r[0]['placement_evidence'].update(anchor='WALL')]
        for mutate in bad:
            mutated = copy.deepcopy(rows)
            mutate(mutated)
            with self.assertRaises(p.PilotError):
                p.validate_rows(mutated, cohort=True)
        with self.assertRaises(p.PilotError):
            p.validate_rows([copy.deepcopy(self.rows[0]) | dict(source_id=f'id-{i}') for i in range(p.COHORT_MAX + 1)], cohort=True)

    def test_cohort_accepts_root_approved_derivative_trees_only_in_cohort_mode(self):
        row = self.cohort_tree_row()
        self.rows[0] = row
        self.refresh()
        with self.assertRaises(p.PilotError):
            self.preflight()
        self.args.cohort = True
        plan = self.preflight()
        self.assertEqual(plan['sources'][row['source_id']], Path(row['source_path']).resolve())
        self.assertEqual(plan['source_trees'], (self.root/'a01-20261023',) + tuple(self.root/n for n in p.EXTRA_TREES))
        outside = self.root/'not-approved-tree'/'x.glb'
        write(outside, b'x')
        with self.assertRaises(p.PilotError):
            p.contained_file(str(outside), plan['source_trees'])

    def test_cohort_render_may_cite_byte_identical_copy_in_trusted_tree_only(self):
        row = self.cohort_tree_row()
        tree = self.root/p.EXTRA_TREES[0]
        copy_path = tree/'edit-v1-copy'/row['source_id']/'primary.glb'
        write(copy_path, Path(row['source_path']).read_bytes())
        a03 = strict_load(Path(row['placement_evidence']['view_receipt_path']))
        a03['source']['path'] = str(copy_path)
        a03_hash = write(Path(row['placement_evidence']['view_receipt_path']), a03)
        for key in ('placement_evidence', 'front_evidence'):
            row[key]['view_receipt_sha256'] = a03_hash
        self.rows[0] = row
        self.refresh()
        self.args.cohort = True
        self.preflight()
        write(copy_path, b'different bytes')
        with self.assertRaises(p.PilotError):
            self.preflight()
        outside = self.root/'untrusted'/'primary.glb'
        write(outside, Path(row['source_path']).read_bytes())
        a03['source']['path'] = str(outside)
        a03_hash = write(Path(row['placement_evidence']['view_receipt_path']), a03)
        for key in ('placement_evidence', 'front_evidence'):
            row[key]['view_receipt_sha256'] = a03_hash
        self.rows[0] = row
        self.refresh()
        with self.assertRaises(p.PilotError):
            self.preflight()

    def test_cohort_container_mounts_every_source_tree_read_only(self):
        for name in p.EXTRA_TREES:
            (self.root/name).mkdir(exist_ok=True)
        self.args.cohort = True
        plan = self.preflight()
        paths = dict(tools=plan['base']/'tools-reviewed-v2', inputs=plan['base']/'pilot-inputs-v2', output=plan['base']/'pilot-v2')
        command = p.container_command(plan, paths, self.rows[0], 'synthetic-container-name')
        mounts = [command[i+1] for i, value in enumerate(command) if value == '--mount']
        self.assertEqual(len(mounts), 4 + len(p.EXTRA_TREES))
        self.assertEqual(sum('readonly' not in value for value in mounts), 1)
        for tree in plan['source_trees']:
            self.assertIn(f'type=bind,src={tree},dst={tree},readonly', mounts)

    def test_read_only_preflight_accepts_complete_reviewed_set_before_any_directory_or_job(self):
        before = set(self.root.rglob('*'))
        with patch.object(p.subprocess, 'run', side_effect=AssertionError('No jobs')):
            plan = self.preflight()
        self.assertEqual(len(plan['rows']), 7)
        self.assertEqual(set(self.root.rglob('*')), before)
        self.assertFalse(plan['base'].exists())

    def test_pending_rows_refuse_before_artifacts_and_activation_does_not_mutate_source(self):
        for row in self.rows:
            row['root_approval'] = 'pending'
        self.refresh()
        p.validate_rows(self.rows, require_approval=False)
        with self.assertRaisesRegex(p.PilotError, 'ROOT_APPROVAL_REQUIRED'):
            self.preflight()
        with self.assertRaisesRegex(p.PilotError, 'ROOT_APPROVAL_REQUIRED'):
            p.activate_contract(self.rows[0])
        self.assertFalse((self.root/'a04-20261024').exists())
        self.rows[0]['root_approval'] = 'approved'
        before = copy.deepcopy(self.rows[0])
        activated = p.activate_contract(self.rows[0])
        self.assertTrue(activated['front_evidence']['approved'])
        self.assertTrue(activated['placement_evidence']['approved'])
        self.assertEqual(self.rows[0], before)

    def test_wrong_count_ids_anchor_expectations_and_nonfinite_numbers_refuse(self):
        mutations = [lambda rows: rows.pop(), lambda rows: rows.append(copy.deepcopy(rows[0])),
                     lambda rows: rows[0].update(source_id='not-in-pilot'),
                     lambda rows: rows[0].update(anchor='WALL'),
                     lambda rows: rows[0].update(pilot_expected_action='preserve_bytes'),
                     lambda rows: rows[0]['expected_bounds']['min'].__setitem__(0, float('nan')),
                     lambda rows: rows[0].update(schema_version=True)]
        for mutate in mutations:
            rows = copy.deepcopy(self.rows)
            mutate(rows)
            with self.assertRaises(p.PilotError):
                p.validate_rows(rows)

    def test_source_hash_mismatch_refuses_before_any_output(self):
        source = Path(self.rows[0]['source_path'])
        source.write_bytes(source.read_bytes()+b'changed')
        with patch.object(p.subprocess, 'run', side_effect=AssertionError('No jobs')):
            with self.assertRaisesRegex(p.PilotError, 'INPUT_HASH_MISMATCH'):
                self.preflight()
        self.assertFalse((self.root/'a04-20261024').exists())

    def test_tool_runtime_contract_and_wrapper_hashes_are_independently_required(self):
        for field in ('tool_sha256', 'runtime_sha256', 'contracts_sha256', 'wrapper_sha256'):
            old = getattr(self.args, field)
            setattr(self.args, field, '0'*64)
            with self.subTest(field=field), self.assertRaisesRegex(p.PilotError, 'INPUT_HASH_MISMATCH'):
                self.preflight()
            setattr(self.args, field, old)

    def test_known_runtime_pin_must_match_even_when_file_hash_is_updated(self):
        bad = copy.deepcopy(p.PIN)
        bad['workerModule'] = '/unreviewed/worker.js'
        self.args.runtime_sha256 = write(self.args.runtime_receipt, bad)
        with self.assertRaisesRegex(p.PilotError, 'RUNTIME_PIN_MISMATCH'):
            self.preflight()

    def test_symlink_escape_outside_public_a01_or_a03_roots_refuses(self):
        private = self.root.parent/'synthetic-outside-public.glb'
        private.write_bytes(Path(self.rows[0]['source_path']).read_bytes())
        source = Path(self.rows[0]['source_path'])
        source.unlink()
        source.symlink_to(private)
        with self.assertRaisesRegex(p.PilotError, 'PUBLIC_PATH_REQUIRED'):
            self.preflight()

    def test_evidence_hash_mismatch_and_wrong_source_binding_refuse(self):
        ref = self.rows[0]['front_evidence']
        original = ref['view_receipt_sha256']
        ref['view_receipt_sha256'] = '0'*64
        self.refresh()
        with self.assertRaisesRegex(p.PilotError, 'INPUT_HASH_MISMATCH'):
            self.preflight()
        ref['view_receipt_sha256'] = original
        rp = Path(ref['view_receipt_path'])
        value = json.loads(rp.read_text())
        value['source']['sha256'] = '0'*64
        digest = write(rp, value)
        for evidence in ('front_evidence', 'placement_evidence'):
            self.rows[0][evidence]['view_receipt_sha256'] = digest
        self.refresh()
        with self.assertRaisesRegex(p.PilotError, 'A03_RECEIPT_MISMATCH'):
            self.preflight()

    def test_existing_partial_directory_is_never_resumed(self):
        (self.root/'a04-20261024'/'pilot-v2').mkdir(parents=True)
        with self.assertRaisesRegex(p.PilotError, 'PILOT_DIRECTORY_EXISTS'):
            self.preflight()

    def test_prepared_tools_and_inputs_are_exclusive_hash_verified_immutable_copies(self):
        plan = self.preflight()
        before = self.args.contracts.read_bytes()
        paths = p.prepare_directories(plan, self.args)
        self.addCleanup(paths['tools'].chmod, 0o755)
        self.addCleanup(paths['inputs'].chmod, 0o755)
        self.assertEqual(self.args.contracts.read_bytes(), before)
        self.assertEqual(p.hash_file(paths['tools']/'normalize-origin.mjs'), self.args.tool_sha256)
        self.assertEqual((paths['tools']/'normalize-origin.mjs').stat().st_mode&0o777, 0o444)
        row = json.loads((paths['inputs']/(self.rows[0]['source_id']+'.json')).read_text())
        self.assertTrue(row['front_evidence']['approved'])
        with self.assertRaises(FileExistsError):
            p.prepare_directories(plan, self.args)

    def test_container_command_has_fixed_budget_and_only_new_output_is_writable(self):
        plan = self.preflight()
        paths = dict(tools=plan['base']/'tools-reviewed-v2', inputs=plan['base']/'pilot-inputs-v2', output=plan['base']/'pilot-v2')
        command = p.container_command(plan, paths, self.rows[0], 'synthetic-container-name')
        for argument in ['--network=none', '--read-only', '--cpus=2', '--memory=2g', '--pids-limit=128',
                         '/tmp:rw,size=256m', '--max-old-space-size=768', p.PIN['imageId'], '--pull=never']:
            self.assertIn(argument, command)
        mounts = [command[i+1] for i, value in enumerate(command) if value == '--mount']
        self.assertEqual(len(mounts), 4)
        self.assertEqual(sum('readonly' not in value for value in mounts), 1)
        self.assertIn('src='+str(paths['output']), next(value for value in mounts if 'readonly' not in value))

    def test_timeout_stops_only_the_named_candidate_without_real_subprocess(self):
        plan = self.preflight()
        output = self.root/'mock-output'
        output.mkdir()
        paths = dict(tools=self.root/'mock-tools', inputs=self.root/'mock-inputs', output=output)
        calls = []
        def fake(command, **kwargs):
            calls.append((command, kwargs))
            if command[1] == 'run':
                self.assertEqual(kwargs['timeout'], 180)
                raise subprocess.TimeoutExpired(command, 180)
            return NS(returncode=0)
        result = p.run_one(plan, paths, self.rows[0], self.args, runner=fake)
        self.assertEqual(result['status'], 'execution_failure')
        self.assertEqual(result['reason'], 'CONTAINER_TIMEOUT')
        self.assertTrue(result['source_hash_unchanged'])
        run_name = calls[0][0][calls[0][0].index('--name')+1]
        self.assertEqual(calls[1][0], ['docker', 'stop', '--time', '1', run_name])
        self.assertEqual(len(calls), 2)

    def test_source_change_or_removal_after_mock_job_is_reported_fail_closed(self):
        for remove in (False, True):
            source = Path(self.rows[0]['source_path'])
            original = source.read_bytes()
            plan = self.preflight()
            output = self.root/('mock-output-'+str(remove))
            output.mkdir()
            paths = dict(tools=self.root/'mock-tools', inputs=self.root/'mock-inputs', output=output)
            def fake(command, **kwargs):
                source.unlink() if remove else source.write_bytes(b'changed')
                return NS(returncode=1)
            result = p.run_one(plan, paths, self.rows[0], self.args, runner=fake)
            self.assertFalse(result['source_hash_unchanged'])
            self.assertEqual(result['reason'], 'SOURCE_CHANGED_AFTER_RUN')
            source.write_bytes(original)

    def test_nonzero_stop_uses_named_kill_fallback(self):
        plan = self.preflight()
        output = self.root/'mock-timeout'
        output.mkdir()
        paths = dict(tools=self.root/'mock-tools', inputs=self.root/'mock-inputs', output=output)
        calls = []
        def fake(command, **kwargs):
            calls.append(command)
            if command[1] == 'run':
                raise subprocess.TimeoutExpired(command, 180)
            return NS(returncode=1 if command[1] == 'stop' else 0)
        result = p.run_one(plan, paths, self.rows[0], self.args, runner=fake)
        self.assertEqual(result['reason'], 'CONTAINER_TIMEOUT')
        self.assertEqual(calls[2], ['docker', 'kill', calls[1][-1]])

    def test_result_validation_accepts_expected_staged_and_quarantine_and_checks_bytes(self):
        plan = self.preflight()
        output = self.root/'mock-results'
        output.mkdir()
        activated = {row['source_id']: p.activate_contract(row) for row in self.rows}
        paths = dict(output=output, activated=activated)
        for row in self.rows:
            sid = row['source_id']
            directory = output/sid
            directory.mkdir()
            receipt = dict(schema_version=1, recipe_version=p.VERSION, source_id=sid, terminal=True,
                import_ready=False, visual_pass=False, provenance_pass=False, source_hash_unchanged=True,
                tool_sha256=self.args.tool_sha256, metadata=activated[sid], source=dict(path=row['source_path'], sha256=row['input_sha256']),
                runtime=p.PIN, status=row['pilot_expected_status'])
            if row['pilot_expected_status'] == 'staged':
                action = row['pilot_expected_action']
                generator = p.WRITER_GENERATOR if action == 'translate_parent' else row['source_asset_generator']
                data = glb(generator) if action == 'translate_parent' else Path(row['source_path']).read_bytes()
                staged = directory/'staged.glb'
                staged.write_bytes(data)
                receipt.update(action=action, source_asset_generator=row['source_asset_generator'],
                               output_asset_generator=generator,
                               translation=[-v if v != 0 else 0 for v in p.residual(row['expected_bounds'])] if action == 'translate_parent' else [0, 0, 0],
                               dropped_texture_names=[], proof=dict(dropped_texture_names=[], accessor_mapping=[dict(source_index=0, output_index=1), dict(source_index=1, output_index=0)]),
                               output=dict(path=str(staged), sha256=p.sha(data), bytes=len(data)))
            else:
                receipt.update(reason='UNRESOLVED_OR_EXCLUDED_BINDING', output=None)
            if row['pilot_expected_status'] == 'staged':
                add_r5_fields(receipt, row)
            write(directory/'receipt.json', receipt)
            result = p.verify_result(plan, paths, row, self.args.tool_sha256)
            self.assertEqual(result['status'], row['pilot_expected_status'])
            self.assertFalse(result['import_ready'])
            if row['pilot_expected_status'] == 'staged':
                with staged.open('ab') as stream:
                    stream.write(b'changed')
                with self.assertRaisesRegex(p.PilotError, 'OUTPUT_HASH_MISMATCH'):
                    p.verify_result(plan, paths, row, self.args.tool_sha256)

    def test_result_candidate_directory_symlink_escape_is_refused(self):
        plan = self.preflight()
        output = self.root/'mock-result-symlink'
        output.mkdir()
        outside = self.root.parent/'outside-results'
        outside.mkdir()
        (output/self.rows[0]['source_id']).symlink_to(outside)
        with self.assertRaisesRegex(p.PilotError, 'OUTPUT_DIRECTORY_INVALID'):
            p.verify_result(plan, dict(output=output), self.rows[0], self.args.tool_sha256)

    def test_failed_mock_jobs_still_publish_complete_numeric_summary(self):
        plan = self.preflight()
        def fake_job(plan, paths, row, args):
            if row['source_id'] == self.rows[0]['source_id']:
                plan['sources'][row['source_id']].unlink()
            return dict(source_id=row['source_id'], status='execution_failure', reason='synthetic',
                        action=None, source_asset_generator=row['source_asset_generator'],
                        output_asset_generator=None, translation=None, import_ready=False)
        try:
            with patch.object(p, 'run_one', side_effect=fake_job), patch('builtins.print'):
                self.assertEqual(p.execute(plan, self.args), 1)
            output = plan['base']/'pilot-v2'
            summary = json.loads((output/'SUMMARY.json').read_text())
            self.assertEqual(summary['statuses'], {'execution_failure': 7})
            self.assertFalse(summary['all_originals_unchanged'])
            self.assertEqual(summary['import_ready'], 0)
            self.assertEqual(len((output/'observations.jsonl').read_text().splitlines()), 7)
        finally:
            (plan['base']/'tools-reviewed-v2').chmod(0o755)
            (plan['base']/'pilot-inputs-v2').chmod(0o755)

    def test_strict_json_rejects_nonfinite_tokens_and_overflow(self):
        for raw in ('{"v":NaN}', '{"v":Infinity}', '{"v":1e999}'):
            with self.assertRaises(p.PilotError):
                p.strict_json(raw)


    def test_run_label_is_required_validated_before_artifacts_and_v1_refused(self):
        flags = []
        for key in ('contracts', 'contracts_sha256', 'tool', 'tool_sha256', 'runtime_receipt', 'runtime_sha256', 'wrapper_sha256'):
            flags += ['--'+key.replace('_', '-'), str(getattr(self.args, key))]
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            p.parser().parse_args(flags)
        for label in ('v0', 'v01', 'v2', 'v999'):
            self.assertEqual(p.parser().parse_args(['--run-label', label]+flags).run_label, label)
        for label in (None, '', 'v1', 'v1000', 'V2', 'v-2', '../v2', 'v2/other', 'v2\n'):
            self.args.run_label = label
            before = set(self.root.rglob('*'))
            with patch.object(p.subprocess, 'run', side_effect=AssertionError('No jobs')), self.assertRaises(p.PilotError):
                self.preflight()
            self.assertEqual(set(self.root.rglob('*')), before)

    def test_existing_v1_tree_is_untouched_and_different_labels_create_new_siblings(self):
        base = self.root/'a04-20261024'
        old = []
        for name in ('tools-reviewed-r3', 'pilot-inputs-v1', 'pilot-v1'):
            directory = base/name
            directory.mkdir(parents=True, exist_ok=True)
            file = directory/'immutable-v1.txt'
            file.write_bytes(b'original v1')
            file.chmod(0o444)
            directory.chmod(0o555)
            self.addCleanup(directory.chmod, 0o755)
            old.append((directory, file, directory.stat().st_mode, file.stat().st_mode))
        for label in ('v2', 'v3'):
            self.args.run_label = label
            plan = self.preflight()
            paths = p.prepare_directories(plan, self.args)
            self.addCleanup(paths['tools'].chmod, 0o755)
            self.addCleanup(paths['inputs'].chmod, 0o755)
            self.assertEqual(paths['tools'].name, 'tools-reviewed-'+label)
            self.assertEqual(paths['inputs'].name, 'pilot-inputs-'+label)
            self.assertEqual(paths['output'].name, 'pilot-'+label)
            for directory, file, dm, fm in old:
                self.assertEqual(file.read_bytes(), b'original v1')
                self.assertEqual(directory.stat().st_mode, dm)
                self.assertEqual(file.stat().st_mode, fm)

    def test_base_symlink_file_and_each_existing_label_directory_are_refused(self):
        base = self.root/'a04-20261024'
        base.symlink_to(self.root/'a01-20261023', target_is_directory=True)
        with self.assertRaisesRegex(p.PilotError, 'PILOT_BASE_INVALID'):
            self.preflight()
        base.unlink()
        base.write_bytes(b'file')
        with self.assertRaisesRegex(p.PilotError, 'PILOT_BASE_INVALID'):
            self.preflight()
        base.unlink()
        base.mkdir()
        for name in ('tools-reviewed-v2', 'pilot-inputs-v2', 'pilot-v2'):
            child = base/name
            child.mkdir()
            with self.assertRaisesRegex(p.PilotError, 'PILOT_DIRECTORY_EXISTS'):
                self.preflight()
            child.rmdir()
            child.symlink_to(base/'missing', target_is_directory=True)
            with self.assertRaisesRegex(p.PilotError, 'PILOT_DIRECTORY_EXISTS'):
                self.preflight()
            child.unlink()

    def test_seven_pilot_expectations_are_the_unchanged_approved_set(self):
        self.assertEqual(p.EXPECTED, {
            'abo-B0711Q7WK7': ('CEILING', 'staged', 'translate_parent'),
            'abo-B07255WMBH': ('WALL', 'staged', 'translate_parent'),
            'abo-B082JHMPP2': ('FLOOR', 'staged', 'translate_parent'),
            'fridge-mini': ('FLOOR', 'staged', 'preserve_bytes'),
            'fixture-panel-radiator-t22-600x600': ('WALL', 'staged', 'translate_parent'),
            'abo-B07GFG6JN7': ('FLOOR', 'staged', 'translate_parent'),
            'fixture-builtin-oven-60': ('FLOOR', 'quarantined', None),
        })

    def test_v3_version_matches_frozen_tool_and_v2_receipts_are_refused(self):
        tool = Path(p.__file__).with_name('normalize-origin.mjs').read_text()
        self.assertEqual(re.search(r"export const VERSION='([^']+)'", tool).group(1), p.VERSION)
        self.assertEqual(p.VERSION, 'a04-editor-origin-v5')
        plan, paths, row, receipt, staged = self.result_fixture()
        receipt['recipe_version'] = 'a04-editor-origin-v2'
        write(staged.parent/'receipt.json', receipt)
        with self.assertRaisesRegex(p.PilotError, 'RESULT_RECEIPT_INVALID'):
            p.verify_result(plan, paths, row, self.args.tool_sha256)

    def test_dropped_names_policy_shape_and_proof_equality(self):
        names = [dict(source_index=0, slot_refs=['/materials/0/pbrMetallicRoughness/baseColorTexture'], name='MI2 texture')]
        base = dict(status='staged', action='translate_parent', source_asset_generator='MI2glTF',
                    dropped_texture_names=copy.deepcopy(names), proof=dict(dropped_texture_names=copy.deepcopy(names)))
        self.assertEqual(p.validate_dropped_names(base), names)
        for mutate in (lambda r: r.update(source_asset_generator=p.WRITER_GENERATOR),
                       lambda r: r.update(action='preserve_bytes'), lambda r: r.update(status='quarantined'),
                       lambda r: r['proof'].update(dropped_texture_names=[]),
                       lambda r: r.pop('dropped_texture_names'), lambda r: r['proof'].pop('dropped_texture_names')):
            bad = copy.deepcopy(base)
            mutate(bad)
            with self.assertRaises(p.PilotError):
                p.validate_dropped_names(bad)
        for change in (dict(source_index=True), dict(source_index=-1), dict(source_index=0.5),
                       dict(slot_refs=[]), dict(slot_refs=['not-pointer']), dict(slot_refs=['/materials/0/bad~2Texture']),
                       dict(name=''), dict(name=None)):
            bad = copy.deepcopy(base)
            bad['dropped_texture_names'][0].update(change)
            bad['proof']['dropped_texture_names'] = copy.deepcopy(bad['dropped_texture_names'])
            with self.assertRaisesRegex(p.PilotError, 'RESULT_DROPPED_NAMES_INVALID'):
                p.validate_dropped_names(bad)
        for proof_index in (False, 0.0):
            bad = copy.deepcopy(base)
            bad['proof']['dropped_texture_names'][0]['source_index'] = proof_index
            self.assertEqual(bad['dropped_texture_names'], bad['proof']['dropped_texture_names'])  # Python coercion trap.
            with self.assertRaisesRegex(p.PilotError, 'RESULT_DROPPED_NAMES_INVALID'):
                p.validate_dropped_names(bad)
        self.assertEqual(p.validate_dropped_names(dict(status='quarantined')), [])
        self.assertEqual(p.validate_dropped_names(dict(status='quarantined', dropped_texture_names=[])), [])
        for bad in (dict(status='quarantined', dropped_texture_names=None),
                    dict(status='quarantined', proof=dict(dropped_texture_names=names))):
            with self.assertRaises(p.PilotError):
                p.validate_dropped_names(bad)

    def test_accessor_mapping_optional_top_proof_or_both_and_complete_bijection(self):
        plan, paths, row, receipt, staged = self.result_fixture()
        mapping = [dict(source_index=0, output_index=1), dict(source_index=1, output_index=0)]
        for place in ('neither', 'receipt', 'proof', 'both'):
            good = copy.deepcopy(receipt)
            if place in ('receipt', 'both'):
                good['accessor_mapping'] = mapping
            if place in ('proof', 'both'):
                good['proof']['accessor_mapping'] = mapping
            write(staged.parent/'receipt.json', good)
            result = p.verify_result(plan, paths, row, self.args.tool_sha256)
            self.assertEqual(result['accessor_mapping'], None if place == 'neither' else mapping)
        malformed = [None, {}, [], mapping[:1], mapping+[mapping[0]],
            [dict(source_index=0, output_index=0), dict(source_index=0, output_index=1)],
            [dict(source_index=0, output_index=0), dict(source_index=1, output_index=0)],
            [dict(source_index=-1, output_index=0), dict(source_index=1, output_index=1)],
            [dict(source_index=0, output_index=2), dict(source_index=1, output_index=1)],
            [dict(source_index=False, output_index=0), dict(source_index=1, output_index=1)],
            [dict(source_index=0, output_index=True), dict(source_index=1, output_index=0)],
            [dict(source_index=0.0, output_index=0), dict(source_index=1, output_index=1)]]
        for bad_mapping in malformed:
            bad = copy.deepcopy(receipt)
            bad['proof']['accessor_mapping'] = bad_mapping
            write(staged.parent/'receipt.json', bad)
            with self.assertRaisesRegex(p.PilotError, 'RESULT_ACCESSOR_MAPPING_INVALID'):
                p.verify_result(plan, paths, row, self.args.tool_sha256)
        bad = copy.deepcopy(receipt)
        bad['accessor_mapping'] = mapping
        bad['proof']['accessor_mapping'] = [dict(source_index=0, output_index=0), dict(source_index=1, output_index=1)]
        write(staged.parent/'receipt.json', bad)
        with self.assertRaisesRegex(p.PilotError, 'RESULT_ACCESSOR_MAPPING_INVALID'):
            p.verify_result(plan, paths, row, self.args.tool_sha256)

    def test_mapping_requires_equal_source_and_staged_accessor_counts(self):
        plan, paths, row, receipt, staged = self.result_fixture()
        receipt['proof']['accessor_mapping'] = [dict(source_index=0, output_index=0), dict(source_index=1, output_index=1)]
        data = glb(receipt['output_asset_generator'], accessor_count=3)
        staged.write_bytes(data)
        receipt['output'].update(sha256=p.sha(data), bytes=len(data))
        write(staged.parent/'receipt.json', receipt)
        with self.assertRaisesRegex(p.PilotError, 'RESULT_ACCESSOR_MAPPING_INVALID'):
            p.verify_result(plan, paths, row, self.args.tool_sha256)


    def test_r5_tolerance_is_pinned_in_both_languages_and_action_metrics(self):
        tool = Path(p.__file__).with_name('normalize-origin.mjs').read_text()
        self.assertEqual(float(re.search(r'export const PRESERVE_TOLERANCE=([^;]+);', tool).group(1)), p.PRESERVE_TOLERANCE)
        self.assertEqual(p.PRESERVE_TOLERANCE, 1e-4)
        for y in (5e-6, 2e-4):
            rows = copy.deepcopy(self.rows)
            row = next(r for r in rows if r['source_id'] == 'fridge-mini')
            row['expected_bounds'] = dict(min=[-1,y,-1], max=[1,2+y,1])
            row['expected_dimensions'] = dict(width=2, depth=2, height=(2+y)-y)
            row['pilot_expected_action'] = 'preserve_bytes'
            if y < p.PRESERVE_TOLERANCE:
                p.validate_rows(rows)
            else:
                with self.assertRaisesRegex(p.PilotError, 'ACTION_METRICS_MISMATCH'):
                    p.validate_rows(rows)

    def test_r5_result_fields_are_strict_in_both_copies_and_action_specific(self):
        for row in (self.rows[0], next(r for r in self.rows if r['source_id'] == 'fridge-mini')):
            plan, paths, row, good, staged = self.result_fixture(row)
            add_r5_fields(good, row)
            p.validate_r5_fields(good)
            for change in (lambda r:r.pop('preserved_residual'), lambda r:r.update(position_range_float32_normalized=True),
                           lambda r:r['proof'].update(position_range_float32_normalized=False),
                           lambda r:r['proof'].update(spec_default_fields_added=[dict(location='', extension='bad', key='x')]),
                           lambda r:r['proof'].update(original_residual=[False,0,0]),
                           lambda r:r.update(preserved_residual=[0,.001,0])):
                bad = copy.deepcopy(good)
                change(bad)
                with self.assertRaises(p.PilotError):p.validate_r5_fields(bad)
            write(staged.parent/'receipt.json', good)
            p.verify_result(plan, paths, row, self.args.tool_sha256)
        translated = copy.deepcopy(good)
        translated.update(action='translate_parent', preserved_residual=None, position_range_float32_normalized=1,
                          spec_default_fields_added=[dict(location='/materials/0', extension='KHR_materials_clearcoat', key='clearcoatFactor')])
        translated['proof'].update({k:copy.deepcopy(translated[k]) for k in ('preserved_residual','position_range_float32_normalized','spec_default_fields_added')}, original_residual=[0,.001,0])
        p.validate_r5_fields(translated)

    def test_r6_recomputed_trs_records_ignore_self_consistent_forgery(self):
        source = self.root/'source-trs.glb'
        output = self.root/'output-trs.glb'
        def data(nodes):
            raw = json.dumps(dict(asset=dict(version='2.0'), nodes=nodes)).encode()
            raw += b' ' * (-len(raw) % 4)
            return struct.pack('<IIIII', 0x46546C67, 2, 28+len(raw)+4, len(raw), 0x4E4F534A)+raw+struct.pack('<II',4,0x004E4942)+b'\0'*4
        near = [dict(node=0, key='scale', value=[1,1,1+2**-23])]
        source.write_bytes(data([dict(scale=near[0]['value'],translation=[0,-0.0,0])]))
        output.write_bytes(data([{},dict(translation=[0,-2,0])]))
        good=dict(action='translate_parent', dropped_identity_trs=1, dropped_near_identity_trs=near,
                  proof=dict(dropped_identity_trs=1,dropped_near_identity_trs=copy.deepcopy(near)))
        self.assertEqual(p.validate_trs_records(good,source,output)['dropped_identity_trs'],1)
        for exact, records in [(2,near),(1,[]),(True,near),(1,[dict(node=False,key='scale',value=near[0]['value'])])]:
            bad=copy.deepcopy(good)
            bad.update(dropped_identity_trs=exact,dropped_near_identity_trs=records)
            bad['proof'].update(dropped_identity_trs=exact,dropped_near_identity_trs=copy.deepcopy(records))
            with self.assertRaises(p.PilotError):p.validate_trs_records(bad,source,output)
        for node in (dict(scale=[1+2*2**-23,1,1]),dict(scale=[1-2*2**-24,1,1]),dict(scale=[1,1,1+1e-6]),dict(translation=[0,1e-6,0]),dict(rotation=[1e-6,0,0,1]),dict(matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])):
            with self.assertRaises(p.PilotError):p.compare_raw_nodes([node],[{}],True)
        self.assertEqual(p.compare_raw_nodes([dict(rotation=[-0.0,0,0,1])],[{}],True)['dropped_identity_trs'],1)
        with self.assertRaises(p.PilotError):p.compare_raw_nodes([{}],[dict(scale=[1,1,1])],True)


    def test_root_float32_scale_neighbours_preserve_original_decimal_evidence(self):
        self.assertEqual(p.FLOAT32_IDENTITY_SCALES, (1-2**-24,1,1+2**-23))
        value=[1.00000011920929,0.999999940395355,1]
        record=p.compare_raw_nodes([dict(scale=value)],[{}],True)
        self.assertEqual(record,dict(dropped_identity_trs=0,dropped_near_identity_trs=[dict(node=0,key='scale',value=value)]))
        for v in (1+2*2**-23,1-2*2**-24):
            with self.assertRaises(p.PilotError):p.compare_raw_nodes([dict(scale=[v,1,1])],[{}],True)
        for key,value in (('translation',[0,1e-9,0]),('rotation',[1e-9,0,0,1])):
            with self.assertRaises(p.PilotError):p.compare_raw_nodes([{key:value}],[{}],True)


    def test_retained_nonidentity_trs_signed_zero_and_real_difference(self):
        source=dict(translation=[-0.0,10.001,-0.0],rotation=[0,.7071,-0.0,.7071],scale=[1,2,-0.0])
        output=dict(translation=[0,10.001,0],rotation=[0,.7071,0,.7071],scale=[1,2,0])
        self.assertEqual(p.compare_raw_nodes([source],[output],True),dict(dropped_identity_trs=0,dropped_near_identity_trs=[]))
        for key in ('translation','rotation','scale'):
            bad=copy.deepcopy(output)
            bad[key][1]+=1e-9
            with self.assertRaisesRegex(p.PilotError,'RESULT_RAW_NODE_MISMATCH'):
                p.compare_raw_nodes([source],[bad],True)


    def test_r7_python_constants_are_pinned_to_js_source(self):
        tool = Path(p.__file__).with_name('normalize-origin.mjs').read_text()
        body = re.search(r'export const SPEC_DEFAULT_FIELDS=Object.freeze\(\{(\w+):Object.freeze\(\{([^}]+)\}\)\}\);', tool)
        self.assertIsNotNone(body)
        fields = {k:int(v) for k,v in (pair.split(':') for pair in body[2].split(','))}
        self.assertEqual(p.SPEC_DEFAULT_FIELDS, {body[1]:fields})
        expression = re.search(r'export const FLOAT32_IDENTITY_SCALES=Object.freeze\(\[([^]]+)\]\);', tool)[1]
        # Restricted numeric expression grammar; never evaluate source code.
        def number(token):
            match = re.fullmatch(r'1(?:([+-])2\*\*(-\d+))?', token.strip())
            self.assertIsNotNone(match)
            return 1 if match[1] is None else 1+(1 if match[1]=='+' else -1)*2**int(match[2])
        self.assertEqual(p.FLOAT32_IDENTITY_SCALES, tuple(number(t) for t in expression.split(',')))

    def test_r7_recomputes_both_r5_fields_from_raw_bytes(self):
        plan, paths, row, receipt, staged = self.result_fixture()
        source = Path(row['source_path'])
        a, b = p.read_glb_json(source), p.read_glb_json(staged)
        a['accessors'][0]['min'][0] = -.81232488155365
        b['accessors'][0]['min'][0] = struct.unpack('<f', struct.pack('<f', a['accessors'][0]['min'][0]))[0]
        for j in (a,b):j['materials'] = [dict(extensions=dict(KHR_materials_clearcoat=dict(clearcoatTexture=dict(index=0))))]
        for j in (a,b):j.update(textures=[dict(source=0)], images=[{}])
        b['materials'][0]['extensions']['KHR_materials_clearcoat'].update(clearcoatFactor=0,clearcoatRoughnessFactor=0)
        source.write_bytes(raw_glb(a));staged.write_bytes(raw_glb(b))
        # Only synthetic contracts/receipts change; bind the updated test source.
        row['input_sha256'] = p.hash_file(source)
        receipt['metadata'] = paths['activated'][row['source_id']] = p.activate_contract(row)
        receipt['source']['sha256'] = row['input_sha256']
        receipt['output'].update(sha256=p.hash_file(staged),bytes=staged.stat().st_size)
        receipt.update(position_range_float32_normalized=1,spec_default_fields_added=[dict(location='/materials/0',extension='KHR_materials_clearcoat',key=k) for k in ('clearcoatFactor','clearcoatRoughnessFactor')])
        for key in ('position_range_float32_normalized','spec_default_fields_added'):receipt['proof'][key] = copy.deepcopy(receipt[key])
        rp = staged.parent/'receipt.json'
        write(rp,receipt);p.verify_result(plan,paths,row,self.args.tool_sha256)
        for key,value in (('position_range_float32_normalized',0),('spec_default_fields_added',[])):
            bad = copy.deepcopy(receipt)
            bad[key] = bad['proof'][key] = value
            write(rp,bad)
            with self.assertRaisesRegex(p.PilotError,'RESULT_R5_EVIDENCE_MISMATCH'):
                p.verify_result(plan,paths,row,self.args.tool_sha256)
        # Equal-but-unapproved payload changes still fail; count permission is not a wildcard.
        b['materials'][0]['extensions']['KHR_materials_clearcoat']['clearcoatFactor'] = .3
        staged.write_bytes(raw_glb(b))
        with self.assertRaisesRegex(p.PilotError,'RESULT_RAW_RETAINED_EXTENSION_MISMATCH'):
            p.validate_r5_recomputed(receipt,source,staged)


    def test_r7_raw_json_number_parity_for_references_and_negative_zero(self):
        a = p.strict_json('{"accessors":[{"type":"VEC3","componentType":5126,"count":1,"min":[-0,0,0],"max":[1,1,1]}],"meshes":[{"primitives":[{"attributes":{"POSITION":0e0}}]}]}')
        b = copy.deepcopy(a)
        b['accessors'][0]['min'][0] = 0
        self.assertEqual(p.compare_accessor_uses(a,b,True),1)
        self.assertEqual(p.compare_accessor_uses(a,a,False),0)
        for bad in (False,.5,-1):
            invalid = copy.deepcopy(a)
            invalid['meshes'][0]['primitives'][0]['attributes']['POSITION'] = bad
            with self.assertRaises(p.PilotError):p.compare_accessor_uses(invalid,b,True)
        for webp in (False,True):
            texture = dict(extensions=dict(EXT_texture_webp=dict(source=0.0))) if webp else dict(source=0.0)
            j = dict(materials=[dict(normalTexture=dict(index=0.0))],textures=[texture],images=[{}])
            k = copy.deepcopy(j)
            if webp:k['textures'][0]['extensions']['EXT_texture_webp']['source'] = 0
            else:k['textures'][0]['source'] = 0
            k['materials'][0]['normalTexture']['index'] = 0
            self.assertEqual(p.compare_extension_payloads(j,k,True),[])
            j['textures'][0]['source'] = False
            with self.assertRaises(p.PilotError):p.retained_extension_payloads(j)


if __name__ == '__main__':
    unittest.main()
