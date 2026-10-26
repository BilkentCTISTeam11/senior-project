"""Synthetic, offline A-09b tests. No server, network, Blender or application database."""
import copy
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('a09', Path(__file__).with_name('build-a09-final-manifest.py'))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


def png(w=1000, h=1000, suffix=b''):
    return b'\x89PNG\r\n\x1a\n' + struct.pack('>I', 13) + b'IHDR' + struct.pack('>II', w, h) + suffix


def glb(mode='MASK', suffix=b'', materials=1):
    data = json.dumps(dict(asset=dict(version='2.0'), materials=[dict(alphaMode=mode)] * materials),
                      separators=(',', ':')).encode()
    # Reserve enough identical JSON chunk length for BLEND.
    n = ((len(data) - materials * len(mode) + materials * 5 + 12) // 4) * 4
    data = data.ljust(n, b' ')
    binary = b'abcdefgh' + suffix
    return struct.pack('<4sIIII', b'glTF', 2, 28 + n + len(binary), n, 0x4e4f534a) + data + struct.pack('<II', len(binary), 0x004e4942) + binary


class Harness:
    def __init__(self, path):
        self.path = Path(path)
        (self.path / 'data').mkdir()
        (self.path / 'abo').mkdir()
        self.store = a.Store(dict(data=str(self.path / 'data'), abo=str(self.path / 'abo')))

    def put(self, name, value, root='data'):
        p = self.path / root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        raw = value if isinstance(value, bytes) else a.encode(value)
        p.write_bytes(raw)
        return dict(root=root, path=name, sha256=a.digest(raw))

    def absolute(self, ref):
        return str(self.store.path(ref))

    def asset(self, name, raw=b'primary', triangles=100, px=1024, low=None):
        ref = self.put(name, raw)
        bounds = dict(min=low or [-.5, 0, -.25], max=[.5, 1, .25])
        return dict(path=self.absolute(ref), sha256=ref['sha256'], bytes=len(raw), errors=[],
            stats=dict(triangleCount=triangles, maxTextureSize=px, bounds=bounds,
                       size=a.bounds_size(bounds), hasDefaultScene=True, primitivesWithoutNormals=0))

    def photo(self, name, raw=None, role='catalogue_photo', root='data'):
        raw = raw if raw is not None else png(suffix=name.encode())
        ref = self.put(name, raw, root)
        w, h = a.image_size(raw)
        return dict(path=self.absolute(ref), sha256=ref['sha256'], bytes=len(raw), width=w, height=h,
                    role=role, licence=a.licence('CC0-1.0', 'Renoda', 'https://example.test/render'))

    def builder(self, sid='abo-X', kind='abo', raw=b'primary'):
        b = a.Builder.__new__(a.Builder)
        b.s = self.store
        b.pack = dict(images={}, modifications={})
        b.inputs = {'abo_mapped': self.put('mapped.json', [])}
        b.loaded = dict(category_roles={'tablo': dict(mounts=['wall', 'floor']), 'test': dict(mounts=['floor'])},
                        abo_families={'raw FAMILY|x': ['ITEM']})
        b.mapped = {'X': dict(id='X', item_id='ITEM', slug='test', ext=[1, 1, .5])}
        b.sam, b.a02, b.fixtures = {}, {}, {}
        b.abo_photos = {'X': dict(images=[])}
        b.b_photo_failures = set()
        b.b_selection = {sid}
        b.overrides, b.visuals = {}, []
        primary = self.asset(f'{sid}/primary.glb', raw=raw)
        mobile = self.asset(f'{sid}/mobile.glb', raw=b'mobile')
        orig = dict(source_id=sid, primary=primary)
        orig_ref = self.put(f'{sid}/original.json', orig)
        image = self.photo(f'{sid}/render.png')
        render = dict(source_id=sid, status='evidence_only', terminal=True,
                      source=dict(sha256=primary['sha256']), views=[image])
        rr = self.put(f'{sid}/render.json', render)
        c = dict(source_id=sid, status='staged', output=copy.deepcopy(primary), action='preserve_bytes',
                 metadata=dict(a01_receipt=orig_ref, input_sha256=primary['sha256'], anchor='FLOOR',
                    placement_evidence=dict(rationale='FLOOR'),
                    front_evidence=dict(approved=True, front_basis='+Z', source_sha256=primary['sha256'],
                                        view_receipt_path=self.absolute(rr), view_receipt_sha256=rr['sha256'])))
        cr = self.put(f'{sid}/a04.json', c)
        final = dict(source_id=sid, status='numeric_pass', terminal=True, input_sha256=primary['sha256'],
            primary=primary, mobile=mobile, metadata=dict(category_slug='test',
                a04_lineage=dict(receipt_path=self.absolute(cr), receipt_sha256=cr['sha256'])))
        fr = self.put(f'{sid}/receipt.json', final)
        b.final = {sid: (final, fr)}
        photos = [self.photo('out/img/one.png', root='abo'), self.photo('out/img/two.png', root='abo')]
        row = dict(source_id=sid, source_kind=kind, partition='a06_numeric_current',
                   category_hint='test', facts=dict(photos=dict(photos=photos), render=dict(receipts=[rr])), issues=[])
        return b, row

    def sync(self, b, row):
        sid = row['source_id']
        final, ref = b.final[sid]
        self.put(ref['path'], final, ref['root'])

    def sam_evidence(self, b, sid):
        b.sam[sid] = dict(photo='https://example.test/input.jpg', licence='CC-BY-2.0', author='Original author')
        b.pack.update(samModelLicence=a.licence('LicenseRef-Meta-SAM', 'Meta', 'https://example.test/model',
                      terms='https://example.test/terms'), samTermsEvidence=self.put(sid + '-terms.md', b'terms'),
                      metaLicenceUrl='https://example.test/meta', falTermsUrl='https://example.test/fal')
        b.pack['images'][sid] = [self.photo(sid + '-studio.png', role='studio_render')]



class RecordTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.h = Harness(self.temp.name)
        self.b, self.row = self.h.builder()

    def run_record(self):
        self.h.sync(self.b, self.row)
        return self.b.build_record(self.row['source_id'], self.row)

    def reasons(self):
        return self.run_record()['reasons']

    def test_good_record_without_visual_pass_is_accepted_with_flag(self):
        r = self.run_record()
        self.assertEqual(r['status'], 'accepted')
        self.assertIn('visual_not_checked', [f['code'] for f in r['flags']])
        self.assertEqual(r['dimensions'], dict(width=1, depth=.5, height=1))
        self.assertTrue(r['attestations']['front'])

    def test_exact_hash_prior_root_pass(self):
        v = dict(source_id='abo-X', primary_sha256=a.digest(b'primary'), appearance_decision='pass')
        ref = self.h.put('visual.json', dict(rows=[v]))
        self.b.visuals = [(v, ref)]
        r = self.run_record()
        self.assertEqual(r['visual']['state'], 'pass')
        self.assertEqual(r['attestations']['appearance']['evidenceSha256'], ref['sha256'])

    def test_stale_visual_pass_does_not_pass_new_hash(self):
        self.b.visuals = [(dict(source_id='abo-X', primary_sha256='0' * 64, appearance_decision='pass'), {})]
        r = self.run_record()
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['visual']['state'], 'not_checked')

    def test_explicit_visual_hold_quarantines(self):
        v = dict(source_id='abo-X', primary_sha256=a.digest(b'primary'), appearance_decision='hold')
        self.b.visuals = [(v, self.h.put('hold.json', [v]))]
        self.assertIn('visual_asset_failure', self.reasons())

    def test_missing_mobile_is_flag(self):
        self.b.final['abo-X'][0]['mobile'] = None
        r = self.run_record()
        self.assertEqual(r['status'], 'accepted')
        self.assertIsNone(r['mobile'])
        self.assertIn('mobile_missing', [f['code'] for f in r['flags']])

    def test_budget_gates(self):
        for target, key, value, code in [('primary', 'triangleCount', 50001, 'primary_triangles'),
            ('mobile', 'triangleCount', 25001, 'mobile_triangles'),
            ('primary', 'maxTextureSize', 2049, 'primary_texture'),
            ('mobile', 'maxTextureSize', 1025, 'mobile_texture')]:
            with self.subTest(code=code):
                old = self.b.final['abo-X'][0][target]['stats'][key]
                self.b.final['abo-X'][0][target]['stats'][key] = value
                self.assertIn(code, self.reasons())
                self.b.final['abo-X'][0][target]['stats'][key] = old

    def test_primary_size_cap(self):
        p = self.b.final['abo-X'][0]['primary']
        Path(p['path']).write_bytes(b'x' * (5 * 1024**2 + 1))
        self.assertIn('file_missing_or_too_large', self.reasons())

    def test_hash_failure_is_record_quarantine(self):
        Path(self.b.final['abo-X'][0]['primary']['path']).write_bytes(b'bad')
        self.assertIn('hash_mismatch', self.reasons())

    def test_a04_hash_lineage_failure(self):
        self.b.final['abo-X'][0]['metadata']['a04_lineage']['receipt_sha256'] = '0' * 64
        self.assertIn('hash_mismatch', self.reasons())

    def test_receipt_copy_mismatch(self):
        final = self.b.final['abo-X'][0]
        Path(final['primary']['path']).with_name('receipt.json').write_bytes(b'{}')
        self.assertIn('final_receipt_mismatch', self.b.build_record('abo-X', self.row)['reasons'])

    def test_dimension_mismatch(self):
        self.b.final['abo-X'][0]['primary']['stats']['size']['width'] = 2
        self.assertIn('dimensions_mismatch', self.reasons())

    def test_origin_residual(self):
        p = self.b.final['abo-X'][0]['primary']['stats']
        p['bounds']['min'][1] = .001
        p['bounds']['max'][1] += .001
        self.assertIn('origin_residual', self.reasons())

    def test_mobile_bounds_drift(self):
        s = self.b.final['abo-X'][0]['mobile']['stats']
        s['bounds']['max'][0] += .01
        s['size'] = a.bounds_size(s['bounds'])
        self.assertIn('mobile_bounds_drift', self.reasons())

    def test_scale_tolerance(self):
        self.b.mapped['X']['ext'][0] = 2
        self.assertIn('scale_outside_tolerance', self.reasons())

    def test_image_licence_and_hash_are_genuine_failures(self):
        self.row['facts']['photos']['photos'][0]['licence']['author'] = ''
        self.assertIn('image_licence_missing', self.reasons())

    def test_duplicate_photos_are_reported(self):
        self.row['facts']['photos']['photos'][1] = self.row['facts']['photos']['photos'][0]
        r = self.run_record()
        self.assertEqual(r['distinctEligibleImages'], 1)
        self.assertIn('image_set_insufficient', r['reasons'])

    def test_b_photo_list_is_not_merged(self):
        self.b.abo_photos['X']['images'] = [dict(file='one.png'), dict(file='one.png')]
        self.b.b_photo_failures = {'abo-X'}
        r = self.run_record()
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['photoCrosswalk']['bDistinctEligible'], 1)
        self.assertFalse(r['photoCrosswalk']['samePhotoList'])

    def test_small_photo(self):
        self.row['facts']['photos']['photos'][0] = self.h.photo('small.png', png(799, 1200))
        self.assertIn('image_set_insufficient', self.reasons())

    def test_binding_and_owner_drop(self):
        self.row['partition'] = 'a04_binding_quarantine'
        self.assertIn('excluded_binding', self.reasons())
        self.row['owner_drop'] = True
        r = self.run_record()
        self.assertEqual(r['status'], 'rejected')
        self.assertIn('owner_drop_visual_hold', r['reasons'])

    def test_replaced_and_legacy_stay_in_manifest(self):
        for part in ('replaced_predecessor', 'legacy_curated_model_failure_outside_266', 'sam_numerical_failure_outside_266'):
            self.row['partition'] = part
            r = self.run_record()
            self.assertEqual(r['sourceId'], 'abo-X')
            self.assertEqual(r['status'], 'quarantined')
            self.assertFalse(r['selectedSeed'])

    def test_policy_category_and_selection_are_flags(self):
        self.row['issues'] = ['category_review_vs_sparse_metadata_conflict']
        self.b.b_selection = set()
        r = self.run_record()
        self.assertEqual(r['status'], 'accepted')
        self.assertTrue({'selection_difference', 'category_review_vs_sparse_metadata_conflict'} <= {f['code'] for f in r['flags']})

    def test_curtain_is_accepted_tablo_with_flag(self):
        sid = sorted(a.CURTAINS)[0]
        b, row = self.h.builder(sid)
        b.mapped[sid[4:]] = b.mapped['X']
        b.abo_photos[sid[4:]] = dict(images=[])
        r = b.build_record(sid, row)
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['categorySlug'], 'tablo')
        self.assertIn('b_curtain_exclusion_conflict', [f['code'] for f in r['flags']])

    def test_surface_requires_category_permission(self):
        final = self.b.final['abo-X'][0]
        ref = final['metadata']['a04_lineage']
        p = Path(ref['receipt_path'])
        data = a.strict(p.read_bytes())
        data['metadata']['placement_evidence']['rationale'] = 'SURFACE horizontal host'
        p.write_bytes(a.encode(data))
        ref['receipt_sha256'] = a.digest(p.read_bytes())
        self.assertEqual(self.run_record()['mount'], 'floor')
        self.b.loaded['category_roles']['test']['mounts'].append('surface')
        self.assertEqual(self.run_record()['mount'], 'surface')

    def test_sam_room_pending_does_not_publish_source_photo(self):
        b, row = self.h.builder('fridge-mini', 'sam')
        b.sam = {'fridge-mini': dict(photo='https://example.test/original.jpg', licence='CC-BY-2.0', author='VERBATIM')}
        b.pack.update(samModelLicence=a.licence('LicenseRef-Meta-SAM', 'Meta', 'https://example.test/model', terms='https://example.test/terms'),
                      samTermsEvidence=self.h.put('terms.md', b'reviewed terms'), metaLicenceUrl='https://example.test/meta', falTermsUrl='https://example.test/fal')
        b.pack['images']['fridge-mini'] = [self.h.photo('sam-studio.png', role='studio_render')]
        r = b.build_record('fridge-mini', row)
        self.assertEqual(r['status'], 'accepted')
        self.assertIn('sam_room_render_pending', [f['code'] for f in r['flags']])
        self.assertEqual(r['photoProvenance']['author'], 'VERBATIM')
        self.assertFalse(any(p['role'] == 'source_photo' for p in r['images']))
        im = self.h.photo('sam-room.png', role='room_render')
        room = dict(source_id='fridge-mini', source_sha256=a.digest(b'primary'), image_path=im['path'],
            image_sha256=im['sha256'], width=im['width'], height=im['height'], source_hash_unchanged=True,
            model_unchanged=True, licence='CC0-1.0', author='Renoda', status='rendered_pending_review')
        b.a09c = {'fridge-mini': self.h.put('a09c-room.json', room)}
        r = b.build_record('fridge-mini', row)
        self.assertEqual(r['status'], 'accepted')
        self.assertNotIn('sam_room_render_pending', [f['code'] for f in r['flags']])
        for key, value in [('source_sha256', '0' * 64), ('author', 'Wrong author'), ('licence', 'CC-BY-4.0')]:
            bad = dict(room, **{key: value})
            b.a09c['fridge-mini'] = self.h.put('bad-room-' + key + '.json', bad)
            failed = b.build_record('fridge-mini', row)
            self.assertIn('a09c_receipt_invalid', failed['reasons'])


    def test_fixture_uses_final_receipt_without_generator_scale_evidence(self):
        b, row = self.h.builder('fixture-test', 'fixture')
        b.pack['images']['fixture-test'] = [self.h.photo('studio.png', role='studio_render'), self.h.photo('room.png', role='room_render')]
        r = b.build_record('fixture-test', row)
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['scaleBasis']['kind'], 'approved_nominal')
        self.assertEqual(r['scaleBasis']['evidenceSha256'], r['receipts']['a06']['sha256'])

    def test_clock_without_new_chain_is_visible_brand_quarantine(self):
        b, row = self.h.builder(a.CLOCK)
        self.assertIn('visible_brand_mark', b.build_record(a.CLOCK, row)['reasons'])

    def test_vanity_without_promotion_keeps_a06(self):
        b, row = self.h.builder(a.VANITY)
        r = b.build_record(a.VANITY, row)
        self.assertIn('glass_invisible', r['reasons'])
        self.assertEqual(r['primary']['sha256'], a.digest(b'primary'))


    def test_binding_exclusion_uses_effective_fixture_kind(self):
        sid = 'fixture-door-flat-oak-900x2100'
        b, row = self.h.builder(sid, 'fixture')
        row['partition'] = 'numeric_pilot_omitted_from_a04_a06'
        b.fixtures['door-flat-oak-900x2100'] = dict(kind='door')
        r = b.build_record(sid, row)
        self.assertIn('excluded_binding', r['reasons'])
        self.assertFalse(r['selectedSeed'])

    def test_supplemental_render_pin_supersedes_missing_a08a_fact(self):
        specs = self.row['facts'].pop('render')['receipts']
        self.b.pack['renderReceipts'] = {'abo-X': specs}
        self.assertNotIn('exact_hash_render_missing', self.reasons())

    def test_bad_abo_extent_is_per_record_failure(self):
        self.b.mapped['X']['ext'] = []
        self.assertIn('evidence_invalid', self.reasons())

    def test_texture_lineage_required_for_known_modified_product(self):
        b, row = self.h.builder('abo-B07Y2C57KD')
        self.assertIn('texture_modification_lineage_missing', b.build_record(row['source_id'], row)['reasons'])

    def test_texture_proof_failure_quarantines_bound_record(self):
        mod = self.h.put('bad-edit.json', dict(source_id='abo-X', status='failed', terminal=True,
                     output=dict(sha256=a.digest(b'primary')), raw_comparison={'pass': True}, typed_data={'pass': True}))
        self.b.pack['modifications']['abo-X'] = [dict(kind='a05', receipt=mod, note='test edit')]
        self.assertIn('texture_modification_receipt_invalid', self.reasons())

    def test_successful_clock_new_primary_mobile_render_and_pass(self):
        sid = a.CLOCK
        b, row = self.h.builder(sid)
        base = b.final[sid][0]
        new = copy.deepcopy(base)
        new['primary'] = self.h.asset(f'a05c-20261026/{sid}/primary.glb', raw=b'new clock')
        new['mobile'] = self.h.asset(f'a05c-20261026/{sid}/mobile.glb', raw=b'new clock mobile')
        new['input_sha256'] = new['primary']['sha256']
        edit = dict(source_id=sid, status='edited_evidence_only', terminal=True, source=dict(sha256=base['primary']['sha256']),
                    output=dict(sha256=new['primary']['sha256']), raw_comparison=dict(pass_=True), typed_data={})
        edit['raw_comparison'] = {'pass': True}
        edit['typed_data'] = {'pass': True}
        er = self.h.put(f'a05c-20261026/{sid}/edit.json', edit)
        new['metadata']['a05c_lineage'] = dict(edit_receipt_sha256=er['sha256'])
        nr = self.h.put(f'a05c-20261026/{sid}/receipt.json', new)
        view = self.h.photo(f'a05c-20261026/{sid}/view.png')
        rr = self.h.put(f'a05c-20261026/{sid}/render.json', dict(source_id=sid, terminal=True, status='evidence_only',
                        source=dict(sha256=new['primary']['sha256']), views=[view]))
        v = dict(source_id=sid, primary_sha256=new['primary']['sha256'], appearance_decision='pass')
        vr = self.h.put('clock-visual.json', [v])
        b.visuals = [(v, vr)]
        b.overrides[sid] = dict(a01=nr, render=rr, modification=er)
        # Landed v2 metadata carries only a05c_lineage, with A04 inherited from its verified A06 source.
        del new['metadata']['a04_lineage']
        nr = self.h.put(f'a05c-20261026/{sid}/receipt.json', new)
        b.overrides[sid]['a01'] = nr
        result, _ = b.override(sid, base)
        self.assertEqual(result['primary']['sha256'], new['primary']['sha256'])
        record = b.build_record(sid, row)
        self.assertEqual(record['primary']['sha256'], new['primary']['sha256'])
        self.assertNotIn('evidence_invalid', record['reasons'])
        self.assertNotIn('a04_lineage_broken', record['reasons'])
        good_render = b.overrides[sid]['render']
        for path in ('decoy/a05c-20261026/render.json', 'a05c-20261026-suffix/render.json'):
            bad_render = self.h.put(path, self.h.store.json(good_render))
            b.overrides[sid]['render'] = bad_render
            with self.assertRaisesRegex(a.GateError, 'clock_lineage_missing'):
                b.override(sid, base)
        b.overrides[sid]['render'] = good_render
        new['metadata']['a05c_lineage']['edit_receipt_sha256'] = '0' * 64
        bad_ref = self.h.put(f'a05c-20261026/{sid}/bad-receipt.json', new)
        b.overrides[sid]['a01'] = bad_ref
        with self.assertRaisesRegex(a.GateError, 'clock_lineage_missing'):
            b.override(sid, base)

    def test_mobile_cannot_reuse_primary_bytes(self):
        final = self.b.final['abo-X'][0]
        final['mobile'] = copy.deepcopy(final['primary'])
        self.assertIn('mobile_equals_primary', self.reasons())

    def test_attribute_error_in_one_asset_quarantines_only_that_record(self):
        self.b.final['abo-X'][0]['primary']['stats'] = []
        self.assertIn('evidence_invalid', self.reasons())
        b2, row2 = self.h.builder('abo-Y')
        b2.mapped['Y'] = b2.mapped['X']
        b2.abo_photos['Y'] = dict(images=[])
        self.assertEqual(b2.build_record('abo-Y', row2)['status'], 'accepted')

    def test_texture_receipt_requires_success_terminal_and_both_proofs(self):
        good = dict(status='edited_evidence_only', terminal=True,
                    raw_comparison={'pass': True}, typed_data={'pass': True})
        a.Builder.texture_receipt_ok(good)
        for key, value in [('status', 'failed'), ('status', 'ok'), ('terminal', False),
                           ('raw_comparison', {'pass': False}), ('typed_data', {'pass': False})]:
            with self.subTest(key=key, value=value), self.assertRaisesRegex(a.GateError, 'texture_modification_receipt_invalid'):
                a.Builder.texture_receipt_ok(dict(good, **{key: value}))

    def test_successful_vanity_promotion_chain(self):
        sid = a.VANITY
        b, row = self.h.builder(sid, raw=glb())
        base, base_ref = b.final[sid]
        new = copy.deepcopy(base)
        new['primary'] = self.h.asset(f'a08d/{sid}/primary.glb', raw=glb('BLEND'))
        new['mobile'] = self.h.asset(f'a08d/{sid}/mobile.glb', raw=glb('BLEND', suffix=b'MOB!'))
        new['input_sha256'] = new['primary']['sha256']
        snapshot = self.h.put('glass-inputs.json', {})
        tool = self.h.put('glass-tool.py', b'reviewed tool')
        edit = dict(source_id=sid, source=base['primary'], output=new['primary'], snapshot=snapshot, tool=tool)
        er = self.h.put('glass-edit.json', edit)
        summary = self.h.put('glass-summary.json', {})
        marker = self.h.put('glass-completed.json', dict(status='complete_experiment', terminal=True,
            results=[dict(source_id=sid, receipt=er, glb=new['primary'])], summary=summary))
        new['metadata']['a08d_lineage'] = dict(patch_receipt=er, marker_sha256=marker['sha256'], prior_a06_receipt=base_ref)
        nr = self.h.put(f'a08d/{sid}/receipt.json', new)
        view = self.h.photo('glass-view.png')
        rr = self.h.put('glass-render.json', dict(source_id=sid, terminal=True, status='evidence_only',
                        source=dict(sha256=new['primary']['sha256']), views=[view]))
        v = dict(source_id=sid, primary_sha256=new['primary']['sha256'], appearance_decision='pass')
        b.visuals = [(v, self.h.put('glass-visual.json', [v]))]
        b.overrides[sid] = dict(a01=nr, render=rr, modification=er, marker=marker)
        literal = a.VANITY_SHA
        self.assertEqual(literal, '0f1c8ba80679ec5d4ac0b68d89996ae1cfd67c721ffdbd57503a2b7941faa06b')
        try:
            a.VANITY_SHA = new['primary']['sha256']  # Synthetic bytes; production pin stays literal.
            result, _ = b.override(sid, base)
            self.assertEqual(result['mobile']['sha256'], new['mobile']['sha256'])
        finally:
            a.VANITY_SHA = literal

    def test_washer_without_a02_target_is_accepted_with_final_measured_basis(self):
        sid = 'washer-front-white'
        b, row = self.h.builder(sid, 'sam')
        self.h.sam_evidence(b, sid)
        r = b.build_record(sid, row)
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['scaleBasis'], dict(kind='approved_nominal', values=r['dimensions'],
            evidenceSha256=r['receipts']['a06']['sha256'], basisNote=a.MEASURED_BASIS_NOTE))
        self.assertNotIn('scale_basis_missing', r['reasons'])
        self.assertNotIn('referenceDimensions', r)
        self.assertTrue(any(x.get('kind') == 'approved_nominal' and x['sha256'] == r['receipts']['a06']['sha256']
                            for x in r['sourceArtifacts']))

    def test_old_sam_target_mismatch_is_reference_only(self):
        sid = 'fridge-mini'
        b, row = self.h.builder(sid, 'sam')
        self.h.sam_evidence(b, sid)
        target = dict(width=4, depth=3, height=2)
        b.a02[sid] = dict(target_dimensions=target)
        r = b.build_record(sid, row)
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['referenceDimensions']['a02Target'], target)
        self.assertEqual(r['scaleBasis']['values'], dict(width=1, depth=.5, height=1))
        self.assertNotEqual(r['scaleBasis']['values'], target)

    def test_fixture_params_are_reference_only_and_dimensions_round_axis_extents(self):
        sid = 'fixture-rounded'
        b, row = self.h.builder(sid, 'fixture')
        b.pack['images'][sid] = [self.h.photo('rounded-studio.png', role='studio_render'),
                                 self.h.photo('rounded-room.png', role='room_render')]
        params = dict(width_mm='9000', height_mm='8000', depth_mm='7000')
        b.fixtures['rounded'] = dict(kind='water_heater', params=params)
        bounds = dict(min=[-.061725, 0, -.22825], max=[.061725, .7775, .22825])
        for key in ('primary', 'mobile'):
            stats = b.final[sid][0][key]['stats']
            stats['bounds'] = copy.deepcopy(bounds)
            stats['size'] = a.bounds_size(bounds)
        self.h.sync(b, row)
        r = b.build_record(sid, row)
        self.assertEqual(r['status'], 'accepted')
        self.assertEqual(r['dimensions'], dict(width=.123, depth=.457, height=.778))
        self.assertEqual(r['scaleBasis']['values'], r['dimensions'])
        self.assertEqual(r['primary']['bounds'], bounds)
        self.assertEqual(r['referenceDimensions']['generatorParams'], params)

    def test_raw_bounds_still_enforce_measured_basis_tolerance(self):
        sid = 'washer-front-white'
        b, row = self.h.builder(sid, 'sam')
        self.h.sam_evidence(b, sid)
        from unittest.mock import patch
        with patch.object(a, 'measured_mm_dimensions', return_value=dict(width=2, depth=2, height=2)):
            r = b.build_record(sid, row)
        self.assertIn('scale_outside_tolerance', r['reasons'])
        self.assertEqual(r['status'], 'quarantined')

    def test_measured_basis_does_not_waive_invalid_final_receipt(self):
        sid = 'washer-front-white'
        b, row = self.h.builder(sid, 'sam')
        self.h.sam_evidence(b, sid)
        self.h.put(sid + '/receipt.json', {})
        r = b.build_record(sid, row)
        self.assertIn('final_receipt_mismatch', r['reasons'])
        self.assertIn('scale_basis_missing', r['reasons'])
        self.assertIsNone(r['scaleBasis'])

    def test_measured_exports_and_report_use_receipt_basis_not_reference_values(self):
        sid = 'washer-front-white'
        b, row = self.h.builder(sid, 'sam')
        self.h.sam_evidence(b, sid)
        fixture_sid = 'fixture-measured'
        fb, fixture_row = self.h.builder(fixture_sid, 'fixture')
        b.final.update(fb.final)
        b.fixtures['measured'] = dict(kind='combi_boiler', params=dict(width_mm='9000'))
        b.pack['images'][fixture_sid] = [self.h.photo('export-fixture-studio.png', role='studio_render'),
                                        self.h.photo('export-fixture-room.png', role='room_render')]
        b.universe = {sid: row, fixture_sid: fixture_row}
        b.reconciliation = dict(summary=dict(current_counts=dict(visual=dict(not_checked=76))))
        files, summary = b.build()
        manifest_rows = a.index([a.strict(line) for line in files['final-manifest-v1.jsonl'].splitlines()], 'sourceId')
        manifest = manifest_rows[sid]
        sam = a.strict(files['sam-approved-nominal.json'])
        fixture = a.strict(files['fixture-approved-nominal.json'])
        self.assertEqual(sam, dict(schemaVersion=1, kind='approved_nominal', provenance=a.MEASURED_BASIS_NOTE,
             records=[dict(source='renoda-sam3d', modelId=sid, values=manifest['dimensions'])]))
        self.assertEqual(fixture, dict(schemaVersion=1, kind='approved_nominal', provenance=a.MEASURED_BASIS_NOTE,
             records=[dict(source='renoda-fixture', modelId='measured', values=manifest_rows[fixture_sid]['dimensions'])]))
        self.assertEqual(manifest_rows[fixture_sid]['status'], 'accepted')
        self.assertEqual(manifest_rows[fixture_sid]['referenceDimensions']['generatorParams'], dict(width_mm='9000'))
        self.assertNotIn('fixture-generator-params.json', files)
        self.assertEqual(manifest['scaleBasis']['evidenceSha256'], manifest['receipts']['a06']['sha256'])
        self.assertNotEqual(manifest['scaleBasis']['evidenceSha256'], a.digest(files['sam-approved-nominal.json']))
        self.assertTrue(any(x.get('root') == 'output' and x['sha256'] == a.digest(files['sam-approved-nominal.json'])
                            for x in manifest['sourceArtifacts']))
        self.assertEqual(summary['information']['ownerApprovedMeasuredScaleBasis']['sources']['renoda-sam3d'], [sid])
        self.assertEqual(summary['information']['ownerApprovedMeasuredScaleBasis']['sources']['renoda-fixture'], [fixture_sid])
        self.assertIn(sid.encode(), files['A-09-final-manifest-report.md'])
        self.assertIn(a.MEASURED_BASIS_NOTE.encode(), files['A-09-final-manifest-report.md'])

    def test_abo_keeps_unrounded_source_extent_basis(self):
        r = self.run_record()
        self.assertEqual(r['scaleBasis'], dict(kind='source_model_extent', values=dict(width=1, depth=.5, height=1),
                                             evidenceSha256=self.b.inputs['abo_mapped']['sha256']))
        self.assertNotIn('referenceDimensions', r)



class PrimitiveTests(unittest.TestCase):
    def test_strict_json(self):
        for raw in (b'{"x":1,"x":2}', b'{"x":NaN}', b'{"x":Infinity}'):
            with self.assertRaises(a.GateError):
                a.strict(raw)

    def test_mm_rounding_rejects_degenerate_and_nonfinite_bounds(self):
        self.assertEqual(a.measured_mm_dimensions(dict(min=[0, 0, 0], max=[1.2345, 2.3455, 3.4565])),
                         dict(width=1.235, depth=3.457, height=2.346))
        for upper in ([.0004, 1, 1], [0, 1, 1], [float('nan'), 1, 1]):
            with self.subTest(upper=upper), self.assertRaises(a.GateError):
                a.measured_mm_dimensions(dict(min=[0, 0, 0], max=upper))

    def test_image_formats(self):
        self.assertEqual(a.image_size(png(800, 900)), (800, 900))
        jpeg = b'\xff\xd8\xff\xc0' + struct.pack('>HBHHBBB', 10, 8, 900, 800, 1, 1, 1)
        self.assertEqual(a.image_size(jpeg), (800, 900))
        with self.assertRaises(a.GateError):
            a.image_size(b'not image')

    def test_vanity_lexical_diff_and_mobile_blend(self):
        a.verify_blend_change(glb(), glb('BLEND'), glb('BLEND'))
        a.verify_blend_change(glb(materials=2), glb('BLEND', materials=2), glb('BLEND', materials=2))
        with self.assertRaisesRegex(a.GateError, 'glass_mobile_not_blend'):
            a.verify_blend_change(glb(), glb('BLEND'), glb())
        with self.assertRaisesRegex(a.GateError, 'glass_patch_invalid'):
            a.verify_blend_change(glb(), glb('BLEND', suffix=b'BAD!'), glb('BLEND'))

    def test_store_paths_pins_symlinks_and_late_mutation(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            ref = h.put('test.json', dict(ok=True))
            h.store.artifact(ref)
            for r in (dict(root='data', path='../escape'), dict(root='data', path='/absolute'),
                      dict(root='data', path='a//b'), dict(root='data', path='a\nb')):
                with self.assertRaises(a.GateError):
                    h.store.ref(r)
            (Path(p) / 'data/link').symlink_to(Path(p) / 'data/test.json')
            with self.assertRaisesRegex(a.GateError, 'symlink_forbidden'):
                h.store.read(dict(root='data', path='link'), ref['sha256'])
            h.put('test.json', dict(ok=False))
            with self.assertRaisesRegex(a.GateError, 'hash_mismatch'):
                h.store.recheck()

    def test_publish_exclusive_and_completion(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            files = {'SUMMARY.json': b'{}\n'}
            target = Path(p) / 'result'
            a.publish(target, files, h.store)
            marker = a.strict((target / 'COMPLETED.json').read_bytes())
            self.assertEqual(marker['files']['SUMMARY.json'], a.digest(files['SUMMARY.json']))
            with self.assertRaisesRegex(a.GateError, 'exclusive_output_required'):
                a.publish(target, files, h.store)
            a.publish(Path(p) / 'data/result', files, h.store)
            self.assertTrue((Path(p) / 'data/result/COMPLETED.json').is_file())


class UniverseTests(unittest.TestCase):
    def make(self, h):
        ids = ([f'abo-I{i}' for i in range(216)] + [f'fixture-F{i}' for i in range(36)] + [f'S{i}' for i in range(33)])
        universe = [dict(source_id=s, source_kind='abo' if s.startswith('abo-') else
                        'fixture' if s.startswith('fixture-') else 'sam', facts={}, partition='not_produced') for s in ids]
        selection = ids[:212] + ids[216:242] + ids[252:281]
        def put(name, data):
            return h.put(name + '.json', data)
        inputs = dict(reconciliation=put('reconciliation', dict(rows=universe,
                      summary=dict(current_counts=dict(visual=dict(not_checked=76))))),
                      final_a01=put('final', []), supplemental_a01=put('supplemental', []),
                      abo_mapped=put('mapped', []), abo_families=put('families', {}),
                      abo_manifest=put('abo-manifest', []), sam_sources=put('sam', []), a02=put('a02', []),
                      category_roles=put('roles', {}), fixtures_base=put('base', []), fixtures_fix=put('fix', []),
                      fixtures_fix2=put('fix2', []), b_selection=put('selection', dict(sourceIds=selection)),
                      b_photo_failures=put('b-photos', dict(sourceIds=[])))
        return dict(schema='keyif.a09-build-inputs/1', inputs=inputs)

    def test_full_285_build_and_cli_check_writes_nothing(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            pack = self.make(h)
            ref = h.put('pack.json', pack)
            b = a.Builder(h.store, pack)
            files, summary = b.build()
            records = [a.strict(l) for l in files['final-manifest-v1.jsonl'].splitlines()]
            self.assertEqual(len(records), 285)
            self.assertEqual(len({r['sourceId'] for r in records}), 285)
            self.assertEqual(summary['expectedVisualNotCheckedBaseline'], 76)
            self.assertIn('A-09-final-manifest-report.md', files)
            code = a.main(['--root', 'data=' + str(Path(p) / 'data'), '--root', 'abo=' + str(Path(p) / 'abo'),
                          '--inputs', h.absolute(ref), '--inputs-sha256', ref['sha256'], '--check'])
            self.assertEqual(code, 0)
            self.assertFalse((Path(p) / 'COMPLETED.json').exists())

    def test_structural_duplicate_or_missing_id_fails(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            pack = self.make(h)
            rec = h.store.json(pack['inputs']['reconciliation'])
            rec['rows'].pop()
            pack['inputs']['reconciliation'] = h.put('reconciliation-change' + str(len(rec['rows'])) + '.json', rec)
            with self.assertRaisesRegex(a.GateError, 'universe_must_be_285'):
                a.Builder(h.store, pack)
            rec['rows'].append(rec['rows'][0])
            pack['inputs']['reconciliation'] = h.put('reconciliation-change' + str(len(rec['rows'])) + '.json', rec)
            with self.assertRaisesRegex(a.GateError, 'duplicate_or_invalid_identity'):
                a.Builder(h.store, pack)

    def test_root_markdown_review_is_bound_to_render_primary_hash(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            pack = self.make(h)
            review = h.put('root-review.md', b'Root reviewed this exact render coverage')
            render = h.put('covered-render.json', dict(source_id='abo-I0', status='evidence_only',
                          source=dict(sha256='a' * 64)))
            pack['rootReviewCoverage'] = [dict(review=review, renders=[render], holdSourceIds=[])]
            b = a.Builder(h.store, pack)
            self.assertEqual(b.visuals[0][0]['primary_sha256'], 'a' * 64)
            self.assertEqual(b.visuals[0][1]['sha256'], review['sha256'])

    def test_landed_clock_v2_is_default_with_exact_pins(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            pack = self.make(h)
            for ref in pack['inputs'].values():
                ref['root'] = 'catalog'
            store = a.Store(dict(catalog=str(Path(p) / 'data'), abo=str(Path(p) / 'abo')))
            b = a.Builder(store, pack)
            self.assertEqual(b.overrides[a.CLOCK], a.CLOCK_V2)
            self.assertEqual(b.overrides[a.CLOCK]['a01']['path'],
                'a05c-20261026/inspection-v2/run-01/abo-B076VG6LF3/receipt.json')
            self.assertEqual(a.CLOCK_V2_PRIMARY_SHA, '81b1649bd7770bce9ea1bc1f492a6b00d4e1b91b170dade4e71ffdef8c10bbd7')

    def test_clock_v2_manifest_and_pinned_root_review_binding(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            store = a.Store(dict(catalog=str(Path(p) / 'data')))
            b = a.Builder.__new__(a.Builder)
            b.s, b.pack, b.visuals = store, {}, []
            spec = copy.deepcopy(a.CLOCK_V2)
            receipt = dict(primary=dict(path='/home/ulas/catalog-assets/a05c-20261026/inspection-v2/run-01/' +
                a.CLOCK + '/primary.glb', sha256=a.CLOCK_V2_PRIMARY_SHA),
                mobile=dict(sha256=a.CLOCK_V2_MOBILE_SHA))
            base = dict(primary=dict(sha256='0' * 64))
            row = dict(source_id=a.CLOCK, inspection_receipt=spec['a01'], render_receipt=spec['render'],
                       edit_receipt=spec['modification'], output=receipt['primary'], mobile=receipt['mobile'],
                       source=base['primary'])
            from unittest.mock import patch
            with patch.object(store, 'json', return_value=[row]), patch.object(store, 'artifact') as artifact:
                b.bind_clock_v2(spec, receipt, base)
                self.assertEqual(b.visuals[-1][0]['primary_sha256'], a.CLOCK_V2_PRIMARY_SHA)
                self.assertEqual(artifact.call_args.args[0]['sha256'], a.CLOCK_V2_REVIEW_SHA)
                broken = copy.deepcopy(row)
                broken['render_receipt']['sha256'] = '1' * 64
                with patch.object(store, 'json', return_value=[broken]), self.assertRaisesRegex(a.GateError, 'clock_v2_manifest_invalid'):
                    b.bind_clock_v2(spec, receipt, base)
                b.pack['clockRootReview'] = dict(root='catalog', path='review.md', sha256='2' * 64)
                with self.assertRaisesRegex(a.GateError, 'clock_v2_review_pin'):
                    b.bind_clock_v2(spec, receipt, base)

    def test_main_handles_attribute_error_without_traceback(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            ref = h.put('bad-pack.json', [])
            from contextlib import redirect_stderr
            from io import StringIO
            stderr = StringIO()
            with redirect_stderr(stderr):
                code = a.main(['--root', 'data=' + str(Path(p) / 'data'), '--inputs', h.absolute(ref),
                               '--inputs-sha256', ref['sha256'], '--check'])
            self.assertEqual(code, 1)
            self.assertIn('A09_FAILED: AttributeError', stderr.getvalue())
            self.assertNotIn('Traceback', stderr.getvalue())

    def test_fixture_reference_precedence_stays_fix2_over_fix_over_base(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as p:
            h = Harness(p)
            pack = self.make(h)
            for name, size in [('fixtures_base', 1), ('fixtures_fix', 2), ('fixtures_fix2', 3)]:
                pack['inputs'][name] = h.put(name + '.json', [dict(name='F0', kind='combi_boiler',
                    params=dict(width=size), dims_m=[size]*3)])
            b = a.Builder(h.store, pack)
            self.assertEqual(b.fixtures['F0']['params'], dict(width=3))
            record = b.build_record('fixture-F0', b.universe['fixture-F0'])
            self.assertEqual(record['referenceDimensions']['generatorParams'], dict(width=3))
            self.assertIn('scale_basis_missing', record['reasons'])  # No final primary exists in this fixture.


if __name__ == '__main__':
    unittest.main()
