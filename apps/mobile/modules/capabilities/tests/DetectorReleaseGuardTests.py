"""Exercise the Release packaging guard using empty synthetic app bundles only."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class DetectorReleaseGuardTests(unittest.TestCase):
    def test_debug_and_release_packaging(self):
        guard = Path(__file__).resolve().parents[1] / 'ios' / 'DetectorReleaseGuard.sh'
        with tempfile.TemporaryDirectory(prefix='keyif-m8-01b-guard-', dir='/tmp') as scratch:
            products = Path(scratch)
            model = products / 'Synthetic.app' / 'RenodaDetector.mlmodelc'

            def run(configuration, included):
                return subprocess.run(
                    ['/bin/sh', str(guard)],
                    env={**os.environ, 'CONFIGURATION': configuration,
                         'KEYIF_DETECTOR_INCLUDED': str(included), 'BUILT_PRODUCTS_DIR': scratch},
                    capture_output=True, text=True, check=False,
                )

            self.assertEqual(run('Debug', 1).returncode, 0)
            self.assertEqual(run('Release', 0).returncode, 0)
            configured = run('Release', 1)
            self.assertNotEqual(configured.returncode, 0)
            self.assertIn('configured for Release', configured.stdout)
            model.mkdir(parents=True)
            self.assertEqual(run('Debug', 1).returncode, 0)
            bundled = run('Release', 0)
            self.assertNotEqual(bundled.returncode, 0)
            self.assertIn('found in a Release app bundle', bundled.stdout)
            self.assertNotEqual(run('Release-TestFlight', 0).returncode, 0)


if __name__ == '__main__':
    unittest.main()
