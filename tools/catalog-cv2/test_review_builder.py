"""Offline regression checks for the independent 05a7 builder review findings."""
import importlib.util
import contextlib
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
spec = importlib.util.spec_from_file_location('cv2_existing_fixture_helpers', HERE / 'test_cv2_05a7.py')
helpers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helpers)
sup, a, run = helpers.sup, helpers.a, helpers.run


class ReviewBuilderTests(helpers.Context):
    def test_missing_final_keeps_original_reason_without_false_scale_lineage(self):
        builder = self.build(self.full_pack())
        sid = 'tv-40-stand'
        del builder.final[sid]
        with patch.object(builder, 'scale_lineage', side_effect=AssertionError('must not run')):
            record = builder.build_record(sid, builder.universe[sid])
        self.assertIn('final_a01_missing', record['reasons'])
        self.assertNotIn('cv2_05a7_scale_lineage_broken', record['reasons'])
        self.assertEqual(record['status'], 'quarantined')

    def test_g2_missing_is_distinct_from_hold_and_preserves_a_flag(self):
        pack = self.full_pack()
        pack['visualLedgers'] = []
        builder = self.build(pack)
        sid = run.HOBS[0]
        record = builder.build_record(sid, builder.universe[sid])
        self.assertEqual(record['reasons'], ['cv2_05a7_g2_decision_missing'])
        self.assertIn('visual_not_checked', [flag['code'] for flag in record['flags']])
        hold = self.h.put('hold.json', dict(rows=[dict(source_id=sid,
            primary_sha256=builder.final[sid][0]['primary']['sha256'], appearance_decision='hold')]))
        held = self.build(dict(pack, visualLedgers=[hold]))
        record = held.build_record(sid, held.universe[sid])
        self.assertIn('visual_asset_failure', record['reasons'])
        self.assertNotIn('cv2_05a7_g2_decision_missing', record['reasons'])

    def test_final_publication_deduplicates_artifacts_and_rebinds_manifest_sha(self):
        builder = self.build(self.full_pack())
        files, summary = builder.build()
        records = [a.strict(line) for line in files['final-manifest-v1.jsonl'].splitlines()]
        for record in records:
            keys = [(v['root'], v['path'], v['sha256'], v['kind']) for v in record['sourceArtifacts']]
            self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(summary['manifestSha256'], a.digest(files['final-manifest-v1.jsonl']))
        self.assertEqual(a.strict(files['SUMMARY.json']), summary)

    def stage_base(self):
        pack = self.full_pack()
        base = Path(self.temp.name) / 'data/cv2-05a7'
        final = self.h.store.json(pack['inputs']['cv2_05a7_a01'])
        finals = {row['source_id']: dict(passed=True, receipt=self.h.put(row['source_id']+'/receipt.json', row)) for row in final}
        for name, items in [('a01-final', finals), ('render-final', {}), ('room', {})]:
            if name != 'a01-final':
                items = {sid: dict(passed=False) for sid in run.IDS}
            self.h.put('cv2-05a7/'+name+'-v1/SUMMARY.json', dict(items=items))
        self.h.put('cv2-05a7/scale-v1/SUMMARY.json', {})
        self.h.put('cv2-05a7/control-v1/CV2-05a6-sam-equivalents.json', helpers.EQ.read_bytes())
        self.h.put('cv2-05a7/control-v1/CV2-05a5-final-manifest-adapter.md', b'owner')
        self.h.put('cv2-05a7/ledger-v1/ledger.json', dict(rows=[]))
        self.h.put('a09-20261026/control-v1/build-inputs.json', dict(images=pack['images']))
        return base

    def test_make_pack_validation_failure_publishes_no_retry_sensitive_index(self):
        base = self.stage_base()
        with patch.object(sup, 'make_pack', side_effect=ValueError('late_validation_failure')):
            with self.assertRaisesRegex(ValueError, 'late_validation_failure'):
                sup.pack_from_base(a, self.h.store, base)
        output = base / 'control-v1/cv2-05a7-final-a01.jsonl'
        self.assertFalse(output.exists())
        # A second attempt reaches validation rather than failing due to a stale file.
        with patch.object(sup, 'make_pack', return_value={'validated': True}):
            self.assertEqual(sup.pack_from_base(a, self.h.store, base), {'validated': True})
        self.assertTrue(output.exists())
        with self.assertRaisesRegex(ValueError, 'exclusive_output_required'):
            sup.pack_from_base(a, self.h.store, base)

    def test_make_pack_rejects_symlink_base_and_output_before_writes(self):
        base = self.stage_base()
        link = base.parent / 'linked-base'
        link.symlink_to(base, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlink_forbidden'):
            sup.pack_from_base(a, self.h.store, link)
        roots = [arg for name, root in self.h.store.roots.items() for arg in ('--root', name+'='+str(root))]
        out = base / 'control-v1/out.json'
        out.symlink_to(base / 'not-created.json')
        with patch.object(sup, 'pack_from_base', side_effect=AssertionError('must validate first')):
            self.assertEqual(sup.main([*roots, '--a-builder', str(helpers.A_TOOLS/'build-a09-final-manifest.py'),
                '--make-pack', '--base', str(base), '--out', str(out)]), 1)
        self.assertFalse((base / 'not-created.json').exists())

    def test_base_full_digest_pins_have_no_abbreviated_match(self):
        self.assertEqual(sup.BASE_COMPLETED_PIN, 'acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b')
        self.assertEqual(sup.BASE_MANIFEST_PIN, '0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f')

    def test_pack_published_before_index_and_failed_pair_can_retry(self):
        base = self.stage_base()
        pack, index, raw = {'ready': True}, base/'control-v1/cv2-05a7-final-a01.jsonl', b'final\n'
        out = base/'control-v1/pack.json'
        original_open = Path.open
        def checked_open(file, *args, **kwargs):
            if file == index:
                self.assertEqual(a.strict(out.read_bytes()), pack)
                raise OSError('index_write_failure')
            return original_open(file, *args, **kwargs)
        with patch.object(Path, 'open', checked_open):
            with self.assertRaisesRegex(OSError, 'index_write_failure'):
                sup.publish_pack(a, self.h.store, out, pack, index, raw)
        self.assertFalse(out.exists())
        self.assertFalse(index.exists())
        sup.publish_pack(a, self.h.store, out, pack, index, raw)
        self.assertEqual(index.read_bytes(), raw)

    def test_index_and_missing_iterator_errors_are_json_failures(self):
        base = self.stage_base()
        roots = [arg for name, root in self.h.store.roots.items() for arg in ('--root', name+'='+str(root))]
        command = [*roots, '--a-builder', str(helpers.A_TOOLS/'build-a09-final-manifest.py'),
            '--make-pack', '--base', str(base), '--out', str(base/'control-v1/pack.json')]
        for error in (IndexError('bad_index'), StopIteration('room_render_missing')):
            with self.subTest(error=type(error).__name__), patch.object(sup, 'pack_from_base', side_effect=error):
                stream = io.StringIO()
                with contextlib.redirect_stderr(stream):
                    self.assertEqual(sup.main(command), 1)
                self.assertEqual(json.loads(stream.getvalue()), {'success': False, 'reason': str(error)})


if __name__ == '__main__':
    unittest.main()
