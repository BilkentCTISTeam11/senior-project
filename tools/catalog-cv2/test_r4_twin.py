"""Fixture tests for r4-twin.py: the golden scenario of `packages/catalog-manifest/src/r4-freeze.test.ts` as files (vitest keeps them equal to the
scenario). No server, database, network or real data."""
import contextlib
import copy
import hashlib
import io
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
SPEC = importlib.util.spec_from_file_location('r4twin', HERE / 'r4-twin.py')
twin = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(twin)
FIXTURE = HERE / 'fixtures' / 'r4-golden'

# The literal digests asserted by the TypeScript golden test (r4-freeze.test.ts GOLDEN): the two implementations must agree.
GOLDEN_BULK = 'ea6b7bb3a901adc9945a3b7b746fba662e478f7cc0a0948ad88fa2b45deda625'
GOLDEN_FAMILIES = 'c2475854739916cc61521e80bd26abd3b612db4a3e1f78d8f9d3075b3002e16c'
GOLDEN_RUN1 = '76f87c7dea53731893d579559acd3db73851415db1cca0e4fe06948ec82241c4'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def load(name):
    return (FIXTURE / name).read_bytes()


class Golden(unittest.TestCase):
    def inputs(self):
        report_bytes = load('report.json')
        return dict(report=json.loads(report_bytes), report_sha=sha(report_bytes), manifests=json.loads(load('manifests.json')),
                    sibling_ids=set(json.loads(load('sibling_of_seeded.json'))['modelIds']), r3_bytes=load('selection-r3.json'))

    def derive(self, **over):
        args = self.inputs()
        args.update(over)
        return twin.derive(args['report'], args['report_sha'], args['manifests'], args['sibling_ids'], args['r3_bytes'])


class GoldenTests(Golden):
    def test_run1_report_is_the_golden_one(self):
        self.assertEqual(sha(load('report.json')), GOLDEN_RUN1)

    def test_output_equals_the_expected_files_and_the_literal_shas(self):
        bulk, families, summary = self.derive()
        self.assertEqual(bulk, load('expected-selection-r4-bulk.json'))
        self.assertEqual(families, load('expected-selection-r4-families.json'))
        self.assertEqual(sha(bulk), GOLDEN_BULK)
        self.assertEqual(sha(families), GOLDEN_FAMILIES)
        self.assertEqual(summary, dict(universe=5, admitted=4, staged=1, newAnchors=2, families=3, familiesWithoutAdmitted=1))

    def test_deterministic_and_canonical_bytes(self):
        first, second = self.derive(), self.derive()
        self.assertEqual(first[:2], second[:2])
        for raw in first[:2]:
            self.assertTrue(raw.endswith(b'}\n'))
            self.assertEqual(twin.dump(json.loads(raw)), raw)

    def test_cli_writes_both_files_once_and_never_overwrites(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'out'
            argv = ['--report', str(FIXTURE / 'report.json'), '--manifests', str(FIXTURE / 'manifests.json'), '--sibling-of-seeded',
                    str(FIXTURE / 'sibling_of_seeded.json'), '--r3', str(FIXTURE / 'selection-r3.json'), '--out-dir', str(out)]
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(twin.main(argv), 0)
            self.assertEqual(sha((out / 'selection-r4-bulk.json').read_bytes()), GOLDEN_BULK)
            self.assertEqual(sha((out / 'selection-r4-families.json').read_bytes()), GOLDEN_FAMILIES)
            with self.assertRaises(FileExistsError):
                twin.main(argv)


class RuleTests(Golden):
    def test_ordering_tie_breaks_one_at_a_time(self):
        row = dict(admitted=True, front=False, distinct=3, triangles=1000, modelId='B2')
        best = lambda *rows: sorted(rows, key=twin.sort_key)[0]['modelId']
        self.assertEqual(best(dict(row, front=True), dict(row, modelId='B3')), 'B3')
        self.assertEqual(best(dict(row, front=True, distinct=9), dict(row, modelId='B3')), 'B3')
        self.assertEqual(best(dict(row, distinct=4), dict(row, modelId='B1')), 'B2')
        self.assertEqual(best(dict(row, triangles=2000), dict(row, modelId='B1')), 'B2')
        self.assertEqual(best(row, dict(row, modelId='B1')), 'B1')
        self.assertEqual(best(dict(row, admitted=False, modelId='B0'), row), 'B2')

    def stop(self, code, **over):
        with self.assertRaises(twin.Stop) as raised:
            self.derive(**over)
        self.assertEqual(str(raised.exception), code)

    def test_hard_stops_instead_of_guessing(self):
        # a sibling of the seeded family is a member, never an anchor; a family of siblings only has nobody to anchor it
        self.stop('r4_sibling_without_seeded_family', sibling_ids={'B0000000A1'})
        # the r3 cite path comes from the report: no cited r3 file, no freeze
        report = copy.deepcopy(self.inputs()['report'])
        for artifact in report['gate']['sourceArtifacts']:
            if artifact.get('kind') == 'selection':
                artifact['kind'] = 'source_list'
        self.stop('r4_r3_cite_path_mismatch', report=report)
        twice = copy.deepcopy(self.inputs()['report'])
        twice['gate']['sourceArtifacts'].append(dict(path='elsewhere/selection.json', sha256=sha(load('selection-r3.json')), kind='selection'))
        self.stop('r4_r3_cite_path_mismatch', report=twice)
        # a seeded model that is blocked, or missing from the manifests
        blocked = copy.deepcopy(self.inputs()['report'])
        for row in blocked['gate']['records']:
            if row['id'] == 'abo:B000000001':
                row['admitted'], row['reasons'] = False, ['status_review']
        self.stop('r4_seed_not_admitted', report=blocked)
        manifests = copy.deepcopy(self.inputs()['manifests'])
        for manifest in manifests:
            manifest['records'] = [r for r in manifest['records'] if r['modelId'] != 'B000000001']
        self.stop('r4_seed_missing', manifests=manifests)
        # one model twice
        duplicated = copy.deepcopy(self.inputs()['manifests'])
        abo = next(m for m in duplicated if m['sourceSet'] == 'abo')
        abo['records'].append(copy.deepcopy(next(r for r in abo['records'] if r['modelId'] == 'B0000000A1')))
        self.stop('r4_duplicate_model_row', manifests=duplicated)

    def test_a_sibling_that_outranks_the_best_non_sibling_stops(self):
        args = self.inputs()
        manifests, report = copy.deepcopy(args['manifests']), copy.deepcopy(args['report'])
        abo = next(m for m in manifests if m['sourceSet'] == 'abo')
        clone = copy.deepcopy(next(r for r in abo['records'] if r['modelId'] == 'B0000000A1'))
        clone['modelId'] = 'C000000001'
        clone['images'].append(dict(clone['images'][0], sha256=sha(b'one more distinct image')))  # 3 distinct images against A1's 2
        abo['records'].append(clone)
        report['adapter']['bulk']['gateIds'].append('abo:C000000001')
        report['gate']['records'].append(dict(id='abo:C000000001', admitted=True, reasons=[]))
        self.stop('r4_sibling_outranks_anchor', manifests=manifests, report=report, sibling_ids={'C000000001'})
        # without the sibling flag the better model is simply the anchor
        _, families, _ = self.derive(manifests=manifests, report=report)
        self.assertIn('abo:model:C000000001', [f['anchor'] for f in json.loads(families)['families']])

    def test_two_seeded_models_in_one_family_and_a_family_over_the_cap(self):
        r3 = json.loads(load('selection-r3.json'))
        r3['records'].append(dict(source='abo', modelId='B0000000A4'))
        r3_bytes = twin.dump(r3)
        report = copy.deepcopy(self.inputs()['report'])
        for artifact in report['gate']['sourceArtifacts']:
            if artifact.get('kind') == 'selection' and artifact['sha256'] == sha(load('selection-r3.json')):
                artifact['sha256'] = sha(r3_bytes)  # the cited r3 file is the one given
        self.stop('r4_family_multiple_seeded', r3_bytes=r3_bytes, report=report)
        args = self.inputs()
        manifests, report = copy.deepcopy(args['manifests']), copy.deepcopy(args['report'])
        abo = next(m for m in manifests if m['sourceSet'] == 'abo')
        template = next(r for r in abo['records'] if r['modelId'] == 'B0000000A1')
        for i in range(40):  # 1 + 40 admitted members
            clone = copy.deepcopy(template)
            clone['modelId'] = 'C%09d' % i
            abo['records'].append(clone)
            report['adapter']['bulk']['gateIds'].append('abo:' + clone['modelId'])
            report['gate']['records'].append(dict(id='abo:' + clone['modelId'], admitted=True, reasons=[]))
        self.stop('r4_family_too_large', manifests=manifests, report=report)


if __name__ == '__main__':
    unittest.main()
