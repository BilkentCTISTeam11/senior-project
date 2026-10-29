"""Synthetic A08d fixtures only; never open the public catalogue or execute processes."""
import contextlib
import copy
import io
import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def load():
    spec = importlib.util.spec_from_file_location('glass_alpha_experiment', HERE/'experiment-glass-alpha.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


p = load()
LITERAL_PINS = copy.deepcopy(p.PINS)
LITERAL_SNAPSHOT = p.SNAPSHOT_SHA


def raw_glb(doc, *, padding, binary=None, literal=True):
    if binary is None:
        binary = bytes(range(32)) + b'image-payload-0!!image-payload-1!!image-payload-2!!image-payload-3!!' + b'\xab\xcd'
    doc = copy.deepcopy(doc)
    doc.setdefault('extras', {})['paddingProbe'] = ''
    while True:
        text = json.dumps(doc, separators=(',', ':')).encode()
        if literal:
            text = text.replace(b'"literalNumber":123.0', b'"literalNumber":1.2300e+02').replace(b'"negativeZero":0', b'"negativeZero":-0')
        if (-len(text)) % 4 == padding:
            break
        doc['extras']['paddingProbe'] += 'x'
    text += b' ' * padding
    binary += b'\0' * (-len(binary) % 4)
    return struct.pack('<III', 0x46546C67, 2, 28+len(text)+len(binary)) + struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(binary), 0x004E4942) + binary


def fixture(image, padding):
    binary = bytes(range(32)) + b'image-payload-0!!image-payload-1!!image-payload-2!!image-payload-3!!' + b'\xab\xcd'
    doc = dict(asset=dict(version='2.0', generator='synthetic-only'), buffers=[dict(byteLength=len(binary))],
               bufferViews=[dict(buffer=0, byteOffset=32+i*16, byteLength=16) for i in range(4)] + [dict(buffer=0, byteOffset=0, byteLength=32)],
               images=[dict(bufferView=i, mimeType='image/png', name=f'synthetic-{i}') for i in range(4)],
               textures=[dict(source=image, sampler=0)], samplers=[dict(wrapS=10497, wrapT=10497)],
               materials=[dict(alphaMode='MASK', alphaCutoff=.5, pbrMetallicRoughness=dict(baseColorTexture=dict(index=0)))],
               meshes=[dict(primitives=[dict(material=0, attributes=dict(POSITION=0, TEXCOORD_0=1))])],
               accessors=[dict(bufferView=4, componentType=5126, count=1, type='VEC3'),dict(bufferView=4, byteOffset=12, componentType=5126, count=1, type='VEC2')],
               nodes=[dict(mesh=0, translation=[0, 0, 0])], scenes=[dict(nodes=[0])], scene=0,
               extensions=dict(EXT_synthetic_metadata=dict(unchanged='same')),
               extras=dict(literalNumber=123.0, negativeZero=0, unrelatedMetadata='must remain byte-identical'))
    return raw_glb(doc, padding=padding, binary=binary)


class GlassAlphaTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='a08d-synthetic-', dir='/private/tmp')
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()
        self.root = self.base/'public-inputs'
        self.root.mkdir()
        self.output = self.base/'experiments'/'v1'
        self.output.parent.mkdir()
        self.snapshot = self.base/'snapshot.json'
        self.pins = copy.deepcopy(LITERAL_PINS)
        self.rows = []
        for sid, pin in self.pins.items():
            source = self.root/sid/'primary.glb'
            source.parent.mkdir()
            raw = fixture(pin['image'], pin['json_padding'])
            source.write_bytes(raw)
            pin.update(sha256=p.digest(raw), bytes=len(raw))
            self.rows.append(dict(source_id=sid, primary=dict(path=str(source), sha256=pin['sha256'], bytes=pin['bytes']),
                                  local_path='/never-open-local-path', source_photo_local_path='/never-open-photo'))
        self.rows.append(dict(source_id=p.CLOCK, primary=dict(path='/never-open-clock')))
        self.patch_pins = patch.object(p, 'PINS', self.pins)
        self.patch_pins.start()
        self.addCleanup(self.patch_pins.stop)
        self.patch_snapshot = patch.object(p, 'SNAPSHOT_SHA', 'not-yet-pinned')
        self.patch_snapshot.start()
        self.addCleanup(self.patch_snapshot.stop)
        self.refresh_snapshot()

    def refresh_snapshot(self):
        raw = json.dumps(self.rows).encode()
        self.snapshot.write_bytes(raw)
        p.SNAPSHOT_SHA = p.digest(raw)
        self.args = NS(snapshot=self.snapshot, snapshot_sha256=p.SNAPSHOT_SHA, input_root=self.root, output_root=self.output)

    def replace_source(self, raw, index=0):
        row = self.rows[index]
        Path(row['primary']['path']).write_bytes(raw)
        self.pins[row['source_id']].update(sha256=p.digest(raw), bytes=len(raw))
        row['primary'].update(sha256=p.digest(raw), bytes=len(raw))
        self.refresh_snapshot()

    def edit_doc(self, fn, index=0):
        row = self.rows[index]
        parsed = p.parse_glb(Path(row['primary']['path']).read_bytes())
        doc = copy.deepcopy(parsed['doc'])
        fn(doc)
        pin = self.pins[row['source_id']]
        return raw_glb(doc, padding=pin['json_padding'], binary=parsed['binary'][:doc['buffers'][0]['byteLength']])

    def preflight(self):
        return p.preflight(self.args)

    def assert_no_batch(self):
        self.assertFalse((self.output/p.MARKER).exists())

    def test_production_literals_are_exact_without_real_file_access(self):
        self.assertEqual(LITERAL_SNAPSHOT, '6366d6280ee7bc64a96ff26ea8bf9c5e535efdc33f83c2b1a8706d3b8ffe9b6b')
        self.assertEqual(LITERAL_PINS['abo-B07B4SC2KW'],dict(sha256='cd276df0389715e79a8590b65268076f757164bb2e780637eb1a5d6ffdf4d9c3',bytes=2394784,image=2,json_padding=1))
        self.assertEqual(LITERAL_PINS['abo-B07B4Z9BS4'],dict(sha256='be9150d160f2b8505932685abe0e49c6c27f93b63a62a14f2d5e329097d99d30',bytes=1195636,image=3,json_padding=3))

    def test_import_has_no_file_io_or_subprocess(self):
        with patch.object(Path, 'open', side_effect=AssertionError('import I/O')), \
             patch.object(Path, 'mkdir', side_effect=AssertionError('import mutation')), \
             patch.object(subprocess, 'run', side_effect=AssertionError('import execution')):
            load()

    def test_exact_lexical_patch_length_header_bin_images_and_other_tokens(self):
        for row in self.rows[:2]:
            raw = Path(row['primary']['path']).read_bytes()
            pin = self.pins[row['source_id']]
            changed, proof = p.patch_glb(raw, pin)
            src, dst = p.parse_glb(raw), p.parse_glb(changed)
            self.assertEqual(len(raw),len(changed))
            self.assertEqual(changed[:20],raw[:20])
            self.assertEqual(src['chunks'][1], dst['chunks'][1])
            self.assertEqual(src['binary'][-2:],b'\0\0')
            self.assertEqual(src['images'], dst['images'])
            expected = copy.deepcopy(src['doc']);expected['materials'][0]['alphaMode']='BLEND'
            self.assertEqual(dst['doc'],expected)
            for token in (b'1.2300e+02',b'"negativeZero":-0',b'must remain byte-identical'):
                self.assertIn(token,dst['json'])
            self.assertEqual(proof['source_json_padding'],pin['json_padding'])
            self.assertEqual(proof['output_json_padding'],pin['json_padding']-1)
            self.assertTrue(all(proof['structures_unchanged'].values()))
            self.assertTrue(proof['file_length_unchanged'])
            at=src['json'].index(p.OLD)
            self.assertEqual(dst['json'],src['json'][:at]+p.NEW+src['json'][at+len(p.OLD):-1])

    def test_preflight_reads_only_authenticated_primary_path_not_local_photo_clock(self):
        read = p.bounded_read
        opened=[]
        def capture(path,cap=p.MAX_BYTES):
            opened.append(Path(path))
            self.assertNotIn('never-open',str(path))
            return read(path,cap)
        with patch.object(p,'bounded_read',capture):
            plan=self.preflight()
        self.assertEqual({i['source'] for i in plan['items']},{Path(r['primary']['path']) for r in self.rows[:2]})
        self.assertEqual(set(opened),{self.snapshot,HERE/'experiment-glass-alpha.py',*(Path(r['primary']['path']) for r in self.rows[:2])})
        self.assertFalse(self.output.exists())

    def test_missing_duplicate_extra_and_clock_only_fail(self):
        original=copy.deepcopy(self.rows)
        for rows in (original[:1],original+[original[0]],original+[dict(source_id='extra')],original[2:]):
            self.rows=rows;self.refresh_snapshot()
            with self.assertRaisesRegex(ValueError,'EXACT_ID_SET'):
                self.preflight()
            self.assertFalse(self.output.exists())
        self.rows=original[:2];self.refresh_snapshot()
        self.assertEqual(len(self.preflight()['items']),2)

    def test_fixed_snapshot_row_digest_bytes_and_corrupted_source_fail(self):
        args=copy.copy(self.args);args.snapshot_sha256='0'*64
        with self.assertRaisesRegex(ValueError,'FIXED_SNAPSHOT'):
            p.preflight(args)
        self.snapshot.write_bytes(self.snapshot.read_bytes()+b' ')
        with self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
            self.preflight()
        self.refresh_snapshot()
        for key,value in (('sha256','0'*64),('bytes',999)):
            original=self.rows[0]['primary'][key]
            self.rows[0]['primary'][key]=value;self.refresh_snapshot()
            with self.assertRaisesRegex(ValueError,'LITERAL_PRIMARY'):
                self.preflight()
            self.rows[0]['primary'][key]=original;self.refresh_snapshot()
        path=Path(self.rows[0]['primary']['path']);path.write_bytes(path.read_bytes()+b' ')
        with self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
            self.preflight()
        self.assertFalse(self.output.exists())

    def test_material_count_mode_cutoff_factor_and_texture_layout_fail(self):
        mutations=[lambda d:d['materials'].append(copy.deepcopy(d['materials'][0])),
                   lambda d:d['materials'][0].update(alphaMode='BLEND'),
                   lambda d:d['materials'][0].update(alphaCutoff=.1),
                   lambda d:d['materials'][0]['pbrMetallicRoughness'].update(baseColorFactor=[1,1,1,.1]),
                   lambda d:d['materials'][0]['pbrMetallicRoughness']['baseColorTexture'].update(index=1),
                   lambda d:d['textures'][0].update(source=1),
                   lambda d:d['materials'][0]['pbrMetallicRoughness']['baseColorTexture'].update(texCoord=1),
                   lambda d:d['textures'][0].update(extensions={'EXT_texture_webp':{'source':1}}),
                   lambda d:d['meshes'][0]['primitives'][0].update(material=1)]
        raw=Path(self.rows[0]['primary']['path']).read_bytes();parsed=p.parse_glb(raw)
        for mutate in mutations:
            doc=copy.deepcopy(parsed['doc']);mutate(doc)
            candidate=raw_glb(doc,padding=1,binary=parsed['binary'][:doc['buffers'][0]['byteLength']])
            with self.subTest(mutation=mutate), self.assertRaises(ValueError):
                p.patch_glb(candidate,self.pins[self.rows[0]['source_id']])

    def test_effective_default_cutoff_and_explicit_alpha_one_are_allowed(self):
        raw=self.edit_doc(lambda d:(d['materials'][0].pop('alphaCutoff'),d['materials'][0]['pbrMetallicRoughness'].update(baseColorFactor=[1,1,1,1])))
        changed,_=p.patch_glb(raw,self.pins[self.rows[0]['source_id']])
        self.assertEqual(p.parse_glb(changed)['doc']['materials'][0]['alphaMode'],'BLEND')

    def test_missing_padding_unexpected_spacing_and_multiple_tokens_fail(self):
        raw=Path(self.rows[0]['primary']['path']).read_bytes();parsed=p.parse_glb(raw)
        for token in (b'"alphaMode": "MASK"',b'"alphaMode":"MASK","alphaMode":"MASK"',b'"\\u0061lphaMode":"MASK"'):
            chunk=parsed['json'].rstrip(b' ').replace(p.OLD,token)
            chunk+=b' '*(-len(chunk)%4)
            candidate=struct.pack('<III',0x46546c67,2,28+len(chunk)+len(parsed['binary']))+struct.pack('<II',len(chunk),0x4e4f534a)+chunk+parsed['chunks'][1][2]+parsed['binary']
            with self.assertRaises(ValueError):p.patch_glb(candidate,self.pins[self.rows[0]['source_id']])
        for padding in (0,2,3):
            candidate=raw_glb(parsed['doc'],padding=padding,binary=parsed['binary'][:parsed['doc']['buffers'][0]['byteLength']])
            with self.assertRaisesRegex(ValueError,'PADDING'):
                p.patch_glb(candidate,self.pins[self.rows[0]['source_id']])
        doc=copy.deepcopy(parsed['doc']);doc['extras']['other']={'alphaMode':'MASK'}
        with self.assertRaisesRegex(ValueError,'SOLE_EXACT'):
            p.patch_glb(raw_glb(doc,padding=1),self.pins[self.rows[0]['source_id']])

    def test_duplicate_keys_nonfinite_numbers_and_trailing_json_fail(self):
        for raw in (b'{"a":1,"a":2}',b'{"a":NaN}',b'{"a":Infinity}',b'{"a":1e999}',b'{"a":1}{}',b'\xef\xbb\xbf{}'):
            with self.assertRaises((ValueError,UnicodeError)):
                p.strict_json(raw)

    def test_bad_headers_chunks_alignment_lengths_and_trailing_bytes_fail(self):
        raw=Path(self.rows[0]['primary']['path']).read_bytes();src=p.parse_glb(raw)
        variants=[b'',raw+b'\0',b'bad!'+raw[4:],raw[:4]+struct.pack('<I',1)+raw[8:],
                  raw[:12]+struct.pack('<I',len(src['json'])-1)+raw[16:],raw[:-1]]
        unknown=bytearray(raw);struct.pack_into('<I',unknown,16,123);variants.append(bytes(unknown))
        duplicate=bytearray(raw);struct.pack_into('<I',duplicate,src['chunks'][1][1]+4,0x4e4f534a);variants.append(bytes(duplicate))
        extra=raw+struct.pack('<II',4,123)+b'abcd';extra=extra[:8]+struct.pack('<I',len(extra))+extra[12:];variants.append(extra)
        wrong_order=raw[:12]+src['chunks'][1][2]+src['binary']+src['chunks'][0][2]+src['json'];variants.append(wrong_order)
        for candidate in variants:
            with self.subTest(length=len(candidate)),self.assertRaises(ValueError):p.parse_glb(candidate)

    def test_external_buffers_images_and_invalid_ranges_fail(self):
        for mutate in (lambda d:d['buffers'][0].update(uri='https://invalid.example/source.bin'),
                       lambda d:d['images'][0].update(uri='outside.png'),
                       lambda d:d['bufferViews'][0].update(byteLength=10000),
                       lambda d:d['bufferViews'][0].update(buffer=True),
                       lambda d:d['images'][0].update(bufferView=True)):
            raw=self.edit_doc(mutate)
            with self.assertRaises(ValueError):p.parse_glb(raw)

    def test_hard_cap_applies_before_unbounded_read(self):
        source=Path(self.rows[0]['primary']['path'])
        with source.open('wb') as stream:stream.truncate(p.MAX_BYTES+1)
        with self.assertRaisesRegex(ValueError,'INPUT_TOO_LARGE'):self.preflight()
        self.assertFalse(self.output.exists())

    def test_symlinks_unsafe_paths_and_ancestor_overlap_fail(self):
        for value in (Path('relative'),self.base/'x'/'..'/'file',self.base/'bad\nfile'):
            with self.assertRaises(ValueError):p.safe(value,exists=False)
        for target in (self.root,self.root/'new',self.base):
            args=copy.copy(self.args);args.output_root=target
            with self.assertRaises(ValueError):p.preflight(args)
        link=self.output.parent/'linked';link.symlink_to(self.root,target_is_directory=True)
        args=copy.copy(self.args);args.output_root=link/'new'
        with self.assertRaisesRegex(ValueError,'SYMLINK'):p.preflight(args)
        source=Path(self.rows[0]['primary']['path']);raw=source.read_bytes();source.unlink();other=self.base/'copy.glb';other.write_bytes(raw);source.symlink_to(other)
        with self.assertRaisesRegex(ValueError,'SYMLINK'):self.preflight()
        self.assertFalse(self.output.exists())

    def test_all_batch_validation_and_serialization_precede_creation(self):
        second=Path(self.rows[1]['primary']['path']);second.write_bytes(second.read_bytes()+b'bad')
        with self.assertRaises(ValueError):self.preflight()
        self.assertFalse(self.output.exists())

    def test_full_batch_marker_hashes_flags_and_sources_unchanged(self):
        plan=self.preflight();originals={w['path']:w['path'].read_bytes() for w in plan['watched']}
        with patch.object(subprocess,'run',side_effect=AssertionError('no execution')):
            result=p.execute(plan)
        self.assertEqual(result['count'],2)
        marker=p.strict_json((self.output/p.MARKER).read_bytes())
        self.assertEqual(marker['status'],'complete_experiment')
        self.assertEqual(p.digest((self.output/'SUMMARY.json').read_bytes()),marker['summary']['sha256'])
        summary=p.strict_json((self.output/'SUMMARY.json').read_bytes())
        self.assertEqual(summary['excluded'],[dict(source_id=p.CLOCK,disposition='outside_scope',present_in_snapshot=True,opened=False)])
        for item in marker['results']:
            for key in ('glb','receipt'):
                self.assertEqual(p.digest(Path(item[key]['path']).read_bytes()),item[key]['sha256'])
            receipt=p.strict_json(Path(item['receipt']['path']).read_bytes())
            self.assertEqual(receipt['output']['sha256'],item['glb']['sha256'])
            for key,value in p.FLAGS.items():self.assertIs(receipt[key],value)
            self.assertTrue(receipt['pending_gates'])
            self.assertTrue(receipt['proof']['lexical_scope_verified'])
        for obj in (summary,marker,result):
            for key,value in p.FLAGS.items():self.assertIs(obj[key],value)
        for path,raw in originals.items():self.assertEqual(path.read_bytes(),raw)
        self.assertFalse(any(self.output.glob('.completion-*')))
        with self.assertRaisesRegex(ValueError,'EXCLUSIVE'):p.execute(plan)
        with self.assertRaisesRegex(ValueError,'EXCLUSIVE'):self.preflight()

    def test_existing_interrupted_and_complete_roots_cannot_resume(self):
        plan=self.preflight();self.output.mkdir();(self.output/'partial').write_bytes(b'partial')
        with self.assertRaisesRegex(ValueError,'EXCLUSIVE'):p.execute(plan)
        with self.assertRaisesRegex(ValueError,'EXCLUSIVE'):self.preflight()
        self.assert_no_batch()

    def test_r1_source_snapshot_tool_expected_hashes_never_rebase(self):
        plan=self.preflight()
        for watched in plan['watched']:
            # Tool bytes are read-only in this test: simulate a mismatching read,
            # rather than modifying the actual implementation file.
            read=p.bounded_read
            def changed(path,cap=p.MAX_BYTES):
                raw=read(path,cap)
                return raw+b' ' if Path(path)==watched['path'] else raw
            expected=watched['sha256']
            with patch.object(p,'bounded_read',changed),self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
                p.execute(plan)
            self.assertEqual(watched['sha256'],expected)
            self.assertFalse(self.output.exists())

    def test_late_source_change_before_preflight_return_never_becomes_baseline(self):
        original=p.patch_glb;calls=[]
        source=Path(self.rows[0]['primary']['path'])
        def mutate(raw,pin):
            result=original(raw,pin);calls.append(True)
            if len(calls)==2:source.write_bytes(source.read_bytes()+b' ')
            return result
        with patch.object(p,'patch_glb',mutate),self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
            self.preflight()
        self.assertFalse(self.output.exists())

    def test_source_mutation_before_receipts_and_before_marker_prevents_completion(self):
        for phase in ('staged.glb','SUMMARY.json'):
            plan=self.preflight();plan['output']=self.output # paths remain fixed for this attempt
            source=Path(self.rows[0]['primary']['path']);original=source.read_bytes();write=p.write_new
            def mutate(path,raw):
                write(path,raw)
                if path.name==phase:source.write_bytes(original+b'changed')
            with patch.object(p,'write_new',mutate),self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
                p.execute(plan)
            self.assert_no_batch();source.write_bytes(original)
            # Each attempt gets a fresh immutable output tree.
            self.output=self.output.parent/(phase.replace('.','-')+'-next');self.args.output_root=self.output

    def test_written_glb_receipt_and_summary_corruption_prevent_marker(self):
        for kind in ('glb','receipt','summary'):
            plan=self.preflight();write=p.write_new
            target=plan['items'][0]['glb' if kind=='glb' else 'receipt'] if kind!='summary' else self.output/'SUMMARY.json'
            def corrupt(path,raw):
                write(path,raw)
                if path.name.startswith('.completion-'):target.write_bytes(target.read_bytes()+b'changed')
            with patch.object(p,'write_new',corrupt),self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
                p.execute(plan)
            self.assert_no_batch()
            self.assertFalse(any(self.output.glob('.completion-*')))
            self.output=self.output.parent/(kind+'-next');self.args.output_root=self.output

    def test_marker_corruption_is_rejected_before_atomic_link(self):
        plan=self.preflight();write=p.write_new
        def corrupt(path,raw):
            write(path,raw)
            if path.name.startswith('.completion-'):
                path.write_bytes(raw+b'corrupt')
        with patch.object(p,'write_new',corrupt), \
             patch.object(p.os,'link',side_effect=AssertionError('must not publish')), \
             self.assertRaisesRegex(ValueError,'AUTHORITATIVE_HASH'):
            p.execute(plan)
        self.assert_no_batch()

    def test_authenticated_primary_outside_root_is_rejected(self):
        row=self.rows[0]
        outside=self.base/'outside.glb'
        outside.write_bytes(Path(row['primary']['path']).read_bytes())
        row['primary']['path']=str(outside)
        self.refresh_snapshot()
        with self.assertRaisesRegex(ValueError,'SOURCE_ROOT'):
            self.preflight()
        self.assertFalse(self.output.exists())

    def test_cli_failure_is_nonzero_and_never_claims_admission(self):
        argv=['experiment-glass-alpha.py','--snapshot',str(self.snapshot),
              '--snapshot-sha256','0'*64,'--input-root',str(self.root),'--output-root',str(self.output)]
        captured=io.StringIO()
        with patch.object(sys,'argv',argv),contextlib.redirect_stdout(captured):
            self.assertEqual(p.main(),1)
        failure=json.loads(captured.getvalue())
        self.assertEqual(failure['status'],'failed_experiment')
        for key,value in p.FLAGS.items():self.assertIs(failure[key],value)
        self.assertFalse(self.output.exists())

    def test_publication_interruption_and_atomic_marker_exclusivity(self):
        plan=self.preflight()
        with patch.object(p.os,'link',side_effect=OSError('simulated interruption')),self.assertRaises(OSError):p.execute(plan)
        self.assert_no_batch()
        self.assertFalse(any(self.output.glob('.completion-*')))
        with self.assertRaisesRegex(ValueError,'EXCLUSIVE'):p.execute(plan)
        self.output=self.output.parent/'collision';self.args.output_root=self.output;plan=self.preflight()
        original=p.os.link
        def collide(source,target):
            target.write_bytes(b'preexisting marker must survive')
            original(source,target)
        with patch.object(p.os,'link',collide),self.assertRaises(FileExistsError):p.execute(plan)
        self.assertEqual((self.output/p.MARKER).read_bytes(),b'preexisting marker must survive')


if __name__ == '__main__':
    unittest.main()
