"""Run the copied spike DOM simulation without a browser or image decoder."""

import subprocess
import unittest
from pathlib import Path


class ReviewUITests(unittest.TestCase):
    def test_dom_simulation(self):
        result = subprocess.run(['node', str(Path(__file__).with_suffix('.cjs'))],
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('synthetic_review_ui_', result.stdout)
