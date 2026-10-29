"""Synthetic smoke harness checks. Never launches Blender, Docker or a network client."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zlib

HERE=Path(__file__).absolute().parent
spec=importlib.util.spec_from_file_location('smoke05a7c',HERE/'smoke-cv2-05a7c.py')
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def png():
    def chunk(kind,body):
        return struct.pack('>I',len(body))+kind+body+struct.pack('>I',zlib.crc32(kind+body)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',1600,1200,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b'\0'*(1600*3+1)*1200))+chunk(b'IEND',b'')


class SmokeTests(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.base=Path(temporary.name)
        self.tools=self.base/'tools-reviewed-v1';self.tools.mkdir()
        # Read the original pinned helper only; never import it or use real models.
        a=Path(os.environ['KEYIF_A_TOOLS']).absolute()
        self.assertEqual(m.digest((a/'render-evidence.py').read_bytes()),m.HELPER_SHA)
        for name,source in [('render-evidence.py',a/'render-evidence.py'),('render-room-cv2.py',HERE/'render-room-cv2.py')]:
            (self.tools/name).write_bytes(source.read_bytes())
        self.pin=self.repin()
        self.root=self.base/'synthetic-work'
        self.calls=[]
        self.original_mkdtemp=tempfile.mkdtemp

    def repin(self):
        names=sorted(p.name for p in self.tools.iterdir() if p.name!='cv2-05a7-tools.sha256')
        listing=''.join(m.digest((self.tools/name).read_bytes())+'  '+name+'\n' for name in names)
        (self.tools/'cv2-05a7-tools.sha256').write_text(listing)
        return m.digest(listing.encode())

    def mkdir(self,**kwargs):
        self.assertEqual(kwargs,{'prefix':'cv2-05a7c-smoke-','dir':'/tmp'})
        self.root=Path(self.original_mkdtemp(prefix='cv2-05a7c-smoke-',dir='/tmp')).resolve()
        self.addCleanup(shutil.rmtree,self.root,True)
        return str(self.root)

    def execute(self,argv,*,timeout):
        self.calls.append((argv,timeout))
        if argv[1:3]==['image','inspect']:
            return subprocess.CompletedProcess(argv,0,(m.BLENDER+'\n').encode(),b'')
        self.assertEqual(argv[:2],['docker','run'])
        self.assertEqual(timeout,900)
        source=Path(argv[argv.index('--input')+1])
        row=json.loads(source.read_bytes())
        output=Path(argv[argv.index('--output')+1]);output.mkdir()
        (output/'room.png').write_bytes(png())
        scene=dict(source_sha256=row['input_sha256'],scene_kind=row['scene_kind'],model_unchanged=True)
        (output/'scene.json').write_bytes(m.encode(scene))
        receipt=dict(schema_version=1,source_id=row['source_id'],source_path=row['source_path'],source_sha256=row['input_sha256'],
            scene_kind=row['scene_kind'],anchor=row['anchor'],surface_hint=row['surface_hint'],
            renderer_sha256=m.digest((self.tools/'render-room-cv2.py').read_bytes()),
            blender_image='renoda/blender:4.2.3@'+m.BLENDER,licence='CC0-1.0',author='Renoda',
            status='rendered_pending_review',width=1600,height=1200,source_hash_unchanged=True,model_unchanged=True,
            visual_pass=False,import_ready=False,image_path=str(output/'room.png'),image_sha256=m.digest(png()),
            scene_sha256=m.digest(m.encode(scene)))
        (output/'receipt.json').write_bytes(m.encode(receipt))
        return subprocess.CompletedProcess(argv,0,b'Blender synthetic fixture\n',b'')

    def run_smoke(self,execute=None):
        with patch.object(m.tempfile,'mkdtemp',side_effect=self.mkdir),patch.object(m.os,'getuid',return_value=501),patch.object(m.os,'getgid',return_value=20):
            return m.smoke(self.tools,self.pin,execute=execute or self.execute)

    def test_dry_run_no_docker_no_temporary_directory(self):
        with patch.object(m.os,'getuid',return_value=501),patch.object(m.tempfile,'mkdtemp',side_effect=AssertionError('no writes')):
            result=m.smoke(self.tools,self.pin,dry_run=True,execute=lambda *a,**k:self.fail('no docker'))
        self.assertEqual(result['docker_calls'],0)
        self.assertEqual(len(result['cases']),8)
        self.assertFalse(result['visual_pass'])
        self.assertFalse(self.root.exists())

    def test_deterministic_glb_has_bounds_normals_and_twelve_triangles(self):
        raw=m.cube_glb()
        magic,version,length=struct.unpack_from('<4sII',raw)
        self.assertEqual((magic,version,length),(b'glTF',2,len(raw)))
        size,kind=struct.unpack_from('<I4s',raw,12)
        self.assertEqual(kind,b'JSON')
        doc=json.loads(raw[20:20+size])
        self.assertEqual(doc['accessors'][0]['min'],m.BOUNDS['min'])
        self.assertEqual(doc['accessors'][0]['max'],m.BOUNDS['max'])
        self.assertEqual(doc['accessors'][1]['count'],24)
        self.assertEqual(doc['accessors'][2]['count']//3,12)
        self.assertFalse(any('uri' in b for b in doc['buffers']))
        self.assertEqual(hashlib.sha256(raw).hexdigest(),hashlib.sha256(m.cube_glb()).hexdigest())

    def test_all_renderer_scene_kinds_covered_with_real_contract_rows(self):
        renderer_spec=importlib.util.spec_from_file_location('room_smoke_contract',HERE/'render-room-cv2.py')
        renderer=importlib.util.module_from_spec(renderer_spec);renderer_spec.loader.exec_module(renderer)
        expected={renderer.scene_kind(*values) for values in renderer.ITEMS.values()}
        self.assertEqual(set(m.CASES),expected)
        for scene in m.CASES:
            row=renderer.normalize_row(m.row_for(scene,Path('/synthetic/box.glb')))
            self.assertEqual(row['scene_kind'],scene)
            self.assertTrue(row['synthetic'])

    def test_full_mock_run_has_only_owned_three_mounts_and_all_outputs_verified(self):
        result=self.run_smoke()
        self.assertEqual(len(self.calls),9)
        self.assertEqual(len(result['results']),8)
        self.assertEqual(json.loads((self.root/'SMOKE.json').read_bytes()),result)
        for case in result['results']:
            self.assertTrue(case['synthetic'])
            self.assertFalse(case['human_acceptance'])
            self.assertFalse(case['visual_pass'])
        for argv,_ in self.calls[1:]:
            options=argv[:argv.index('--entrypoint')]
            mounts=[options[i+1] for i,x in enumerate(options[:-1]) if x=='--mount']
            self.assertEqual(len(mounts),3)
            self.assertTrue(all(str(self.root) in mount for mount in mounts))
            self.assertNotIn(str(self.tools),str(mounts))
            self.assertEqual(sum(mount.endswith(',readonly') for mount in mounts),2)
            for flag in ['--pull=never','--network=none','--read-only','--cap-drop=ALL','--ipc=none','--memory=2g','--memory-swap=2g','--pids-limit=128','--cpus=2','--security-opt=no-new-privileges']:
                self.assertIn(flag,options)
            self.assertIn('/tmp:rw,noexec,nosuid,nodev,size=256m',options)
            self.assertEqual([options[i+1] for i,x in enumerate(options[:-1]) if x=='--env'],['HOME=/tmp'])
            self.assertIn('--disable-autoexec',argv)
            self.assertIn('--python-exit-code',argv)
            self.assertIn(m.BLENDER,argv)
        self.assertEqual({p.name for p in (self.root/'tools').iterdir()},set(m.SUBSET))

    def test_bad_pins_extra_file_symlink_and_root_rejected_before_docker(self):
        for pin in ['REPLACE_SHA','a'*63,'0'*64]:
            with self.assertRaisesRegex(ValueError,'pin|hash'):
                m.smoke(self.tools,pin,dry_run=True)
        (self.tools/'extra.py').write_text('pass')
        with self.assertRaisesRegex(ValueError,'file_set'):
            m.smoke(self.tools,self.pin,dry_run=True)
        (self.tools/'extra.py').unlink()
        helper=self.tools/'render-evidence.py';raw=helper.read_bytes();helper.unlink()
        target=self.base/'helper.py';target.write_bytes(raw);helper.symlink_to(target)
        with self.assertRaisesRegex(ValueError,'symlink'):
            m.smoke(self.tools,self.pin,dry_run=True)
        helper.unlink();helper.write_bytes(raw)
        with patch.object(m.os,'getuid',return_value=0),self.assertRaisesRegex(ValueError,'root_uid'):
            m.smoke(self.tools,self.pin,dry_run=True)
        self.assertFalse(self.root.exists())

    def test_mount_source_symlink_escape_is_rejected_without_execution(self):
        self.root.mkdir()
        (self.root/'tools').symlink_to(self.tools,target_is_directory=True)
        (self.root/'inputs').mkdir()
        (self.root/'out').mkdir()
        with patch.object(m.os,'getuid',return_value=501),self.assertRaisesRegex(ValueError,'symlink'):
            m.command(self.root,'tv_unit','cv2-05a7c-smoke-owned')
        outside=self.base/'outside';outside.mkdir()
        with self.assertRaisesRegex(ValueError,'mount_outside_owned_smoke'):
            m.confined(outside,self.root)
        self.assertEqual(self.calls,[])

    def test_wrong_image_stops_before_any_render(self):
        def wrong(argv,*,timeout):
            self.calls.append(argv)
            return subprocess.CompletedProcess(argv,0,b'sha256:wrong\n',b'')
        with self.assertRaisesRegex(ValueError,'blender_image_pin'):
            self.run_smoke(wrong)
        self.assertEqual(len(self.calls),1)
        self.assertTrue((self.root/'FAILED.json').is_file())

    def test_timeout_and_failure_cleanup_only_named_owned_container(self):
        for kind in ['timeout','failure']:
            with self.subTest(kind=kind):
                if self.root.exists():
                    shutil.rmtree(self.root)
                self.calls=[]
                def fail(argv,*,timeout):
                    if argv[1:3]==['image','inspect']:return self.execute(argv,timeout=timeout)
                    self.calls.append((argv,timeout))
                    if argv[1]=='run':
                        if kind=='timeout':raise subprocess.TimeoutExpired(argv,timeout)
                        raise subprocess.CalledProcessError(1,argv,stderr=b'LAST_RENDER_ERROR')
                    return subprocess.CompletedProcess(argv,0,b'',b'')
                with self.assertRaisesRegex(ValueError,'smoke_failed'):
                    self.run_smoke(fail)
                run=self.calls[1][0]
                name=run[run.index('--name')+1]
                self.assertTrue(name.startswith('cv2-05a7c-smoke-'))
                self.assertEqual([call[0] for call in self.calls[-2:]],[['docker','stop','--time','5',name],['docker','kill',name]])
                failure=json.loads((self.root/'FAILED.json').read_bytes())
                self.assertFalse(failure['visual_pass'])
                if kind=='failure':self.assertEqual(failure['stderr_tail'],'LAST_RENDER_ERROR')

    def test_keyboard_interrupt_stops_and_kills_named_container_writes_failed_and_reraises(self):
        def interrupt(argv,*,timeout):
            if argv[1:3]==['image','inspect']:return self.execute(argv,timeout=timeout)
            self.calls.append((argv,timeout))
            if argv[1]=='run':raise KeyboardInterrupt()
            return subprocess.CompletedProcess(argv,0,b'',b'')
        with self.assertRaises(KeyboardInterrupt):
            self.run_smoke(interrupt)
        run=self.calls[1][0]
        name=run[run.index('--name')+1]
        self.assertEqual([call[0] for call in self.calls[-2:]],[['docker','stop','--time','5',name],['docker','kill',name]])
        failure=json.loads((self.root/'FAILED.json').read_bytes())
        self.assertEqual(failure['status'],'failed')
        self.assertEqual(failure['reason'],'KeyboardInterrupt')
        self.assertFalse(failure['visual_pass'])

    def test_receipt_png_scene_source_and_tool_tampering_rejected(self):
        for mode in ['receipt','png','scene','source','tools']:
            with self.subTest(mode=mode):
                if self.root.exists():
                    shutil.rmtree(self.root)
                def tamper(argv,*,timeout):
                    result=self.execute(argv,timeout=timeout)
                    if argv[1]=='run':
                        target=Path(argv[argv.index('--output')+1])
                        if mode=='receipt':
                            q=json.loads((target/'receipt.json').read_bytes());q['model_unchanged']=False;(target/'receipt.json').write_bytes(m.encode(q))
                        elif mode=='png':(target/'room.png').write_bytes(b'bad')
                        elif mode=='scene':(target/'scene.json').write_bytes(b'{}')
                        elif mode=='source':(self.root/'inputs/box.glb').write_bytes(b'changed')
                        else:(self.root/'tools/render-room-cv2.py').write_bytes(b'changed')
                    return result
                with self.assertRaisesRegex(ValueError,'smoke_failed'):
                    self.run_smoke(tamper)
                self.assertFalse((self.root/'SMOKE.json').exists())

    def test_receipt_boolean_numbers_and_boolean_schema_version_are_rejected(self):
        for field,value in [('model_unchanged',1),('source_hash_unchanged',1),
                            ('visual_pass',0),('import_ready',0),('surface_hint',1),
                            ('schema_version',True)]:
            with self.subTest(field=field):
                def tamper(argv,*,timeout):
                    result=self.execute(argv,timeout=timeout)
                    if argv[1]=='run':
                        target=Path(argv[argv.index('--output')+1])
                        q=json.loads((target/'receipt.json').read_bytes())
                        # The first case is bath_counter, with an expected true surface hint.
                        q[field]=value
                        (target/'receipt.json').write_bytes(m.encode(q))
                    return result
                with self.assertRaisesRegex(ValueError,'renderer_receipt_'+field):
                    self.run_smoke(tamper)
                self.assertFalse((self.root/'SMOKE.json').exists())

    def test_png_decode_rejects_bad_crc_and_truncated_payload(self):
        self.assertEqual(m.png_size(png()),(1600,1200))
        for raw in [png()[:-1],png()[:20]+b'X'+png()[21:],b'not png']:
            with self.assertRaises(ValueError):m.png_size(raw)

    def test_bounded_local_executor_caps_output_timeout_and_stderr(self):
        with self.assertRaisesRegex(ValueError,'container_output_limit'):
            m.bounded_execute([sys.executable,'-I','-B','-c',"import sys;sys.stdout.write('x'*1100000)"],timeout=5)
        with self.assertRaises(subprocess.TimeoutExpired):
            m.bounded_execute([sys.executable,'-I','-B','-c','import time;time.sleep(1)'],timeout=.02)
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            m.bounded_execute([sys.executable,'-I','-B','-c',"import sys;sys.stderr.write('LOCAL_ERROR');sys.exit(3)"],timeout=5)
        self.assertEqual(caught.exception.stderr,b'LOCAL_ERROR')

    def test_cli_dry_run_and_pin_errors_are_json(self):
        stream=io.StringIO()
        with patch.object(m.os,'getuid',return_value=501),contextlib.redirect_stdout(stream):
            self.assertEqual(m.main(['--tools-dir',str(self.tools),'--tools-list-sha256',self.pin,'--dry-run']),0)
        self.assertTrue(json.loads(stream.getvalue())['dry_run'])
        stream=io.StringIO()
        with contextlib.redirect_stderr(stream):
            self.assertEqual(m.main(['--tools-dir',str(self.tools),'--tools-list-sha256','REPLACE_SHA','--dry-run']),1)
        self.assertFalse(json.loads(stream.getvalue())['success'])


if __name__=='__main__':unittest.main(verbosity=2)
