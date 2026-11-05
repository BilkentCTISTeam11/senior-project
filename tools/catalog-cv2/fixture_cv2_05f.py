"""Synthetic world and fake container executor for the CV2-05f tool tests. Nothing here is real data: every id, byte and
digest is invented. The fake executor interprets the argv of `docker run` (it never starts a container) and emulates the
files that A's pinned tools would write, so the controller, driver and builder run end to end offline.
Run with python3 -I -B (tests add this directory to sys.path)."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).absolute().parent
import unittest
if 'KEYIF_A_TOOLS' not in os.environ:
    raise unittest.SkipTest('KEYIF_A_TOOLS (A\'s read-only tools) is not set')
A_TOOLS = Path(os.environ['KEYIF_A_TOOLS']).absolute()


def module(file, name):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


runner = module('run-cv2-05f.py', 'cv2_05f_runner_tests')
builder = module('build-cv2-05f-manifest.py', 'cv2_05f_builder_tests')
sampler = module('sample-cv2-05f.py', 'cv2_05f_sampler_tests')
base = runner.base
sha = lambda raw: hashlib.sha256(raw).hexdigest()

RUNTIME = dict(imageId=runner.RECEIPT_IMAGE_ID, workerModule=base.WORKER_MODULE, workerSha256=base.WORKER_SHA,
               exports=['buildMobileDerivative', 'buildParametricBox', 'computeBounds', 'computeHeightMap', 'inspectGlb', 'normalizeGlb', 'readGlb', 'validateGlb', 'writeGlb'])
RUNTIME_BYTES = (json.dumps(RUNTIME, sort_keys=True) + '\n').encode()
# The real runtime receipt lives only on the server: tests pin their synthetic copy in THIS module's copy of the 05a7 pins.
base.TOOLS['keyif-a01-runtime.json'] = sha(RUNTIME_BYTES)
builder_runner_patch = None

POLICY_OVERRIDES = dict(scale=dict(absoluteMinM=0.03, absoluteMaxM=4.5, categoryFactor=4, minSamples=3), geometry=dict(percentileLow=1, percentileHigh=99, factor=2, minSamples=10**6), categoryCaps={})

ROLES = {
    'sehpa': dict(role='object', mounts=['floor'], defaultMount='floor'),
    'kanepe': dict(role='object', mounts=['floor'], defaultMount='floor'),
    'tablo': dict(role='object', mounts=['wall'], defaultMount='wall'),
    'masa-lambasi': dict(role='object', mounts=['surface'], defaultMount='surface'),
    'perde': dict(role='opening', mounts=['wall'], defaultMount='wall'),
}
# id -> (slug, ext [x, y, z], scenario overrides)
WORLD = {
    'B0000000A1': ('sehpa', [0.7, 0.5, 0.45], {}),
    'B0000000A2': ('sehpa', [9.0, 0.5, 0.45], {}),            # scale_outlier
    'B0000000A3': ('kanepe', [1.8, 0.8, 0.9], dict(meshopt=True)),            # no consensus -> front_unscreened (information)
    'B0000000A4': ('sehpa', [0.5, 0.6, 0.4], {}),             # sibling of the seeded family
    'B0000000A5': ('sehpa', [0.6, 0.5, 0.4], dict(s1='triangles')),
    'B0000000A6': ('sehpa', [0.6, 0.5, 0.4], dict(s3='quarantine')),
    'B0000000A7': ('sehpa', [0.6, 0.5, 0.4], dict(s4='nomobile')),
    'B0000000A8': ('sehpa', [0.6, 0.5, 0.4], {}),             # family of an owner-dropped id
    'B0000000A9': ('perde', [1.0, 2.0, 0.1], {}),             # role_unsupported
    'B0000000AA': ('sehpa', [0.6, 0.5, 0.4], dict(manifest='error')),   # budget_failed
    'B0000000AB': ('sehpa', [0.6, 0.5, 0.4], dict(missing=True)),       # file_missing
    'B0000000AC': ('sehpa', [0.6, 0.5, 0.4], dict(manifest='error', repair=True)),
    'B0000000AD': ('sehpa', [0.6, 0.5, 0.4], dict(c=-0.2)),             # front_suspect_flipped
    'B0000000AE': ('sehpa', [0.6, 0.5, 0.4], dict(dup=True)),           # images_near_duplicate
    'B0000000AF': ('sehpa', [0.6, 0.5, 0.4], dict(images=1)),           # image_set_insufficient
    'B0000000B1': ('tablo', [0.9, 0.7, 0.05], dict(s3='translate')),    # wall, translated by A-04
    'B000000001': ('sehpa', [0.5, 0.5, 0.5], {}),             # seeded (selection-r3, final-v1)
    'B0000000D1': ('sehpa', [0.5, 0.5, 0.5], {}),             # owner-dropped id of final-v1 (not seeded)
}
FAMILIES = {
    'sehpa|synthetic side table': ['B000000001', 'B0000000A4'],
    'sehpa|dropped table': ['B0000000D1', 'B0000000A8'],
}
SEEDED = ['B000000001']
FINAL_ABO = ['B000000001', 'B0000000D1']


def jpeg(tag, width=1200, height=1200):
    comment = tag.encode()
    return (b'\xff\xd8' + b'\xff\xfe' + (len(comment) + 2).to_bytes(2, 'big') + comment + b'\xff\xc0\x00\x11\x08' + height.to_bytes(2, 'big') + width.to_bytes(2, 'big')
            + b'\x03\x01\x22\x00\x02\x11\x01\x03\x11\x01' + b'\xff\xd9')


def tiny_glb(extensions=(), tag=''):
    document = json.dumps(dict(asset=dict(version='2.0', generator=tag), extensionsUsed=list(extensions))).encode()
    document += b' ' * (-len(document) % 4)
    chunk = b'\x00\x00\x00\x00'
    total = 12 + 8 + len(document) + 8 + len(chunk)
    return b'glTF' + (2).to_bytes(4, 'little') + total.to_bytes(4, 'little') + len(document).to_bytes(4, 'little') + b'JSON' + document + len(chunk).to_bytes(4, 'little') + b'BIN\x00' + chunk


def box_stats(ext):
    w, h, d = ext
    return dict(triangleCount=1200, meshCount=1, textureCount=1, maxTextureSize=1024, size=dict(width=w, depth=d, height=h), bounds=dict(min=[-w / 2, 0, -d / 2], max=[w / 2, h, d / 2]))


class FakeDocker:
    """Interprets `docker run` argv; records every call. Scenarios come from WORLD."""
    def __init__(self, world, fail_on=None, fail_code=None, fail_stderr=b''):
        self.world, self.calls, self.fail_on = world, [], fail_on
        self.fail_code, self.fail_stderr = fail_code, fail_stderr
        self.runs = []
        self.dhash_override = {}                                                            # image path -> forced 16-hex dHash
        self.probe = dict(sha256=base.WORKER_SHA, exports=sorted(runner.WORKER_EXPORTS), versions=dict(node='22.0.0', v8='12.4', openssl='3.0.0'))   # what the worker image reports about glb.js
        self.revision = runner.WORKER_REVISION                                              # its org.opencontainers.image.revision label

    def __call__(self, argv, *, check, capture_output, timeout):
        self.calls.append((list(argv), timeout))
        if argv[:2] == ['docker', 'run']:
            self.runs.append((list(argv), timeout))
            if self.fail_on and self.fail_on(argv):
                if self.fail_code is not None:
                    raise subprocess.CalledProcessError(self.fail_code, argv, b'', self.fail_stderr)
                raise subprocess.TimeoutExpired(argv, timeout)
            stdout = self.run(argv)
            return subprocess.CompletedProcess(argv, 0, stdout, b'')
        if argv[:2] == ['docker', 'info']:
            return subprocess.CompletedProcess(argv, 0, json.dumps(dict(Warnings=[])).encode(), b'')
        if argv[:3] == ['docker', 'image', 'inspect']:
            if any('Labels' in a for a in argv):
                return subprocess.CompletedProcess(argv, 0, f'{argv[-1]}\t{self.revision}\n'.encode(), b'')
            return subprocess.CompletedProcess(argv, 0, (argv[-1] + '\n').encode(), b'')
        return subprocess.CompletedProcess(argv, 0, b'', b'')

    @staticmethod
    def flags(args):
        return {args[i]: args[i + 1] for i in range(0, len(args) - 1, 1) if args[i].startswith('--') and not args[i + 1].startswith('--')}

    def run(self, argv):
        image = argv.index(base.WORKER) if base.WORKER in argv else argv.index(base.BLENDER)
        entry = argv[argv.index('--entrypoint') + 1]
        args = argv[image + 1:]
        if entry == 'blender':
            return self.render(args)
        if args[0] == '-e':
            return (json.dumps(self.probe) + '\n').encode()
        if args[0] == '--input-type=module':
            return subprocess.run(['node', *args], check=True, capture_output=True, timeout=60).stdout
        tool = Path(args[0]).name
        flags = self.flags(args[1:])
        return dict(**{'prepare.mjs': self.prepare, 'front-features.mjs': self.front, 'normalize-origin.mjs': self.origin, 'decode-evidence.mjs': self.decode}).get(tool, lambda f: b'{}')(flags)

    def scenario(self, sid):
        return WORLD[sid[4:]][2]

    def prepare(self, flags):
        out = Path(flags['--output'])
        out.mkdir()
        mode = flags['--mode']
        results = []
        for row in base.rows(Path(flags['--input']).read_bytes()):
            sid = row['source_id']
            scenario = self.scenario(sid)
            raw = Path(row['source_path']).read_bytes()
            target = out / sid
            target.mkdir()
            ext = WORLD[sid[4:]][1]
            common = dict(schema_version=1, source_id=sid, input_sha256=sha(raw), recipe_version='a01-v1', mode=mode, terminal=True, metadata=row, provenance_pass=False, visual_pass=False, import_ready=False)
            if mode == 'inspect' and str(scenario.get('s1', '')).startswith('code:'):
                receipt = dict(common, status='validation_failure', reasons=[scenario['s1'][5:]], source_stats=box_stats(ext))
            elif mode == 'inspect' and scenario.get('s1') == 'triangles':
                receipt = dict(common, status='validation_failure', reasons=['TRIANGLES'], source_stats=box_stats(ext))
            else:
                (target / 'primary.glb').write_bytes(raw)
                primary = dict(path=str(target / 'primary.glb'), sha256=sha(raw), bytes=len(raw), stats=box_stats(ext), errors=[])
                mobile = None
                if mode == 'repair' and scenario.get('s4') != 'nomobile':
                    data = b'mobile:' + sid.encode()
                    (target / 'mobile.glb').write_bytes(data)
                    stats = box_stats(ext)
                    stats['triangleCount'] = 600
                    mobile = dict(path=str(target / 'mobile.glb'), sha256=sha(data), bytes=len(data), stats=stats, errors=[])
                warnings = [] if mobile or mode == 'inspect' else [dict(code='MOBILE_DERIVATIVE_FAILED')]
                receipt = dict(common, status='numeric_pass', source_stats=box_stats(ext), recipe='preserve', primary=primary, mobile=mobile, warnings=warnings)
            (target / 'receipt.json').write_text(json.dumps(receipt))
            results.append(receipt)
        (out / 'results.jsonl').write_text('\n'.join(json.dumps(r) for r in results) + '\n')
        return json.dumps(dict(output=str(out), count=len(results))).encode()

    def front(self, flags):
        out = Path(flags['--output'])
        out.mkdir()
        results = []
        for row in base.rows(Path(flags['--input']).read_bytes()):
            sid = row['source_id']
            cid = sid[4:] if sid.startswith('abo-') else sid[4:]
            scenario = WORLD[cid][2] if cid in WORLD else {}
            c = scenario.get('c', 0.2) if not sid.startswith('ref-') else 0.2
            features = dict(schema='keyif.cv2-05f-front-features/1', version='cv2-05f-front-features-v1', source_id=sid, input_sha256=row['input_sha256'], c=c, c_top=c, c_bottom=c, triangles=12, area=1.0, depth=0.5, height=0.5, profile_z=[0.125] * 8)
            hashes = []
            for image in row.get('images', []):
                dhash = self.dhash_override.get(image['path']) or ('0' * 16 if scenario.get('dup') else sha(image['path'].encode())[:16])
                hashes.append(dict(path=image['path'], sha256=image['sha256'], dhash=dhash))
            fb = (json.dumps(features, sort_keys=True) + '\n').encode()
            hb = (json.dumps(dict(schema='keyif.cv2-05f-image-hashes/1', version='cv2-05f-front-features-v1', source_id=sid, images=hashes), sort_keys=True) + '\n').encode()
            (out / f'{sid}.front-features.json').write_bytes(fb)
            (out / f'{sid}.image-hashes.json').write_bytes(hb)
            results.append(dict(source_id=sid, status='features_ready', features_sha256=sha(fb), image_hashes_sha256=sha(hb), terminal=True))
        (out / 'results.jsonl').write_text('\n'.join(json.dumps(r, sort_keys=True) for r in results) + '\n')
        return b'{}'

    def origin(self, flags):
        row = json.loads(Path(flags['--input']).read_text())
        out = Path(flags['--output'])
        out.mkdir()
        sid = row['source_id']
        scenario = self.scenario(sid)
        raw = Path(row['source_path']).read_bytes()
        base_receipt = dict(schema_version=1, source_id=sid, metadata=row, source=dict(path=row['source_path'], sha256=sha(raw), bytes=len(raw)), terminal=True, import_ready=False, visual_pass=False, provenance_pass=False)
        if scenario.get('s3') == 'quarantine':
            receipt = dict(base_receipt, status='quarantined', reason='UNSUPPORTED_EXTENSION', output=None)
        else:
            translated = scenario.get('s3') == 'translate'
            data = (b'translated:' + raw) if translated else raw
            (out / 'staged.glb').write_bytes(data)
            receipt = dict(base_receipt, status='staged', action='translate_parent' if translated else 'preserve_bytes', translation=[0, 0.1, 0] if translated else [0, 0, 0],
                           output=dict(path=str(out / 'staged.glb'), sha256=sha(data), bytes=len(data)))
        (out / 'receipt.json').write_text(json.dumps(receipt))
        return b'{}'

    def decode(self, flags):
        out = Path(flags['--output'])
        out.mkdir()
        (out / 'receipt.json').write_text(json.dumps(dict(status='decoded')))
        return b'{}'

    def render(self, args):
        flags = self.flags(args)
        row = json.loads(Path(flags['--input']).read_text())
        out = Path(flags['--output'])
        out.mkdir()
        views = []
        for name in ('front', 'three_quarter', 'rear'):
            data = f'png:{row["source_id"]}:{name}'.encode()
            (out / f'{name}.png').write_bytes(data)
            views.append(dict(name=name, path=str(out / f'{name}.png'), sha256=sha(data), width=1000, height=1000))
        (out / 'receipt.json').write_text(json.dumps(dict(source_id=row['source_id'], kind='final_glb_visual_evidence', status='evidence_only', terminal=True, source=dict(sha256=row['input_sha256']), views=views)))
        return b'{}'


class World:
    """A temporary catalog-assets / seed-abo tree with staged tools, candidates and control files."""
    def __init__(self, policy_overrides=None, minInformative=5, layout='plain'):
        self.tmp = tempfile.TemporaryDirectory(dir='/private/tmp')
        root = Path(self.tmp.name).resolve()
        self.root = root
        parent = root / 'a09' if layout == 'a09' else root
        self.catalog, self.abo = (parent / 'catalog' if layout == 'a09' else parent / 'catalog-assets'), parent / 'seed-abo'
        self.parent = parent
        for d in (self.catalog, self.abo / 'out/glb', self.abo / 'out/img', parent / 'seed-fixtures', parent / 'seed-sam3d'):
            d.mkdir(parents=True)
        self.base = self.catalog / 'cv2-05f-test'
        self.base.mkdir()
        self.tools = self.base / 'tools-reviewed-v1'
        self.tools.mkdir()
        for name in runner.A_TOOL_NAMES:
            if name == 'keyif-a01-runtime.json':
                (self.tools / name).write_bytes(RUNTIME_BYTES)
            else:
                shutil.copy(A_TOOLS / name, self.tools / name)
        for name in runner.B_TOOL_NAMES:
            shutil.copy(HERE / name, self.tools / name)
        (self.tools / runner.TOOLS_LIST).write_text(runner.make_tools_list(self.tools, self.tools))
        self.tools_sha = sha((self.tools / runner.TOOLS_LIST).read_bytes())
        self.policy = json.loads((HERE / 'cv2-05f-policy.json').read_text())
        self.policy.update(POLICY_OVERRIDES)
        self.policy['frontScreen'] = dict(self.policy['frontScreen'], minInformative=minInformative)
        self.policy.update(policy_overrides or {})
        self.make_sources()

    def close(self):
        self.tmp.cleanup()

    def make_sources(self):
        mapped, manifest = [], []
        retry_dir = self.catalog / 'a01-test/retry53-results-v1/run-01'
        self.retry = {}
        for cid, (slug, ext, scenario) in sorted(WORLD.items()):
            n_images = scenario.get('images', 3)
            names = [f'{cid}-{k}.jpg' for k in range(1, n_images + 1)]
            mapped.append(dict(id=cid, item_id=cid, slug=slug, pt='TABLE' if slug == 'sehpa' else 'SOFA', name=f'Synthetic {cid}', images=[f'i{k}' for k in range(n_images)], ext=ext))
            raw = tiny_glb(('EXT_meshopt_compression',) if scenario.get('meshopt') else (), 'glb:' + cid)
            row = dict(id=cid, status=scenario.get('manifest', 'ok'), images=[dict(file=n, sourceId=n) for n in names], bytesPrimary=len(raw))
            manifest.append(row)
            if not scenario.get('missing') and scenario.get('manifest') != 'error':
                (self.abo / 'out/glb' / f'{cid}.glb').write_bytes(raw)
            for k, name in enumerate(names):
                (self.abo / 'out/img' / name).write_bytes(jpeg(f'{cid}-{k}'))
            if scenario.get('repair'):
                directory = retry_dir / cid
                directory.mkdir(parents=True)
                (directory / 'primary.glb').write_bytes(tiny_glb((), 'glb-repaired:' + cid))
                data = (directory / 'primary.glb').read_bytes()
                (directory / 'receipt.json').write_text(json.dumps(dict(status='numeric_pass', source_id='abo-' + cid)))
                self.retry[cid] = dict(status='numeric_pass', primary=dict(path=str(directory / 'primary.glb'), sha256=sha(data)))
        self.mapped, self.manifest = mapped, manifest
        (self.abo / 'out/manifest.jsonl').write_text('\n'.join(json.dumps(r) for r in manifest) + '\n')

    def select(self, shard_size=250, expect=None):
        families = dict(FAMILIES)
        for m in self.mapped:
            if not any(m['id'] in v for v in families.values()):
                families[f'{m["slug"]}|{m["id"]}'] = [m['id']]
        committed = dict(families={'sehpa|dropped table': ['B0000000A8', 'B0000000D1']}, droppedModelIds=['B0000000D1'])
        result = runner.compute_candidates(self.mapped, families, SEEDED, FINAL_ABO, ROLES, {r['id']: r for r in self.manifest}, self.retry, runner.stat_server, expect=expect, shard_size=shard_size, abo_root=str(self.abo), catalog_root=str(self.catalog))
        self.selected = result
        self.families = families
        return runner.write_select(self.base, result, committed, shard_size)

    def finish_control(self, concurrency=2, blkio=False, references=None, base_inputs=None):
        """Calibration file, policy, base INPUTS, control inputs and control.json (tests write the calibration directly)."""
        control = self.base / 'control-v1'
        refs = references if references is not None else [dict(id=f'R{n}', category='sehpa', family=f'sehpa|ref{n}', c=0.2, ext=[0.6, 0.5, 0.4], pt='TABLE') for n in range(3)]
        calibration = dict(schema='keyif.cv2-05f-calibration/1', references=refs, table={}, ptSlugs={'TABLE': {'sehpa': 3}})
        (control / 'calibration-v1.json').write_bytes(base.encode(calibration))
        (control / 'cv2-05f-policy.json').write_bytes(base.encode(self.policy))
        mapped_raw = (json.dumps(self.mapped)).encode()
        for name, raw in (('abo-mapped.json', mapped_raw), ('abo-families.json', json.dumps(self.families).encode()), ('category-roles.json', json.dumps(ROLES).encode())):
            (control / name).write_bytes(raw)
        self.mapped_sha = sha(mapped_raw)
        pins = [dict(root='catalog', path='a09/control-v1/abo-mapped.json', sha256=self.mapped_sha, bytes=len(mapped_raw), kind='abo_mapped'),
                dict(root='catalog', path='a09/control-v1/abo-families.json', sha256='a' * 64, bytes=1, kind='abo_families')]
        for kind, name, content in (('fixtures_base', 'manifest.jsonl', b'f1\n'), ('fixtures_fix', 'manifest-fix.jsonl', b''), ('fixtures_fix2', 'manifest-fix2.jsonl', b'f2\n')):
            pins.append(dict(root='fixtures', path=name, sha256=sha(content), bytes=len(content), kind=kind))
        (control / 'final-v1-INPUTS.json').write_bytes(base_inputs(self, pins) if base_inputs else base.encode(dict(schema='keyif.a09-input-pins/1', artifacts=pins)))
        file_pin = lambda name: dict(path=str(control / name), sha256=sha((control / name).read_bytes()))
        inputs = dict(mapped=file_pin('abo-mapped.json'), families=file_pin('abo-families.json'), roles=file_pin('category-roles.json'), baseInputs=file_pin('final-v1-INPUTS.json'))
        (self.base / 'inputs.json').write_text(json.dumps(inputs))
        self.control_sha = runner.make_control(self.base, self.tools_sha, concurrency, blkio, inputs, execute=FakeDocker(self))['sha256']
        return self.control_sha

    def hooks(self, **kw):
        values = dict(sleep=lambda s: None, loadavg=lambda: 0.1, disk_free=lambda p: 500 * 1024**3, cpu_count=lambda: 8, clock=iter(range(10**6)).__next__)
        values.update(kw)
        return runner.Hooks(**values)

    def ctx(self, executor=None, hooks=None, concurrency=None):
        return runner.Ctx(self.base, self.tools_sha, self.base / 'control-v1/control.json', self.control_sha, execute=executor or FakeDocker(self), hooks=hooks or self.hooks(), concurrency=concurrency)

    def full(self, concurrency=2):
        self.select()
        self.finish_control(concurrency)
        return self.ctx()
