"""Execute runbook shell guards with an inert local python3 replacement only."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

SPEC = Path(__file__).absolute().parents[2] / 'docs/tasks/catalog/CV2-05a7-sam-hob-completion.md'


class RunbookTests(unittest.TestCase):
    def blocks(self):
        return re.findall(r'```sh\n(.*?)```', SPEC.read_text(), re.S)

    def test_all_eight_shell_blocks_parse(self):
        blocks = self.blocks()
        self.assertEqual(len(blocks), 8)
        for block in blocks:
            subprocess.run(['bash', '-n'], input=block.encode(), check=True, capture_output=True)

    def test_each_g1_g2_pin_stops_before_fake_python_and_valid_argv_passes(self):
        blocks = [b for b in self.blocks() if re.search(r'\" contracts (pending|approve)|\" ledger', b)]
        self.assertEqual(len(blocks), 3)
        cases = 0
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            base = Path(folder); fake = base / 'python3'; capture = base / 'argv'
            fake.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$CV2_TEST_CAPTURE"\n')
            fake.chmod(0o700)
            env = dict(os.environ, PATH=str(base) + os.pathsep + os.environ['PATH'], TMUX='offline-test', CV2_TEST_CAPTURE=str(capture))
            for block in blocks:
                tokens = sorted(set(re.findall(r'REPLACE_[A-Z0-9_]+', block)))
                # Glob patterns in pin() are guards, not replaceable SHA values.
                self.assertEqual(len(tokens), 2 if 'contracts pending' in block else 4 if 'contracts approve' in block else 3)
                valid = block
                for token in tokens: valid = valid.replace(token, 'a' * 64)
                result = subprocess.run(['bash'], input=valid.encode(), env=env, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                args = capture.read_text(); self.assertIn('--tools-list-sha256\n' + 'a' * 64, args)
                capture.unlink(); cases += 1
                for token in tokens:
                    invalid = block
                    for other in tokens:
                        if other != token: invalid = invalid.replace(other, 'a' * 64)
                    result = subprocess.run(['bash'], input=invalid.encode(), env=env, capture_output=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse(capture.exists()); cases += 1
        self.assertEqual(cases, 12)


if __name__ == '__main__': unittest.main(verbosity=2)
