"""A05c synthetic pixels/GLBs and captured commands only; no Docker/server jobs."""
import copy
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

import cv2
import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE/file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


c = load('clock05c', 'clock-brand-texture.py')
r = load('runner05c', 'run-a05c.py')


def pack(doc, binary):
    text=json.dumps(doc,separators=(',',':')).encode();text+=b' '*(-len(text)%4)
    binary+=b'\0'*(-len(binary)%4)
    return struct.pack('<IIIII',0x46546c67,2,28+len(text)+len(binary),len(text),0x4e4f534a)+text+struct.pack('<II',len(binary),0x004e4942)+binary


def synthetic_source():
    yy,xx=np.indices((2048,2048));a=np.empty((2048,2048,3),dtype=np.uint8)
    a[:,:,0]=190+(yy%5)*3;a[:,:,1]=75+(yy%5)*2;a[:,:,2]=25+(yy%5)
    a[385:,:]=[170,45,35]  # Band edge below the approved glyph region.
    a[330:375,896:900]=[245,240,235];a[352:377,943:1080:12]=[245,240,235]
    mr=np.full_like(a,[254,77,0])
    images=[c.encode_image(mr,'WEBP'),c.encode_image(a,'WEBP')]
    binary=b'GEOMETRY'+images[0]
    view0=dict(buffer=0,byteOffset=8,byteLength=len(images[0]))
    view1=dict(buffer=0,byteOffset=len(binary),byteLength=len(images[1]));binary+=images[1]
    doc=dict(asset=dict(version='2.0',generator='synthetic-clock'),buffers=[dict(byteLength=len(binary))],
             bufferViews=[view0,view1,dict(buffer=0,byteOffset=0,byteLength=8)],
             images=[dict(name='MR',mimeType='image/webp',bufferView=0),dict(name='base',mimeType='image/webp',bufferView=1)],
             textures=[dict(extensions={'EXT_texture_webp':dict(source=1)}),dict(extensions={'EXT_texture_webp':dict(source=0)})],
             materials=[dict(pbrMetallicRoughness=dict(baseColorTexture=dict(index=0),metallicRoughnessTexture=dict(index=1)))],
             meshes=[dict(primitives=[dict(attributes=dict(POSITION=0),material=0)])],accessors=[dict(bufferView=2)],nodes=[dict(mesh=0)])
    return pack(doc,binary),images


def repack_python(raw,new_image):
    doc,binary=c.glb(raw);doc=copy.deepcopy(doc);binary=bytearray(binary)
    view=doc['bufferViews'][doc['images'][1]['bufferView']]
    binary[view['byteOffset']:view['byteOffset']+view['byteLength']]=bytes(view['byteLength'])
    binary+=b'\0'*(-len(binary)%4);view.update(byteOffset=len(binary),byteLength=len(new_image));binary+=new_image
    doc['buffers'][0]['byteLength']=len(binary)
    return pack(doc,bytes(binary))


class MaskTests(unittest.TestCase):
    def pixels(self):
        yy,xx=np.indices((60,100));a=np.zeros((60,100,3),np.uint8)
        a[:,:,0]=180+(yy%4)*5;a[:,:,1]=70+(yy%4)*3;a[:,:,2]=20
        a[40:]=[150,30,20]
        a[18:36,30:34]=[245,240,235];a[21:25,42:65]=[240,235,230]
        return a

    def test_only_glyph_mask_dilation_and_saved_outside_pixels_exact(self):
        a=self.pixels();mask,details=c.glyph_mask(a,[20,15,75,40],[10,5,85,50])
        self.assertGreater(details['mask_pixels'],details['core_pixels'])
        self.assertLess(details['mask_pixels'],55*25)
        b=c.helpers().inpaint(a,mask)
        self.assertTrue(np.array_equal(a[~mask],b[~mask]))
        self.assertTrue(np.array_equal(a[40:],b[40:]))
        saved=c.encode_image(b,'WEBP');import io
        decoded=np.array(Image.open(io.BytesIO(saved)))
        diff=c.helpers().mask_diff(a,decoded,mask)
        self.assertEqual(diff['outside_changed_pixels'],0)
        self.assertEqual(diff['outside_source_sha256'],diff['outside_output_sha256'])
        self.assertGreater(diff['inside_changed_pixels'],0)

    def test_crossing_and_disconnected_glyph_outside_approval_stop_before_clipping(self):
        for y,x in ((14,30),(25,19),(39,75),(40,50)):
            a=self.pixels();a[y,x]=[245,245,245]
            with self.subTest(pixel=(y,x)),self.assertRaisesRegex(ValueError,'GLYPH_OUTSIDE_APPROVED_RECTANGLE'):
                c.glyph_mask(a,[20,15,75,40],[10,5,85,50])

    def test_empty_and_invalid_mask_contracts(self):
        a=np.full((60,100,3),[190,70,25],np.uint8)
        with self.assertRaisesRegex(ValueError,'NO_GLYPH'):c.glyph_mask(a,[20,15,75,40],[10,5,85,50])
        with self.assertRaises(ValueError):c.glyph_mask(a,[20,15,75,40],[25,15,75,40])
        with self.assertRaises(ValueError):c.glyph_mask(a.astype(float),[20,15,75,40],[10,5,85,50])

    def test_literal_approved_bounds_and_pins(self):
        self.assertEqual(c.RECT,[886,318,1092,385])
        self.assertEqual(c.GLB_SHA,'c74a4381f7cae9af3ed3866739f92997c8842eb9d6e362c4e769df365708d8f4')
        self.assertEqual(c.IMAGE_SHA[1],'99c61baa6a67befa76da692d2de4a5ef962c4efd0fc321f138f4ba5966dd73bf')


class PreparedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw,cls.images=synthetic_source()

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='a05c-synthetic-',dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();self.source=self.base/'source'/'primary.glb';self.source.parent.mkdir();self.source.write_bytes(self.raw)
        for obj,key,value in ((c,'GLB_SHA',c.sha(self.raw)),(c,'IMAGE_SHA',tuple(c.sha(i) for i in self.images)),(r,'SOURCE_SHA',c.sha(self.raw))):
            p=patch.object(obj,key,value);p.start();self.addCleanup(p.stop)

    def test_staged_lossless_webp_mask_and_final_embedded_diff(self):
        prepared=c.prepare(self.raw);root=self.base/'textures';report=c.stage(self.source,root,prepared)
        self.assertEqual((root/'edited/image-0.webp').read_bytes(),self.images[0])
        final=self.base/'final.glb';final.write_bytes(repack_python(self.raw,prepared['edited_images'][1]))
        proof=c.verify_final(self.source,final,root)
        self.assertEqual(proof['embedded_masked_diff']['outside_changed_pixels'],0)
        self.assertEqual(proof['outer_rectangle_diff']['outside_changed_pixels'],0)
        self.assertEqual(proof['mask_pixels'],report['images'][1]['mask_pixels'])
        self.assertTrue(proof['raw_json_pass'] and proof['physical_bin_prefix_pass'])
        self.assertEqual(proof['modification'],'brand mark removed from texture')
        with self.assertRaises(ValueError):c.stage(self.source,root,prepared)
        # A geometry-only tamper must fail independent final readback.
        doc,binary=c.glb(final.read_bytes());binary=bytearray(binary);binary[0]^=1;final.write_bytes(pack(doc,bytes(binary)))
        with self.assertRaisesRegex(ValueError,'FINAL_RAW_JSON_BIN_PREFIX'):c.verify_final(self.source,final,root)

    def test_crossing_glyph_fails_before_output_creation(self):
        prepared=c.prepare(self.raw)
        def outside(*args,**kwargs):raise ValueError('GLYPH_OUTSIDE_APPROVED_RECTANGLE')
        with patch.object(c,'glyph_mask',outside),self.assertRaisesRegex(ValueError,'GLYPH_OUTSIDE'):
            c.stage(self.source,self.base/'forbidden')
        self.assertFalse((self.base/'forbidden').exists())
        self.assertEqual(self.source.read_bytes(),self.raw)

    def test_source_pin_mutation_and_symlinks_refuse(self):
        prepared=c.prepare(self.raw);self.source.write_bytes(self.raw+b'changed')
        with self.assertRaisesRegex(ValueError,'CLOCK_GLB_PIN'):c.stage(self.source,self.base/'textures',prepared)
        self.assertFalse((self.base/'textures').exists())
        link=self.base/'link';link.symlink_to(self.source)
        with self.assertRaisesRegex(ValueError,'SYMLINK'):c.stage(link,self.base/'textures')

    def test_mask_and_unchanged_map_tamper_refuse(self):
        prepared=c.prepare(self.raw);root=self.base/'textures';c.stage(self.source,root,prepared)
        final=self.base/'final.glb';final.write_bytes(repack_python(self.raw,prepared['edited_images'][1]))
        mask=root/'object-mask.png';mask.write_bytes(mask.read_bytes()+b'bad')
        with self.assertRaisesRegex(ValueError,'FINAL_MASK_CHAIN'):c.verify_final(self.source,final,root)

    def test_wrapper_reviewed_hashes_and_readonly_bounded_commands(self):
        for name,expected in r.TOOL_SHA.items():
            self.assertEqual(c.sha((HERE/name).read_bytes()),expected,name)
        plan=self.plan();captured=[]
        def failure(args,name,log):
            captured.append(args)
            raise RuntimeError('mock stop before Docker')
        with self.assertRaisesRegex(RuntimeError,'mock stop'):r.run(plan,execute=failure)
        args=captured[0]
        for value in ('--pull=never','--network=none','--read-only','--cpus=2','--memory=2g','--pids-limit=128','/tmp:rw,size=256m'):
            self.assertIn(value,args)
        mounts=[args[i+1] for i,x in enumerate(args) if x=='--mount']
        self.assertEqual(sum(not m.endswith(',readonly') for m in mounts),1)
        self.assertIn(str(plan['paths']['edit']),next(m for m in mounts if not m.endswith(',readonly')))
        self.assertFalse((plan['paths']['render']/'SUMMARY.json').exists())

    def test_wrapper_preflight_pins_and_changed_source_fail_before_creation(self):
        e3=self.base/'reviewed-e3';e3.mkdir()
        a01=self.base/'reviewed-a01';a01.mkdir()
        for name in r.E3_SHA:(e3/name).write_bytes((HERE/name).read_bytes())
        (a01/'prepare.mjs').write_bytes((HERE/'prepare.mjs').read_bytes())
        runtime=dict(imageId=r.WORKER,workerModule=r.MODULE,workerSha256=r.WORKER_SHA,exports=[])
        runtime_raw=json.dumps(runtime).encode();(e3/'keyif-a01-runtime.json').write_bytes(runtime_raw)
        v1_sentinels=[]
        for key in ('textures','inputs','edit','inspection','decode','render','qa'):
            old=self.base/(key+'-v1');old.mkdir();sentinel=old/'keep.txt';sentinel.write_bytes(b'v1 immutable')
            v1_sentinels.append(sentinel)
        original_load=r.load
        def use_synthetic_clock(name,path):
            return c if name=='a05c_clock' else original_load(name,path)
        with patch.object(r,'RUNTIME_SHA',c.sha(runtime_raw)),patch.object(r,'load',use_synthetic_clock):
            plan=r.preflight(base=self.base,tools=HERE,source=self.source,a01=a01,e3=e3)
        self.assertEqual(r.ATTEMPT_LABEL,'v2')
        self.assertTrue(all(path.name.endswith('-v2') for path in plan['paths'].values()))
        self.assertTrue(all(path.read_bytes()==b'v1 immutable' for path in v1_sentinels))
        self.assertEqual(plan['pins'][self.source],c.GLB_SHA)
        self.assertTrue(all(not path.exists() for path in plan['paths'].values()))
        self.source.write_bytes(self.raw+b'changed')
        with self.assertRaisesRegex(ValueError,'ORIGINAL_OR_TOOL_CHANGED'):
            r.run(plan,execute=lambda *args: self.fail('must not run'))
        self.assertTrue(all(not path.exists() for path in plan['paths'].values()))
        self.assertEqual(plan['pins'][self.source],c.GLB_SHA)

    def test_wrong_hardcoded_helper_pin_refuses_before_any_output(self):
        pins=dict(r.TOOL_SHA);pins['clock-brand-texture.py']='0'*64
        with patch.object(r,'TOOL_SHA',pins),self.assertRaisesRegex(ValueError,'PIN_MISMATCH'):
            r.preflight(base=self.base,tools=HERE,source=self.source,a01=self.base/'absent',e3=self.base/'absent')
        self.assertFalse((self.base/('textures-'+r.ATTEMPT_LABEL)).exists())

    def plan(self):
        paths={key:self.base/(key+'-'+r.ATTEMPT_LABEL) for key in ('textures','inputs','edit','inspection','decode','render','qa')}
        runtime=dict(imageId=r.WORKER,workerModule=r.MODULE,workerSha256=r.WORKER_SHA,exports=[])
        return dict(base=self.base,tools=HERE,source=self.source,a01=self.base/'a01',e3=self.base/'e3',paths=paths,
                    clock=c,prepared=c.prepare(self.raw),pin=runtime,pins={self.source:c.GLB_SHA})

    def test_wrapper_direct_render_without_meshopt(self):
        self.exercise_wrapper(meshopt=False)

    def test_wrapper_decode_then_render_when_final_extensions_used_has_meshopt(self):
        self.exercise_wrapper(meshopt=True)

    def exercise_wrapper(self, meshopt):
        if meshopt:
            doc,binary=c.glb(self.raw)
            doc['extensionsUsed']=['EXT_meshopt_compression']
            self.raw=pack(doc,binary)
            self.source.write_bytes(self.raw)
            for obj,key in ((c,'GLB_SHA'),(r,'SOURCE_SHA')):
                p=patch.object(obj,key,c.sha(self.raw));p.start();self.addCleanup(p.stop)
        plan=self.plan();jobs=[]
        def write(path,value):path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(value))
        def fake(args,name,log):
            jobs.append((name,args))
            paths=plan['paths']
            if name=='keyif-a05c-edit':
                final=paths['edit']/c.SID/'primary.glb';final.parent.mkdir()
                final.write_bytes(repack_python(self.raw,plan['prepared']['edited_images'][1]))
                config=json.loads((paths['inputs']/'edit.json').read_text())
                write(final.parent/'receipt.json',dict(source_id=c.SID,terminal=True,source=dict(sha256=c.GLB_SHA),
                    output=dict(path=str(final),sha256=c.sha(final.read_bytes())),**config['receipt_metadata'],
                    import_ready=False,visual_pass=False,raw_comparison=dict(pass_=True),typed_data={'pass':True},images=config['images']))
                receipt=json.loads((final.parent/'receipt.json').read_text());receipt['raw_comparison']={'pass':True};write(final.parent/'receipt.json',receipt)
            elif name=='keyif-a05c-repair':
                self.assertEqual(args[args.index('--mode')+1],'repair')
                row=json.loads((paths['inputs']/'repair.jsonl').read_text());source=Path(row['source_path'])
                final=paths['inspection']/'run-01'/c.SID/'primary.glb';final.parent.mkdir(parents=True);final.write_bytes(source.read_bytes())
                mobile=final.parent/'mobile.glb';mobile.write_bytes(b'synthetic-mobile')
                receipt=dict(source_id=c.SID,status='numeric_pass',terminal=True,recipe='preserve',mode='repair',runtime=plan['pin'],
                    tool_sha256=r.PREPARE_SHA,metadata=row,input_sha256=row['input_sha256'],import_ready=False,
                    primary=dict(path=str(final),sha256=c.sha(final.read_bytes()),errors=[],stats=dict(triangleCount=1,bounds=dict(min=[0,0,0],max=[1,1,1]))),
                    mobile=dict(path=str(mobile),sha256=c.sha(mobile.read_bytes()),errors=[]))
                write(final.parent/'receipt.json',receipt)
                (final.parent.parent/'results.jsonl').write_text(json.dumps(receipt)+'\n')
            elif name=='keyif-a05c-decode':
                write(paths['decode']/c.SID/'receipt.json',dict(terminal=True,source_id=c.SID))
            elif name=='keyif-a05c-render':
                cfg=json.loads((paths['inputs']/'render.json').read_text());views=[]
                self.assertEqual('decoder_receipt' in cfg,meshopt)
                self.assertEqual(cfg['source_path'],str(paths['inspection']/'run-01'/c.SID/'primary.glb'))
                mounts=[args[i+1] for i,x in enumerate(args) if x=='--mount']
                self.assertEqual(any(str(paths['decode']) in m for m in mounts),meshopt)
                if meshopt:
                    dr=paths['decode']/c.SID/'receipt.json'
                    self.assertEqual(cfg['decoder_receipt'],dict(path=str(dr),sha256=c.sha(dr.read_bytes())))
                else:
                    self.assertFalse((paths['inputs']/'decode.json').exists())
                    self.assertFalse((paths['decode']/c.SID/'receipt.json').exists())
                for i in range(3):
                    image=paths['render']/c.SID/f'view-{i}.png';image.parent.mkdir(parents=True,exist_ok=True)
                    Image.new('RGB',(1000,1000),(100+i,100,100)).save(image)
                    views.append(dict(path=str(image),sha256=c.sha(image.read_bytes())))
                write(paths['render']/c.SID/'receipt.json',dict(source_id=c.SID,terminal=True,status='evidence_only',source=dict(sha256=cfg['input_sha256']),views=views))
            else:raise AssertionError(name)
        summary=r.run(plan,execute=fake)
        self.assertTrue(summary['success']);self.assertIs(summary['import_ready'],False);self.assertEqual(summary['mobile_built'],1)
        expected=['keyif-a05c-edit','keyif-a05c-repair']+(['keyif-a05c-decode'] if meshopt else [])+['keyif-a05c-render']
        self.assertEqual([n for n,a in jobs],expected)
        qa=json.loads((plan['paths']['qa']/('qa-sheet-'+r.ATTEMPT_LABEL+'.json')).read_text())
        self.assertEqual((qa['crop_scale'],qa['render_views']),(4,3))
        self.assertEqual(self.source.read_bytes(),self.raw)
        manifest=json.loads((plan['paths']['render']/('final-manifest-'+r.ATTEMPT_LABEL+'.jsonl')).read_text())
        self.assertEqual(manifest['licence'],'CC BY 4.0');self.assertEqual(manifest['author'],'Amazon.com')
        self.assertEqual(manifest['rectangle'],c.RECT)
        with self.assertRaises(ValueError):r.run(plan,execute=fake)


if __name__=='__main__':unittest.main()
