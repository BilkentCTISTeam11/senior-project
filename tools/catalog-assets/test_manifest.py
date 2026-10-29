import unittest
from manifest import dimensions, overlay, gate

class Gates(unittest.TestCase):
    def test_dimensions(self):
        for v in (0, float('nan'), float('inf'), -1):
            for axis in ('width', 'depth', 'height'):
                self.assertFalse(dimensions(dict(width=1, depth=1, height=1, **{}) | {axis:v}))
    def test_correction(self):
        old={'name':'door','source_id':'door','v':1}
        new={**old,'v':2}
        self.assertEqual(overlay([old],[new]),[new])
        with self.assertRaises(ValueError): overlay([old],[{'name':'extra','source_id':'x'}])
    def test_legacy_and_latest_failure(self):
        for receipt in (None, {'terminal':True,'status':'validation_failure'}):
            self.assertEqual(gate({'source_id':'a'},receipt,None),(['prepared_unverified' if receipt is None else 'NUMERIC_FAILURE'],False))

class Evidence(unittest.TestCase):
    def test_axis_photo_visual_and_hash_gates(self):
        import tempfile
        from pathlib import Path
        from manifest import digest
        with tempfile.TemporaryDirectory() as d:
            src=Path(d)/'source'; src.write_bytes(b'synthetic')
            photo=Path(d)/'photo'; photo.write_bytes(b'photo')
            photo2=Path(d)/'photo2'; photo2.write_bytes(b'photo2')
            c={'source_id':'a','source_path':str(src),'input_sha256':digest(src),'name':'box','source_kind':'sam',
               'declared_dimensions':dict(width=1,depth=2,height=3),'target_dimensions':dict(width=1,depth=2,height=3),
               'source_dimensions':dict(width=1,depth=2,height=3)}
            for k in ('family_id','variant_id','category_slug','mount','front','origin','unit_evidence','licence','author','source_url','licence_url'): c[k]='evidence'
            c['photos']=[dict(source_id='a',path=str(p),sha256=digest(p),width=800,height=800,author='a',licence='l',source_url='u',licence_url='l',role=role) for p,role in [(photo,'source'),(photo2,'studio')]]
            r=dict(status='numeric_pass',terminal=True,input_sha256=digest(src),primary=dict(path=str(src),sha256=digest(src),stats=dict(size=dict(width=1,depth=2,height=3))))
            visual=dict(decision='pass',primary_sha256=digest(src),reviewer='root')
            self.assertEqual(gate(c,r,visual),([],True))
            for axis in ('width','depth','height'):
                c['target_dimensions'][axis]*=2
                self.assertIn('TARGET_DIMENSIONS_MISMATCH',gate(c,r,visual)[0])
                c['target_dimensions'][axis]/=2
            c['photos'][0]['height']=799
            self.assertIn('PHOTO_SIZE',gate(c,r,visual)[0])
            c['photos'][0]['height']=800
            c['photos'][0]['source_id']='different'
            self.assertIn('PHOTO_PROVENANCE',gate(c,r,visual)[0])
            self.assertIn('needs_visual_review',gate(c,r,None)[0])
            src.write_bytes(b'changed')
            self.assertIn('OUTPUT_HASH',gate(c,r,visual)[0])

    def test_curated_missing_id_report(self):
        import tempfile, subprocess, json
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)
            for name in ('candidates','receipts','visual'): (p/name).write_text('')
            (p/'selection').write_text(json.dumps(dict(source_id='missing',category_slug='chair'))+'\n')
            run=subprocess.run(['python3',str(Path(__file__).with_name('manifest.py')),'--candidates',str(p/'candidates'),'--receipts',str(p/'receipts'),'--visual',str(p/'visual'),'--selection',str(p/'selection'),'--output',str(p/'out')],capture_output=True,text=True)
            self.assertEqual(run.returncode,0,run.stderr)
            report=json.loads((p/'out/report.json').read_text())
            self.assertEqual(report['selected_failures'][0]['source_id'],'missing')
            self.assertEqual(report['category_gaps'],['chair'])
            self.assertEqual(report['shortfall_to_266'],266)

if __name__ == '__main__': unittest.main()
