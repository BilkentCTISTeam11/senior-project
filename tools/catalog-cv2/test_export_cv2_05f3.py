"""Synthetic fixture tests for export-cv2-05f3.py. No server, DB, network or real assets."""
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
SPEC = importlib.util.spec_from_file_location('export05f3', HERE / 'export-cv2-05f3.py')
e = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(e)

JPEG = b'\xff\xd8\xff\xe0' + b'jpeg-body'
PNG = b'\x89PNG\r\n\x1a\n' + b'png-body'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def dump(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


class ExportTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir='/private/tmp')  # no symlinked ancestors
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.roots = {}
        for alias, directory in e.ALIAS_ROOTS.items():
            self.roots[alias] = self.base / 'home' / directory
            self.roots[alias].mkdir(parents=True)
        self.run = self.base / 'catalog-inspect' / 'a09-run2'
        (self.run / 'dry-run').mkdir(parents=True)
        self.files = {}
        # Five images for A (one repeated sha, so four distinct are kept and the fifth is dropped), two for B, three for C.
        for model in ('A', 'B', 'C'):
            self.add_file('catalog', 'a06/%s/primary.glb' % model, b'glTF-primary-' + model.encode())
            self.add_file('catalog', 'a06/%s/mobile.glb' % model, b'glTF-mobile-' + model.encode())
        for n in range(1, 6):
            self.add_file('abo', 'out/img/A-%d.jpg' % n, JPEG + b'A%d' % n)
        self.add_file('abo', 'out/img/B-1.jpg', JPEG + b'B1')
        self.add_file('abo', 'out/img/B-2.jpg', PNG + b'B2')
        for n in range(1, 4):
            self.add_file('abo', 'out/img/C-%d.jpg' % n, JPEG + b'C%d' % n)
        self.add_file('abo', 'out/img/shared.jpg', JPEG + b'shared')
        self.records = [
            self.record('A', ['A-1', 'A-1', 'A-2', 'A-3', 'A-4', 'A-5']),  # A-1 repeated: distinct first four are A-1..A-4
            self.record('B', ['B-1', 'B-2', 'shared']),
            self.record('C', ['C-1', 'C-2', 'C-3', 'shared']),
            self.record('SEEDED', ['A-1', 'A-2']),  # not an anchor: ignored
        ]
        self.anchors = ['A', 'B', 'C']
        self.write_inputs()

    def add_file(self, alias, rel, raw):
        path = self.roots[alias] / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        self.files[(alias, rel)] = raw

    def ref(self, alias, rel):
        raw = self.files.get((alias, rel), b'missing')
        return dict(path='a09/%s/%s' % (alias, rel), sha256=sha(raw), bytes=len(raw))

    def record(self, model, images, source='abo'):
        own = model if model in ('A', 'B', 'C') else 'A'
        return dict(
            source=source, modelId=model,
            primary=self.ref('catalog', 'a06/%s/primary.glb' % own),
            mobile=self.ref('catalog', 'a06/%s/mobile.glb' % own),
            images=[dict(self.ref('abo', 'out/img/%s.jpg' % name), role='catalogue_photo', width=1000, height=1000)
                    for name in images])

    def write_inputs(self, admitted=None):
        ids = admitted if admitted is not None else self.anchors
        self.manifests_raw = json.dumps([dict(records=self.records)]).encode()
        self.report_raw = json.dumps(dict(
            gate=dict(seedAdmissible=True, records=[dict(id='abo:%s' % i, admitted=True) for i in ids]),
            adapter=dict(bulk=dict(policySha256='x')))).encode()
        self.anchors_raw = dump(dict(schema=e.ANCHORS_SCHEMA, modelIds=sorted(self.anchors)))
        (self.run / 'dry-run' / 'manifests.json').write_bytes(self.manifests_raw)
        (self.run / 'dry-run' / 'report.json').write_bytes(self.report_raw)
        (self.run / 'anchors.json').write_bytes(self.anchors_raw)

    def go(self, out=None, **overrides):
        out = out or self.base / 'out'
        args = dict(run_dir=self.run, manifests_sha256=sha(self.manifests_raw), report_sha256=sha(self.report_raw),
                    anchors_sha256=sha(self.anchors_raw), out=out, roots=self.roots)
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

    # ---- happy path, shards and index
    def test_exports_anchor_files_into_shards_with_a_global_index(self):
        before = self.roots_listing()
        # tiny limits: a handful of bytes per shard forces several shards that do not align with any grouping
        summary = self.go(max_shard_bytes=60, max_shard_members=100)
        self.assertEqual(before, self.roots_listing())
        # primaries 3, mobiles 3, images A1..A4 + B1 B2 + C1 C2 C3 + shared = 10
        self.assertEqual((summary['anchors'], summary['files'], summary['images']), (3, 16, 10))
        self.assertGreater(summary['shards'], 2)
        out = self.base / 'out'
        self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o700)
        index_raw = (out / 'bulk-export-index.json').read_bytes()
        self.assertEqual(summary['index_sha256'], sha(index_raw))
        index = json.loads(index_raw)
        self.assertEqual(index['schema'], e.INDEX_SCHEMA)
        self.assertEqual(index['inputs'], dict(manifestsSha256=sha(self.manifests_raw), reportSha256=sha(self.report_raw),
                                               anchorsSha256=sha(self.anchors_raw)))
        self.assertEqual(index['anchors'], 3)
        self.assertEqual(len(index['shards']), summary['shards'])
        # files are packed in sha256 order: shard numbers never decrease along the sorted shas
        shas = sorted(index['files'])
        self.assertEqual([index['files'][s]['shard'] for s in shas], sorted(index['files'][s]['shard'] for s in shas))
        # A-5 (fifth distinct image) is not exported; the shared image has two refs
        self.assertNotIn(sha(JPEG + b'A5'), index['files'])
        shared = index['files'][sha(JPEG + b'shared')]
        self.assertEqual([r['id'] for r in shared['refs']], ['abo:B', 'abo:C'])
        self.assertNotIn('abo:SEEDED', json.dumps(index))
        self.assertEqual(index['files'][sha(PNG + b'B2')]['format'], 'png')
        seen = set()
        for number, row in enumerate(index['shards']):
            name = 'bulk-export-%03d.tar' % number
            self.assertEqual(row['name'], name)
            path = out / name
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            digest = sha(path.read_bytes())
            self.assertEqual(row['tarSha256'], digest)
            self.assertEqual((out / (name + '.sha256')).read_text(), '%s  %s\n' % (digest, name))
            with tarfile.open(path) as archive:
                members = archive.getmembers()
                names = [m.name for m in members]
                self.assertEqual(names, sorted(names))
                self.assertEqual(names[-1], 'index.json')
                self.assertEqual(row['members'], len(members))
                for member in members:
                    self.assertTrue(member.isreg() and member.mtime == 0 and member.uid == 0 and member.gid == 0)
                    self.assertEqual(member.pax_headers, {})
                    if member.name == 'index.json':
                        local = json.loads(archive.extractfile(member).read())
                        self.assertEqual(local['schema'], e.SHARD_SCHEMA)
                        self.assertEqual(sorted(local['files']), [n[len('files/'):] for n in names[:-1]])
                        continue
                    file_sha = member.name[len('files/'):]
                    self.assertEqual(sha(archive.extractfile(member).read()), file_sha)
                    self.assertEqual(index['files'][file_sha]['shard'], number)
                    self.assertEqual(index['files'][file_sha]['offset'], member.offset_data)
                    self.assertNotIn(file_sha, seen, 'a sha lives in exactly one shard')
                    seen.add(file_sha)
        self.assertEqual(seen, set(index['files']))

    def test_one_shard_when_the_limits_allow_it_and_member_cap_splits_shards(self):
        one = self.go(out=self.base / 'one')
        self.assertEqual(one['shards'], 1)
        capped = self.go(out=self.base / 'capped', max_shard_members=5)  # index.json + 4 files per shard
        self.assertEqual(capped['shards'], 4)
        for number in range(capped['shards']):
            with tarfile.open(self.base / 'capped' / ('bulk-export-%03d.tar' % number)) as archive:
                self.assertLessEqual(len(archive.getmembers()), 5)

    def test_shards_are_deterministic(self):
        first = self.go(out=self.base / 'out1', max_shard_bytes=60)
        os.utime(self.roots['catalog'] / 'a06/A/primary.glb', (12345, 12345))  # mtimes must not leak
        second = self.go(out=self.base / 'out2', max_shard_bytes=60)
        self.assertEqual(first['index_sha256'], second['index_sha256'])
        for path in sorted((self.base / 'out1').iterdir()):
            self.assertEqual(path.read_bytes(), (self.base / 'out2' / path.name).read_bytes())

    def test_limits_that_cannot_hold_a_file_are_refused(self):
        self.assert_refused('shard_limit_too_small', max_shard_bytes=3)
        self.assert_refused('shard_limit_too_small', max_shard_members=1)

    # ---- pins and report
    def test_input_pins(self):
        self.assert_refused('input_pin_mismatch:manifests.json', manifests_sha256='0' * 64)
        self.assert_refused('input_pin_mismatch:report.json', report_sha256='0' * 64)
        self.assert_refused('input_pin_mismatch:anchors.json', anchors_sha256='0' * 64)
        self.assert_refused('required_sha256_pin', anchors_sha256='short')

    def test_json_cap_holds_the_run2_manifests_and_stays_under_the_worker_cap(self):
        self.assertGreaterEqual(e.JSON_CAP, 256 * 1024 * 1024)  # run-2 manifests.json is ~106 MB
        worker = (HERE.parents[1] / 'apps/worker/src/catalog-import/bulk-set.ts').read_text()
        self.assertIn('export const BULK_INPUT_CAP = 1024 * 1024 * 1024;', worker)
        self.assertLessEqual(e.JSON_CAP, 1024 * 1024 * 1024)

    def test_json_over_the_cap_is_refused(self):
        with patch.object(e, 'JSON_CAP', 64):
            self.assert_refused('file_size')

    def test_report_must_be_a_bulk_report_with_admitted_anchors(self):
        report = json.loads(self.report_raw)
        del report['adapter']['bulk']
        self.report_raw = json.dumps(report).encode()
        (self.run / 'dry-run' / 'report.json').write_bytes(self.report_raw)
        self.assert_refused('report_bulk_missing')
        self.write_inputs(admitted=['A', 'B'])
        self.assert_refused('anchor_not_admitted')

    def test_anchor_file_shape(self):
        for value in (dict(schema='other', modelIds=['A']), dict(schema=e.ANCHORS_SCHEMA, modelIds=[]),
                      dict(schema=e.ANCHORS_SCHEMA, modelIds=['B', 'A']), dict(schema=e.ANCHORS_SCHEMA, modelIds=['A', 'A']),
                      dict(schema=e.ANCHORS_SCHEMA, modelIds=['../x']), dict(schema=e.ANCHORS_SCHEMA, modelIds=['A'], extra=1)):
            self.anchors_raw = dump(value)
            (self.run / 'anchors.json').write_bytes(self.anchors_raw)
            with self.assertRaises(ValueError):
                self.go()
            self.assertFalse((self.base / 'out').exists())

    def test_anchor_records_must_exist_once_and_be_complete(self):
        self.anchors = ['A', 'B', 'C', 'GHOST']
        self.write_inputs(admitted=self.anchors)
        self.assert_refused('anchor_record_missing')
        self.anchors = ['A', 'B', 'C']
        self.records.append(self.record('B', ['B-1', 'B-2']))
        self.write_inputs()
        self.assert_refused('anchor_record_duplicate')

    def test_pending_mobile_and_thin_image_sets_are_refused(self):
        self.records[0]['mobile'] = dict(derivation='worker', reason='BOUNDS_DRIFT')
        self.write_inputs()
        self.assert_refused('mobile_missing')
        self.records[0] = self.record('A', ['A-1', 'A-2', 'A-3'])
        self.records[1] = self.record('B', ['B-1', 'B-1'])  # one distinct image
        self.write_inputs()
        self.assert_refused('image_set_insufficient')

    def test_image_role_is_checked_on_kept_images_only(self):
        # the fifth image of A is dropped (only four distinct are kept): its role is never looked at
        self.records[0]['images'][5]['role'] = 'not-a-role'
        self.write_inputs()
        self.assertEqual(self.go(out=self.base / 'ok')['anchors'], 3)
        # a kept image with an unknown role is refused
        self.records[0]['images'][0]['role'] = 'not-a-role'
        self.write_inputs()
        self.assert_refused('image_role')

    def test_pack_shards_boundaries_with_the_real_constants(self):
        cap_bytes = e.TOTAL_CAP - e.SHARD_INDEX_RESERVE
        # 40,000 one-byte files: a shard holds index.json plus 19,999 files (20,000 members)
        many = {'%064x' % i: dict(bytes=1) for i in range(40000)}
        sizes = [len(shard) for shard in e.pack_shards(many, cap_bytes, e.SHARD_MEMBER_CAP)]
        self.assertEqual(sizes, [19999, 19999, 2])
        exact = {'%064x' % i: dict(bytes=1) for i in range(19999)}
        self.assertEqual([len(s) for s in e.pack_shards(exact, cap_bytes, e.SHARD_MEMBER_CAP)], [19999])
        # sizes: 31 files of 64 MiB fit under 2 GiB - 8 MiB (31.875 files), the 32nd opens a new shard
        big = {'%064x' % i: dict(bytes=e.FILE_CAP) for i in range(32)}
        self.assertEqual([len(s) for s in e.pack_shards(big, cap_bytes, e.SHARD_MEMBER_CAP)], [31, 1])
        # exactly the cap fits one shard, one byte more splits at that file
        at_cap = {'%064x' % 0: dict(bytes=cap_bytes - 5), '%064x' % 1: dict(bytes=5)}
        self.assertEqual([len(s) for s in e.pack_shards(at_cap, cap_bytes, e.SHARD_MEMBER_CAP)], [2])
        over = {'%064x' % 0: dict(bytes=cap_bytes - 5), '%064x' % 1: dict(bytes=6)}
        self.assertEqual([len(s) for s in e.pack_shards(over, cap_bytes, e.SHARD_MEMBER_CAP)], [1, 1])
        # the reader's caps are the exporter's: member data <= TOTAL_CAP together with an index of at most the reserve
        self.assertEqual((e.TOTAL_CAP, e.SHARD_INDEX_RESERVE, e.SHARD_MEMBER_CAP), (2 * 1024 ** 3, 8 * 1024 ** 2, 20000))

    def test_duplicate_json_key_refused(self):
        self.manifests_raw = b'[{"records":[],"records":[]}]'
        (self.run / 'dry-run' / 'manifests.json').write_bytes(self.manifests_raw)
        self.assert_refused('duplicate_json_key')

    # ---- integrity: nothing is written on mismatch
    def test_hash_and_size_mismatch_abort_without_writing(self):
        (self.roots['abo'] / 'out/img/B-1.jpg').write_bytes(JPEG + b'XXX')
        self.assert_refused('file_size_mismatch')
        (self.roots['abo'] / 'out/img/B-1.jpg').write_bytes(JPEG + b'B!')
        self.assert_refused('file_hash_mismatch')

    def test_file_changed_between_passes_aborts_and_cleans_up_every_shard(self):
        state = {'n': 0}

        def tamper(self_, count=-1):
            chunk = self_.stream.read(count)
            if state['n'] == 5 and chunk:
                chunk = b'X' + chunk[1:]
            state['n'] += 1
            self_.hasher.update(chunk)
            self_.total += len(chunk)
            return chunk
        with patch.object(e.Verified, 'read', tamper):
            with self.assertRaises(ValueError) as caught:
                self.go(max_shard_bytes=60)
        self.assertEqual(caught.exception.args[0], 'file_changed_during_export')
        self.assertFalse((self.base / 'out').exists())

    def test_unknown_image_magic_and_glb_magic_refused(self):
        self.add_file('abo', 'out/img/B-1.jpg', b'GIF89a-not-allowed')
        self.records[1] = self.record('B', ['B-1', 'B-2'])
        self.write_inputs()
        self.assert_refused('image_format_unsupported')
        self.add_file('abo', 'out/img/B-1.jpg', JPEG + b'B1')
        self.add_file('catalog', 'a06/B/primary.glb', b'not-a-glb')
        self.records[1] = self.record('B', ['B-1', 'B-2'])
        self.write_inputs()
        self.assert_refused('glb_magic')

    # ---- path hygiene (same refusals as the seed exporter)
    def mutate_path(self, path):
        self.records[0]['primary']['path'] = path
        self.write_inputs()

    def test_unsafe_and_unmapped_paths_refused(self):
        for path in ('a09/catalog/../seed-abo/x.glb', 'a09/catalog/a06\\a/primary.glb', 'a09/catalog/a06/\x01.glb',
                     'a09/catalog/renoda-veri/x.glb', 'a09/catalog//x.glb'):
            self.mutate_path(path)
            self.assert_refused('unsafe_path')
        for path in ('a09/other/x.glb', '/etc/passwd', 'catalog/a06/a/primary.glb', 'a09/'):
            self.mutate_path(path)
            self.assert_refused('unmapped_alias')

    def test_symlinks_refused(self):
        target = self.roots['catalog'] / 'a06/A/primary.glb'
        real = self.base / 'elsewhere.glb'
        real.write_bytes(self.files[('catalog', 'a06/A/primary.glb')])
        target.unlink()
        target.symlink_to(real)
        self.assert_refused('symlink_forbidden')

    def test_out_hygiene(self):
        out = self.base / 'out'
        out.mkdir()
        (out / 'keep').write_text('x')
        with self.assertRaises(ValueError) as caught:
            self.go()
        self.assertEqual(caught.exception.args[0], 'out_exists')
        self.assertEqual((out / 'keep').read_text(), 'x')
        for alias, root in self.roots.items():
            with self.subTest(alias=alias):
                self.assert_refused('out_inside_asset_root', out=root / 'export-review')
        for name in ('bad\\name', 'ctrl\x01name', 'renoda-veri'):
            self.assert_refused('unsafe_path', out=self.base / name)
        with self.assertRaises(ValueError):
            self.go(out=Path('relative-out'))

    def test_roots_must_be_the_fixed_alias_set(self):
        with self.assertRaises(ValueError):
            self.go(roots={'catalog': self.roots['catalog']})

    # ---- CLI and hygiene
    def test_cli_prints_a_stable_code_without_paths_and_a_summary_on_success(self):
        common = ['--run-dir', str(self.run), '--report-sha256', sha(self.report_raw),
                  '--anchors-sha256', sha(self.anchors_raw), '--out', str(self.base / 'out')]
        with patch.object(e, 'owner_roots', lambda: self.roots):
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = e.main(common + ['--manifests-sha256', '0' * 64])
            self.assertEqual(code, 2)
            self.assertEqual(stderr.getvalue(), 'export_failed:input_pin_mismatch:manifests.json\n')
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                code = e.main(common + ['--manifests-sha256', sha(self.manifests_raw)])
        self.assertEqual(code, 0)
        self.assertEqual(sorted(json.loads(stdout.getvalue())),
                         ['anchors', 'bytes', 'files', 'images', 'index_sha256', 'shards'])

    def test_module_has_no_network_subprocess_or_delete_of_asset_roots(self):
        source = (HERE / 'export-cv2-05f3.py').read_text()
        code = [line for line in source.splitlines() if not line.lstrip().startswith(('#', '"'))]
        imports = [line for line in code if line.startswith(('import ', 'from '))]
        for banned in ('socket', 'urllib', 'http', 'subprocess', 'requests', 'shutil', 'ssl', 'ftplib'):
            self.assertFalse(any(banned in line for line in imports), banned)
        for forbidden in ('os.system', 'os.remove', 'rmtree', 'os.popen'):
            self.assertFalse(any(forbidden in line for line in code), forbidden)
        for line in source.splitlines():
            if 'os.unlink' in line or 'os.rmdir' in line:
                self.assertTrue('leftover' in line or 'out)' in line, line)


if __name__ == '__main__':
    unittest.main()
