"""Synthetic fixture tests for export-cv2-05b.py. No server, DB, network or real assets."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
SPEC = importlib.util.spec_from_file_location('export05b', HERE / 'export-cv2-05b.py')
e = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(e)

JPEG = b'\xff\xd8\xff\xe0' + b'jpeg-body'
PNG = b'\x89PNG\r\n\x1a\n' + b'png-body'
WEBP = b'RIFF\0\0\0\0WEBP' + b'webp-body'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True).encode()


class ExportTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir='/private/tmp')  # no symlinked ancestors
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.roots = {}
        for alias, directory in e.ALIAS_ROOTS.items():
            self.roots[alias] = self.base / 'home' / directory
            self.roots[alias].mkdir(parents=True)
        self.run = self.base / 'catalog-inspect' / 'a09-synthetic'
        (self.run / 'dry-run').mkdir(parents=True)
        self.files = {}
        self.records = []
        self.glb_a = b'glTF-primary-a'
        self.glb_b = b'glTF-mobile-a'
        self.glb_c = b'glTF-primary-b'
        self.add_file('catalog', 'a06/a/primary.glb', self.glb_a)
        self.add_file('catalog', 'a06/a/mobile.glb', self.glb_b)
        self.add_file('abo', 'out/img/a-1.jpg', JPEG)
        self.add_file('abo', 'out/img/a-2.jpg', JPEG + b'2')
        self.add_file('catalog', 'a06/b/primary.glb', self.glb_c)
        self.add_file('sam', 'out/b-studio.png', PNG)
        self.add_file('catalog', 'a09c/b/room.webp', WEBP)
        # Shared image: record b also cites record a's second image.
        self.records = [
            self.record('abo', 'A', True, 'a06/a/primary.glb', 'catalog', 'a06/a/mobile.glb', 'catalog',
                        [('abo', 'out/img/a-1.jpg', 'catalogue_photo'), ('abo', 'out/img/a-2.jpg', 'catalogue_photo')]),
            self.record('renoda-sam3d', 'B', True, 'a06/b/primary.glb', 'catalog', None, None,
                        [('sam', 'out/b-studio.png', 'studio_render'), ('catalog', 'a09c/b/room.webp', 'room_render'),
                         ('abo', 'out/img/a-2.jpg', 'catalogue_photo')]),
            self.record('abo', 'UNSELECTED', False, 'a06/a/primary.glb', 'catalog', 'a06/a/mobile.glb', 'catalog',
                        [('abo', 'out/img/missing.jpg', 'catalogue_photo')]),
        ]
        self.write_inputs()

    def add_file(self, alias, rel, raw):
        path = self.roots[alias] / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        self.files[(alias, rel)] = raw

    def ref(self, alias, rel):
        raw = self.files.get((alias, rel), b'missing')
        return dict(path='a09/%s/%s' % (alias, rel), sha256=sha(raw), bytes=len(raw))

    def record(self, source, model, selected, primary, palias, mobile, malias, images):
        row = dict(source=source, modelId=model, selectedSeed=selected, primary=self.ref(palias, primary),
                   images=[dict(self.ref(a, r), role=role, width=1000, height=1000) for a, r, role in images])
        row['mobile'] = self.ref(malias, mobile) if mobile else dict(derivation='worker', reason='BOUNDS_DRIFT')
        return row

    def write_inputs(self, selected=None):
        selected = selected if selected is not None else sum(1 for r in self.records if r['selectedSeed'])
        self.manifests_raw = json.dumps([dict(records=self.records)]).encode()
        self.report_raw = json.dumps(dict(gate=dict(seedAdmissible=True, selectedCount=selected))).encode()
        (self.run / 'dry-run' / 'manifests.json').write_bytes(self.manifests_raw)
        (self.run / 'dry-run' / 'report.json').write_bytes(self.report_raw)

    def go(self, out=None, **overrides):
        out = out or self.base / 'out'
        args = dict(run_dir=self.run, manifests_sha256=sha(self.manifests_raw), report_sha256=sha(self.report_raw),
                    out=out, roots=self.roots)
        args.update(overrides)
        return e.export(**args)

    def roots_listing(self):
        listing = {}
        for root in self.roots.values():
            for path in sorted(root.rglob('*')):
                info = path.lstat()
                listing[str(path)] = (info.st_mode, info.st_size, info.st_mtime_ns)
        return listing

    def assert_refused(self, reason, **overrides):
        out = overrides.get('out') or self.base / 'out'
        before = self.roots_listing()
        with self.assertRaises(ValueError) as caught:
            self.go(**overrides)
        self.assertEqual(caught.exception.args[0], reason)
        self.assertFalse(os.path.lexists(out), 'nothing may be written on failure')
        self.assertEqual(before, self.roots_listing(), 'asset roots untouched')

    # ---- happy path and format
    def test_exports_selected_files_content_addressed_and_deduplicated(self):
        before = self.roots_listing()
        summary = self.go()
        self.assertEqual(before, self.roots_listing())
        # primaries a/b, mobile a, images jpeg1, jpeg2 (shared), png, webp; worker mobile of b skipped
        self.assertEqual((summary['selected'], summary['files'], summary['images']), (2, 7, 4))
        out = self.base / 'out'
        self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o700)
        tar_path = out / 'seed-export.tar'
        self.assertEqual(stat.S_IMODE(tar_path.stat().st_mode), 0o600)
        digest = sha(tar_path.read_bytes())
        self.assertEqual((out / 'seed-export.tar.sha256').read_text(), '%s  seed-export.tar\n' % digest)
        self.assertEqual(summary['tar_sha256'], digest)
        with tarfile.open(tar_path) as archive:
            members = archive.getmembers()
            names = [m.name for m in members]
            self.assertEqual(names, sorted(names))
            self.assertEqual(names[0], 'files/' + min(sha(v) for v in self.files.values() if v is not None))
            self.assertIn('index.json', names)
            for member in members:
                self.assertTrue(member.isreg() and member.mtime == 0 and member.uid == 0 and member.gid == 0)
                self.assertEqual(member.pax_headers, {})
                if member.name.startswith('files/'):
                    self.assertEqual(sha(archive.extractfile(member).read()), member.name[len('files/'):])
            index = json.loads(archive.extractfile('index.json').read())
        shared = index['files'][sha(JPEG + b'2')]
        self.assertEqual(shared['format'], 'jpeg')
        self.assertEqual([r['id'] for r in shared['refs']], ['abo:A', 'renoda-sam3d:B'])
        self.assertEqual(index['files'][sha(PNG)]['format'], 'png')
        self.assertEqual(index['files'][sha(WEBP)]['format'], 'webp')
        self.assertEqual(index['files'][sha(self.glb_a)]['kind'], 'glb')
        self.assertNotIn(sha(b'missing'), index['files'])  # unselected record ignored

    def test_tar_is_deterministic(self):
        first = self.go(out=self.base / 'out1')
        os.utime(self.roots['catalog'] / 'a06/a/primary.glb', (12345, 12345))  # mtimes must not leak
        second = self.go(out=self.base / 'out2')
        self.assertEqual(first['tar_sha256'], second['tar_sha256'])
        self.assertEqual((self.base / 'out1' / 'seed-export.tar').read_bytes(),
                         (self.base / 'out2' / 'seed-export.tar').read_bytes())

    # ---- pins and report
    def test_input_pins(self):
        self.assert_refused('input_pin_mismatch:manifests.json', manifests_sha256='0' * 64)
        self.assert_refused('input_pin_mismatch:report.json', report_sha256='0' * 64)
        self.assert_refused('required_sha256_pin', manifests_sha256='short')

    def test_report_must_agree_with_selection(self):
        self.write_inputs(selected=5)
        self.assert_refused('report_selection_mismatch')

    def test_duplicate_json_key_refused(self):
        self.manifests_raw = b'[{"records":[],"records":[]}]'
        (self.run / 'dry-run' / 'manifests.json').write_bytes(self.manifests_raw)
        self.assert_refused('duplicate_json_key')

    # ---- integrity: nothing is written on mismatch
    def test_hash_mismatch_aborts_without_writing(self):
        (self.roots['abo'] / 'out/img/a-1.jpg').write_bytes(JPEG.replace(b'jpeg', b'JPEG'))
        self.assert_refused('file_hash_mismatch')

    def test_size_mismatch_aborts_without_writing(self):
        (self.roots['catalog'] / 'a06/a/primary.glb').write_bytes(self.glb_a + b'x')
        self.assert_refused('file_size_mismatch')
        (self.roots['catalog'] / 'a06/a/primary.glb').write_bytes(self.glb_a[:-1])
        self.assert_refused('file_size_mismatch')

    def test_missing_file_aborts(self):
        (self.roots['abo'] / 'out/img/a-1.jpg').unlink()
        with self.assertRaises(FileNotFoundError):
            self.go()
        self.assertFalse((self.base / 'out').exists())

    def test_file_changed_between_passes_aborts_and_cleans_up(self):
        state = {'n': 0}

        def tamper(self_, count=-1):  # the source file changes after pass 1: hash what is really read
            chunk = self_.stream.read(count)
            if state['n'] == 0 and chunk:
                state['n'] += 1
                chunk = b'X' + chunk[1:]
            self_.hasher.update(chunk)
            self_.total += len(chunk)
            return chunk
        with patch.object(e.Verified, 'read', tamper):
            with self.assertRaises(ValueError) as caught:
                self.go()
        self.assertEqual(caught.exception.args[0], 'file_changed_during_export')
        self.assertFalse((self.base / 'out').exists())

    def test_unknown_image_magic_and_glb_magic_refused(self):
        self.add_file('abo', 'out/img/a-1.jpg', b'GIF89a-not-allowed')
        self.records[0]['images'][0] = dict(self.ref('abo', 'out/img/a-1.jpg'), role='catalogue_photo')
        self.write_inputs()
        self.assert_refused('image_format_unsupported')
        self.add_file('abo', 'out/img/a-1.jpg', JPEG)
        self.records[0]['images'][0] = dict(self.ref('abo', 'out/img/a-1.jpg'), role='catalogue_photo')
        self.add_file('catalog', 'a06/a/primary.glb', b'not-a-glb')
        self.records[0]['primary'] = self.ref('catalog', 'a06/a/primary.glb')
        self.write_inputs()
        self.assert_refused('glb_magic')

    # ---- path hygiene
    def mutate_path(self, path):
        self.records[0]['primary']['path'] = path
        self.write_inputs()

    def test_dotdot_backslash_control_and_renoda_veri_refused(self):
        for path in ('a09/catalog/../seed-abo/x.glb', 'a09/catalog/a06\\a/primary.glb', 'a09/catalog/a06/\x01.glb',
                     'a09/catalog/renoda-veri/x.glb', 'a09/catalog//x.glb', 'a09/catalog/./x.glb'):
            self.mutate_path(path)
            self.assert_refused('unsafe_path')

    def test_unmapped_alias_and_absolute_paths_refused(self):
        for path in ('a09/other/x.glb', '/etc/passwd', 'catalog/a06/a/primary.glb', 'a09/catalog', 'a09/'):
            self.mutate_path(path)
            self.assert_refused('unmapped_alias')

    def test_symlink_file_refused(self):
        target = self.roots['catalog'] / 'a06/a/primary.glb'
        real = self.base / 'elsewhere.glb'
        real.write_bytes(self.glb_a)
        target.unlink()
        target.symlink_to(real)
        self.assert_refused('symlink_forbidden')

    def test_symlink_directory_component_refused(self):
        directory = self.roots['catalog'] / 'a06'
        moved = self.base / 'moved'
        directory.rename(moved)
        directory.symlink_to(moved, target_is_directory=True)
        self.assert_refused('symlink_forbidden')

    def test_symlink_root_refused(self):
        real = self.base / 'real-catalog'
        self.roots['catalog'].rename(real)
        self.roots['catalog'].symlink_to(real, target_is_directory=True)
        self.assert_refused('symlink_forbidden')

    def test_fifo_and_directory_leaf_refused(self):
        leaf = self.roots['catalog'] / 'a06/a/primary.glb'
        leaf.unlink()
        os.mkfifo(leaf)
        self.assert_refused('not_a_regular_file')
        os.unlink(leaf)
        leaf.mkdir()
        with self.assertRaises((ValueError, OSError)):
            self.go()
        self.assertFalse((self.base / 'out').exists())

    def test_renoda_veri_in_run_dir_or_out_refused(self):
        veri = self.base / 'renoda-veri'
        veri.mkdir()
        self.assert_refused('unsafe_path', out=veri / 'out')
        with self.assertRaises(ValueError):
            self.go(run_dir=veri)

    def test_existing_out_refused_and_left_alone(self):
        out = self.base / 'out'
        out.mkdir()
        (out / 'keep').write_text('x')
        with self.assertRaises(ValueError) as caught:
            self.go()
        self.assertEqual(caught.exception.args[0], 'out_exists')
        self.assertEqual((out / 'keep').read_text(), 'x')

    def test_out_inside_any_asset_root_refused(self):
        for alias, root in self.roots.items():
            nested = root / 'existing-subdir'
            nested.mkdir(exist_ok=True)
            for out in (root / 'export-review', nested / 'export-review'):
                with self.subTest(alias=alias, out=str(out.relative_to(self.base))):
                    self.assert_refused('out_inside_asset_root', out=out)
            with self.subTest(alias=alias, out='root itself'):
                with self.assertRaises(ValueError):  # an existing directory: refused either way
                    self.go(out=root)
        # A sibling that only shares a name prefix with a root is a different directory and is allowed.
        sibling = self.roots['abo'].parent / (self.roots['abo'].name + '-export')
        self.assertEqual(self.go(out=sibling)['selected'], 2)

    def test_invalid_final_output_component_refused(self):
        for name in ('bad\\name', 'ctrl\x01name', 'renoda-veri'):
            self.assert_refused('unsafe_path', out=self.base / name)
        with self.assertRaises(ValueError):
            self.go(out=self.base / 'a' / '..' / 'b')

    def test_relative_out_and_missing_parent_refused(self):
        with self.assertRaises(ValueError):
            self.go(out=Path('relative-out'))
        with self.assertRaises(FileNotFoundError):
            self.go(out=self.base / 'no-parent' / 'out')

    def test_run_dir_symlink_refused(self):
        link = self.base / 'run-link'
        link.symlink_to(self.run, target_is_directory=True)
        with self.assertRaises(ValueError) as caught:
            self.go(run_dir=link)
        self.assertEqual(caught.exception.args[0], 'symlink_forbidden')

    def test_roots_must_be_the_fixed_alias_set(self):
        with self.assertRaises(ValueError):
            self.go(roots={'catalog': self.roots['catalog']})

    # ---- CLI and hygiene
    def test_cli_prints_a_stable_code_without_paths(self):
        with patch.object(e, 'owner_roots', lambda: self.roots):
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = e.main(['--run-dir', str(self.run), '--manifests-sha256', '0' * 64,
                               '--report-sha256', sha(self.report_raw), '--out', str(self.base / 'out')])
        self.assertEqual(code, 2)
        self.assertEqual(stderr.getvalue(), 'export_failed:input_pin_mismatch:manifests.json\n')
        stdout = io.StringIO()
        with patch.object(e, 'owner_roots', lambda: self.roots), contextlib.redirect_stdout(stdout):
            code = e.main(['--run-dir', str(self.run), '--manifests-sha256', sha(self.manifests_raw),
                           '--report-sha256', sha(self.report_raw), '--out', str(self.base / 'out')])
        self.assertEqual(code, 0)
        summary = json.loads(stdout.getvalue())
        self.assertEqual(sorted(summary), ['bytes', 'files', 'images', 'selected', 'tar_sha256'])

    def test_owner_roots_are_the_fixed_home_directories(self):
        roots = e.owner_roots()
        self.assertEqual({a: p.name for a, p in roots.items()}, e.ALIAS_ROOTS)
        self.assertEqual(len({p.parent for p in roots.values()}), 1)

    def test_module_has_no_network_subprocess_or_delete_of_asset_roots(self):
        source = (HERE / 'export-cv2-05b.py').read_text()
        code = [line for line in source.splitlines() if not line.lstrip().startswith(('#', '"'))]
        imports = [line for line in code if line.startswith(('import ', 'from '))]
        for banned in ('socket', 'urllib', 'http', 'subprocess', 'requests', 'shutil', 'ssl', 'ftplib'):
            self.assertFalse(any(banned in line for line in imports), banned)
        for forbidden in ('os.system', 'os.remove', 'rmtree', 'os.popen'):
            self.assertFalse(any(forbidden in line for line in code), forbidden)
        # The only unlink/rmdir calls act on the tool's own fresh output directory.
        for line in source.splitlines():
            if 'os.unlink' in line or 'os.rmdir' in line:
                self.assertTrue('leftover' in line or 'out)' in line, line)


if __name__ == '__main__':
    unittest.main()
