"""Synthetic offline tests; A tools are read-only. Run with python3 -I -B."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
A_TOOLS = Path(os.environ['KEYIF_A_TOOLS']).absolute()


def module(file, name):
    spec = importlib.util.spec_from_file_location(name, file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


run = module(HERE / 'run-cv2-05a7.py', 'cv2_runner_tests')
sup = module(HERE / 'build-cv2-05a7-supplement.py', 'cv2_supplement_tests')
a = sup.load_a(A_TOOLS / 'build-a09-final-manifest.py')
# Reuse A's original synthetic fixture constructors, without executing its test suite.
fixture = module(A_TOOLS / 'test_a09_final_manifest.py', 'a_original_synthetic_helpers')
ROOT = HERE.parent.parent
EQ = ROOT / 'docs/tasks/catalog/CV2-05a6-sam-equivalents.json'


class Context(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.h = fixture.Harness(self.temp.name)

    def full_pack(self, missing_mobile=False):
        h = self.h
        pack = fixture.UniverseTests().make(h)
        reconciliation = h.store.json(pack['inputs']['reconciliation'])
        sam_rows = [r for r in reconciliation['rows'] if r['source_kind'] == 'sam']
        fixture_rows = [r for r in reconciliation['rows'] if r['source_kind'] == 'fixture']
        sam_ids = [sid for sid in run.IDS if sid not in run.HOBS]
        replacements = dict(zip([r['source_id'] for r in sam_rows[:13]], sam_ids))
        replacements.update(dict(zip([r['source_id'] for r in fixture_rows[:2]], run.HOBS)))
        for row in reconciliation['rows']:
            row['source_id'] = replacements.get(row['source_id'], row['source_id'])
        selection = h.store.json(pack['inputs']['b_selection'])
        selection['sourceIds'] = [replacements.get(sid, sid) for sid in selection['sourceIds']]
        # Deliberate information-only selection difference on a good SAM item.
        selection['sourceIds'].remove('tv-40-stand'); selection['sourceIds'].append('S32')
        pack['inputs']['b_selection'] = h.put('selection-cv2.json', selection)
        roles, final_rows, sources, a02s, fixture_rows, scale_items = {}, [], [], [], [], {}
        images, renders, rooms, decisions = {}, {}, {}, []
        for sid in run.IDS:
            kind = 'fixture' if sid in run.HOBS else 'sam'
            old, row = h.builder(sid, kind, raw=('primary-'+sid).encode())
            category = run.ITEMS[sid][0]
            roles[category] = dict(mounts=['surface'] if run.ITEMS[sid][3] else ['wall' if run.ITEMS[sid][2] == 'WALL' else 'floor'])
            row.update(category_hint=category, partition='a04_binding_quarantine' if sid in run.HOBS else 'sam_numerical_failure_outside_266')
            target = next(r for r in reconciliation['rows'] if r['source_id'] == sid)
            target.update(row)
            final, _ = old.final[sid]
            a04_ref = final['metadata']['a04_lineage']
            a04 = h.store.json(dict(path=a04_ref['receipt_path'], sha256=a04_ref['receipt_sha256']))
            original_ref = a04['metadata']['a01_receipt']
            original = h.store.json(original_ref)
            if kind == 'sam':
                h.sam_evidence(old, sid)
                sources.append(dict(name=sid, **old.sam[sid]))
                pack.update({key: old.pack[key] for key in ('samModelLicence', 'samTermsEvidence', 'metaLicenceUrl', 'falTermsUrl')})
                source = h.put(sid+'/a02-source.glb', ('source-'+sid).encode())
                staged = h.put(sid+'/a02-staged.glb', ('staged-'+sid).encode())
                basis = 'a02_staged' if sid == 'toaster-oven' else 'a02_source'
                chosen = staged if basis == 'a02_staged' else source
                a02s.append(dict(source_id=sid, source_path=h.absolute(source), input_sha256=source['sha256'], output=dict(path=h.absolute(staged), sha256=staged['sha256']), target_dimensions=dict(width=8, depth=8, height=8)))
                equivalent = next(item for item in json.loads(EQ.read_bytes())['items'] if item['id'] == sid)
                scale = dict(source_id=sid, status='staged', terminal=True, import_ready=False, source_basis=basis, input_sha256=chosen['sha256'], source_path=h.absolute(chosen), scale=equivalent['scale'], equivalents_sha256=run.EQUIVALENTS_SHA, output=dict(path=original['primary']['path'], sha256=original['primary']['sha256']))
                scale_ref = h.put(sid+'/scale.json', scale)
                original.update(input_sha256=scale['output']['sha256'], metadata=dict(cv2_05a7_lineage=dict(scale_receipt_path=h.absolute(scale_ref), scale_receipt_sha256=scale_ref['sha256'], scale=scale['scale'], source_basis=basis, equivalents_sha256=run.EQUIVALENTS_SHA)))
                scale_items[sid] = dict(passed=True, receipt=scale_ref)
                images[sid] = old.pack['images'][sid]
                image = h.photo(sid+'/room.png', role='room_render')
                rooms[sid] = h.put(sid+'/room.json', dict(source_id=sid, source_sha256=final['primary']['sha256'], source_hash_unchanged=True, model_unchanged=True, status='rendered_pending_review', licence='CC0-1.0', author='Renoda', image_path=image['path'], image_sha256=image['sha256'], width=image['width'], height=image['height']))
            else:
                fixture_rows.append(dict(name=sid.removeprefix('fixture-'), kind='hob', params={'width_mm': 600}))
                images[sid] = [h.photo(sid+'/studio.png', role='studio_render'), h.photo(sid+'/room.png', role='room_render')]
            original_ref = h.put(original_ref['path'], original)
            a04['metadata'].update(a01_receipt=original_ref, anchor=run.ITEMS[sid][2])
            a04['metadata']['placement_evidence']['rationale'] = 'SURFACE owner ordinary product' if run.ITEMS[sid][3] else run.ITEMS[sid][2]
            a04_ref = h.put(h.store.ref(a04_ref['receipt_path'])['path'], a04)
            final['metadata'].update(category_slug=category, a04_lineage=dict(receipt_path=h.absolute(a04_ref), receipt_sha256=a04_ref['sha256']))
            if missing_mobile:
                final.update(mobile=None, warnings=[dict(code='MOBILE_DERIVATIVE_FAILED')])
            h.put(sid+'/receipt.json', final)
            final_rows.append(final)
            renders[sid] = row['facts']['render']['receipts']
            decisions.append(dict(source_id=sid, primary_sha256=final['primary']['sha256'], appearance_decision='pass'))
        pack['inputs'].update(reconciliation=h.put('reconciliation-cv2.json', reconciliation), category_roles=h.put('roles-cv2.json', roles), sam_sources=h.put('sam-cv2.json', sources), a02=h.put('a02-cv2.json', a02s), fixtures_base=h.put('fixtures-cv2.json', fixture_rows), cv2_05a7_a01=h.put('cv2-final.json', final_rows), cv2_05a7_scale=h.put('cv2-scale.json', dict(items=scale_items)), cv2_05a7_equivalents=h.put('cv2-equivalents.json', EQ.read_bytes()), cv2_05a7_owner_decisions=h.put('owner.md', (ROOT/'docs/tasks/catalog/CV2-05a5-final-manifest-adapter.md').read_bytes()))
        pack.update(images=images, renderReceipts=renders, a09cReceipts=rooms, visualLedgers=[h.put('g2-ledger.json', dict(rows=decisions))])
        pack['cv2_05a7_base_input_pack'] = dict(h.put('original-input-pack.json', {'schema':'keyif.a09-build-inputs/1','inputs':{key:value for key,value in pack['inputs'].items() if not key.startswith('cv2_05a7_')}}), kind='input_pack')
        return pack

    def build(self, pack):
        # Fresh stores prevent legitimate fixture mutations in a subtest from becoming conflicting pins.
        store = a.Store({name: str(path) for name, path in self.h.store.roots.items()})
        return sup.subclass(a)(store, pack, run.IDS)


class BuilderTests(Context):
    def test_golden_full_285_267_universe_only_documented_postprocessing_differs(self):
        pack = self.full_pack(missing_mobile=True)
        supplementary = self.build(pack)
        original = a.Builder(a.Store({name: str(path) for name, path in self.h.store.roots.items()}), dict(pack, inputs={key:value for key,value in pack['inputs'].items() if not key.startswith('cv2_05a7_')}))
        original.inputs = pack['inputs']; original.pack = pack
        self.assertEqual(len(original.universe), 285); self.assertEqual(len(original.b_selection), 267)
        # S6's documented constructor effects, applied as data to an unmodified original Builder.
        original.universe = copy.deepcopy(supplementary.universe)
        original.final = copy.deepcopy(supplementary.final)
        original.fixtures = copy.deepcopy(supplementary.fixtures)
        baseline_files, _ = original.build()
        files, summary = supplementary.build()
        baseline = a.index([a.strict(line) for line in baseline_files['final-manifest-v1.jsonl'].splitlines()], 'sourceId')
        records = [a.strict(line) for line in files['final-manifest-v1.jsonl'].splitlines()]
        self.assertEqual(len(records),15); self.assertEqual(summary['statuses'],{'accepted':15})
        for record in records:
            expected = baseline[record['sourceId']]
            self.assertEqual(record['modifications'][:-1], expected['modifications'])
            self.assertEqual(record['modifications'][-1]['kind'], 'cv2_05a7_surface_binding' if record['sourceId'] in run.HOBS else 'cv2_05a7_uniform_scale')
            expected['mobileMissingReason'] = 'MOBILE_DERIVATIVE_FAILED'
            for flag in expected['flags']:
                if flag['code'] == 'mobile_missing': flag['detail'] = 'MOBILE_DERIVATIVE_FAILED'
            record = copy.deepcopy(record)
            record['modifications'] = expected['modifications']
            self.assertTrue(all(ref['sha256'] for ref in record['sourceArtifacts']))
            record['sourceArtifacts'] = expected['sourceArtifacts']
            self.assertEqual(record, expected)
        self.assertIn(b'Universe: 15 (CV2-05a7 supplement)', files['A-09-final-manifest-report.md'])
        tv = next(record for record in records if record['sourceId']=='tv-40-stand')
        self.assertIn('selection_difference',[flag['code'] for flag in tv['flags']]); self.assertEqual(tv['status'],'accepted')
        self.assertNotIn(b'equivalentProduct', files['final-manifest-v1.jsonl'])
        self.assertNotIn(b'Sony', files['final-manifest-v1.jsonl'])
        pins = {(pin['root'],pin['path']):pin for pin in a.strict(files['INPUTS.json'])['artifacts']}
        for record in records:
            for source in record['sourceArtifacts']:
                if source['root']=='output' or source['kind']=='approved_nominal':continue
                pin=pins[(source['root'],source['path'])]
                self.assertEqual((source['sha256'],source['kind']),(pin['sha256'],pin['kind']))
        base_pack=pack['cv2_05a7_base_input_pack'];self.assertEqual(pins[(base_pack['root'],base_pack['path'])]['kind'],'input_pack')
        # Normal export, INPUTS and exclusive A publisher remain untouched.
        a.publish(Path(self.temp.name)/'supplement',files,supplementary.s)
        marker = a.strict((Path(self.temp.name)/'supplement/COMPLETED.json').read_bytes())
        self.assertEqual(len(marker['files']),6)
        self.assertEqual(marker['files']['final-manifest-v1.jsonl'],a.digest(files['final-manifest-v1.jsonl']))

    def test_constructor_retains_universe_count_and_final_identity_gates(self):
        pack = self.full_pack()
        bad = copy.deepcopy(pack)
        reconciliation = self.h.store.json(pack['inputs']['reconciliation']); reconciliation['rows'].pop()
        bad['inputs']['reconciliation'] = self.h.put('wrong-universe.json', reconciliation)
        with self.assertRaisesRegex(ValueError,'universe_must_be_285'): self.build(bad)
        bad = copy.deepcopy(pack); bad['inputs']['final_a01']=pack['inputs']['cv2_05a7_a01']
        with self.assertRaisesRegex(ValueError,'final_identity_conflict'): self.build(bad)
        with self.assertRaisesRegex(ValueError,'supplement_id_set'): sup.subclass(a)(self.h.store,pack,run.IDS[:-1])

    def test_mobile_field_and_flag_change_together_for_each_warning_case(self):
        pack = self.full_pack(missing_mobile=True)
        for warnings, expected in [([{'code':'MOBILE_VALIDATION'}],'NOT_PRODUCED'), ([], 'NOT_PRODUCED'), ([{'code':'MOBILE_VALIDATION'},{'code':'MOBILE_DERIVATIVE_FAILED'}], 'MOBILE_DERIVATIVE_FAILED')]:
            builder = self.build(pack); sid='tv-40-stand'
            final, _ = builder.final[sid]; final['warnings']=warnings
            self.h.put(sid+'/receipt.json',final)
            record=builder.build_record(sid,builder.universe[sid])
            self.assertEqual(record['mobileMissingReason'],expected)
            self.assertEqual(next(flag['detail'] for flag in record['flags'] if flag['code']=='mobile_missing'),expected)

    def test_scale_lineage_hash_basis_scale_equivalent_and_source_tamper_quarantine(self):
        pack=self.full_pack()
        sid='tv-40-stand'
        original_template=json.loads((Path(self.temp.name)/'data'/sid/'original.json').read_bytes())
        a04_template=json.loads((Path(self.temp.name)/'data'/sid/'a04.json').read_bytes())
        final_template=json.loads((Path(self.temp.name)/'data'/sid/'receipt.json').read_bytes())
        indexed_template=self.h.store.json(pack['inputs']['cv2_05a7_a01'])
        for key,value in [('scale',.5),('equivalents_sha256','0'*64),('input_sha256','1'*64),('source_basis','fabricated'),('output',{'path':'/bad','sha256':'2'*64})]:
            with self.subTest(key=key):
                changed=copy.deepcopy(pack)
                scale=self.h.store.json(pack['inputs']['cv2_05a7_scale']); sid='tv-40-stand'
                receipt=self.h.store.json(scale['items'][sid]['receipt']);receipt[key]=value
                scale['items'][sid]['receipt']=self.h.put('tampered-'+key+'.json',receipt)
                changed['inputs']['cv2_05a7_scale']=self.h.put('scale-'+key+'.json',scale)
                # Rebind the receipt hash through A01 -> A04 -> final index, so each case tests
                # the semantic C9 condition, not merely an obsolete receipt hash in metadata.
                original=copy.deepcopy(original_template)
                link=original['metadata']['cv2_05a7_lineage']
                link.update(scale_receipt_path=self.h.absolute(scale['items'][sid]['receipt']),scale_receipt_sha256=scale['items'][sid]['receipt']['sha256'])
                original_ref=self.h.put(sid+'/original.json',original)
                a04=copy.deepcopy(a04_template);a04['metadata']['a01_receipt']=original_ref
                a04_ref=self.h.put(sid+'/a04.json',a04)
                final=copy.deepcopy(final_template);final['metadata']['a04_lineage']=dict(receipt_path=self.h.absolute(a04_ref),receipt_sha256=a04_ref['sha256'])
                self.h.put(sid+'/receipt.json',final)
                indexed=[final if row['source_id']==sid else row for row in indexed_template]
                changed['inputs']['cv2_05a7_a01']=self.h.put('final-'+key+'.json',indexed)
                builder=self.build(changed);record=builder.build_record(sid,builder.universe[sid])
                self.assertIn('cv2_05a7_scale_lineage_broken',record['reasons']);self.assertEqual(record['status'],'quarantined')
                self.assertTrue(any(ref['path']=='scale-'+key+'.json' for ref in record['sourceArtifacts']))

    def test_hold_cannot_be_auto_accepted_and_fixture_params_remain_unchanged(self):
        pack=self.full_pack();pack['visualLedgers']=[]
        builder=self.build(pack);sid=run.HOBS[0]
        record=builder.build_record(sid,builder.universe[sid])
        self.assertEqual(record['status'],'quarantined');self.assertIn('cv2_05a7_g2_decision_missing',record['reasons'])
        self.assertEqual(record['referenceDimensions']['generatorParams'],{'width_mm':600})
        self.assertEqual(record['mount'],'surface')

    def test_pack_retains_original_refs_coverage_and_licence_but_no_override_or_modification(self):
        pack = self.full_pack()
        extra_inputs = {key:copy.deepcopy(value) for key,value in pack['inputs'].items() if key.startswith('cv2_05a7_')}
        original = copy.deepcopy(pack)
        original['inputs'] = {key:value for key,value in original['inputs'].items() if not key.startswith('cv2_05a7_')}
        original['rootReviewCoverage'] = [{'opaque':'original coverage untouched'}]
        original['modifications'] = {'old':[]}; original['overrides']={'old':{}}
        original_ref = self.h.put('a09-20261026/control-v1/build-inputs.json',original)
        manifest = self.h.put('a09-20261026/final-v1/final-manifest-v1.jsonl',b'synthetic base\n')
        pins = self.h.put('a09-20261026/final-v1/INPUTS.json',{'artifacts':[dict(original_ref,kind='input_pack')]})
        marker = self.h.put('a09-20261026/final-v1/COMPLETED.json',{'schema':a.SCHEMA,'files':{'INPUTS.json':pins['sha256'],'final-manifest-v1.jsonl':manifest['sha256']}})
        base=Path(self.temp.name)/'data/cv2-05a7';base.mkdir()
        extra={'inputs':extra_inputs,'ledger':pack['visualLedgers'][0], 'images':pack['images'],'renderReceipts':pack['renderReceipts'],'a09cReceipts':pack['a09cReceipts']}
        with patch.object(sup,'BASE_COMPLETED_PIN',marker['sha256']),patch.object(sup,'BASE_MANIFEST_PIN',manifest['sha256']):
            built=sup.make_pack(a,self.h.store,base,extra)
            self.assertEqual({key:built['inputs'][key] for key in original['inputs']},original['inputs'])
            self.assertEqual(built['rootReviewCoverage'],original['rootReviewCoverage'])
            self.assertEqual(built['visualLedgers'][:-1],original['visualLedgers'])
            self.assertEqual(built['modifications'],{});self.assertEqual(built['overrides'],{})
            self.assertEqual(built['samTermsEvidence'],original['samTermsEvidence'])
            self.assertIn('uniformly scaled to an owner-approved equivalent size',built['samModelLicence']['changes'])
            self.assertEqual(set(built['inputs'])-set(original['inputs']),set(extra_inputs))
            # A stale input-pack observation cannot authenticate the original pack.
            broken=self.h.put('a09-20261026/control-v1/build-inputs.json',dict(original,schema='tampered'))
            self.assertNotEqual(broken['sha256'],original_ref['sha256'])
            with self.assertRaisesRegex(ValueError,'hash_mismatch'):sup.make_pack(a,self.h.store,base,extra)

    def test_interface_and_hash_check_fail_closed(self):
        with patch.object(a.Builder,'make_scale_files',None):
            with self.assertRaisesRegex(ValueError,'a_builder_interface_changed'):sup.interface_check(a)
        file=Path(self.temp.name)/'tampered-builder.py';file.write_bytes((A_TOOLS/'build-a09-final-manifest.py').read_bytes()+b'\n')
        with self.assertRaisesRegex(ValueError,'a_builder_hash_mismatch'):sup.load_a(file)


class RunnerTests(Context):
    def test_terminal_quarantine_is_outcome_and_previous_summary_is_pinned(self):
        base=Path(self.temp.name);directory=base/'scale-v1';directory.mkdir()
        value=run.summary('scale',None,{'tv-40-stand':dict(terminal=True,status='quarantined',reason='preservation')})
        raw=run.encode(value);(directory/'SUMMARY.json').write_bytes(raw)
        self.assertEqual(set(value['items']),set(run.IDS));self.assertFalse(value['items']['tv-40-stand']['passed'])
        self.assertEqual(run.previous_summary(base,'a01-pre',run.digest(raw)),value)
        with self.assertRaisesRegex(ValueError,'previous_summary_hash_mismatch'):run.previous_summary(base,'a01-pre','0'*64)
        with patch.object(run,'preflight'),patch.object(run,'discover',return_value={'items':{}}),patch.object(run,'run_container',side_effect=AssertionError('no container for failed items')):
            # Every item not passed; stage exits normally and retains all fifteen terminal outcomes.
            self.assertEqual(run.stage_run(base,'a01-pre',run.digest(raw))['items'],value['items'])

    def room_stage(self, extensions, tamper=None, primary_bytes=None):
        """Run stage_run('room') for one item with a mocked container; returns (calls, summary item)."""
        import struct
        fresh = tempfile.TemporaryDirectory(dir='/private/tmp'); self.addCleanup(fresh.cleanup)
        base = Path(fresh.name) / 'catalog/cv2'; tools = base / 'tools-reviewed-v1'; tools.mkdir(parents=True)
        (tools / 'render-room-cv2.py').write_text('# mocked')
        sid = 'tv-40-stand'
        document = json.dumps(dict(asset=dict(version='2.0'), extensionsUsed=extensions)).encode(); document += b' ' * (-len(document) % 4)
        primary = base / 'primary.glb'
        primary.write_bytes(primary_bytes or struct.pack('<III', 0x46546C67, 2, 20 + len(document)) + struct.pack('<II', len(document), 0x4E4F534A) + document)
        stats = dict(bounds=dict(min=[0, 0, 0], max=[1, 1, 1]), triangleCount=12)
        a01 = base / 'a01.json'; a01.write_bytes(run.encode(dict(primary=dict(path=str(primary), sha256=run.digest(primary.read_bytes()), stats=stats))))
        (base / 'a01-final-v1').mkdir()
        (base / 'a01-final-v1/SUMMARY.json').write_bytes(run.encode(dict(items={sid: dict(receipt=run.ref(a01))})))
        previous = run.summary('a01-final', None, {})
        previous['items'][sid] = dict(terminal=True, status='numeric_pass', passed=True, receipt=run.ref(a01))
        calls = []
        def container(tool_dir, writable, inputs, entrypoint, args, **kwargs):
            calls.append(dict(entrypoint=entrypoint, inputs=[Path(i) for i in inputs], args=args, room=kwargs.get('room', False)))
            if entrypoint == 'node':
                decoded = Path(args[args.index('--output') + 1]); decoded.mkdir()
                (decoded / 'evidence-only.glb').write_bytes(b'decoded glb')
                bridge = dict(comparison=dict(canonical_sha256='c' * 64), intermediate=dict(path=str(decoded / 'evidence-only.glb'), sha256=run.digest(b'decoded glb'), bytes=11))
                (decoded / 'receipt.json').write_bytes(run.encode(bridge))
                return b''
            output = Path(args[args.index('--output') + 1]); output.mkdir()
            row = json.loads(Path(args[args.index('--input') + 1]).read_bytes())
            image = output / 'room.png'; image.write_bytes(b'png')
            q = dict(source_id=sid, status='rendered_pending_review', source_hash_unchanged=True, model_unchanged=True, licence='CC0-1.0', author='Renoda',
                     source_sha256=row['input_sha256'], image_path=str(image), image_sha256=run.digest(b'png'), decoder_receipt=row.get('decoder_receipt'))
            if row.get('decoder_receipt'):
                bridge = json.loads(Path(row['decoder_receipt']['path']).read_bytes())
                q.update(decoder_comparison_sha256=bridge['comparison']['canonical_sha256'], render_input=dict(path=bridge['intermediate']['path'], sha256=bridge['intermediate']['sha256']))
            if tamper: tamper(q)
            (output / 'receipt.json').write_bytes(run.encode(q))
            return b''
        with patch.object(run, 'preflight'), patch.object(run, 'check_tools_list'), patch.object(run, 'previous_summary', return_value=previous), \
                patch.object(run, 'discover', return_value={'items': {}}), patch.object(run, 'run_container', side_effect=container):
            return calls, run.stage_run(base, 'room', '0' * 64, tools_list_sha256='a' * 64)['items'][sid], base

    def test_room_stage_decodes_meshopt_primary_and_passes_decoded_dir_with_receipt_ref(self):
        calls, item, base = self.room_stage(['EXT_meshopt_compression'])
        self.assertEqual([c['entrypoint'] for c in calls], ['node', 'blender'])
        decode, room = calls
        self.assertTrue(decode['args'][0].endswith('decode-evidence.mjs'))
        decoded = base / 'room-v1/out/tv-40-stand-decoded'
        self.assertIn(decoded, room['inputs']); self.assertTrue(room['room'])
        row = json.loads(Path(room['args'][room['args'].index('--input') + 1]).read_bytes())
        self.assertEqual(row['decoder_receipt'], run.ref(decoded / 'receipt.json'))
        self.assertEqual(row['input_sha256'], run.digest((base / 'primary.glb').read_bytes()))
        self.assertEqual(item['status'], 'rendered_pending_review')
        self.assertTrue(item['passed'])
        # A receipt that omits or changes the decoder reference is refused.
        self.assertEqual(json.loads(Path(room['args'][room['args'].index('--output') + 1], 'receipt.json').read_bytes())['render_input']['sha256'], run.digest(b'decoded glb'))
        for reason, change in (('room_receipt_contract', lambda q: q.update(decoder_receipt=None)),
                               ('room_receipt_contract', lambda q: q.update(decoder_receipt=dict(path='/x', sha256='0' * 64))),
                               ('room_decoder_binding', lambda q: q.pop('render_input')),
                               ('room_decoder_binding', lambda q: q.pop('decoder_comparison_sha256')),
                               ('room_decoder_binding', lambda q: q.update(decoder_comparison_sha256='d' * 64)),
                               ('room_decoder_binding', lambda q: q['render_input'].update(sha256='0' * 64)),
                               ('room_decoder_binding', lambda q: q['render_input'].update(path='/elsewhere/evidence-only.glb')),
                               ('hash_mismatch', lambda q: Path(q['render_input']['path']).write_bytes(b'swapped after the container'))):
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                self.room_stage(['EXT_meshopt_compression'], change)

    def test_room_stage_uncompressed_rejects_stray_decoder_keys_and_bad_primary_fails_closed(self):
        for change in (lambda q: q.update(render_input=dict(path='/x', sha256='0' * 64)), lambda q: q.update(decoder_comparison_sha256='c' * 64)):
            with self.assertRaisesRegex(ValueError, 'room_decoder_binding'):
                self.room_stage([], change)
        for raw, reason in ((b'short', 'primary_not_glb'), (b'glTF' + b'\0' * 28, 'primary_not_glb')):
            with self.assertRaisesRegex(ValueError, reason):
                self.room_stage([], primary_bytes=raw)

    def test_room_stage_without_meshopt_has_no_decode_step_or_decoder_receipt(self):
        calls, item, base = self.room_stage([])
        self.assertEqual([c['entrypoint'] for c in calls], ['blender'])
        row = json.loads(Path(calls[0]['args'][calls[0]['args'].index('--input') + 1]).read_bytes())
        self.assertNotIn('decoder_receipt', row)
        self.assertTrue(item['passed'])

    def test_container_flags_timeouts_rehash_and_no_real_subprocess(self):
        base=Path(self.temp.name);tools=base/'tools';tools.mkdir();out=base/'out';out.mkdir();source=base/'source';source.write_bytes(b'source')
        calls=[]
        def timeout(argv,**kwargs):
            calls.append((argv,kwargs))
            if argv[1]=='run':raise subprocess.TimeoutExpired(argv,kwargs['timeout'])
            return subprocess.CompletedProcess(argv,0,b'',b'')
        with patch.object(run,'check_tools_list'):
            with self.assertRaisesRegex(ValueError,'container_timeout'):run.run_container(tools,out,[source],'node',['tool'],tools_list_sha256='a'*64,execute=timeout)
        argv=calls[0][0]
        for flag in ['--network=none','--read-only','--cap-drop=ALL','--ipc=none','--pull=never']:self.assertIn(flag,argv)
        self.assertEqual(calls[0][1]['timeout'],180);self.assertEqual(calls[1][0][1:4],['stop','--time','5']);self.assertEqual(calls[2][0][1],'kill')
        def mutate(argv,**kwargs):source.write_bytes(b'changed');return subprocess.CompletedProcess(argv,0,b'',b'')
        with patch.object(run,'check_tools_list'):
            with self.assertRaisesRegex(ValueError,'hash_mismatch'):run.run_container(tools,out,[source],'node',['tool'],tools_list_sha256='a'*64,execute=mutate)
        self.assertEqual(run.container_argv(tools,out,[],'blender',['tool'],room=True)[2],900)
        with self.assertRaisesRegex(ValueError,'unsafe_path'):run.safe(base/'renoda-veri/file',exists=False)

    def test_contract_approval_changes_only_allowed_tokens_and_a_contract_reason_is_null(self):
        sid='tv-40-stand';primary=self.h.asset('contract/primary.glb')
        image=self.h.photo('contract/view.png');render=self.h.put('contract/render.json',dict(source_id=sid,source=dict(sha256=primary['sha256']),views=[image]))
        a01=dict(primary=primary);pending=run.pending_contract(sid,a01,{'path':'unchanged','sha256':'0'*64},{'path':self.h.absolute(render),'sha256':render['sha256']})
        pending['opaque']={'bytes':'keep whitespace and Unicode ü', 'metadata':[1,2,3]}
        raw=('  '+json.dumps(pending,ensure_ascii=False,indent=2)+'\n').encode()
        # Real A contractReason is pure JavaScript; no container/worker or server is launched.
        tool=A_TOOLS/'normalize-origin.mjs';self.assertEqual(run.digest(tool.read_bytes()),run.TOOLS['normalize-origin.mjs'])
        def validate(approved):
            script="import {contractReason} from "+json.dumps(tool.as_uri())+";console.log(JSON.stringify(JSON.parse(process.argv[1]).map(contractReason)));"
            result=subprocess.run(['node','--input-type=module','-e',script,json.dumps(approved)],check=True,capture_output=True)
            return json.loads(result.stdout)
        decisions={'rows':[dict(source_id=sid,decision='approve',decided_at='2026-10-27',note='Owner approved exact front and placement')]}
        # Pending contracts are JSONL, with token-level formatting retained in each line.
        raw=('  '+json.dumps(pending,ensure_ascii=False,separators=(', ', ':  '))+'\n').encode()
        approved=run.approve_contracts(raw,decisions,validate)
        row=json.loads(approved);self.assertEqual(validate([row]),[None]);self.assertEqual(row['opaque'],pending['opaque'])
        changes={('root_approval',):'pending'}
        for evidence in ('placement_evidence','front_evidence'):
            for key in ('approved','reviewer','rationale'):changes[(evidence,key)]=pending[evidence][key]
        self.assertEqual(run.replace_json_values(approved.decode(),changes).encode(),raw)
        self.assertEqual(run.approve_contracts(raw,{'rows':[dict(decisions['rows'][0],decision='hold')]},validate),b'')
        with self.assertRaisesRegex(ValueError,'a04_contract_reason'):run.approve_contracts(raw,decisions,lambda _:['UNRESOLVED'])

    def test_hash_list_matches_own_tools_control_pins_and_pinned_a_tools(self):
        entries={}
        for line in (HERE/'cv2-05a7-tools.sha256').read_text().splitlines():
            if not line or line.startswith('#'):continue
            sha,name=line.split('  ',1)
            self.assertNotIn(name,entries);self.assertRegex(sha,r'^[0-9a-f]{64}$');entries[name]=sha
        for name,sha in run.TOOLS.items():self.assertEqual(entries[name],sha)
        for name in ('fit-explicit-scale.mjs','run-cv2-05a7.py','build-cv2-05a7-supplement.py','cv2-05a7-base-expectations.json'):
            self.assertEqual(entries[name],run.digest((HERE/name).read_bytes()))
        self.assertEqual(entries['CV2-05a6-sam-equivalents.json'],run.EQUIVALENTS_SHA)
        self.assertEqual(entries['cv2-05a7-base-expectations.json'],run.BASE_EXPECTATIONS_SHA)

    def test_committed_upload_blob_proof_and_source_basis_fail_closed(self):
        base=Path(self.temp.name);file=base/'tool.py';file.write_bytes(b'owned tool')
        proof=base/'HASHES.git'
        blob=run.hashlib.sha1(b'blob 10\0owned tool').hexdigest()
        proof.write_text('100644 '+blob+' 0\ttools/catalog-cv2/tool.py\n')
        run.git_proof(file,proof)
        file.write_bytes(b'tampered tool')
        with self.assertRaisesRegex(ValueError,'committed_upload_proof_mismatch'):run.git_proof(file,proof)
        eq=next(item for item in json.loads(EQ.read_bytes())['items'] if item['id']=='toaster-oven')
        receipt=dict(status='staged',source={'dimensions':{'width':9}},final={'dimensions':eq['modelDims']},output={'path':'/staged','sha256':'a'*64})
        self.assertEqual(run.source_basis(receipt,eq)['source_basis'],'a02_staged')
        receipt['final']['dimensions']={'width':9}
        with self.assertRaisesRegex(ValueError,'source_model_dims_mismatch'):run.source_basis(receipt,eq)

    def test_ledger_binds_final_primary_render_and_room_bytes(self):
        sid='tv-40-stand';primary=self.h.asset('ledger/primary.glb');image=self.h.photo('ledger/room.png')
        final=self.h.put('ledger/final.json',dict(source_id=sid,primary=primary))
        render=self.h.put('ledger/render.json',dict(source_id=sid,source=dict(sha256=primary['sha256']),terminal=True,status='evidence_only',views=[image]))
        room=self.h.put('ledger/room.json',dict(source_id=sid,source_sha256=primary['sha256'],status='rendered_pending_review',source_hash_unchanged=True,model_unchanged=True,image_path=image['path'],image_sha256=image['sha256']))
        specs=[{sid:dict(path=self.h.absolute(spec),sha256=spec['sha256'])} for spec in (final,render,room)]
        decisions={'rows':[dict(source_id=sid,decision='hold',decided_at='2026-10-27',note='held by owner')]}
        ledger=run.ledger_rows(*specs,decisions)['rows'][0]
        self.assertEqual(ledger['appearance_decision'],'hold');self.assertEqual(ledger['primary_sha256'],primary['sha256']);self.assertEqual(ledger['render_receipt_sha256'],render['sha256']);self.assertEqual(ledger['room_receipt_sha256'],room['sha256'])
        Path(image['path']).write_bytes(b'tamper')
        with self.assertRaisesRegex(ValueError,'hash_mismatch'):run.ledger_rows(*specs,decisions)


if __name__=='__main__':unittest.main(verbosity=2)
