"""Fail-closed mount/path/cache/network tests, all synthetic."""

import os
import resource
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from support import synthetic_root

from renoda_data.cli import main
from renoda_data.privacy import PrivacyError, PrivateRoot, offline


class PrivacyTests(unittest.TestCase):
    def test_sysfs_mount_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory).resolve()
            root = base / 'private'
            root.mkdir()
            dev = root.stat().st_dev
            sysfs = base / 'sysfs'
            dm = sysfs / f'{os.major(dev)}:{os.minor(dev)}' / 'dm'
            dm.mkdir(parents=True)
            with patch.dict(os.environ, {'RENODA_TEST_UNENCRYPTED_ROOT': '0'}):
                (dm / 'uuid').write_text('CRYPT-LUKS2-test-renoda-veri')
                (dm / 'name').write_text('renoda-veri')
                self.assertEqual(PrivateRoot(root, sysfs=sysfs).root, root)
                (dm / 'name').write_text('wrong-name')
                with self.assertRaises(PrivacyError):
                    PrivateRoot(root, sysfs=sysfs)
                (dm / 'name').write_text('renoda-veri')
                (dm / 'uuid').write_text('LVM-test')
                with self.assertRaises(PrivacyError):
                    PrivateRoot(root, sysfs=sysfs)
                (dm / 'uuid').unlink()
                with self.assertRaises(PrivacyError):
                    PrivateRoot(root, sysfs=sysfs)
                with patch.dict(os.environ, {'RENODA_CRYPT_NAME': 'custom', 'RENODA_TEST_UNENCRYPTED_ROOT': '1'}), patch('renoda_data.privacy.real_temp_base', return_value=base / 'other-temp'):
                    (dm / 'uuid').write_text('CRYPT-LUKS2-test-custom')
                    (dm / 'name').write_text('custom')
                    PrivateRoot(root, sysfs=sysfs)

    def test_plain_home_cannot_bypass(self):
        with tempfile.TemporaryDirectory() as directory:
            fake_home = Path(directory).resolve()
            root = fake_home / 'renoda-veri'
            root.mkdir()
            with patch('renoda_data.privacy.pwd.getpwuid', return_value=type('User', (), {'pw_dir': str(fake_home)})()), patch.dict(os.environ, {'HOME': '/fake-home',
                                         'RENODA_PRIVATE_ROOT': str(root),
                                         'RENODA_TEST_UNENCRYPTED_ROOT': '1'}):
                with self.assertRaises(PrivacyError):
                    PrivateRoot(root, sysfs=fake_home / 'missing')
                self.assertEqual(main(['status', '--json']), 3)

    def test_containment_and_internal_external_symlinks(self):
        with synthetic_root() as private:
            private.mkdir('inside')
            for target in ('../outside', '/etc/passwd'):
                with self.assertRaises(PrivacyError):
                    private.path(target)
            (private.root / 'internal').symlink_to(private.root / 'inside')
            (private.root / 'external').symlink_to(private.root.parent)
            for name in ('internal', 'external'):
                with self.assertRaises(PrivacyError):
                    private.path(name, 'child')
            with self.assertRaises(PrivacyError):
                private.check_tree(private.root)
            with self.assertRaises(PrivacyError):
                PrivateRoot(private.root / 'internal')

    def test_startup_contains_all_caches(self):
        with synthetic_root() as private:
            private.startup()
            self.assertEqual(os.environ['TMPDIR'], str(private.root / '.tmp'))
            self.assertEqual(Path(tempfile.gettempdir()), private.root / '.tmp')
            self.assertEqual(resource.getrlimit(resource.RLIMIT_CORE), (0, 0))
            for name in ('HF_HOME', 'HF_HUB_CACHE', 'TRANSFORMERS_CACHE', 'XDG_CACHE_HOME',
                         'TORCH_HOME', 'OPENCV_DOWNLOAD_PATH', 'MPLCONFIGDIR'):
                self.assertTrue(Path(os.environ[name]).is_relative_to(private.root))
            self.assertEqual(os.environ['HF_HUB_OFFLINE'], '1')

    def test_offline_blocks_socket_operations(self):
        with offline():
            with self.assertRaises(PrivacyError):
                socket.create_connection(('example.invalid', 443))
            with self.assertRaises(PrivacyError):
                socket.getaddrinfo('example.invalid', 443)
            with socket.socket() as sock:
                with self.assertRaises(PrivacyError):
                    sock.connect(('127.0.0.1', 9))
                with self.assertRaises(PrivacyError):
                    sock.connect_ex(('127.0.0.1', 9))
                with self.assertRaises(PrivacyError):
                    sock.sendto(b'synthetic', ('127.0.0.1', 9))


class OfflineLocalIpcTests(unittest.TestCase):
    def test_unix_sockets_allowed_and_inet_refused_while_offline(self):
        import socket as _socket
        import tempfile as _tempfile

        from renoda_data.privacy import PrivacyError, offline
        with _tempfile.TemporaryDirectory() as folder, offline():
            path = folder + '/s'
            server = _socket.socket(_socket.AF_UNIX, _socket.SOCK_STREAM)
            server.bind(path)
            server.listen(1)
            client = _socket.socket(_socket.AF_UNIX, _socket.SOCK_STREAM)
            client.connect(path)
            client.close()
            server.close()
            inet = _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM)
            with self.assertRaises(PrivacyError):
                inet.connect(('127.0.0.1', 9))
            inet.close()
