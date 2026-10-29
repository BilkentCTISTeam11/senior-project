"""A-09c tests: no SSH, Blender, Docker or original-asset writes."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE / name)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


m = load('run-a09c.py')
qa = load('create-a09c-qa.py')
PACKAGE = json.loads((HERE / 'a09c-room-inputs.json').read_bytes())
RECON = json.loads((HERE.parents[1] / 'docs/tasks/mobile/A-08a-evidence-reconciliation.json').read_bytes())


class Rooms(unittest.TestCase):
    def test_selection_exact_numeric_universe(self):
        ids = m.select_items(RECON)
        self.assertEqual(ids, sorted(r['source_id'] for r in PACKAGE['rows']))
        self.assertIn('washer-front-white', ids)
        self.assertNotIn('basin-pedestal', ids)
        self.assertEqual(len(ids), 16)

    def test_drops_duplicates_and_missing_washer_fail_closed(self):
        for change in ('owner_drop', 'duplicate', 'missing_washer'):
            r = json.loads(json.dumps(RECON))
            washer = next(x for x in r['rows'] if x['source_id'] == 'washer-front-white')
            if change == 'owner_drop':
                washer['owner_drop'] = True
            elif change == 'duplicate':
                r['rows'].append(washer)
            else:
                washer['in_effective_numeric_266'] = False
            with self.assertRaisesRegex(ValueError, 'SAM_ITEM_SET'):
                m.select_items(r)

    def test_scene_mapping(self):
        for row in PACKAGE['rows']:
            self.assertEqual(m.scene_kind(row['source_id']), row['scene_kind'])
        for sid in ('basin-pedestal', 'bathtub-normal', 'toilet-modern'):
            self.assertEqual(m.scene_kind(sid), 'bath_floor')
        self.assertEqual(m.scene_kind('microwave-solo-20l'), 'kitchen_counter')
        self.assertEqual(m.scene_kind('washer-front-white'), 'laundry_floor')
        with self.assertRaises(ValueError):
            m.scene_kind('unknown')

    def test_reviewed_input_and_tool_pins(self):
        self.assertEqual(m.sha(HERE / 'a09c-room-inputs.json'), m.INPUTS_SHA)
        self.assertEqual(m.sha(HERE.parents[1] / 'docs/tasks/mobile/A-08a-evidence-reconciliation.json'), m.RECON_SHA)
        self.assertEqual(m.sha(HERE.parents[1] / 'docs/tasks/mobile/A-04-cohort-contracts-approved.jsonl'), m.CONTRACTS_SHA)
        self.assertEqual(len(m.TOOL_HASHES), 3)
        for name, digest in m.TOOL_HASHES.items():
            self.assertEqual(m.sha(HERE / name), digest, name)

    def test_retained_hash_checks_reject_mutation(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp).resolve() / 'source.glb'
            path.write_bytes(b'unchanged-model')
            expected = m.sha(path)
            originals = {path: expected}
            m.unchanged(originals)
            path.write_bytes(b'changed-model')
            with self.assertRaisesRegex(ValueError, 'HASH_MISMATCH'):
                m.unchanged(originals)
            with self.assertRaises(ValueError):
                m.checked(path, expected)

    def test_paths_reject_symlink_and_escape(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            (root / 'target').write_text('bytes')
            (root / 'link').symlink_to(root / 'target')
            for path in (root / 'link', root / '../escape'):
                with self.assertRaises(ValueError):
                    m.safe(path, root, missing=True)

    def test_container_limits_and_mounts(self):
        row = PACKAGE['rows'][0]
        cmd = m.command(dict(tools=m.ROOT / 'a09-20261026/tools-reviewed-v1', output=m.OUTPUT), row, 'named-test')
        for arg in ('--network=none', '--read-only', '--cpus=2', '--memory=2g', '--pids-limit=128', '--pull=never', '--disable-autoexec'):
            self.assertIn(arg, cmd)
        self.assertIn(m.IMAGE, cmd)
        self.assertIn('named-test', cmd)
        mounts = [cmd[i + 1] for i, arg in enumerate(cmd) if arg == '--mount']
        self.assertEqual(len(mounts), 3)
        self.assertTrue(all(mount.endswith(',readonly') for mount in mounts[:2]))
        self.assertFalse(mounts[2].endswith(',readonly'))

    def test_receipt_shape_and_resolution(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / 'room.png'
            Image.new('RGB', (1600, 1200), '#aaaabb').save(image)
            row = PACKAGE['rows'][0]
            r = m.receipt(row, image, m.TOOL_HASHES['render-sam-room.py'])
            for k in ('source_sha256', 'image_sha256', 'width', 'height', 'scene_kind', 'renderer_sha256', 'licence', 'author'):
                self.assertIn(k, r)
            self.assertEqual((r['licence'], r['author']), ('CC0-1.0', 'Renoda'))
            self.assertEqual(r['source_sha256'], row['source_sha256'])
            self.assertFalse(r['visual_pass'])
            Image.new('RGB', (1200, 900)).save(image)
            with self.assertRaisesRegex(ValueError, 'PNG_RESOLUTION'):
                m.receipt(row, image, 'a' * 64)

    def test_success_and_contact_sheet_hash_authentication(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            plan = dict(rows=PACKAGE['rows'], originals={}, tools=HERE, output=root / 'a09-20261026/sam-room-v1')

            def runner(cmd, **kwargs):
                self.assertEqual(kwargs['timeout'], 900)
                row = json.loads(cmd[cmd.index('--row') + 1])
                item = Path(cmd[cmd.index('--output') + 1])
                Image.new('RGB', (1600, 1200), '#aabbaa').save(item / 'room.png')
                m.new_json(item / 'scene.json', dict(source_sha256=row['source_sha256'], scene_kind=row['scene_kind'],
                    anchor=row['anchor'], surface_hint=row['surface_hint'], model_unchanged=True, width=1600, height=1200))
                return subprocess.CompletedProcess(cmd, 0)

            with patch.object(m, 'ROOT', root):
                self.assertEqual(m.execute(plan, runner), 0)
                with self.assertRaisesRegex(ValueError, 'EXCLUSIVE_OUTPUT_REQUIRED'):
                    m.execute(plan, runner)
            sheet = root / 'contact.png'
            qa.build(plan['output'], sheet)
            with Image.open(sheet) as im:
                self.assertEqual(im.size, (1600, 1480))
            row = PACKAGE['rows'][0]
            image = plan['output'] / row['source_id'] / 'room.png'
            image.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                qa.build(plan['output'], root / 'bad.png')

    def test_timeout_named_stop_failure_summary(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            plan = dict(rows=PACKAGE['rows'][:1], originals={}, tools=HERE, output=root / 'a09-20261026/sam-room-v1')
            calls = []

            def runner(cmd, **kwargs):
                calls.append(cmd)
                if cmd[1] == 'run':
                    raise subprocess.TimeoutExpired(cmd, kwargs['timeout'])
                return subprocess.CompletedProcess(cmd, 0)

            with patch.object(m, 'ROOT', root):
                self.assertEqual(m.execute(plan, runner), 1)
            name = calls[0][calls[0].index('--name') + 1]
            self.assertEqual(calls[1], ['docker', 'stop', '--time', '5', name])
            summary = json.loads((plan['output'] / 'SUMMARY.json').read_bytes())
            self.assertFalse(summary['complete'])
            self.assertEqual(summary['actual_results'], 0)
            self.assertTrue(summary['all_originals_unchanged'])

    def test_full_preflight_and_source_tampering_before_output(self):
        # A synthetic server tree exercises the complete preflight without SSH or Docker.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            tools = root / 'tools'
            tools.mkdir()
            for name in (*m.TOOL_HASHES, 'run-a09c.py'):
                (tools / name).write_bytes((HERE / name).read_bytes())
            recon = tools / 'reconciliation.json'
            recon.write_bytes((HERE.parents[1] / 'docs/tasks/mobile/A-08a-evidence-reconciliation.json').read_bytes())
            contracts = tools / 'contracts.jsonl'
            contracts.write_bytes((HERE.parents[1] / 'docs/tasks/mobile/A-04-cohort-contracts-approved.jsonl').read_bytes())
            washer_contract = root / 'washer-contract.jsonl'
            washer_contract.write_text(json.dumps(dict(source_id='washer-front-white', anchor='FLOOR', root_approval='approved')) + '\n')
            package = json.loads(json.dumps(PACKAGE))
            results = []
            for row in package['rows']:
                source = root / 'models' / row['source_id'] / 'primary.glb'
                source.parent.mkdir(parents=True)
                source.write_bytes(('synthetic:' + row['source_id']).encode())
                row.update(source_path=str(source), source_sha256=m.sha(source))
                lineage = dict(anchor=row['anchor'], contract_path=str(washer_contract), contract_sha256=m.sha(washer_contract))
                results.append(dict(source_id=row['source_id'], status='numeric_pass', terminal=True,
                    metadata=dict(a04_lineage=lineage), primary=dict(path=str(source), sha256=row['source_sha256'], stats=dict(bounds=row['bounds']))))
            result_file = root / 'results.jsonl'
            result_file.write_text(''.join(json.dumps(r) + '\n' for r in results))
            package['evidence'] = [dict(path=str(result_file), sha256=m.sha(result_file))]
            inputs = tools / 'a09c-room-inputs.json'
            inputs.write_text(json.dumps(package))
            output = root / 'a09-20261026/sam-room-v1'
            args = argparse.Namespace(reconciliation=recon, contracts=contracts)
            with patch.object(m, 'ROOT', root), patch.object(m, 'OUTPUT', output), \
                 patch.object(m, '__file__', str(tools / 'run-a09c.py')), patch.object(m, 'INPUTS_SHA', m.sha(inputs)):
                plan = m.preflight(args)
                self.assertEqual(len(plan['rows']), 16)
                self.assertFalse(output.exists())
                source.write_bytes(b'tampered-after-preflight')
                with self.assertRaisesRegex(ValueError, 'HASH_MISMATCH'):
                    m.execute(plan, lambda *a, **k: self.fail('must never start Docker'))
                self.assertFalse(output.exists())
                with self.assertRaisesRegex(ValueError, 'HASH_MISMATCH'):
                    m.preflight(args)

    def test_stop_falls_back_to_named_kill(self):
        calls = []

        def runner(cmd, **kwargs):
            calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 1)

        m.stop('test-name', runner)
        self.assertEqual(calls[-1], ['docker', 'kill', 'test-name'])


if __name__ == '__main__':
    unittest.main()
