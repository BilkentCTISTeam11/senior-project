"""Root-run, exclusive A-09c room evidence. Import/admission remains pending."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import uuid

ROOT = Path('/home/ulas/catalog-assets')
OUTPUT = ROOT / 'a09-20261026/sam-room-v1'
IMAGE = 'renoda/blender:4.2.3@sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
RECON_SHA = 'eb4983fdb196ca8f16a526b98446314185a63b3ed71d0180aa3c65327db29664'
CONTRACTS_SHA = '9ae0aa59614a94bf1cc7577f55ab8463a86bff5a0b5208a74337b48f2e8cf15a'
INPUTS_SHA = 'd63035e917b9872c65b281b2481d8dab222025c47c659dd905e2d20f82372bed'
TOOL_HASHES = {'render-sam-room.py': 'c6a7fb50e56a82c2865e82d0da8fecfa70ec5d34a32c810f2a698d9824242cd5', 'render-evidence.py': '2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632', 'create-a09c-qa.py': '2888da6caf66deba1e102f67b6417e1e683ce96bb0cc16924f84f4715958e74b'}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def safe(path, root, *, missing=False):
    path, root = Path(path).absolute(), Path(root).absolute()
    need(path.is_relative_to(root), 'PATH_OUTSIDE_ROOT')
    need(path == path.resolve(strict=not missing), 'SYMLINK_OR_NONCANONICAL_PATH')
    for part in (path, *path.parents):
        need(not part.is_symlink(), 'SYMLINK_PATH')
    return path


def checked(path, digest):
    need(path.is_file() and not path.is_symlink() and sha(path) == digest, 'HASH_MISMATCH: ' + str(path))
    return path.read_bytes()


def scene_kind(sid):
    if sid.startswith('bathtub-corner'):
        return 'bath_corner'
    if sid.startswith(('toilet-', 'bathtub-', 'basin-')):
        return 'bath_floor'
    if sid.startswith('microwave-'):
        return 'kitchen_counter'
    if sid.startswith(('fridge-', 'cooker-', 'dishwasher-')):
        return 'kitchen_floor'
    if sid.startswith('washer-'):
        return 'laundry_floor'
    raise ValueError('UNKNOWN_SCENE_KIND')


def select_items(reconciliation):
    rows = [r for r in reconciliation['rows'] if r['source_kind'] == 'sam'
            and r['in_effective_numeric_266'] is True and r['owner_drop'] is False]
    ids = [r['source_id'] for r in rows]
    need(len(ids) == len(set(ids)) == 16 and 'washer-front-white' in ids, 'SAM_ITEM_SET')
    return sorted(ids)


def png_size(path):
    with path.open('rb') as f:
        data = f.read(24)
    need(len(data) == 24 and data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR', 'PNG_HEADER')
    w, h = struct.unpack('>II', data[16:24])
    need(w >= 1600 and h >= 1200 and min(w, h) >= 800, 'PNG_RESOLUTION')
    return w, h


def receipt(row, image, renderer_sha):
    w, h = png_size(image)
    return dict(schema_version=1, source_id=row['source_id'], source_path=row['source_path'],
                source_sha256=row['source_sha256'], image_path=str(image), image_sha256=sha(image),
                width=w, height=h, scene_kind=row['scene_kind'], anchor=row['anchor'],
                surface_hint=row['surface_hint'], renderer_sha256=renderer_sha,
                blender_image=IMAGE, licence='CC0-1.0', author='Renoda',
                source_hash_unchanged=True, model_unchanged=True, status='rendered_pending_review',
                visual_pass=False, import_ready=False)


def new_json(path, value):
    with path.open('x') as f:
        json.dump(value, f, sort_keys=True, indent=2, allow_nan=False)
        f.write('\n')


def unchanged(originals):
    for path, digest in originals.items():
        safe(path, Path('/'))
        checked(path, digest)


def preflight(args):
    root = safe(ROOT, ROOT)
    tools = safe(Path(__file__).absolute().parent, root)
    output = safe(OUTPUT, root, missing=True)
    need(not output.exists() and not output.is_symlink(), 'EXCLUSIVE_OUTPUT_REQUIRED')
    originals = {}

    def bound(path, digest):
        path = safe(path, root)
        raw = checked(path, digest)
        need(hashlib.sha256(raw).hexdigest() == digest, 'READ_HASH_MISMATCH')
        originals[path] = digest
        return raw

    for name, digest in TOOL_HASHES.items():
        bound(tools / name, digest)
    # The running wrapper is retained too; its review hash is supplied in the handoff.
    originals[Path(__file__).absolute()] = sha(Path(__file__).absolute())
    recon = json.loads(bound(args.reconciliation, RECON_SHA))
    contracts = {r['source_id']: r for l in bound(args.contracts, CONTRACTS_SHA).splitlines()
                 if (r := json.loads(l))}
    package = json.loads(bound(tools / 'a09c-room-inputs.json', INPUTS_SHA))
    rows = package['rows']
    need(sorted(r['source_id'] for r in rows) == select_items(recon), 'PACKAGE_ITEM_SET')
    final = {}
    for evidence in package['evidence']:
        for line in bound(Path(evidence['path']), evidence['sha256']).splitlines():
            r = json.loads(line)
            need(r['source_id'] not in final, 'DUPLICATE_FINAL_ID')
            final[r['source_id']] = r
    # Washer's supplemental contract is authenticated through the pinned final result lineage.
    washer = final['washer-front-white']['metadata']['a04_lineage']
    for line in bound(Path(washer['contract_path']), washer['contract_sha256']).splitlines():
        r = json.loads(line)
        if r['source_id'] == 'washer-front-white':
            contracts[r['source_id']] = r
    for row in rows:
        sid = row['source_id']
        result = final[sid]
        c = contracts[sid]
        primary = result['primary']
        need(result['status'] == 'numeric_pass' and result['terminal'] is True, 'FINAL_STATUS')
        need(primary['path'] == row['source_path'] and primary['sha256'] == row['source_sha256']
             and primary['stats']['bounds'] == row['bounds'], 'FINAL_PRIMARY')
        need(c['anchor'] == row['anchor'] == result['metadata']['a04_lineage']['anchor']
             and c['root_approval'] == 'approved' and row['anchor'] in ('FLOOR', 'WALL'), 'ANCHOR')
        need(row['scene_kind'] == scene_kind(sid)
             and row['surface_hint'] == ('SURFACE' if sid.startswith('microwave-') else None), 'SCENE_MAPPING')
        source = safe(Path(row['source_path']), root)
        need(source.name == 'primary.glb' and source.parent.name == sid, 'SOURCE_PATH')
        bound(source, row['source_sha256'])
    unchanged(originals)
    return dict(rows=rows, originals=originals, tools=tools, output=output)


def command(plan, row, name):
    source = Path(row['source_path'])
    tools, item = plan['tools'], plan['output'] / row['source_id']
    return ['docker', 'run', '--rm', '--pull=never', '--name', name, '--network=none', '--read-only',
            '--user', f'{os.getuid()}:{os.getgid()}', '--cpus=2', '--memory=2g', '--pids-limit=128',
            '--cap-drop=ALL', '--security-opt=no-new-privileges', '--tmpfs', '/tmp:rw,size=256m',
            '--env', 'HOME=/tmp', '--mount', f'type=bind,src={source},dst={source},readonly',
            '--mount', f'type=bind,src={tools},dst={tools},readonly',
            '--mount', f'type=bind,src={item},dst={item}', '--entrypoint', 'blender', IMAGE,
            '--background', '--factory-startup', '--disable-autoexec', '--threads', '2',
            '--python-exit-code', '1', '--python', str(tools / 'render-sam-room.py'), '--',
            '--row', json.dumps(row, sort_keys=True), '--output', str(item)]


def stop(name, runner):
    try:
        result = runner(['docker', 'stop', '--time', '5', name], capture_output=True, timeout=15, check=False)
        if result.returncode == 0:
            return
    except subprocess.TimeoutExpired:
        pass
    runner(['docker', 'kill', name], capture_output=True, timeout=10, check=False)


def execute(plan, runner=subprocess.run):
    output = plan['output']
    safe(output, ROOT, missing=True)
    unchanged(plan['originals'])
    need(not output.exists(), 'EXCLUSIVE_OUTPUT_REQUIRED')
    output.parent.mkdir(mode=0o700, exist_ok=True)
    output.mkdir(mode=0o700)
    summary = dict(schema_version=1, success=False, complete=False, import_ready=False, visual_pass=False,
                   requested_ids=[r['source_id'] for r in plan['rows']], receipts=[], failure_reason=None,
                   original_hashes={str(p): h for p, h in plan['originals'].items()},
                   tool_hashes=TOOL_HASHES, blender_image=IMAGE, licence='CC0-1.0', author='Renoda')
    try:
        for row in plan['rows']:
            unchanged(plan['originals'])
            sid = row['source_id']
            item = output / sid
            item.mkdir(mode=0o700)
            name = 'keyif-a09c-' + uuid.uuid4().hex[:16]
            with (output / (sid + '.log')).open('x') as log:
                try:
                    result = runner(command(plan, row, name), stdin=subprocess.DEVNULL, stdout=log,
                                    stderr=subprocess.STDOUT, timeout=900, check=False)
                except BaseException:
                    stop(name, runner)
                    raise
            need(result.returncode == 0, 'RENDER_FAILED: ' + sid)
            unchanged(plan['originals'])
            need({p.name for p in item.iterdir()} == {'room.png', 'scene.json'}, 'ITEM_OUTPUT_SET')
            scene = json.loads(safe(item / 'scene.json', output).read_bytes())
            need(scene['source_sha256'] == row['source_sha256'] and scene['scene_kind'] == row['scene_kind']
                 and scene['anchor'] == row['anchor'] and scene['surface_hint'] == row['surface_hint']
                 and scene['model_unchanged'] is True and scene['width'] == 1600 and scene['height'] == 1200,
                 'SCENE_RECEIPT')
            image = safe(item / 'room.png', output)
            r = receipt(row, image, TOOL_HASHES['render-sam-room.py'])
            r['scene_sha256'] = sha(item / 'scene.json')
            new_json(item / 'receipt.json', r)
            summary['receipts'].append(dict(r, receipt_sha256=sha(item / 'receipt.json')))
        summary.update(success=True, complete=True)
    except (Exception, KeyboardInterrupt) as error:
        summary['failure_reason'] = str(error) or type(error).__name__
    try:
        unchanged(plan['originals'])
        summary['all_originals_unchanged'] = True
    except Exception as error:
        summary.update(success=False, complete=False, all_originals_unchanged=False, failure_reason=str(error))
    summary['actual_results'] = len(summary['receipts'])
    new_json(output / 'SUMMARY.json', summary)
    print(json.dumps(dict(success=summary['success'], actual_results=summary['actual_results'], output=str(output))))
    return 0 if summary['success'] else 1


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--reconciliation', required=True, type=Path)
    p.add_argument('--contracts', required=True, type=Path)
    a = p.parse_args()
    try:
        return execute(preflight(a))
    except Exception as error:
        print(json.dumps(dict(success=False, failure_reason=str(error))))
        return 1


if __name__ == '__main__':
    sys.exit(main())
