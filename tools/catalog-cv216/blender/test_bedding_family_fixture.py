"""CV2-24 step 4j: the SIZE-family e2e fixture `apps/web/e2e/fixtures/bedding-family.sql` is generated from drape-v1.json and params, and keeps the safety rules of family-variants.sql.
The database run (migrate deploy on a scratch `_e2e` database, load, CHECKs, idempotence, refusals) is `apps/api/test/run-bedding-family-fixture.cjs`."""

import json
from pathlib import Path
import re
import subprocess
import sys
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
import bedding_family_fixture as BF  # noqa: E402
import gen_bedding as gen  # noqa: E402

SQL = HERE.parents[2] / "apps" / "web" / "e2e" / "fixtures" / "bedding-family.sql"
PARAMS = HERE / "params-24b2.json"


class BeddingFamilyFixtureTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = gen.read_sheet_inputs(str(PARAMS), str(HERE / "params-24i.json"))
        _, cls.bed = gen.read_json_bytes(str(HERE / "params-24b1.json"))
        cls.text = SQL.read_text("utf-8")
        cls.drape = json.loads((HERE / "drape-v1.json").read_text("utf-8"))

    def test_the_committed_sql_is_what_the_generator_writes(self):
        self.assertEqual(self.text, BF.sql_text(self.inputs, self.bed))
        res = subprocess.run([sys.executable, str(HERE / "bedding_family_fixture.py"), "--params", str(PARAMS), "--check", str(SQL)], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)

    def test_it_refuses_any_database_that_is_not_an_e2e_database_before_writing(self):
        guard = "current_database() !~ '_e2e$'"
        self.assertIn(guard, self.text)
        self.assertLess(self.text.index(guard), self.text.index("BEGIN;"))
        self.assertLess(self.text.index(guard), self.text.index("DELETE FROM"))
        self.assertLess(self.text.index(guard), self.text.index("INSERT INTO"))

    def test_it_never_writes_categories_or_rules_and_deletes_only_its_own_rows(self):
        code = "\n".join(l for l in self.text.split("\n") if not l.startswith("--"))
        for table in ("categories", "category_placement_rules", "plan_definitions", "catalog_source_products"):
            self.assertNotRegex(code, rf"(?:INSERT INTO|UPDATE|DELETE FROM)\s+{table}\b", table)
        for stmt in re.findall(r"DELETE FROM [^;]+;", code):
            self.assertRegex(stmt, r"e2e-bedfam|vendor_profiles WHERE id = 'e2e-bedfam-vendor'|users WHERE id = 'e2e-bedfam-vendor-user'", stmt)
        self.assertIn("soft-host rule of", code)  # asserted, from the migrations
        self.assertIn("'yatak'", code)
        self.assertIn("'cocuk-karyolasi'", code)
        self.assertIn("'yatak-ortusu'", code)  # the bedspread is a guest the two bed hosts must list (migration 20261112120000)

    def test_the_numbers_are_the_drape_file_and_the_family_shape_is_as_documented(self):
        rows = BF.rows(self.inputs, self.bed)
        self.assertEqual(len(rows), 22)
        fams = {}
        for r in rows:
            fams.setdefault(r["family"], []).append(r)
        self.assertEqual({k: len(v) for k, v in fams.items()}, {"e2e-bedfam-duvet": 6, "e2e-bedfam-bedspread": 6, "e2e-bedfam-sheet": 6, "e2e-bedfam-throw": 2, "e2e-bedfam-pillow": 2})
        for fam in fams.values():
            self.assertEqual(sum(1 for r in fam if r["default"]), 1)
            self.assertEqual(len({r["label"] for r in fam}), len(fam))
        self.assertEqual({r["member"] for r in fams["e2e-bedfam-duvet"] if r["default"]}, {"160"})
        self.assertEqual({r["member"] for r in fams["e2e-bedfam-bedspread"] if r["default"]}, {"160"})
        self.assertEqual({r["leaf"] for r in fams["e2e-bedfam-bedspread"]}, {"yatak-ortusu"})
        self.assertEqual({r["assetId"] for r in fams["e2e-bedfam-bedspread"]}, {f"yatak-ortusu-pike-beyaz-{m}" for m in ("90", "100", "120", "140", "160", "180")})
        for r in rows:
            if r["drape"] is None:
                self.assertEqual(r["assetId"].split("-")[0] in ("yorgan", "yatak", "carsaf"), False)
                continue
            e = self.drape["assets"][r["assetId"]]
            self.assertEqual((r["w"], r["d"], r["h"]), (e["outer"]["w"], e["outer"]["l"], e["outer"]["h"]))
            self.assertEqual(r["drape"], dict(e["drape"], version=4, refW=e["ref"]["w"], refL=e["ref"]["l"]))
            if e["leaf"] == "carsaf":
                self.assertIsNone(r["fold"])
                self.assertEqual((r["drape"]["side"], r["drape"]["foot"]), (0.0, 0.0))
            else:
                self.assertEqual((r["fold"]["w"], r["fold"]["d"], r["fold"]["h"]), (e["fold"]["w"], e["fold"]["l"], e["fold"]["h"]))
        self.assertEqual(sum(1 for r in rows if r["fold"]), 12)  # 6 duvets + 6 bedspreads

    def test_every_drape_row_satisfies_the_migration_checks(self):
        for r in BF.rows(self.inputs, self.bed):
            d = r["drape"]
            if not d:
                continue
            self.assertTrue(d["version"] >= 1 and 0 <= d["side"] <= 0.35 and 0 <= d["foot"] <= 0.35 and 0 < d["down"] <= 0.6 and 0.5 <= d["refW"] <= 2.5 and 0.5 <= d["refL"] <= 2.5, r["assetId"])
            self.assertLess(d["down"], r["h"], r["assetId"])  # assets_3d_drape_down_height_check
            if r["fold"]:
                self.assertTrue(all(0 < r["fold"][k] <= 2.5 for k in ("w", "d", "h")) and r["fold"]["triangles"] > 0)


if __name__ == "__main__":
    unittest.main()
