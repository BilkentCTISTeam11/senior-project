"""CV2-24 spec 4.2 code isolation: gen_textile.py and gen_common.py stay byte-identical for the B2 work.

Legitimate re-pin procedure: only for an additive, architect-approved change to these files (spec 4.2: "additive only, a test re-runs the G3a curtain check and
proves its outputs unchanged"). Run test_gen_textile.py / test_gen_16g.py first, then replace the sha256 below in the same commit that changes the file and
name the approval in the commit message. Never re-pin to silence a failure.
"""
import hashlib
from pathlib import Path
import unittest

HERE = Path(__file__).absolute().parent
PINNED = {"gen_textile.py": "620726c12642ff46ecd1020cef9febfe3d329f8296cd934d61aea7f2f1b1c70c",
          "gen_common.py": "dcf6effef0181d76ea3afc87296678fbf31ed17361ce18ae9baa643ff645bc54"}


class IsolationTest(unittest.TestCase):
    def test_gen_textile_and_gen_common_are_unchanged(self):
        for name, sha in PINNED.items():
            self.assertEqual(hashlib.sha256((HERE / name).read_bytes()).hexdigest(), sha, name)


if __name__ == "__main__":
    unittest.main()
