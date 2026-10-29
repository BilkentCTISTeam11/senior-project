"""Local control regressions, no runtime/container or external state."""
import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
spec = importlib.util.spec_from_file_location('guards_runner', HERE / 'run-cv2-05a7.py')
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)


class Guards(unittest.TestCase):
    def test_approval_and_ledger_require_real_pins_before_output(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            base = Path(folder)
            for command in (['contracts', 'approve'], ['ledger']):
                for pin in (None, '', 'REPLACE_SHA', 'a' * 63, 'A' * 64):
                    argv = [*command, '--base', folder, '--tools-list-sha256', 'b' * 64]
                    if pin is not None: argv += ['--decisions-sha256', pin]
                    with patch.object(run, 'check_tools_list'), patch.object(run, 'previous_summary', return_value={}):
                        error = io.StringIO()
                        with contextlib.redirect_stderr(error): self.assertEqual(run.main(argv), 1)
                        self.assertIn('required_sha256_pin', error.getvalue())
                    self.assertEqual(list(base.iterdir()), [])

    def test_no_owner_note_can_flip_floor_or_wall_to_surface(self):
        for sid in ('split-ac-indoor', 'fan-tower'):
            row = dict(source_id=sid, root_approval='pending', placement_evidence=dict(rationale='original'), front_evidence=dict(rationale='original'))
            decisions = dict(rows=[dict(source_id=sid, decision='approve', note='approve surface mount', decided_at='2026-10-27')])
            with self.assertRaisesRegex(ValueError, 'owner_mount_override_forbidden'):
                run.approve_contracts(run.encode(row), decisions, lambda _: self.fail('must not validate'))
        row = run.pending_contract('fixture-hob-gas-60', dict(primary=dict(path='/primary', sha256='a'*64, stats=dict(bounds={}, size={}))), {}, dict(path='/render', sha256='b'*64))
        self.assertIn('CV2-05a5 §4', row['placement_evidence']['rationale'])

    def test_output_retry_refuses_existing_stage_without_mutation(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            base = Path(folder); stage = base / 'room-v1'; stage.mkdir()
            marker = stage / 'failed.json'; marker.write_bytes(b'preserve')
            with self.assertRaisesRegex(ValueError, 'stage_output_exists_archive_failed_attempt'): run.output_dir(base, 'room')
            self.assertEqual(marker.read_bytes(), b'preserve')
            stage.rename(base / 'room-failed-attempt-1')
            self.assertEqual(run.output_dir(base, 'room'), stage)
            self.assertFalse(stage.exists())

    def test_catalog_root_cannot_be_filesystem_root_or_home(self):
        with patch.object(run, 'safe', side_effect=lambda path, **_: Path(path)):
            for base in (Path('/cv2'), Path.home() / 'cv2'):
                with self.assertRaisesRegex(ValueError, 'root_too_broad'): run.declared_roots(base)

    def test_discovery_rejects_unknown_root_traversal_and_symlink(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            catalog = Path(folder); (catalog / 'good.json').write_bytes(b'{}')
            run.check_pack_roots(dict(inputs=dict(a=dict(root='catalog', path='good.json'))), catalog)
            for spec in (dict(root='other', path='good.json'), dict(root='catalog', path='../escape'), dict(root='catalog', path='/etc/passwd')):
                with self.assertRaises(ValueError): run.check_pack_roots(dict(inputs=dict(a=spec)), catalog)
            (catalog / 'link').symlink_to(catalog / 'good.json')
            with self.assertRaisesRegex(ValueError, 'symlink'): run.check_pack_roots(dict(inputs=dict(a=dict(root='catalog', path='link'))), catalog)

    def test_bounded_executor_caps_real_local_output_and_reports_stderr(self):
        # Only tiny local Python children exercise pipe draining; never Docker.
        with self.assertRaisesRegex(ValueError, 'container_output_limit'):
            run.bounded_execute([sys.executable, '-I', '-B', '-c', "import sys;sys.stdout.write('x'*1100000)"], check=True, capture_output=True, timeout=5)
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            run.bounded_execute([sys.executable, '-I', '-B', '-c', "import sys;sys.stderr.write('python failed');sys.exit(3)"], check=True, capture_output=True, timeout=5)
        self.assertEqual(caught.exception.stderr, b'python failed')

    def test_hob_missing_room_is_json_error(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            base = Path(folder); sid = run.HOBS[0]
            (base/'tools-reviewed-v1').mkdir();(base/'control-v1').mkdir();(base/'a01-final-v1').mkdir()
            final = base/'final.json';final.write_bytes(run.encode(dict(primary=dict(sha256='a'*64))))
            (base/'a01-final-v1/SUMMARY.json').write_bytes(run.encode(dict(items={sid:dict(receipt=run.ref(final))})))
            pack = base/'pack.json';pack.write_bytes(run.encode(dict(images={sid:[]})))
            previous = dict(items={item:dict(passed=item==sid) for item in run.IDS})
            error = io.StringIO()
            with patch.object(run, 'check_tools_list'), patch.object(run, 'preflight'), patch.object(run, 'discover', return_value=dict(input_pack=run.ref(pack))), patch.object(run, 'previous_summary', return_value=previous), contextlib.redirect_stderr(error):
                self.assertEqual(run.main(['room','--base',folder,'--tools-list-sha256','a'*64]),1)
            self.assertIn('hob_room_render_missing', error.getvalue())


if __name__ == '__main__': unittest.main(verbosity=2)
