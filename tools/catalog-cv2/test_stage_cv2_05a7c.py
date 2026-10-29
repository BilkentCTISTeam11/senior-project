"""Owned synthetic home/git-archive fixture tests. No server, DB, network or real assets."""
import argparse
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
SPEC = importlib.util.spec_from_file_location('stage05a7c', HERE / 'stage-cv2-05a7c.py')
s = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(s)


class StagingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name); self.catalog = self.home / 'catalog-assets'; self.catalog.mkdir()
        self.commit = 'a' * 40
        self.original_pins = dict(s.A_TOOLS)
        runtime = s.encode(dict(imageId=s.WORKER_IMAGE, workerModule='/app/worker/dist/glb.js', workerSha256=s.WORKER_SHA))
        self.a_bytes = {name: runtime if name == 'keyif-a01-runtime.json' else ('synthetic ' + name).encode() for name in s.A_TOOLS}
        self.a_pins = {name: (s.digest(raw), self.original_pins[name][1]) for name, raw in self.a_bytes.items()}
        self.patcher = patch.object(s, 'A_TOOLS', self.a_pins); self.patcher.start(); self.addCleanup(self.patcher.stop)
        for name, raw in self.a_bytes.items():
            file = self.catalog / self.a_pins[name][1] / name
            file.parent.mkdir(parents=True, exist_ok=True); file.write_bytes(raw)
        self.members = {path: ('committed ' + name).encode() for name, path in s.B_PATHS.items()}
        self.pins = {name: s.digest(self.members[path]) for name, path in s.B_PATHS.items()}
        self.pins.update({name: sha for name, (sha, _) in self.a_pins.items()})
        self.members[s.LIST_PATH] = ''.join(sha + '  ' + name + '\n' for name, sha in sorted(self.pins.items())).encode()
        self.archive = self.home / 'tools.tar'; self.write_archive()
        self.args = argparse.Namespace(helper_sha256=s.digest((HERE/'stage-cv2-05a7c.py').read_bytes()),
            archive=self.archive, archive_sha256=s.digest(self.archive.read_bytes()),
            tools_list_sha256=s.digest(self.members[s.LIST_PATH]), commit=self.commit, dry_run=False, home=None)
        self.identity = dict(name='ulas', uid=1000, home=self.home)

    def write_archive(self, extra=None, overrides=None, pax=None):
        with tarfile.open(self.archive, 'w', format=tarfile.PAX_FORMAT, pax_headers=pax or {'comment':self.commit}) as archive:
            for name, raw in self.members.items():
                info = tarfile.TarInfo(name); info.size = len(raw); info.mode = 0o644
                archive.addfile(info, io.BytesIO(raw))
            if extra:
                name, kind = extra
                info = tarfile.TarInfo(name); info.mode = 0o644
                if kind == 'link': info.type = tarfile.SYMTYPE; info.linkname = '/etc/passwd'
                elif kind == 'hardlink': info.type = tarfile.LNKTYPE; info.linkname = s.LIST_PATH
                elif kind == 'fifo': info.type = tarfile.FIFOTYPE
                archive.addfile(info, io.BytesIO(b''))
            for name, raw in (overrides or {}).items():
                info = tarfile.TarInfo(name);info.size=len(raw);info.mode=0o644;archive.addfile(info,io.BytesIO(raw))

    def snapshot(self):
        return {str(p.relative_to(self.home)):(p.stat().st_mode, p.read_bytes()) for p in self.home.rglob('*') if p.is_file() and not p.is_symlink()}

    def test_stage_then_read_only_idempotence_preserves_later_controls_and_stages(self):
        result = s.stage(self.args, self.identity)
        self.assertFalse(result['idempotent']); self.assertFalse(result['receipt']['real_stages_started'])
        base = self.catalog/s.BASE_NAME
        self.assertEqual(len(list((base/'tools-reviewed-v1').iterdir())),15)
        self.assertEqual(len(list((base/'control-v1').iterdir())),5)
        (base/'control-v1/g1-decisions.json').write_bytes(b'owner decision')
        (base/'scale-v1').mkdir(); (base/'scale-v1/real-stage-not-read').write_bytes(b'untouched')
        before=self.snapshot(); again=s.stage(self.args,self.identity)
        self.assertTrue(again['idempotent']);self.assertEqual(self.snapshot(),before)
        self.assertFalse((base/'a01-pre-v1').exists())
        proof=(base/'control-v1/HASHES.git').read_text()
        self.assertIn('tools/catalog-cv2/render-room-cv2.py',proof)

    def test_nonempty_partial_or_mismatch_refuses_without_repair(self):
        base=self.catalog/s.BASE_NAME;base.mkdir();(base/'unrelated').write_bytes(b'preserve')
        before=self.snapshot()
        with self.assertRaises(ValueError):s.stage(self.args,self.identity)
        self.assertEqual(before,self.snapshot())
        (base/'unrelated').unlink();base.rmdir();s.stage(self.args,self.identity)
        changed=base/'control-v1/CV2-05a6-sam-equivalents.json';changed.write_bytes(b'changed')
        before=self.snapshot()
        with self.assertRaisesRegex(ValueError,'stage_content_mismatch'):s.stage(self.args,self.identity)
        self.assertEqual(before,self.snapshot())

    def test_later_control_nonregular_entries_refuse_without_following_or_modifying(self):
        s.stage(self.args,self.identity)
        control=self.catalog/s.BASE_NAME/'control-v1'
        extra=control/'later-entry'
        for kind in ('symlink','directory','fifo'):
            if kind=='symlink':extra.symlink_to(self.archive)
            elif kind=='directory':extra.mkdir()
            else:os.mkfifo(extra)
            before={path.name:path.lstat().st_mode for path in control.iterdir()}
            with self.assertRaisesRegex(ValueError,'stage_control_nonregular'):s.stage(self.args,self.identity)
            self.assertEqual(before,{path.name:path.lstat().st_mode for path in control.iterdir()})
            if kind=='directory':extra.rmdir()
            else:extra.unlink()

    def test_empty_base_can_be_published(self):
        (self.catalog/s.BASE_NAME).mkdir()
        self.assertTrue(s.stage(self.args,self.identity)['success'])

    def test_dry_run_uses_synthetic_home_without_writes_or_identity_bypass_on_apply(self):
        self.args.dry_run=True;self.args.home=self.home
        before=self.snapshot();result=s.stage(self.args,dict(name='local-tester',uid=999,home=self.home))
        self.assertTrue(result['dry_run']);self.assertEqual(before,self.snapshot())
        self.args.dry_run=False
        with self.assertRaisesRegex(ValueError,'owner_ulas_nonroot_required'):s.stage(self.args,dict(name='local-tester',uid=999,home=self.home))
        with self.assertRaisesRegex(ValueError,'owner_ulas_nonroot_required'):s.stage(self.args,dict(name='ulas',uid=0,home=self.home))
        with self.assertRaisesRegex(ValueError,'home_override_dry_run_only'):s.stage(self.args,self.identity)

    def test_bad_archive_list_helper_commit_and_a_hash_refuse_before_publish(self):
        for key,value,reason in [('archive_sha256','0'*64,'archive_hash'),('tools_list_sha256','0'*64,'tools_list_hash'),('helper_sha256','0'*64,'stage_helper_hash'),('commit','b'*40,'commit_provenance')]:
            with self.subTest(key=key), patch.object(self.args,key,value):
                with self.assertRaisesRegex(ValueError,reason):s.stage(self.args,self.identity)
                self.assertFalse((self.catalog/s.BASE_NAME).exists())
        name='fit-nominal.mjs';source=self.catalog/self.a_pins[name][1]/name;source.write_bytes(b'wrong-e1')
        with self.assertRaisesRegex(ValueError,'a_tool_hash_mismatch:fit-nominal'):s.stage(self.args,self.identity)
        self.assertFalse((self.catalog/s.BASE_NAME).exists())

    def test_runtime_semantics_are_verified_after_authenticated_bytes(self):
        name='keyif-a01-runtime.json';raw=s.encode(dict(imageId='wrong',workerModule='/app/worker/dist/glb.js',workerSha256=s.WORKER_SHA))
        (self.catalog/self.a_pins[name][1]/name).write_bytes(raw)
        changed=dict(self.a_pins);changed[name]=(s.digest(raw),self.a_pins[name][1])
        self.pins[name]=s.digest(raw)
        self.members[s.LIST_PATH]=''.join(sha+'  '+name+'\n' for name,sha in sorted(self.pins.items())).encode()
        self.write_archive();self.args.archive_sha256=s.digest(self.archive.read_bytes());self.args.tools_list_sha256=s.digest(self.members[s.LIST_PATH])
        with patch.object(s,'A_TOOLS',changed):
            with self.assertRaisesRegex(ValueError,'runtime_identity'):s.stage(self.args,self.identity)

    def test_links_symlinks_duplicate_escape_unexpected_and_oversized_archives_refuse(self):
        for extra in [(s.LIST_PATH,'duplicate'),('../escape','file'),('/absolute','file'),('unexpected','file'),('tools/evil','link'),('tools/evil','hardlink'),('tools/evil','fifo')]:
            self.write_archive(extra=extra)
            raw=self.archive.read_bytes()
            with self.subTest(extra=extra),self.assertRaises(ValueError):s.unpack(raw,s.digest(raw),self.args.tools_list_sha256,self.commit)
        with self.assertRaisesRegex(ValueError,'archive_hash_mismatch'):s.unpack(b'x'*(s.CAP+1),'a'*64,'b'*64,self.commit)
        source=self.catalog/self.a_pins['prepare.mjs'][1]/'prepare.mjs';source.unlink();source.symlink_to(self.archive)
        self.write_archive();self.args.archive_sha256=s.digest(self.archive.read_bytes())
        with self.assertRaisesRegex(ValueError,'symlink'):s.stage(self.args,self.identity)

    def test_wrapper_full_local_dry_run_against_temporary_home(self):
        bootstrap = self.home/'bootstrap'; bootstrap.mkdir()
        wrapper = bootstrap/'cv2-05a7c-stage.sh'
        wrapper.write_bytes((HERE/wrapper.name).read_bytes())
        helper = bootstrap/'stage-cv2-05a7c.py'
        source = (HERE/helper.name).read_text()
        start = source.index('A_TOOLS = {'); end = source.index('\nB_PATHS =', start)
        # Only immutable A pins use synthetic payloads in this fixture. All production logic unchanged.
        source = source[:start]+'A_TOOLS = '+repr(self.a_pins)+source[end:]
        helper.write_text(source)
        before = self.snapshot()
        result = subprocess.run(['bash',str(wrapper),'--helper-sha256',s.digest(helper.read_bytes()),
            '--archive',str(self.archive),'--archive-sha256',self.args.archive_sha256,
            '--tools-list-sha256',self.args.tools_list_sha256,'--commit',self.commit,
            '--dry-run','--home',str(self.home)],capture_output=True)
        self.assertEqual(result.returncode,0,result.stderr.decode())
        self.assertTrue(json.loads(result.stdout)['dry_run'])
        self.assertEqual(before,self.snapshot())

    def test_original_a_pin_literals_are_strict_and_e1_path_is_fixed(self):
        self.assertEqual(self.original_pins['fit-nominal.mjs'][1],'a02-20261023/tools-reviewed-e1')
        raw=Path(__file__).parents[2]/'tools/catalog-cv2/cv2-05a7-tools.sha256'
        with patch.object(s,'A_TOOLS',self.original_pins):
            s.parse_list(raw.read_bytes())
            bad=raw.read_bytes().replace(self.original_pins['prepare.mjs'][0].encode(),b'0'*64)
            with self.assertRaisesRegex(ValueError,'a_tool_literal_pin'):s.parse_list(bad)

    def test_wrapper_bootstrap_guard_and_synthetic_dry_run(self):
        wrapper=HERE/'cv2-05a7c-stage.sh'
        result=subprocess.run(['bash',str(wrapper),'--helper-sha256','REPLACE_SHA'],capture_output=True)
        self.assertNotEqual(result.returncode,0);self.assertIn(b'STOP',result.stderr)
        # Test complete CLI against synthetic A pins by launching an inert verified helper.
        # Full actual dry-run is covered through stage() above; real helper must reject synthetic pins.
        result=subprocess.run(['bash',str(wrapper),'--helper-sha256','0'*64],capture_output=True)
        self.assertNotEqual(result.returncode,0)
        self.assertNotIn(b'owner_ulas',result.stderr)


if __name__=='__main__':unittest.main(verbosity=2)
