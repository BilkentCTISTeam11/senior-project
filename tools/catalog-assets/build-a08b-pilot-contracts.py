"""A08b pending contracts for exactly three pinned pilots. No import-time I/O."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys

SNAPSHOT_SHA = '82b2d8658074427e8b3c22aee58c36cda1502cde75611cede818cf90a476ee9c'
A04_WRAPPER_SHA = '88a1afd104282596e9777fdf54fec2a1390a7fb82a5ccbd69652bc7b6629e55a'
A04_TOOL_SHA = 'bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3'
PREPARE_SHA = '88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90'
RUNTIME_SHA = '5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84'
SERVER_ROOT = Path('/home/ulas/catalog-assets')
DOOR = 'fixture-door-flat-oak-900x2100'
ORDINARY = ('abo-B00BBDF500', 'washer-front-white')
IDS = (*ORDINARY, DOOR)
PINS = {'abo-B00BBDF500': {'primary': 'a01-20261023/curated-inspection-results-v1/run-01/abo-B00BBDF500/primary.glb', 'primary_sha': 'd4091dfd0d188d8bc6626b52775eff4b0be437295a31d91c5567e31b8229ee6e', 'a01': 'a01-20261023/curated-inspection-results-v1/run-01/abo-B00BBDF500/receipt.json', 'a01_sha': 'ab97da3ea25775236613fceb7a87855c14a0ae8fd0da1ac9728a9d508ad90a18', 'render': 'a03-20261023/render-pilot-v1/abo-B00BBDF500/receipt.json', 'render_sha': 'cf25822683c2e79359c9a8ffeee1b790461f6bc0583544a6279a1c45f6fd22e0'}, 'washer-front-white': {'primary': 'a01-20261023/sam17-results-e1/run-01/washer-front-white/primary.glb', 'primary_sha': '96981a1146a6e503dfd4a4e152521a608f7ebe785bd7492ef55ae77beb9ad9cd', 'a01': 'a01-20261023/sam17-results-e1/run-01/washer-front-white/receipt.json', 'a01_sha': 'f8c095a1053f569d8022c7dcc928cd6fe40a2a330b09b4f7e2d74488b3f3e302', 'render': 'a03-20261023/render-pilot-v1/washer-front-white/receipt.json', 'render_sha': 'ad404d9e117881132710892629905a9f42c84b537dd3a9f3efe9973a5d6f12d4'}, 'fixture-door-flat-oak-900x2100': {'primary': 'a01-20261023/fix3-results-v1/run-01/fixture-door-flat-oak-900x2100/primary.glb', 'primary_sha': 'c39a6eccb64193f0dbc3ec3cdecbf731f74ea15fafe391f6fad985b75f215ac6', 'a01': 'a01-20261023/fix3-results-v1/run-01/fixture-door-flat-oak-900x2100/receipt.json', 'a01_sha': '15470f0a8c1917b25fce54f9cba7fa924b92927fd40880994ebef20ae1af50b2', 'render': 'a03-20261023/render-fix3-v1/fixture-door-flat-oak-900x2100/receipt.json', 'render_sha': 'cb5c1b05460ea721c01756c4cad69bc8fb7ea71996260e5a49a6c086ede03d82'}}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def safe(path, root, *, exists=True):
    """Reject every symlink component, traversal and mount-option delimiter."""
    path, root = Path(path), Path(root)
    need(path.is_absolute() and root.is_absolute() and '..' not in path.parts
         and not any(c in str(path) for c in (',', '\n', '\r', '\x00'))
         and path.is_relative_to(root), 'UNSAFE_PATH')
    need(all(not part.is_symlink() for part in (path, *path.parents)), 'SYMLINK_PATH')
    if exists:
        need(path.exists() and path.resolve(strict=True) == path, 'MISSING_PATH')
    return path


def checked(path, digest, root):
    path = safe(path, root)
    need(path.is_file() and sha(path) == digest, 'HASH_MISMATCH')
    return path


def load_a04():
    path = Path(__file__).absolute().with_name('run-a04-pilot.py')
    need(sha(path) == A04_WRAPPER_SHA, 'A04_WRAPPER_PIN')
    spec = importlib.util.spec_from_file_location('a08b_reviewed_a04', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def exact(rows, ids=IDS):
    need(isinstance(rows, list) and len(rows) == len(ids)
         and all(isinstance(r, dict) and isinstance(r.get('source_id'), str) for r in rows)
         and {r['source_id'] for r in rows} == set(ids), 'EXACT_ID_SET')
    return {r['source_id']: r for r in rows}


def read_json(path):
    def reject(value):
        raise ValueError('NONFINITE_JSON')
    return json.loads(Path(path).read_bytes(), parse_constant=reject)


def read_rows(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]


def new_file(path, data):
    with Path(path).open('xb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def build(root, snapshot):
    root = safe(Path(root), Path(root))
    snapshot = Path(snapshot)
    safe(snapshot, Path('/'))
    need(sha(snapshot) == SNAPSHOT_SHA, 'SNAPSHOT_PIN')
    records = exact(read_json(snapshot))
    a04 = load_a04()
    rows = []
    for sid in IDS:
        pin, reference = PINS[sid], records[sid]
        source = checked(root / pin['primary'], pin['primary_sha'], root / 'a01-20261023')
        rp = checked(root / pin['a01'], pin['a01_sha'], root / 'a01-20261023')
        view = checked(root / pin['render'], pin['render_sha'], root / 'a03-20261023')
        a01, render = read_json(rp), read_json(view)
        # Production paths are literal server pins; alternate roots support synthetic local tests.
        need(reference['a01_receipt_path'] == str(SERVER_ROOT / pin['a01'])
             and reference['a01_receipt_sha256'] == pin['a01_sha'], 'SNAPSHOT_REFERENCE')
        primary = a01['primary']
        opening = sid == DOOR
        rationale = ('Opening uses a separate procedural editor frame; unresolved binding, excluded.' if opening else
                     'Root pilot review 2026-10-25: full assembly, FLOOR placement, +Z front; contract pending root approval.')
        ev = dict(approved=False, source_sha256=pin['primary_sha'], reviewer='root',
                  view_receipt_path=str(view), view_receipt_sha256=pin['render_sha'], rationale=rationale)
        row = dict(schema_version=1, source_id=sid, source_path=str(source), input_sha256=pin['primary_sha'],
                   expected_bounds=primary['stats']['bounds'], expected_dimensions=primary['stats']['size'],
                   source_asset_generator=a04.read_asset(source).get('generator'),
                   a01_receipt=dict(path=str(rp), sha256=pin['a01_sha']), anchor='FLOOR',
                   binding_class='opening' if opening else 'ordinary_product', origin_policy='editor_bbox_bottom_center',
                   root_approval='pending', pilot_expected_status='quarantined' if opening else 'staged',
                   pilot_expected_action=None if opening else 'preserve_bytes',
                   placement_evidence=dict(ev, anchor='FLOOR'), front_evidence=dict(ev, front_basis='+Z'), import_ready=False)
        a04.validate_rows([row], require_approval=False, cohort=True)
        a04.verify_evidence(row, root / 'a01-20261023', root / 'a03-20261023')
        need(a01['metadata']['source_id'] == sid and a01.get('import_ready') is False
             and render['expected_bounds_gltf'] == row['expected_bounds']
             and reference['source_asset_generator'] == row['source_asset_generator'], 'SOURCE_METADATA_MISMATCH')
        rows.append(row)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--catalog-root', required=True, type=Path)
    parser.add_argument('--inputs', required=True, type=Path, help='Exact pinned pilot-completion-inputs.json')
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    try:
        output = safe(args.output, args.catalog_root, exists=False)
        need(not output.exists() and output.parent.is_dir(), 'OUTPUT_EXISTS_OR_PARENT_MISSING')
        need(output.is_relative_to(args.catalog_root / 'a08b-20261025'), 'OUTPUT_TREE')
        rows = build(args.catalog_root, args.inputs)
        new_file(output, ''.join(json.dumps(r, allow_nan=False, sort_keys=True) + '\n' for r in rows).encode())
        print(json.dumps(dict(rows=3, root_approval='pending', import_ready=0, sha256=sha(output))))
        return 0
    except Exception as error:
        print(json.dumps(dict(success=False, reason=str(error), import_ready=0)))
        return 1


if __name__ == '__main__':
    sys.exit(main())
