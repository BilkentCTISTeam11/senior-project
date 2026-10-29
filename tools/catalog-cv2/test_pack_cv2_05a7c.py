"""Offline packer tests using disposable Git repositories, never the application worktree."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
spec = importlib.util.spec_from_file_location('cv2_05a7c_packer', HERE / 'pack-cv2-05a7c.py')
pack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pack)


class PackerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repo = self.root/'repo'
        self.repo.mkdir()
        self.command('init', '-q')
        self.original = {}
        for name, path in pack.B_PATHS.items():
            raw = ('committed bytes '+name+'\n').encode()
            self.write(path, raw)
            self.original[path] = raw
        self.pins = dict(pack.A_PINS, **{name: pack.sha(self.original[path]) for name, path in pack.B_PATHS.items()})
        self.write_list()
        self.commit()

    def command(self, *args):
        return subprocess.run(['git', '-C', str(self.repo), *args], check=True,
                              capture_output=True, timeout=20).stdout

    def write(self, path, raw):
        destination = self.repo/path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(raw)

    def write_list(self, suffix=b''):
        self.list_raw = b'# reviewed upload pins\n'+''.join(digest+'  '+name+'\n' for name, digest in sorted(self.pins.items())).encode()+suffix
        self.write(pack.LIST_PATH, self.list_raw)

    def commit(self):
        self.command('add', '--all')
        self.command('-c', 'user.name=Offline Packer Test', '-c', 'user.email=offline@example.invalid',
                     '-c', 'commit.gpgsign=false', 'commit', '-qm', 'synthetic fixture')

    def test_exact_committed_file_set_checksums_and_deterministic_archive(self):
        first = pack.package(self.repo, str(self.root/'one.tar'), pack.sha(self.list_raw))
        second = pack.package(self.repo, str(self.root/'two.tar'), pack.sha(self.list_raw))
        self.assertEqual(first['archive']['sha256'], second['archive']['sha256'])
        self.assertEqual(first['commit'], self.command('rev-parse', 'HEAD').decode().strip())
        archive = Path(first['archive']['path'])
        self.assertEqual(pack.sha(archive.read_bytes()), first['archive']['sha256'])
        self.assertEqual(Path(first['checksum']['path']).read_text(), first['archive']['sha256']+'  one.tar\n')
        with tarfile.open(archive) as bundle:
            regular = [member for member in bundle if member.isfile()]
            self.assertEqual({member.name for member in regular}, set(pack.PAYLOAD_PATHS))
            self.assertEqual(len(regular), 8)
            for member in regular:
                expected = self.list_raw if member.name == pack.LIST_PATH else self.original[member.name]
                self.assertEqual(bundle.extractfile(member).read(), expected)
        self.assertEqual({row['path'] for row in first['files']}, set(pack.PAYLOAD_PATHS))
        self.assertEqual(first['excludedServerTools'], pack.A_PINS)

    def test_dirty_worktree_and_index_are_ignored_including_deleted_head_list(self):
        before = pack.package(self.repo, str(self.root/'clean.tar'), pack.sha(self.list_raw))
        for path in self.original:
            self.write(path, b'DIRTY never ship this\n')
        self.write('tools/catalog-cv2/unlisted-stage.py', b'uncommitted code')
        self.command('add', '--all')
        (self.repo/pack.LIST_PATH).unlink()
        after = pack.package(self.repo, str(self.root/'dirty.tar'), pack.sha(self.list_raw))
        self.assertEqual(before['archive']['sha256'], after['archive']['sha256'])

    def test_wrong_external_list_pin_and_committed_b_hash_mismatch_fail_without_output(self):
        with self.assertRaisesRegex(ValueError, 'tools_list_pin_mismatch'):
            pack.package(self.repo, str(self.root/'wrong-pin.tar'), '0'*64)
        self.write(next(iter(pack.B_PATHS.values())), b'changed committed payload')
        self.commit()
        with self.assertRaisesRegex(ValueError, 'head_payload_hash_mismatch'):
            pack.package(self.repo, str(self.root/'wrong-payload.tar'), pack.sha(self.list_raw))
        self.assertFalse(list(self.root.glob('*.tar*')))

    def test_missing_committed_path_never_uses_same_basename_elsewhere_or_worktree(self):
        path = next(iter(pack.B_PATHS.values()))
        (self.repo/path).unlink()
        self.write('ambiguous/'+Path(path).name, self.original[path])
        self.commit()
        self.write(path, self.original[path])
        with self.assertRaisesRegex(ValueError, 'head_payload_missing'):
            pack.package(self.repo, str(self.root/'missing.tar'), pack.sha(self.list_raw))

    def test_list_rejects_unknown_duplicate_missing_and_wrong_a_pin(self):
        cases = [
            (self.list_raw+b'0'*64+b'  unlisted-stage.py\n', 'tools_list_name_set'),
            (self.list_raw+self.list_raw.splitlines(keepends=True)[1], 'tools_list_duplicate'),
            (b'\n'.join(self.list_raw.splitlines()[:-1])+b'\n', 'tools_list_name_set'),
            (self.list_raw.replace(pack.A_PINS['prepare.mjs'].encode(), b'0'*64), 'a_tool_pin_mismatch'),
        ]
        for raw, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                pack.parse_list(raw)
        self.pins['unlisted-stage.py'] = '0'*64
        self.write_list()
        self.commit()
        with self.assertRaisesRegex(ValueError, 'tools_list_name_set'):
            pack.package(self.repo, str(self.root/'unknown.tar'), pack.sha(self.list_raw))

    def test_committed_symlink_and_export_ignore_refused(self):
        path = next(iter(pack.B_PATHS.values()))
        (self.repo/path).unlink()
        (self.repo/path).symlink_to('/etc/passwd')
        self.commit()
        with self.assertRaisesRegex(ValueError, 'head_payload_type_or_size'):
            pack.package(self.repo, str(self.root/'symlink.tar'), pack.sha(self.list_raw))
        (self.repo/path).unlink()
        self.write(path, self.original[path])
        self.write('.gitattributes', (path+' export-ignore\n').encode())
        self.commit()
        with self.assertRaisesRegex(ValueError, 'archive_payload_missing'):
            pack.package(self.repo, str(self.root/'ignored.tar'), pack.sha(self.list_raw))
        self.assertFalse(list(self.root.glob('.cv2-05a7c-*')))

    def test_cli_refuses_to_run_without_tools_list_pin(self):
        output = self.root/'nopin.tar'
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as raised:
            pack.main(['--repo', str(self.repo), '--out', str(output)])
        self.assertEqual(raised.exception.code, 2)
        self.assertFalse(list(self.root.glob('*.tar*')))
        with self.assertRaises(TypeError):
            pack.package(self.repo, str(output))

    def test_output_safety_and_no_overwrite(self):
        for path in ('relative.tar', str(self.root/'..'/'escape.tar'), str(self.root/'renoda-veri'/'bad.tar')):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, 'unsafe_path'):
                pack.package(self.repo, path, pack.sha(self.list_raw))
        link = self.root/'linked'
        link.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlink_forbidden'):
            pack.package(self.repo, str(link/'bad.tar'), pack.sha(self.list_raw))
        output = self.root/'taken.tar'
        output.write_bytes(b'operator data')
        with self.assertRaisesRegex(ValueError, 'exclusive_output_required'):
            pack.package(self.repo, str(output), pack.sha(self.list_raw))
        self.assertEqual(output.read_bytes(), b'operator data')
        sidecar = self.root/'sidecar.tar.sha256'
        sidecar.write_bytes(b'operator checksum')
        with self.assertRaisesRegex(ValueError, 'exclusive_output_required'):
            pack.package(self.repo, str(self.root/'sidecar.tar'), pack.sha(self.list_raw))
        self.assertEqual(sidecar.read_bytes(), b'operator checksum')

    def test_partial_publication_rolls_back_only_owned_files_and_cli_json(self):
        original_link = os.link
        count = 0
        def fail_second(source, destination):
            nonlocal count
            count += 1
            if count == 2:
                raise OSError('sidecar publication failed')
            return original_link(source, destination)
        output = self.root/'pair.tar'
        with patch.object(pack.os, 'link', side_effect=fail_second):
            with self.assertRaisesRegex(OSError, 'sidecar publication failed'):
                pack.package(self.repo, str(output), pack.sha(self.list_raw))
        self.assertFalse(output.exists())
        self.assertFalse(list(self.root.glob('.cv2-05a7c-*')))
        stream = io.StringIO()
        with contextlib.redirect_stdout(stream):
            self.assertEqual(pack.main(['--repo', str(self.repo), '--out', str(output),
                                      '--tools-list-sha256', pack.sha(self.list_raw)]), 0)
        self.assertEqual(json.loads(stream.getvalue())['toolsList']['sha256'], pack.sha(self.list_raw))

    def test_file_and_archive_caps_match_server_staging_contract(self):
        self.assertEqual(pack.MAX_BLOB_BYTES, 2*1024*1024)
        self.assertEqual(pack.MAX_ARCHIVE_BYTES, 8*1024*1024)
        # Exercise the real committed-blob length rejection without publishing anything.
        path = next(iter(pack.B_PATHS.values()))
        oversized = b'x'*(pack.MAX_BLOB_BYTES+1)
        self.write(path, oversized)
        self.pins[Path(path).name] = pack.sha(oversized)
        self.write_list()
        self.commit()
        with self.assertRaisesRegex(ValueError, 'head_payload_type_or_size'):
            pack.package(self.repo, str(self.root/'file-too-big.tar'), pack.sha(self.list_raw))
        self.write(path, self.original[path])
        self.pins[Path(path).name] = pack.sha(self.original[path])
        self.write_list()
        self.commit()
        # Every file individually fits, while four full-size files plus tar headers/list
        # exceed the staging archive cap. Exercise the unmodified 8 MiB threshold.
        for name, payload_path in list(pack.B_PATHS.items())[:4]:
            payload = b'x'*pack.MAX_BLOB_BYTES
            self.write(payload_path, payload)
            self.pins[name] = pack.sha(payload)
        self.write_list()
        self.commit()
        with self.assertRaisesRegex(ValueError, 'archive_size_limit'):
            pack.package(self.repo, str(self.root/'archive-too-big.tar'), pack.sha(self.list_raw))
        self.assertFalse(list(self.root.glob('*.tar*')))
        self.assertFalse(list(self.root.glob('.cv2-05a7c-*')))


if __name__ == '__main__':
    unittest.main(verbosity=2)
