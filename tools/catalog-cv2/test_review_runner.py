"""Offline review regressions. No containers are launched; A's pinned JS is read-only."""
import importlib.util
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
A_TOOLS = Path(os.environ['KEYIF_A_TOOLS']).absolute()
ROOT = HERE.parent.parent
spec = importlib.util.spec_from_file_location('review_runner', HERE / 'run-cv2-05a7.py')
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)


class RunnerReviewTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.tools = self.base / 'tools-reviewed-v1'; self.tools.mkdir()
        self.control = self.base / 'control-v1'; self.control.mkdir()
        self.output = self.base / 'out'; self.output.mkdir()

    def put(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value if isinstance(value, bytes) else run.encode(value))
        return run.ref(path)

    def test_exact_contract_production_script_imports_real_a_without_cli_and_empty_rows(self):
        tool = A_TOOLS / 'normalize-origin.mjs'
        self.assertEqual(run.digest(tool.read_bytes()), run.TOOLS[tool.name])
        for rows, expected in [(b'', []), (b'{}\n', ['UNRESOLVED_OR_EXCLUDED_BINDING'])]:
            source = self.base / 'rows.jsonl'; source.write_bytes(rows)
            result = subprocess.run(['node', '--input-type=module', '-e', run.CONTRACT_SCRIPT,
                                     'cv2-contract-validation', str(tool), str(source)],
                                    check=True, capture_output=True, timeout=15)
            self.assertEqual(json.loads(result.stdout), expected)
            self.assertNotIn(b'CLI_ARGUMENTS', result.stderr)

    def test_container_options_ignore_tool_e_and_harden_runtime(self):
        with patch.object(run.os, 'getuid', return_value=501), patch.object(run.os, 'getgid', return_value=20):
            argv, _, _ = run.container_argv(self.tools, self.output, [], 'node',
                                           ['-e', 'console.log(1)'], roots=[self.base])
        options = argv[:argv.index('--entrypoint')]
        self.assertEqual(options[options.index('--env') + 1], 'HOME=/tmp')
        self.assertIn('/tmp:rw,noexec,nosuid,nodev,size=256m', options)
        memory = next(arg.partition('=')[2] for arg in options if arg.startswith('--memory='))
        self.assertIn('--memory-swap=' + memory, options)
        self.assertEqual(argv[-2:], ['-e', 'console.log(1)'])
        with patch.object(run.os, 'getuid', return_value=0):
            with self.assertRaisesRegex(ValueError, 'root|uid'):
                run.container_argv(self.tools, self.output, [], 'node', [], roots=[self.base])

    def test_container_mounts_reject_files_outside_declared_roots(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as other:
            source = Path(other) / 'source'; source.write_bytes(b'outside')
            with patch.object(run.os, 'getuid', return_value=501):
                with self.assertRaisesRegex(ValueError, 'root|mount'):
                    run.container_argv(self.tools, self.output, [source], 'node', [], roots=[self.base])

    def test_container_reverifies_tools_at_each_run_and_rejects_changed_tools(self):
        listing, sha = self.stage_tools()
        calls = []
        def mutate(argv, **kwargs):
            calls.append(argv)
            (self.tools / 'fit-explicit-scale.mjs').write_bytes(b'changed')
            return subprocess.CompletedProcess(argv, 0, b'', b'')
        with patch.object(run.os, 'getuid', return_value=501):
            with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
                run.run_container(self.tools, self.output, [], 'node', [],
                                  tools_list_sha256=sha, roots=[self.base], execute=mutate)
            self.assertEqual(len(calls), 1)
            with self.assertRaisesRegex(ValueError, 'hash_mismatch'):
                run.run_container(self.tools, self.output, [], 'node', [],
                                  tools_list_sha256=sha, roots=[self.base], execute=mutate)
            self.assertEqual(len(calls), 1)
        self.assertEqual(run.digest(listing.read_bytes()), sha)

    def test_container_failure_keeps_bounded_stderr_tail_and_output_is_bounded(self):
        def failure(argv, **kwargs):
            if argv[1] == 'run':
                raise subprocess.CalledProcessError(1, argv, stderr=b'X' * 5000 + b'LAST_ERROR')
            return subprocess.CompletedProcess(argv, 0, b'', b'')
        with patch.object(run.os, 'getuid', return_value=501), patch.object(run, 'check_tools_list'):
            with self.assertRaises(ValueError) as caught:
                run.run_container(self.tools, self.output, [], 'node', [],
                                  tools_list_sha256='a' * 64, roots=[self.base], execute=failure)
            self.assertTrue(str(caught.exception).endswith('LAST_ERROR'))
            self.assertLess(len(str(caught.exception)), 4200)
            def oversized(argv, **kwargs):
                return subprocess.CompletedProcess(argv, 0, b'X' * (run.MAX_CONTAINER_OUTPUT + 1), b'')
            with self.assertRaisesRegex(ValueError, 'container_output_limit'):
                run.run_container(self.tools, self.output, [], 'node', [],
                                  tools_list_sha256='a' * 64, roots=[self.base], execute=oversized)

    def stage_tools(self):
        names = set(run.TOOLS) | {'fit-explicit-scale.mjs', 'run-cv2-05a7.py',
            'build-cv2-05a7-supplement.py', 'render-room-cv2.py',
            'cv2-05a7-base-expectations.json', 'CV2-05a6-sam-equivalents.json',
            'CV2-05a5-final-manifest-adapter.md'}
        entries = []
        for name in sorted(names):
            candidates = [HERE / name, A_TOOLS / name, ROOT / 'docs/tasks/catalog' / name]
            source = next((path for path in candidates if path.is_file()), None)
            destination = self.tools / name
            # The real runtime JSON lives on the server. This list-verifier test only
            # needs a bound local payload; preflight's runtime identity is not mocked here.
            if source is None:
                self.assertEqual(name, 'keyif-a01-runtime.json')
            destination.write_bytes(source.read_bytes() if source else b'{}\n')
            entries.append(run.digest(destination.read_bytes()) + '  ' + name + '\n')
        listing = self.tools / 'cv2-05a7-tools.sha256'; listing.write_text(''.join(entries))
        return listing, run.digest(listing.read_bytes())

    def test_tools_list_pin_exact_set_and_self_bytes(self):
        listing, sha = self.stage_tools()
        self.assertEqual(run.check_tools_list(self.tools, sha, require_room=True), sha)
        with self.assertRaisesRegex(ValueError, 'hash|pin'):
            run.check_tools_list(self.tools, '0' * 64)
        extra = self.tools / 'unexpected.py'; extra.write_bytes(b'pass')
        with self.assertRaisesRegex(ValueError, 'set|unlisted|unexpected'):
            run.check_tools_list(self.tools, sha)
        extra.unlink()
        runner = self.tools / 'run-cv2-05a7.py'; runner.write_bytes(runner.read_bytes() + b'\n')
        old_lines = listing.read_text().splitlines()
        listing.write_text('\n'.join(run.digest(runner.read_bytes()) + '  run-cv2-05a7.py' if line.endswith('  run-cv2-05a7.py') else line for line in old_lines) + '\n')
        with self.assertRaisesRegex(ValueError, 'self|runner'):
            run.check_tools_list(self.tools, run.digest(listing.read_bytes()))

    def room_receipt(self, sid, primary, image):
        return dict(source_id=sid, status='rendered_pending_review', source_hash_unchanged=True,
                    model_unchanged=True, licence='CC0-1.0', author='Renoda',
                    source_sha256=primary['sha256'], image_path=image['path'],
                    image_sha256=image['sha256'])

    def test_room_receipt_accepts_a09c_without_terminal_and_rejects_binding_tampering(self):
        sid = 'tv-40-stand'
        primary = self.put(self.base / 'primary.glb', struct.pack('<III', 0x46546C67, 2, 24) + struct.pack('<II', 4, 0x4E4F534A) + b'{}  ')
        image = self.put(self.base / 'room.png', b'room')
        q = self.room_receipt(sid, primary, image)
        row = dict(source_path=primary['path'], input_sha256=primary['sha256'])
        run.stage_receipt(q, sid, 'room', row)
        for key, value in [('source_hash_unchanged', False), ('model_unchanged', False),
                           ('licence', ''), ('author', ''), ('source_sha256', '0' * 64),
                           ('image_sha256', '0' * 64), ('status', 'pass')]:
            with self.subTest(key=key):
                changed = dict(q, **{key: value})
                with self.assertRaises((ValueError, KeyError)):
                    run.stage_receipt(changed, sid, 'room', row)
        with self.assertRaises(ValueError):
            run.stage_receipt(dict(source_id=sid, status='numeric_pass'), sid, 'a01-pre', row)

    def test_stage_run_room_and_a01_pre_through_injected_executor(self):
        sid = 'tv-40-stand'
        primary = self.put(self.base / 'primary.glb', struct.pack('<III', 0x46546C67, 2, 24) + struct.pack('<II', 4, 0x4E4F534A) + b'{}  ')
        primary['stats'] = dict(bounds=dict(min=[0, 0, 0], max=[1, 1, 1]), triangleCount=1)
        final = self.put(self.base / 'final.json', dict(source_id=sid, primary=primary))
        self.put(self.base / 'a01-final-v1/SUMMARY.json', dict(items={sid: dict(receipt=final)}))
        runtime = self.tools / 'keyif-a01-runtime.json'; runtime.write_bytes(run.encode(dict(workerSha256=run.WORKER_SHA)))
        (self.tools / 'render-room-cv2.py').write_bytes(b'# fixture renderer')
        previous = dict(stage='render-final', items={item: dict(passed=item == sid, receipt=final) for item in run.IDS})
        discovery = dict(items={})
        calls = []
        def fake_container(tools, writable, inputs, entrypoint, args, **kwargs):
            calls.append((entrypoint, args, kwargs))
            target = Path(args[args.index('--output') + 1])
            if entrypoint == 'blender':
                image = self.put(target / 'room.png', b'room')
                self.put(target / 'receipt.json', self.room_receipt(sid, primary, image))
            else:
                self.put(target / sid / 'receipt.json', dict(source_id=sid, terminal=True, status='numeric_pass'))
            return b''
        with patch.object(run, 'preflight', return_value=discovery), patch.object(run, 'discover', return_value=discovery), patch.object(run, 'previous_summary', return_value=previous), patch.object(run, 'check_tools_list', return_value='a' * 64), patch.object(run, 'run_container', side_effect=fake_container):
            value = run.stage_run(self.base, 'room', 'a' * 64, tools_list_sha256='b' * 64)
            self.assertTrue(value['items'][sid]['passed'])
            self.assertIn('--python-exit-code', calls[0][1]); self.assertIn('--disable-autoexec', calls[0][1])
            scale = self.put(self.base / 'scale.json', dict(source_id=sid, source_basis='a02_source', output=primary))
            previous['items'][sid]['receipt'] = scale
            value = run.stage_run(self.base, 'a01-pre', 'a' * 64, tools_list_sha256='b' * 64)
            self.assertTrue(value['items'][sid]['passed'])
            self.assertEqual(calls[1][0], 'node')


if __name__ == '__main__':
    unittest.main(verbosity=2)
