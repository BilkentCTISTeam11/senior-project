"""CV2-05f S5 builder tests and the end-to-end synthetic dry run through the committed 05f1b adapter (synthetic data only)."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
import fixture_cv2_05f as kit  # noqa: E402

runner, builder, base = kit.runner, kit.builder, kit.base
ROOT = HERE.parent.parent
A_TOOLS = kit.A_TOOLS
GOLDEN = ROOT / 'packages/catalog-manifest/src/fixtures/bulk-golden-v1'
TSX = ROOT / 'apps/worker/node_modules/.bin/tsx'


def skeleton(value):
    if isinstance(value, dict):
        return {k: skeleton(v) for k, v in sorted(value.items())}
    if isinstance(value, list):
        return sorted({json.dumps(skeleton(v), sort_keys=True) for v in value})
    return 'bool' if isinstance(value, bool) else 'num' if isinstance(value, (int, float)) else 'null' if value is None else 'str'


def build_world(world, ctx=None, flag_decisions=None):
    ctx = ctx or world.ctx()
    runner.drive(ctx, 's4')
    a = builder.load_a(A_TOOLS / 'build-a09-final-manifest.py')
    store = a.Store(dict(catalog=world.catalog, abo=world.abo, fixtures=world.parent / 'seed-fixtures', sam=world.parent / 'seed-sam3d'))
    inputs = (world.base / 'control-v1/final-v1-INPUTS.json').read_bytes()
    return a, store, ctx, builder.build(runner, ctx, a, store, inputs, world.mapped_sha, flag_decisions)


class BuilderCase(unittest.TestCase):
    def setUp(self):
        self.w = kit.World()
        self.addCleanup(self.w.close)
        self.w.full()

    def records(self, files):
        return {r['sourceId']: r for r in base.rows(files['final-manifest-v1.jsonl'])}

    def test_statuses_reasons_and_flags(self):
        a, store, ctx, (files, summary, report) = build_world(self.w)
        recs = self.records(files)
        status = {sid: (r['status'], r['reasons']) for sid, r in recs.items()}
        accepted = ['gates_passed_with_flags']
        self.assertEqual({sid for sid, (s, _) in status.items() if s == 'accepted'}, {'abo-B0000000A1', 'abo-B0000000A3', 'abo-B0000000A4', 'abo-B0000000AC', 'abo-B0000000B1'})
        expected = {'abo-B0000000A2': ['scale_outlier'], 'abo-B0000000A5': ['primary_triangles'], 'abo-B0000000A6': ['a04_lineage_broken'], 'abo-B0000000A7': ['mobile_missing'],
                    'abo-B0000000A8': ['owner_drop_family'], 'abo-B0000000A9': ['role_unsupported'], 'abo-B0000000AA': ['budget_failed'], 'abo-B0000000AB': ['file_missing'],
                    'abo-B0000000AD': ['front_suspect_flipped'], 'abo-B0000000AE': ['images_near_duplicate'], 'abo-B0000000AF': ['image_set_insufficient']}
        for sid, reasons in expected.items():
            self.assertEqual(status[sid], ('quarantined', reasons), sid)
        for sid in ('abo-B0000000A1', 'abo-B0000000A4'):
            self.assertEqual(status[sid][1], accepted)
        flags = lambda sid: [f['code'] for f in recs[sid]['flags']]
        self.assertEqual(flags('abo-B0000000A1'), ['numeric_gate_only', 'visual_not_checked'])
        self.assertEqual(flags('abo-B0000000A3'), ['front_unscreened', 'numeric_gate_only', 'visual_not_checked'])
        self.assertEqual(recs['abo-B0000000A1']['flags'][0]['detail'], dict(profile='bulk-abo-1', policySha256=ctx.control['policySha256']))
        self.assertTrue(all(r['selectedSeed'] is False and r['visual'] == dict(state='not_checked', ledger=None) and 'appearance' not in r['attestations'] and r['receipts']['a03'] == [] for r in recs.values()))
        # mounts: wall default for tablo, floor elsewhere, A-04 translation is recorded as such
        self.assertEqual(recs['abo-B0000000B1']['mount'], 'wall')
        self.assertEqual(recs['abo-B0000000B1']['modifications'][0]['kind'], 'a04_translation')
        self.assertEqual(recs['abo-B0000000A1']['modifications'][0]['kind'], 'a04_preserve_bytes')
        # numeric evidence: the reviewer string, basis and the front-screen receipt of the S1f row
        front = recs['abo-B0000000A1']['attestations']['front']
        self.assertEqual((front['basis'], front['reviewer']), ('numeric_front_screen_v1', ctx.reviewer))
        kinds = [x['kind'] for x in recs['abo-B0000000A1']['sourceArtifacts']]
        self.assertEqual(kinds, ['final_a01_receipt', 'a04_receipt', 'original_a01', 'front_screen_receipt'])
        self.assertEqual(front['evidenceSha256'], recs['abo-B0000000A1']['sourceArtifacts'][3]['sha256'])
        # records that never reached S4 carry no assets and no attestation
        for sid in ('abo-B0000000A5', 'abo-B0000000AA', 'abo-B0000000A9'):
            self.assertIsNone(recs[sid]['primary'])
            self.assertEqual(recs[sid]['attestations'], {})
            self.assertEqual(recs[sid]['images'], [])
        self.assertEqual(recs['abo-B0000000A7']['mobileMissingReason'], 'MOBILE_DERIVATIVE_FAILED')

    def test_reconcile_and_report(self):
        a, store, ctx, (files, summary, report) = build_world(self.w)
        self.assertEqual((report['candidates'], report['accepted'], report['quarantined']), (16, 5, 11))
        self.assertEqual(sum(report['perPrimaryReason'].values()), report['quarantined'])
        self.assertEqual(summary['statuses'], dict(accepted=5, quarantined=11))
        self.assertEqual(sum(sum(v.values()) for v in report['perCategory'].values()), 16)
        self.assertEqual(report['frontFlagged'], ['abo-B0000000AD'])
        self.assertEqual(report['unmappedToolCodes'], {})
        self.assertEqual(report['families']['withAccepted'], 5)
        self.assertEqual(summary['quarantinesAndRejections']['scale_outlier'], ['abo-B0000000A2'])
        self.assertEqual(sorted(summary['flags']), ['front_unscreened', 'numeric_gate_only', 'visual_not_checked'])

    def test_byte_identical_rerun_and_completed_binding(self):
        a, store, ctx, (files, _, report) = build_world(self.w)
        again = builder.build(runner, ctx, a, store, (self.w.base / 'control-v1/final-v1-INPUTS.json').read_bytes(), self.w.mapped_sha)
        self.assertEqual(files, again[0])
        self.assertEqual(report, again[2])
        a.publish(str(self.w.base / 'bundle-v1'), files, store)
        completed = json.loads((self.w.base / 'bundle-v1/COMPLETED.json').read_text())
        self.assertEqual(completed['schema'], 'keyif.a09-final/1')
        self.assertEqual(sorted(completed['files']), sorted(files))
        for name, raw in files.items():
            self.assertEqual(completed['files'][name], base.digest(raw))
            self.assertEqual((self.w.base / 'bundle-v1' / name).read_bytes(), raw)
        # a modified file no longer matches the COMPLETED marker
        tampered = files['final-manifest-v1.jsonl'].replace(b'quarantined', b'quarantinex', 1)
        self.assertNotEqual(base.digest(tampered), completed['files']['final-manifest-v1.jsonl'])
        with self.assertRaisesRegex(Exception, 'exclusive_output_required'):
            a.publish(str(self.w.base / 'bundle-v1'), files, store)

    def test_record_shape_matches_the_golden_fixture_contract(self):
        a, store, ctx, (files, _, _) = build_world(self.w)
        recs = self.records(files)
        golden = {r['sourceId']: r for r in base.rows((GOLDEN / 'final-manifest-v1.jsonl').read_bytes())}
        meta = json.loads((GOLDEN / 'GOLDEN.json').read_text())
        self.assertEqual(skeleton(recs['abo-B0000000A1']), skeleton(golden['abo-B0000000A1']))
        # the record with information flags differs from the golden A3 only in flag detail values, not in field names or types
        flagged = skeleton(recs['abo-B0000000A3'])
        self.assertEqual({k: v for k, v in flagged.items() if k != 'flags'}, {k: v for k, v in skeleton(golden['abo-B0000000A3']).items() if k != 'flags'})
        self.assertEqual([f['code'] for f in recs['abo-B0000000A3']['flags']], ['front_unscreened', 'numeric_gate_only', 'visual_not_checked'])
        self.assertEqual([f['code'] for f in golden['abo-B0000000A3']['flags']], ['category_pt_conflict', 'front_unscreened', 'numeric_gate_only', 'visual_not_checked'])
        # a quarantined record that kept its assets (screen verdict) has the golden quarantine shape
        self.assertEqual(skeleton(recs['abo-B0000000A2']), skeleton(golden['abo-B0000000A2']))
        names = meta['names']
        self.assertEqual(names['frontBasis'], recs['abo-B0000000A1']['attestations']['front']['basis'])
        self.assertEqual(names['artifactKind'], recs['abo-B0000000A1']['sourceArtifacts'][3]['kind'])
        self.assertEqual(names['markerFlag'], recs['abo-B0000000A1']['flags'][0]['code'])
        self.assertEqual(names['reviewerPattern'], contracts_pattern())
        self.assertTrue(set(names['newReasonCodes']) >= {'scale_outlier', 'file_missing', 'owner_drop_family', 'front_suspect_flipped', 'images_near_duplicate'})
        # every reason the pipeline emits is in the golden contract or in the tested vocabularies (reason-codes.json test)
        emitted = {r for rec in recs.values() for r in rec['reasons']}
        table = json.loads((HERE / 'reason-codes.json').read_text())
        self.assertTrue(emitted - {'gates_passed_with_flags'} <= set(table['builderReasons']) | set(table['codes'].values()) | set(table['statuses'].values()))
        # the INPUTS of the additions carry the bulk pins once each (kinds of the golden contract)
        inputs = json.loads(files['INPUTS.json'])['artifacts']
        for kind in names['inputKinds'].values():
            self.assertEqual(sum(1 for p in inputs if p['kind'] == kind), 1, kind)
        self.assertFalse(any(p['root'] == 'output' for p in inputs))
        self.assertEqual(len([p for p in inputs if p['kind'] == 'front_screen_receipt']), 11)   # one file per S1f row (11 items passed S1)
        self.assertEqual(json.loads(files['SUMMARY.json'])['inputHashes'], inputs)

    def test_change_notice_and_repair_modification(self):
        a, store, ctx, (files, _, _) = build_world(self.w)
        recs = self.records(files)
        notice = ctx.policy['changeNotice']
        self.assertIn('optimisation', notice)
        self.assertNotIn('re-encoding only', notice)
        self.assertEqual(recs['abo-B0000000A1']['licence']['changes'], notice)
        self.assertEqual(recs['abo-B0000000A1']['images'][0]['changes'], notice)
        repaired = recs['abo-B0000000AC']['modifications']
        self.assertEqual([m['kind'] for m in repaired], ['a01_repair', 'a04_preserve_bytes'])
        self.assertTrue(repaired[0]['receipt']['path'].endswith('/B0000000AC/receipt.json'))
        self.assertEqual([m['kind'] for m in recs['abo-B0000000A1']['modifications']], ['a04_preserve_bytes'])

    def test_provenance_pins_margins_and_per_tool_code_counts(self):
        a, store, ctx, (files, summary, report) = build_world(self.w)
        margins = []
        files2, _, _ = builder.build(runner, ctx, a, store, (self.w.base / 'control-v1/final-v1-INPUTS.json').read_bytes(), self.w.mapped_sha, None, margins)
        kinds = collections_counter([p['kind'] for p in json.loads(files['INPUTS.json'])['artifacts']])
        for kind in ('bulk_shards', 'bulk_excluded_families', 'bulk_calibration', 'bulk_control', 'bulk_mount_defaults', 'bulk_reason_codes', 'bulk_tools_list', 'bulk_s4_summary'):
            self.assertEqual(kinds[kind], 1, kind)
        self.assertEqual(report['perToolCode']['s1:TRIANGLES'], 1)
        self.assertEqual(report['perToolCode']['s3:UNSUPPORTED_EXTENSION'], 1)
        self.assertEqual(report['perToolCode']['s4:MOBILE_DERIVATIVE_FAILED'], 1)
        self.assertEqual(report['perToolCode']['s0:owner_drop_family'], 1)
        self.assertEqual(report['mobileWarnings'], {'MOBILE_DERIVATIVE_FAILED': 1})
        self.assertTrue(any('re-encode/resize' in n for n in report['notes']))
        # margins feed `sample-cv2-05f.py rows`: one row per record that reached the screens, with the three edge-panel margins
        ids = [m['id'] for m in margins]
        self.assertEqual(ids, sorted(ids))
        self.assertIn('abo-B0000000A1', ids)
        self.assertNotIn('abo-B0000000A5', ids)
        row = next(m for m in margins if m['id'] == 'abo-B0000000A1')
        self.assertEqual(set(row['margins']), {'front', 'scale', 'geometry'})
        self.assertEqual((row['category'], row['mount'], row['refCount']), ('sehpa', 'floor', 3))
        self.assertTrue(next(m for m in margins if m['id'] == 'abo-B0000000A4')['siblingOfSeeded'])
        # the flag list only holds items that reached the screen with a primary
        self.assertEqual(report['frontFlagged'], ['abo-B0000000AD'])

    def test_a_non_blocking_front_screen_keeps_the_flag_as_information_and_accepts(self):
        blocking = build_world(self.w)
        self.assertEqual(self.records(blocking[3][0])['abo-B0000000AD']['reasons'], ['front_suspect_flipped'])
        ctx = self.w.ctx()
        ctx.policy = copy.deepcopy(ctx.policy)
        ctx.policy['frontScreen']['blocking'] = False
        a, store, ctx, (files, summary, report) = build_world(self.w, ctx)
        rec = self.records(files)['abo-B0000000AD']
        self.assertEqual((rec['status'], rec['reasons']), ('accepted', ['gates_passed_with_flags']))
        self.assertEqual([f['code'] for f in rec['flags']], ['front_unscreened', 'numeric_gate_only', 'visual_not_checked'])
        self.assertIn('flipped', rec['flags'][0]['detail'])
        self.assertEqual((report['accepted'], report['quarantined']), (6, 10))                  # exactly the flagged item is released
        self.assertEqual((report['frontFlagged'], report['frontFlaggedAccepted'], report['frontFlaggedBlocking']), (['abo-B0000000AD'], 1, False))
        self.assertEqual(blocking[3][2]['frontFlaggedBlocking'], True)
        self.assertEqual(summary['statuses'], dict(accepted=6, quarantined=10))
        bad = copy.deepcopy(ctx.policy)
        bad['frontScreen']['blocking'] = 'no'
        ctx.policy = bad
        with self.assertRaisesRegex(ValueError, 'policy_front_blocking_not_boolean'):
            build_world(self.w, ctx)

    def test_a_slug_missing_from_the_mount_table_is_a_quarantine_not_a_stop(self):
        ctx = self.w.ctx()
        ctx.defaults = copy.deepcopy(ctx.defaults)
        del ctx.defaults['categories']['kanepe']
        a, store, ctx, (files, _, report) = build_world(self.w, ctx)
        rec = self.records(files)['abo-B0000000A3']
        self.assertEqual((rec['status'], rec['reasons']), ('quarantined', ['category_not_canonical_leaf']))
        self.assertEqual(report['perToolCode']['s2:CATEGORY_NOT_IN_MOUNT_TABLE'], 1)

    def test_unknown_tool_code_is_quarantined_fail_closed_and_reported(self):
        weird = kit.FakeDocker(self.w)
        original = weird.scenario
        weird.scenario = lambda sid: dict(s1='code:WEIRD_NEW_CODE') if sid == 'abo-B0000000A1' else original(sid)
        ctx = self.w.ctx(executor=weird)
        a, store, ctx, (files, _, report) = build_world(self.w, ctx)
        rec = self.records(files)['abo-B0000000A1']
        self.assertEqual((rec['status'], rec['reasons']), ('quarantined', ['evidence_invalid']))
        self.assertEqual(report['unmappedToolCodes'], {'WEIRD_NEW_CODE': 1})

    def test_front_flag_decision_releases_a_flagged_id(self):
        a, store, ctx, _ = build_world(self.w)
        spec_path = self.w.base / 'control-v1/front-flag-decisions-r1.json'
        spec_path.write_bytes(base.encode(dict(schema='keyif.cv2-05f-front-flag-decisions/1', decisions=[dict(id='abo-B0000000AD', decision='fine')])))
        spec = dict(path=str(spec_path), sha256=base.digest(spec_path.read_bytes()))
        files, summary, report = builder.build(runner, ctx, a, store, (self.w.base / 'control-v1/final-v1-INPUTS.json').read_bytes(), self.w.mapped_sha, spec)
        rec = self.records(files)['abo-B0000000AD']
        self.assertEqual(rec['status'], 'accepted')
        self.assertEqual(report['frontFlagged'], [])
        self.assertEqual(sum(1 for p in json.loads(files['INPUTS.json'])['artifacts'] if p['kind'] == 'bulk_flag_decisions'), 1)

    def test_base_inputs_must_carry_the_shared_pins_and_the_mapped_digest(self):
        a, store, ctx, _ = build_world(self.w)
        good = json.loads((self.w.base / 'control-v1/final-v1-INPUTS.json').read_text())
        missing = dict(good, artifacts=[p for p in good['artifacts'] if p['kind'] != 'fixtures_fix2'])
        with self.assertRaisesRegex(Exception, 'base_inputs_incomplete'):
            builder.build(runner, ctx, a, store, base.encode(missing), self.w.mapped_sha)
        with self.assertRaisesRegex(Exception, 'abo_mapped_pin_mismatch'):
            builder.build(runner, ctx, a, store, base.encode(good), '0' * 64)

    def test_incomplete_shards_cannot_be_built(self):
        ctx = self.w.ctx()
        runner.drive(ctx, 's3')
        a = builder.load_a(A_TOOLS / 'build-a09-final-manifest.py')
        store = a.Store(dict(catalog=self.w.catalog, abo=self.w.abo, fixtures=self.w.parent / 'seed-fixtures', sam=self.w.parent / 'seed-sam3d'))
        with self.assertRaisesRegex(ValueError, 'previous_summary_missing|shard_incomplete'):
            builder.build(runner, ctx, a, store, (self.w.base / 'control-v1/final-v1-INPUTS.json').read_bytes(), self.w.mapped_sha)

    def test_a_builder_is_pinned_and_interface_checked(self):
        tampered = self.w.root / 'build-a09-final-manifest.py'
        tampered.write_bytes((A_TOOLS / 'build-a09-final-manifest.py').read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'a_builder_hash_mismatch'):
            builder.load_a(tampered)
        self.assertEqual(base.digest((A_TOOLS / 'build-a09-final-manifest.py').read_bytes()), builder.A_SHA)

    def test_pins_paths_never_reach_renoda_veri(self):
        with self.assertRaises(ValueError):
            base.safe('/tmp/renoda-veri/x', exists=False)


def collections_counter(values):
    import collections
    return collections.Counter(values)


def contracts_pattern():
    return runner.contracts.REVIEWER_PATTERN.pattern


@unittest.skipUnless(TSX.exists(), 'apps/worker dependencies are not installed')
class AdapterEndToEnd(unittest.TestCase):
    """drive over the synthetic world -> additions bundle -> the committed 05f1b worker CLI (--additions --profile bulk-abo-1)."""
    def test_additions_bundle_is_accepted_by_the_committed_adapter(self):
        w = kit.World(layout='a09')
        self.addCleanup(w.close)
        script = HERE / 'e2e-cv2-05f-adapter.mts'
        config = dict(root=str(w.root), baseDir='base-final', additionsDir=str(w.base.relative_to(w.root) / 'bundle-v1'), siblings=str(w.base / 'control-v1/sibling_of_seeded.json'),
                      policy=str(w.base / 'control-v1/cv2-05f-policy.json'), candidates=str(w.base / 'control-v1/candidates-v1.jsonl'),
                      aliases=dict(catalog='a09/catalog', abo='a09/seed-abo', fixtures='a09/seed-fixtures', sam='a09/seed-sam3d'), count=16,
                      mapped=str(w.base / 'control-v1/abo-mapped.json'), families=str(w.base / 'control-v1/abo-families.json'))
        (w.root / 'cfg.json').write_text(json.dumps(config))
        tsx = lambda mode: subprocess.run([str(TSX), str(script), mode, str(w.root / 'cfg.json')], cwd=ROOT / 'apps/worker', capture_output=True, text=True, timeout=300)
        written = tsx('write-base')
        self.assertEqual(written.returncode, 0, written.stderr)
        (w.root / 'base-pins.json').write_text(written.stdout)
        w.select()
        mapped_sha = kit.sha(json.dumps(w.mapped).encode())

        def base_inputs(world, pins):
            doc = json.loads((w.root / 'base-final/INPUTS.json').read_text())
            for pin in doc['artifacts']:
                if pin['kind'] == 'abo_mapped':
                    pin.update(path='cv2-05f-test/control-v1/abo-mapped.json', sha256=mapped_sha)
            return base.encode(doc)
        w.finish_control(base_inputs=base_inputs)
        a, store, ctx, (files, summary, report) = build_world(w)
        a.publish(str(w.base / 'bundle-v1'), files, store)
        check = tsx('check')
        self.assertEqual(check.returncode, 0, check.stdout[-800:] + check.stderr[-1500:])
        self.assertIn('"failedReferences": 0', check.stdout)
        self.assertIn('"records": 21', check.stdout)
        gate = tsx('gate')
        self.assertEqual(gate.returncode, 0, gate.stderr[-1500:])
        result = json.loads(gate.stdout.strip().splitlines()[-1])
        self.assertEqual(result['unrecognisedReasons'], {})
        admitted = sorted(r['id'] for r in result['bulk'] if r['admitted'])
        self.assertEqual(admitted, ['abo:B0000000A1', 'abo:B0000000A3', 'abo:B0000000A4', 'abo:B0000000AC', 'abo:B0000000B1'])
        self.assertEqual(len(result['bulk']), 16)
        self.assertEqual(sorted(r['id'] for r in result['bulk'] if r['admitted']), sorted('abo:' + sid[4:] for sid, r in {r['sourceId']: r for r in base.rows(files['final-manifest-v1.jsonl'])}.items() if r['status'] == 'accepted'))


if __name__ == '__main__':
    unittest.main()
