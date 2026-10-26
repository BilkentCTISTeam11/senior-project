"""Root-run A05c clock package. Prepared only by worker; fresh public outputs, pinned tools."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

BASE = Path('/home/ulas/catalog-assets/a05c-20261026')
ATTEMPT_LABEL = 'v2'
TOOLS = BASE/('tools-'+ATTEMPT_LABEL)
SOURCE = Path('/home/ulas/catalog-assets/a06-20261025/results-v1/run-01/abo-B076VG6LF3/primary.glb')
SOURCE_SHA = 'c74a4381f7cae9af3ed3866739f92997c8842eb9d6e362c4e769df365708d8f4'
A01 = Path('/home/ulas/catalog-assets/a01-20261023/tools-reviewed-r5')
E3 = Path('/home/ulas/catalog-assets/a03-20261023/tools-reviewed-e3')
SID = 'abo-B076VG6LF3'
WORKER = 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'
BLENDER = 'sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
MODULE = '/app/worker/dist/glb.js'
WORKER_SHA = '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'
RUNTIME_SHA = '5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84'
TOOL_SHA = {
    'clock-brand-texture.py': '749a7a4da42a1d8c5df14d82f5597b9a3d65c733336ba3f8fdf33e08c07d0ba5',
    'repack-brand-textures.mjs': '2cd403be896b1b121313815f3b2451931a46346c1bdfbe883401bab706b7a49e',
    'decode-evidence.mjs': 'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0',
    'remove-brand-textures.py': 'df2bac0660335f6197ca89e5227d2b0ff2201f84d82176cc6cc824e21c8a8e6e',
    'inpaint-fridge-magnet.py': 'ea4fe5a0254f3497c8a9ad7fdb3ef64d416ec2d4dcb3de5b1248aed7604104c7',
    'run-a05.py': '1e167b088eae808a28d444c2f69aec20a475eb28f4b481f75c0f659d0d7c2404',
}
E3_SHA = {'decode-evidence.mjs': 'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0',
          'render-evidence.py': '2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632'}
PREPARE_SHA = '88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90'


def need(ok, code):
    if not ok:
        raise ValueError(code)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def preflight(*, base=BASE, tools=TOOLS, source=SOURCE, a01=A01, e3=E3):
    # Stdlib checks happen before importing the reviewed dependency-bearing helper.
    pins = {tools/name: value for name, value in TOOL_SHA.items()}
    pins.update({e3/name: value for name, value in E3_SHA.items()})
    pins.update({a01/'prepare.mjs': PREPARE_SHA, e3/'keyif-a01-runtime.json': RUNTIME_SHA, source: SOURCE_SHA})
    def checked(path, expected):
        need(path.is_absolute() and not any(p.is_symlink() for p in (path, *path.parents)), 'UNSAFE_PIN_PATH')
        raw = path.read_bytes()
        need(hashlib.sha256(raw).hexdigest() == expected, 'PIN_MISMATCH: '+str(path))
        return raw
    for path, expected in pins.items():
        checked(path, expected)
    clock = load('a05c_clock', tools/'clock-brand-texture.py')
    clock.safe(base)
    paths = {name: base/(name+'-'+ATTEMPT_LABEL) for name in ('textures', 'inputs', 'edit', 'inspection', 'decode', 'render', 'qa')}
    for path in paths.values():
        clock.safe(path, exists=False)
        need(not path.exists() and not source.is_relative_to(path) and not path.is_relative_to(source.parent), 'FRESH_DIRECTORY_REQUIRED')
    need(clock.GLB_SHA == SOURCE_SHA and clock.SID == SID and clock.RECT == [886,318,1092,385], 'CLOCK_SCOPE')
    pin = json.loads(checked(e3/'keyif-a01-runtime.json', RUNTIME_SHA))
    need(pin.get('imageId') == WORKER and pin.get('workerModule') == MODULE
         and pin.get('workerSha256') == WORKER_SHA, 'RUNTIME_PIN')
    prepared = clock.prepare(checked(source, SOURCE_SHA))
    # Retain literal/validated tool expectations, not a new late observed source hash.
    for path, expected in pins.items():
        checked(path, expected)
    wrapper = Path(__file__).absolute()
    pins[wrapper] = hashlib.sha256(wrapper.read_bytes()).hexdigest()
    return dict(base=base, tools=tools, source=source, a01=a01, e3=e3, paths=paths,
                clock=clock, prepared=prepared, pin=pin, pins=pins)


def unchanged(plan):
    for path, expected in plan['pins'].items():
        raw = plan['clock'].read(path)
        need(hashlib.sha256(raw).hexdigest() == expected, 'ORIGINAL_OR_TOOL_CHANGED: '+str(path))


def run(plan, *, execute=None):
    c, paths, tools, source, a01, e3 = (plan[k] for k in ('clock','paths','tools','source','a01','e3'))
    runner = load('a05c_existing_runner', tools/'run-a05.py')
    execute = execute or runner.execute
    unchanged(plan)
    for path in paths.values():
        c.safe(path, exists=False)
        need(not path.exists(), 'FRESH_DIRECTORY_REQUIRED')
    texture = c.stage(source, paths['textures'], plan['prepared'])
    for key in ('inputs','edit','inspection','decode','render','qa'):
        paths[key].mkdir(mode=0o700, exist_ok=False)
    inputs, edit, inspection, decode, render, qa = (paths[k] for k in ('inputs','edit','inspection','decode','render','qa'))
    def write(path, value):
        c.write_new(path, (json.dumps(value, indent=2, allow_nan=False)+'\n').encode())
    def command(name, image, entry, mounts):
        args = runner.command(name, image, entry, mounts)
        args.insert(2, '--pull=never')
        return args
    def invoke(name, image, entry, mounts, args, log):
        unchanged(plan)
        execute(command(name,image,entry,mounts)+args,name,log)
        unchanged(plan)
    pinfile = e3/'keyif-a01-runtime.json'
    metadata = dict(modification='brand mark removed from texture', licence='CC BY 4.0',
                    licence_url='https://creativecommons.org/licenses/by/4.0/', author='Amazon.com')
    config = dict(source_id=SID, source_path=str(source), input_sha256=SOURCE_SHA, images=texture['images'],
                  receipt_metadata=metadata, texture_tool={k:v for k,v in texture.items() if k!='images'})
    cfg=inputs/'edit.json';write(cfg,config)
    invoke('keyif-a05c-edit',WORKER,'node',[(tools,True),(inputs,True),(paths['textures'],True),(source.parent,True),(e3,True),(edit,False)],
           ['--max-old-space-size=768',str(tools/'repack-brand-textures.mjs'),str(cfg),str(edit/SID),MODULE,str(pinfile)],edit/'run.log')
    edited=edit/SID/'primary.glb';er=edit/SID/'receipt.json';edit_receipt=json.loads(c.read(er))
    need(edit_receipt.get('source_id')==SID and edit_receipt.get('terminal') is True
         and edit_receipt.get('source',{}).get('sha256')==SOURCE_SHA
         and edit_receipt.get('output',{}).get('sha256')==c.sha(c.read(edited))
         and all(edit_receipt.get(k)==v for k,v in metadata.items())
         and edit_receipt.get('import_ready') is False and edit_receipt.get('visual_pass') is False
         and edit_receipt.get('raw_comparison',{}).get('pass') is True
         and edit_receipt.get('typed_data',{}).get('pass') is True, 'REPACK_RECEIPT')
    independent=c.verify_final(source,edited,paths['textures'])
    # Repacker receipt carries the rectangle and actual mask pixel count in images[1].
    need(edit_receipt['images'][1]['mask_pixels']==independent['mask_pixels'], 'RECEIPT_MASK_COUNT')
    write(qa/'edited-embedded-verification.json',independent)
    row=dict(schema_version=1,source_id=SID,source_path=str(edited),input_sha256=c.sha(c.read(edited)),
             category_slug='duvar-saati',source_kind='abo',import_ready=False,
             a05c_lineage=dict(source_sha256=SOURCE_SHA,edit_receipt_sha256=c.sha(c.read(er)),modification=metadata['modification']))
    inp=inputs/'repair.jsonl';c.write_new(inp,(json.dumps(row)+'\n').encode())
    invoke('keyif-a05c-repair',WORKER,'node',[(a01,True),(e3,True),(inputs,True),(edit,True),(inspection,False)],
           [str(a01/'prepare.mjs'),'--input',str(inp),'--output',str(inspection/'run-01'),
            '--worker-module',MODULE,'--expected-worker-sha256',WORKER_SHA,'--runtime-receipt',str(pinfile),
            '--concurrency','1','--mode','repair'],inspection/'run.log')
    ir=inspection/'run-01'/SID/'receipt.json';numeric=json.loads(c.read(ir))
    results=[json.loads(line) for line in c.read(inspection/'run-01/results.jsonl').splitlines() if line.strip()]
    need(results==[numeric] and numeric.get('source_id')==SID and numeric.get('terminal') is True
         and numeric.get('status')=='numeric_pass' and numeric.get('recipe')=='preserve' and numeric.get('mode')=='repair'
         and numeric.get('runtime')==plan['pin'] and numeric.get('tool_sha256')==PREPARE_SHA
         and numeric.get('metadata')==row and numeric.get('input_sha256')==row['input_sha256']
         and numeric.get('import_ready') is False, 'A01_REPAIR_RECEIPT')
    primary=inspection/'run-01'/SID/'primary.glb';mobile=inspection/'run-01'/SID/'mobile.glb'
    need(numeric['primary']['path']==str(primary) and numeric['primary']['sha256']==row['input_sha256']
         and c.sha(c.read(primary))==row['input_sha256'] and numeric['primary'].get('errors')==[], 'PRESERVED_EDITED_PRIMARY')
    need(numeric.get('mobile') is not None and numeric['mobile']['path']==str(mobile)
         and numeric['mobile'].get('errors')==[] and c.sha(c.read(mobile))==numeric['mobile']['sha256'], 'NEW_MOBILE_REQUIRED')
    write(qa/'final-embedded-verification.json',c.verify_final(source,primary,paths['textures']))
    render_config=dict(schema_version=1,source_id=SID,source_path=str(primary),input_sha256=row['input_sha256'],
                       blender_image_digest=BLENDER,expected_triangle_count=numeric['primary']['stats']['triangleCount'],
                       expected_bounds=numeric['primary']['stats']['bounds'])
    primary_doc, _ = c.glb(c.read(primary))
    extensions_used = primary_doc.get('extensionsUsed', [])
    need(isinstance(extensions_used, list), 'EXTENSIONS_USED_LIST')
    render_mounts = [(e3,True),(inputs,True),(inspection,True),(render,False)]
    if 'EXT_meshopt_compression' in extensions_used:
        cfg=inputs/'decode.json';write(cfg,render_config)
        invoke('keyif-a05c-decode',WORKER,'node',[(tools,True),(e3,True),(inputs,True),(inspection,True),(decode,False)],
               ['--max-old-space-size=768',str(e3/'decode-evidence.mjs'),'--input',str(cfg),'--output',str(decode/SID),
                '--worker-module',MODULE,'--runtime-receipt',str(pinfile)],decode/'run.log')
        dr=decode/SID/'receipt.json';render_config['decoder_receipt']=dict(path=str(dr),sha256=c.sha(c.read(dr)))
        render_mounts.insert(-1, (decode,True))
    cfg=inputs/'render.json';write(cfg,render_config)
    invoke('keyif-a05c-render',BLENDER,'blender',render_mounts,
           ['--background','--factory-startup','--python-exit-code','1','--python',str(e3/'render-evidence.py'),
            '--','--input',str(cfg),'--output',str(render/SID)],render/'run.log')
    rr=render/SID/'receipt.json';rendered=json.loads(c.read(rr))
    need(rendered.get('source_id')==SID and rendered.get('terminal') is True and rendered.get('status')=='evidence_only'
         and rendered.get('source',{}).get('sha256')==row['input_sha256'] and len(rendered.get('views',[]))==3, 'E3_RECEIPT')
    qa_evidence=c.qa(paths['textures'],render/SID,qa/('qa-sheet-'+ATTEMPT_LABEL+'.png'))
    unchanged(plan)
    # Final pixels are read from the actual repaired/preserved GLB, never just the editor buffer.
    final_pixels=c.verify_final(source,primary,paths['textures'])
    need(c.sha(c.read(mobile))==numeric['mobile']['sha256'] and c.sha(c.read(edited))==row['input_sha256'], 'FINAL_HASH_CHAIN')
    manifest=dict(source_id=SID,source=edit_receipt['source'],output=numeric['primary'],mobile=numeric['mobile'],
                  **metadata,rectangle=c.RECT,mask_pixels=final_pixels['mask_pixels'],
                  edit_receipt=dict(path=str(er),sha256=c.sha(c.read(er))),inspection_receipt=dict(path=str(ir),sha256=c.sha(c.read(ir))),
                  render_receipt=dict(path=str(rr),sha256=c.sha(c.read(rr))),qa=qa_evidence,visual_pass=False,import_ready=False)
    c.write_new(render/('final-manifest-'+ATTEMPT_LABEL+'.jsonl'),(json.dumps(manifest)+'\n').encode())
    summary=dict(success=True,edited=1,numeric_pass=1,mobile_built=1,rendered=1,views=3,
                 source_sha256=SOURCE_SHA,primary_sha256=row['input_sha256'],mask_pixels=final_pixels['mask_pixels'],
                 outside_mask_changed_pixels=0,outside_rectangle_changed_pixels=0,source_hash_unchanged=True,
                 modification=metadata['modification'],licence=metadata['licence'],author=metadata['author'],
                 visual_pass=False,import_ready=False)
    unchanged(plan)
    write(render/'SUMMARY.json',summary)
    return summary


def main():
    try:
        print(json.dumps(run(preflight()),sort_keys=True),flush=True)
        return 0
    except Exception as error:
        print(json.dumps(dict(success=False,reason=str(error),visual_pass=False,import_ready=False)),flush=True)
        return 1


if __name__=='__main__':
    sys.exit(main())
