"""Prepared, root-approved-only A04 pilot or cohort (--cohort). Importing this module never executes jobs."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import uuid

VERSION = 'a04-editor-origin-v5'
SDK_IDENTITY_TOLERANCE = 1e-5
FLOAT32_IDENTITY_SCALES = (1-2**-24, 1, 1+2**-23)
PRESERVE_TOLERANCE = 1e-4
SPEC_DEFAULT_FIELDS = {'KHR_materials_clearcoat': {'clearcoatFactor': 0, 'clearcoatRoughnessFactor': 0}}
WRITER_GENERATOR = 'glTF-Transform v4.5.0'
MAX_BYTES = 128 * 1024**2
# Cohort mode only: root-approved derivative trees (A-05 brand-mark, A-05b remnant) next to A-01/A-03.
EXTRA_TREES = ('a05-20261024', 'a05b-20261024')
COHORT_MAX = 300
ANCHORS = ('FLOOR', 'WALL', 'CEILING')
PIN = dict(imageId='sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac',
           workerModule='/app/worker/dist/glb.js',
           workerSha256='0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9',
           exports=['buildMobileDerivative', 'buildParametricBox', 'computeBounds', 'computeHeightMap',
                    'inspectGlb', 'normalizeGlb', 'readGlb', 'validateGlb', 'writeGlb'])
EXPECTED = {
    'abo-B0711Q7WK7': ('CEILING', 'staged', 'translate_parent'),
    'abo-B07255WMBH': ('WALL', 'staged', 'translate_parent'),
    'abo-B082JHMPP2': ('FLOOR', 'staged', 'translate_parent'),
    'fridge-mini': ('FLOOR', 'staged', 'preserve_bytes'),
    'fixture-panel-radiator-t22-600x600': ('WALL', 'staged', 'translate_parent'),
    'abo-B07GFG6JN7': ('FLOOR', 'staged', 'translate_parent'),
    'fixture-builtin-oven-60': ('FLOOR', 'quarantined', None),
}


class PilotError(ValueError):
    pass


def need(condition, code):
    if not condition:
        raise PilotError(code)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def hash_file(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def same_hash(path, expected):
    try:
        return hash_file(path) == expected
    except OSError:
        return False


def strict_json(raw):
    def reject(_):
        raise PilotError('NONFINITE_JSON')
    def floating(value):
        number = float(value)
        need(math.isfinite(number), 'NONFINITE_JSON')
        return number
    return json.loads(raw, parse_constant=reject, parse_float=floating,
                      parse_int=lambda value: -0.0 if value == '-0' else int(value))


def is_hash(value):
    return isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value) is not None


def text(value):
    return isinstance(value, str) and bool(value.strip())


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def residual(bounds):
    return [(bounds['min'][0] + bounds['max'][0]) / 2, bounds['min'][1],
            (bounds['min'][2] + bounds['max'][2]) / 2]


def expectation(row, cohort):
    """Pilot rows must match EXPECTED; cohort rows carry their own root-approved expectation."""
    if not cohort:
        return EXPECTED[row['source_id']]
    anchor, status, action = row.get('anchor'), row.get('pilot_expected_status'), row.get('pilot_expected_action')
    need(anchor in ANCHORS and ((status == 'staged' and action in ('translate_parent', 'preserve_bytes'))
         or (status == 'quarantined' and action is None)), 'COHORT_EXPECTATION_INVALID')
    return anchor, status, action


def validate_rows(rows, *, require_approval=True, cohort=False):
    """Shape checks are pure; pending contracts can be inspected but cannot be executed."""
    need(isinstance(rows, list) and all(isinstance(row, dict) for row in rows), 'ROW_INVALID')
    ids = [row.get('source_id') for row in rows]
    if cohort:
        need(1 <= len(rows) <= COHORT_MAX, 'COHORT_SIZE_INVALID')
        need(all(isinstance(sid, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', sid) for sid in ids)
             and len(set(ids)) == len(ids), 'COHORT_IDS_INVALID')
    else:
        need(len(rows) == 7, 'PILOT_REQUIRES_SEVEN')
        need(all(isinstance(sid, str) for sid in ids) and len(set(ids)) == 7
             and set(ids) == set(EXPECTED), 'PILOT_IDS_MISMATCH')
    if require_approval:
        need(all(row.get('root_approval') == 'approved' for row in rows), 'ROOT_APPROVAL_REQUIRED')
    else:
        need(all(row.get('root_approval') in ('pending', 'approved') for row in rows), 'ROOT_APPROVAL_INVALID')
    for row in rows:
        anchor, status, action = expectation(row, cohort)
        need(type(row.get('schema_version')) is int and row['schema_version'] == 1, 'SCHEMA_INVALID')
        need(row.get('anchor') == anchor and row.get('pilot_expected_status') == status
             and row.get('pilot_expected_action') == action, 'PILOT_EXPECTATION_MISMATCH')
        need(isinstance(row.get('source_path'), str) and Path(row['source_path']).is_absolute()
             and is_hash(row.get('input_sha256')), 'SOURCE_CONTRACT_INVALID')
        need(row.get('origin_policy') == 'editor_bbox_bottom_center', 'ORIGIN_POLICY_INVALID')
        bounds = row.get('expected_bounds', {})
        need(isinstance(bounds, dict) and all(isinstance(bounds.get(k), list) and len(bounds[k]) == 3
             and all(finite(v) for v in bounds[k]) for k in ('min', 'max'))
             and all(bounds['max'][i] > bounds['min'][i] for i in range(3)), 'BOUNDS_INVALID')
        dims = row.get('expected_dimensions', {})
        need(isinstance(dims, dict) and all(finite(dims.get(k)) and dims[k] > 0
             for k in ('width', 'depth', 'height')), 'DIMENSIONS_INVALID')
        expected_dims = dict(width=bounds['max'][0]-bounds['min'][0],
                             height=bounds['max'][1]-bounds['min'][1],
                             depth=bounds['max'][2]-bounds['min'][2])
        need(dims == expected_dims, 'DIMENSIONS_BOUNDS_MISMATCH')
        changed = any(abs(v) > PRESERVE_TOLERANCE for v in residual(bounds))
        if status == 'staged':
            need(row.get('binding_class') == 'ordinary_product', 'BINDING_INVALID')
            need(changed == (action == 'translate_parent'), 'ACTION_METRICS_MISMATCH')
        else:
            need(row.get('binding_class') in ('opening', 'builtin_unresolved', 'EXCLUDED'), 'EXCLUSION_REQUIRED')
        generator = row.get('source_asset_generator')
        need('source_asset_generator' in row and (generator is None or text(generator)), 'GENERATOR_INVALID')
        a01 = row.get('a01_receipt', {})
        need(isinstance(a01, dict) and text(a01.get('path')) and is_hash(a01.get('sha256')), 'A01_REFERENCE_INVALID')
        for key in ('placement_evidence', 'front_evidence'):
            evidence = row.get(key, {})
            need(isinstance(evidence, dict) and type(evidence.get('approved')) is bool
                 and evidence.get('source_sha256') == row['input_sha256']
                 and text(evidence.get('reviewer')) and text(evidence.get('rationale'))
                 and text(evidence.get('view_receipt_path')) and is_hash(evidence.get('view_receipt_sha256')),
                 'EVIDENCE_CONTRACT_INVALID')
            if row['root_approval'] == 'pending':
                need(evidence['approved'] is False, 'PENDING_EVIDENCE_CANNOT_BE_APPROVED')
        need(row['placement_evidence'].get('anchor') == anchor
             and row['front_evidence'].get('front_basis') == '+Z', 'PLACEMENT_FRONT_INVALID')
    return rows


def activate_contract(row):
    need(row.get('root_approval') == 'approved', 'ROOT_APPROVAL_REQUIRED')
    result = copy.deepcopy(row)
    for key in ('placement_evidence', 'front_evidence'):
        result[key]['approved'] = True
    return result


def contained_file(value, root):
    path = Path(value)
    need(path.is_absolute(), 'PATH_NOT_ABSOLUTE')
    resolved = path.resolve(strict=True)
    roots = root if isinstance(root, tuple) else (root,)
    need(any(resolved.is_relative_to(r) for r in roots) and resolved.is_file(), 'PUBLIC_PATH_REQUIRED')
    return resolved


def checked_file(path, expected, root):
    need(is_hash(expected), 'HASH_INVALID')
    resolved = contained_file(path, root)
    need(hash_file(resolved) == expected, 'INPUT_HASH_MISMATCH')
    return resolved


def read_glb_json(path):
    need(Path(path).stat().st_size <= MAX_BYTES, 'SOURCE_TOO_LARGE')
    with Path(path).open('rb') as stream:
        head = stream.read(20)
        need(len(head) == 20 and struct.unpack_from('<III', head) == (0x46546C67, 2, Path(path).stat().st_size)
             and struct.unpack_from('<I', head, 16)[0] == 0x4E4F534A, 'SOURCE_GLB_INVALID')
        length = struct.unpack_from('<I', head, 12)[0]
        need(length % 4 == 0 and 20 + length <= Path(path).stat().st_size, 'SOURCE_GLB_INVALID')
        return strict_json(stream.read(length))


def read_asset(path):
    return read_glb_json(path)['asset']


def validate_run_label(value):
    need(isinstance(value, str) and re.fullmatch(r'v[0-9]{1,3}', value) is not None, 'RUN_LABEL_INVALID')
    need(value != 'v1', 'V1_RUN_LABEL_FORBIDDEN')
    return value


def run_paths(base, label):
    label = validate_run_label(label)
    return dict(tools=base/('tools-reviewed-'+label), inputs=base/('pilot-inputs-'+label), output=base/('pilot-'+label))


def same_source(value, roots, source, expected):
    """A render may read a byte-identical copy (A-05/A-05b edit-v1 vs A-01 inspection copy) inside a trusted tree."""
    rendered = contained_file(value, roots)
    return rendered == source or (hash_file(rendered) == expected and hash_file(source) == expected)


def verify_evidence(row, a01_root, a03_root):
    source = checked_file(row['source_path'], row['input_sha256'], a01_root)
    need(source.stat().st_size <= MAX_BYTES, 'SOURCE_TOO_LARGE')
    need(read_asset(source).get('generator') == row['source_asset_generator'], 'SOURCE_GENERATOR_MISMATCH')
    ref = row['a01_receipt']
    receipt_path = checked_file(ref['path'], ref['sha256'], a01_root)
    a01 = strict_json(receipt_path.read_bytes())
    primary = a01.get('primary', {})
    need(a01.get('source_id') == row['source_id'] and a01.get('status') == 'numeric_pass'
         and a01.get('terminal') is True and primary.get('sha256') == row['input_sha256']
         and contained_file(primary.get('path', ''), a01_root) == source
         and primary.get('stats', {}).get('bounds') == row['expected_bounds']
         and primary.get('stats', {}).get('size') == row['expected_dimensions'], 'A01_RECEIPT_MISMATCH')
    for field in ('placement_evidence', 'front_evidence'):
        evidence = row[field]
        rp = checked_file(evidence['view_receipt_path'], evidence['view_receipt_sha256'], a03_root)
        receipt = strict_json(rp.read_bytes())
        need(receipt.get('kind') == 'final_glb_visual_evidence' and receipt.get('terminal') is True
             and receipt.get('status') == 'evidence_only' and receipt.get('source_id') == row['source_id']
             and receipt.get('source', {}).get('sha256') == row['input_sha256']
             and same_source(receipt.get('source', {}).get('path', ''), a01_root, source, row['input_sha256'])
             and receipt.get('source_hash_unchanged') is True and receipt.get('import_ready') is False
             and receipt.get('visual_pass') is False and len(receipt.get('views', [])) == 3,
             'A03_RECEIPT_MISMATCH')
        for view in receipt['views']:
            need(view.get('width', 0) >= 1000 and view.get('height', 0) >= 1000, 'A03_VIEW_INVALID')
            checked_file(view['path'], view['sha256'], a03_root)
    return source


def preflight(args, *, catalog_root=None):
    """Read-only preflight. No directory creation, subprocess or approval activation."""
    label = validate_run_label(getattr(args, 'run_label', None))
    root = Path(catalog_root or Path.home() / 'catalog-assets').absolute()
    need(root.resolve(strict=True) == root, 'PUBLIC_ROOT_SYMLINK')
    cohort = getattr(args, 'cohort', False) is True
    a01, a03 = root / 'a01-20261023', root / 'a03-20261023'
    extras = tuple(root / name for name in EXTRA_TREES) if cohort else ()
    need(all(p.resolve(strict=True) == p for p in (a01, a03) + extras), 'PUBLIC_ROOT_SYMLINK')
    source_trees, evidence_trees = (a01,) + extras, (a03,) + extras
    contracts = checked_file(args.contracts, args.contracts_sha256, root)
    rows = [strict_json(line) for line in contracts.read_bytes().splitlines() if line.strip()]
    validate_rows(rows, cohort=cohort)
    tool = checked_file(args.tool, args.tool_sha256, root)
    runtime = checked_file(args.runtime_receipt, args.runtime_sha256, a03)
    wrapper = checked_file(Path(__file__).absolute(), args.wrapper_sha256, root) if catalog_root is None else Path(__file__).resolve()
    if catalog_root is not None:
        need(hash_file(wrapper) == args.wrapper_sha256, 'INPUT_HASH_MISMATCH')
    pin = strict_json(runtime.read_bytes())
    need(all(pin.get(k) == PIN[k] for k in ('imageId', 'workerModule', 'workerSha256'))
         and isinstance(pin.get('exports'), list) and sorted(pin['exports']) == sorted(PIN['exports']), 'RUNTIME_PIN_MISMATCH')
    sources = {row['source_id']: verify_evidence(row, source_trees, evidence_trees) for row in rows}
    base = root / 'a04-20261024'
    need(not base.is_symlink() and (not base.exists() or base.is_dir()), 'PILOT_BASE_INVALID')
    targets = run_paths(base, label)
    need(all(not p.exists() and not p.is_symlink() for p in targets.values()), 'PILOT_DIRECTORY_EXISTS')
    # Existing labels are immutable; incoming files cannot overlap this new label's trees.
    need(all(not p.is_relative_to(target) for p in (contracts, tool, runtime, wrapper) for target in targets.values()), 'INPUT_OUTPUT_OVERLAP')
    return dict(root=root, a01=a01, a03=a03, source_trees=source_trees, cohort=cohort, base=base, run_label=label, contracts=contracts, tool=tool,
                runtime=runtime, wrapper=wrapper, rows=rows, sources=sources, pin=pin)


def write_new(path, value):
    with Path(path).open('xb') as stream:
        stream.write(value)
        stream.flush()
        os.fsync(stream.fileno())


def prepare_directories(plan, args):
    base = plan['base']
    need(not base.is_symlink() and (not base.exists() or base.is_dir()), 'PILOT_BASE_INVALID')
    if not base.exists():
        base.mkdir(mode=0o700, exist_ok=False)
    targets = run_paths(base, plan['run_label'])
    tools, inputs, output = (targets[key] for key in ('tools', 'inputs', 'output'))
    for directory in (tools, inputs, output):
        directory.mkdir(mode=0o700, exist_ok=False)
    copies = [(plan['tool'], tools / 'normalize-origin.mjs', args.tool_sha256),
              (plan['runtime'], tools / 'keyif-a01-runtime.json', args.runtime_sha256),
              (plan['wrapper'], tools / 'run-a04-pilot.py', args.wrapper_sha256),
              (plan['contracts'], tools / 'approved-contracts.jsonl', args.contracts_sha256)]
    for original, destination, expected in copies:
        write_new(destination, original.read_bytes())
        need(hash_file(destination) == expected, 'COPIED_TOOL_HASH_MISMATCH')
        destination.chmod(0o444)
    activated = {}
    for row in plan['rows']:
        candidate = activate_contract(row)
        path = inputs / (row['source_id'] + '.json')
        write_new(path, (json.dumps(candidate, allow_nan=False, sort_keys=True) + '\n').encode())
        path.chmod(0o444)
        activated[row['source_id']] = candidate
    tools.chmod(0o555)
    inputs.chmod(0o555)
    return dict(tools=tools, inputs=inputs, output=output, activated=activated)


def container_command(plan, paths, row, name):
    args = ['docker', 'run', '--rm', '--pull=never', '--name', name, '--user', f'{os.getuid()}:{os.getgid()}',
            '--network=none', '--read-only', '--cpus=2', '--memory=2g', '--pids-limit=128',
            '--tmpfs', '/tmp:rw,size=256m', '--entrypoint', 'node']
    for path, readonly in [(tree, True) for tree in plan.get('source_trees', (plan['a01'],))] + [(paths['tools'], True),
                           (paths['inputs'], True), (paths['output'], False)]:
        args += ['--mount', f'type=bind,src={path},dst={path}' + (',readonly' if readonly else '')]
    return args + [PIN['imageId'], '--max-old-space-size=768', str(paths['tools'] / 'normalize-origin.mjs'),
                   '--input', str(paths['inputs'] / (row['source_id'] + '.json')),
                   '--output', str(paths['output'] / row['source_id']),
                   '--worker-module', PIN['workerModule'], '--runtime-receipt', str(paths['tools'] / 'keyif-a01-runtime.json')]



def validate_dropped_names(receipt):
    staged = receipt.get('status') == 'staged'
    proof = receipt.get('proof', {})
    need(isinstance(proof, dict), 'RESULT_DROPPED_NAMES_INVALID')
    if staged:
        need('dropped_texture_names' in receipt and 'dropped_texture_names' in proof, 'RESULT_DROPPED_NAMES_INVALID')
    names, proof_names = receipt.get('dropped_texture_names', []), proof.get('dropped_texture_names', [])
    need(isinstance(names, list) and isinstance(proof_names, list) and names == proof_names, 'RESULT_DROPPED_NAMES_INVALID')
    # Python treats 0 == False == 0.0; validate both shapes before trusting equality.
    for copy_names in (names, proof_names):
        for entry in copy_names:
            need(isinstance(entry, dict) and set(entry) == {'source_index', 'slot_refs', 'name'}
                 and type(entry['source_index']) is int and 0 <= entry['source_index'] <= 2**53-1
                 and isinstance(entry['name'], str) and len(entry['name']) > 0
                 and isinstance(entry['slot_refs'], list) and len(entry['slot_refs']) > 0
                 and all(isinstance(value, str) and re.fullmatch(r'/materials/(0|[1-9][0-9]*)/(?:[^~]|~[01])*Texture', value)
                         for value in entry['slot_refs']), 'RESULT_DROPPED_NAMES_INVALID')
    if names:
        need(staged and receipt.get('action') == 'translate_parent'
             and receipt.get('source_asset_generator') == 'MI2glTF', 'UNEXPECTED_DROPPED_TEXTURE_NAMES')
    return names


def validate_accessor_mapping(receipt, source, output=None):
    proof = receipt.get('proof', {})
    need(isinstance(proof, dict), 'RESULT_ACCESSOR_MAPPING_INVALID')
    mappings = [container['accessor_mapping'] for container in (receipt, proof) if 'accessor_mapping' in container]
    if not mappings:
        return None
    source_accessors = read_glb_json(source).get('accessors', [])
    need(isinstance(source_accessors, list), 'RESULT_ACCESSOR_MAPPING_INVALID')
    count = len(source_accessors)
    for mapping in mappings:
        need(isinstance(mapping, list) and len(mapping) == count, 'RESULT_ACCESSOR_MAPPING_INVALID')
        need(all(isinstance(pair, dict) and set(pair) == {'source_index', 'output_index'}
                 and type(pair['source_index']) is int and type(pair['output_index']) is int for pair in mapping),
             'RESULT_ACCESSOR_MAPPING_INVALID')
        need({pair['source_index'] for pair in mapping} == set(range(count))
             and {pair['output_index'] for pair in mapping} == set(range(count)), 'RESULT_ACCESSOR_MAPPING_INVALID')
    need(all(mapping == mappings[0] for mapping in mappings), 'RESULT_ACCESSOR_MAPPING_INVALID')
    if output is not None:
        output_accessors = read_glb_json(output).get('accessors', [])
        need(isinstance(output_accessors, list) and len(output_accessors) == count, 'RESULT_ACCESSOR_MAPPING_INVALID')
    return mappings[0]


def validate_r5_fields(receipt):
    proof = receipt.get('proof')
    fields = ('position_range_float32_normalized', 'spec_default_fields_added', 'preserved_residual')
    need(isinstance(proof, dict) and all(k in receipt and k in proof for k in fields), 'RESULT_R5_FIELDS_INVALID')
    for value in (receipt, proof):
        count, added, preserved = (value[k] for k in fields)
        need(type(count) is int and 0 <= count <= 2**53-1 and isinstance(added, list), 'RESULT_R5_FIELDS_INVALID')
        for entry in added:
            need(isinstance(entry, dict) and set(entry) == {'location', 'extension', 'key'}
                 and isinstance(entry['location'], str) and (entry['location'] == '' or re.fullmatch(r'/(?:[^~]|~[01])*', entry['location']))
                 and isinstance(entry['extension'], str) and entry['extension'] in SPEC_DEFAULT_FIELDS
                 and isinstance(entry['key'], str) and entry['key'] in SPEC_DEFAULT_FIELDS[entry['extension']], 'RESULT_R5_FIELDS_INVALID')
        need(preserved is None or (isinstance(preserved, list) and len(preserved) == 3 and all(finite(v) for v in preserved)), 'RESULT_R5_FIELDS_INVALID')
    need(all(receipt[k] == proof[k] for k in fields), 'RESULT_R5_FIELDS_INVALID')
    original = proof.get('original_residual')
    need(isinstance(original, list) and len(original) == 3 and all(finite(v) for v in original), 'RESULT_R5_FIELDS_INVALID')
    if receipt.get('action') == 'preserve_bytes':
        need(receipt['position_range_float32_normalized'] == 0 and receipt['spec_default_fields_added'] == []
             and receipt['preserved_residual'] == original and all(abs(v) <= PRESERVE_TOLERANCE for v in original), 'RESULT_R5_FIELDS_INVALID')
    else:
        need(receipt.get('action') == 'translate_parent' and receipt['preserved_residual'] is None
             and any(abs(v) > PRESERVE_TOLERANCE for v in original), 'RESULT_R5_FIELDS_INVALID')


def raw_equal(a, b):
    """JSON deep equality with JS numeric semantics, without bool/number coercion."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if finite(a) and finite(b):
        return a == b and (a != 0 or math.copysign(1, a) == math.copysign(1, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(raw_equal(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(raw_equal(x, y) for x, y in zip(a, b))
    return type(a) is type(b) and a == b


def pointer_token(key):
    return key.replace('~', '~0').replace('/', '~1')


def raw_accessor_uses(j):
    uses, positions, referenced = [], set(), set()
    accessors = j.get('accessors', [])
    for mi, mesh in enumerate(j.get('meshes', [])):
        for pi, primitive in enumerate(mesh.get('primitives', [])):
            prefix = f'/meshes/{mi}/primitives/{pi}'
            attributes = primitive.get('attributes', {})
            sites = [(prefix+'/attributes/'+pointer_token(k), attributes[k], k == 'POSITION') for k in sorted(attributes)]
            if 'indices' in primitive:sites.append((prefix+'/indices', primitive['indices'], False))
            for pointer, index, position in sites:
                need(finite(index) and index == int(index) and 0 <= index < len(accessors), 'RESULT_RAW_ACCESSOR_REFERENCE_MISMATCH')
                index = int(index)
                uses.append((pointer, index));referenced.add(index)
                if position:positions.add(index)
    need(len(referenced) == len(accessors), 'RESULT_UNREFERENCED_RAW_ACCESSOR')
    for index, accessor in enumerate(accessors):
        need(('min' in accessor and 'max' in accessor) if index in positions else ('min' not in accessor and 'max' not in accessor), 'RESULT_RAW_ACCESSOR_RANGE_MISMATCH')
    return uses, positions


def compare_accessor_uses(a, b, changed):
    """Mirror normalize-origin's reference mapping and float32 range exception."""
    source, positions = raw_accessor_uses(a)
    output, _ = raw_accessor_uses(b)
    need(len(source) == len(output), 'RESULT_RAW_ACCESSOR_REFERENCE_MISMATCH')
    forward, reverse, normalized = {}, {}, set()
    missing = object()
    for (pointer, index), (other, target) in zip(source, output):
        need(pointer == other and forward.get(index, target) == target and reverse.get(target, index) == index, 'RESULT_RAW_ACCESSOR_REFERENCE_MISMATCH')
        forward[index], reverse[target] = target, index
        aa, bb = a['accessors'][index], b['accessors'][target]
        for key in ('min', 'max'):
            need((key in aa) == (key in bb), 'RESULT_RAW_ACCESSOR_RANGE_MISMATCH')
            x, y = aa.get(key), bb.get(key)
            if raw_equal(x, y):continue
            need(changed and index in positions and isinstance(x, list) and isinstance(y, list) and len(x) == len(y), 'RESULT_RAW_ACCESSOR_RANGE_MISMATCH')
            for value, result in zip(x, y):
                need(finite(value) and finite(result), 'RESULT_RAW_ACCESSOR_RANGE_MISMATCH')
                try:rounded = struct.unpack('<f', struct.pack('<f', value))[0]
                except (OverflowError, struct.error):raise PilotError('RESULT_RAW_ACCESSOR_RANGE_MISMATCH')
                need(rounded == result, 'RESULT_RAW_ACCESSOR_RANGE_MISMATCH')
            normalized.add(index)
        for key in ('type', 'componentType', 'count', 'normalized'):
            # JS ?? false treats explicit null as the same effective default.
            x, y = aa.get(key, missing), bb.get(key, missing)
            if key == 'normalized':x, y = False if x is None or x is missing else x, False if y is None or y is missing else y
            need(raw_equal(x, y), 'RESULT_RAW_ACCESSOR_METADATA_MISMATCH')
    return len(normalized)


def retained_extension_payloads(j):
    """Mirror raw material-slot projection; extras never supply texture references."""
    projected, entries, slots, referenced = copy.deepcopy(j), {}, [], set()
    textures, images = projected.get('textures', []), projected.get('images', [])
    def source(index):
        need(finite(index) and index == int(index) and 0 <= index < len(textures), 'RESULT_RAW_TEXTURE_REFERENCE_MISMATCH')
        texture = textures[int(index)]
        value = texture.get('source')
        if value is None:value = texture.get('extensions', {}).get('EXT_texture_webp', {}).get('source')
        need(finite(value) and value == int(value) and 0 <= value < len(images), 'RESULT_RAW_TEXTURE_SOURCE_MISMATCH')
        return int(value)
    def texture_slots(value, pointer):
        if isinstance(value, list):items = enumerate(value)
        elif isinstance(value, dict):items = value.items()
        else:return
        for key, child in items:
            key = str(key)
            if key == 'extras':continue
            location = pointer+'/'+pointer_token(key)
            if key.endswith('Texture') and isinstance(child, dict) and finite(child.get('index')) and child['index'] == int(child['index']):
                index = int(child['index'])
                source(index);referenced.add(index);slots.append((location, index, child))
            texture_slots(child, location)
    for i, material in enumerate(projected.get('materials', [])):texture_slots(material, f'/materials/{i}')
    need(len(referenced) == len(textures), 'RESULT_UNREFERENCED_RAW_TEXTURE')
    def add(location, name, data):
        if name == 'EXT_meshopt_compression':return
        need((location, name) not in entries, 'RESULT_RAW_RETAINED_EXTENSION_MISMATCH')
        entries[location, name] = data
    for location, index, info in slots:
        info['index'] = source(index)
        for name, data in textures[index].get('extensions', {}).items():add(location+'/texture', name, data)
    projected.pop('textures', None)
    def visit(value, location):
        if isinstance(value, list):
            for i, item in enumerate(value):visit(item, location+'/'+str(i))
        elif isinstance(value, dict):
            for name, data in value.get('extensions', {}).items():add(location, name, data)
            for key, item in value.items():
                if key != 'extensions':visit(item, location+'/'+key)
    visit(projected, '')
    return entries


def compare_extension_payloads(a, b, changed):
    source, output, added = retained_extension_payloads(a), retained_extension_payloads(b), []
    need(source.keys() == output.keys(), 'RESULT_RAW_RETAINED_EXTENSION_MISMATCH')
    for (location, name), original in source.items():
        data = copy.deepcopy(output[location, name])
        if isinstance(original, dict) and isinstance(data, dict):
            for key in list(data):
                if key in original:continue
                defaults = SPEC_DEFAULT_FIELDS.get(name, {})
                need(changed and key in defaults and raw_equal(data[key], defaults[key]), 'RESULT_RAW_RETAINED_EXTENSION_MISMATCH')
                del data[key]
                added.append(dict(location=location, extension=name, key=key))
        need(raw_equal(original, data), 'RESULT_RAW_RETAINED_EXTENSION_MISMATCH')
    return added


def validate_r5_recomputed(receipt, source, output):
    a, b = read_glb_json(source), read_glb_json(output)
    changed = receipt['action'] == 'translate_parent'
    count = compare_accessor_uses(a, b, changed)
    added = compare_extension_payloads(a, b, changed)
    # Compare records as a multiset: JS localeCompare ordering is host-specific.
    # Shape and exact receipt==proof equality are already enforced above.
    records = lambda values:Counter((v['location'], v['extension'], v['key']) for v in values)
    need(receipt['position_range_float32_normalized'] == count
         and records(receipt['spec_default_fields_added']) == records(added), 'RESULT_R5_EVIDENCE_MISMATCH')


def compare_raw_nodes(source, output, changed):
    need(isinstance(source, list) and isinstance(output, list) and len(source) == len(output), 'RESULT_RAW_NODE_MISMATCH')
    exact, near = 0, []
    identity = dict(translation=[0, 0, 0], rotation=[0, 0, 0, 1], scale=[1, 1, 1])
    def equal(a, b):
        if isinstance(a, bool) or isinstance(b, bool):return type(a) is type(b) and a == b
        if isinstance(a, dict) and isinstance(b, dict):return a.keys() == b.keys() and all(equal(a[k], b[k]) for k in a)
        if isinstance(a, list) and isinstance(b, list):return len(a) == len(b) and all(equal(x,y) for x,y in zip(a,b))
        return a == b
    for node, (original, final) in enumerate(zip(source, output)):
        need(isinstance(original, dict) and isinstance(final, dict), 'RESULT_RAW_NODE_MISMATCH')
        a = copy.deepcopy(original)
        if changed:
            for key, unit in identity.items():
                if key not in a or key in final:continue
                value = a[key]
                need(isinstance(value, list) and len(value) == len(unit) and all(finite(v) and abs(v-u) <= SDK_IDENTITY_TOLERANCE for v,u in zip(value, unit)), 'RESULT_RAW_NODE_MISMATCH')
                if all(v == u for v,u in zip(value, unit)):exact += 1
                else:
                    need(key == 'scale' and all(struct.unpack('<f', struct.pack('<f', v))[0] in FLOAT32_IDENTITY_SCALES for v in value), 'RESULT_RAW_NODE_MISMATCH')
                    near.append(dict(node=node, key=key, value=value))
                del a[key]
        need(equal(a, final), 'RESULT_RAW_NODE_MISMATCH')
    return dict(dropped_identity_trs=exact, dropped_near_identity_trs=near)


def validate_trs_records(receipt, source, output):
    changed = receipt['action'] == 'translate_parent'
    a, b = read_glb_json(source), read_glb_json(output)
    nodes = b.get('nodes', [])
    expected = compare_raw_nodes(a.get('nodes', []), nodes[:-1] if changed else nodes, changed)
    proof = receipt.get('proof', {})
    for container in (receipt, proof):
        need(type(container.get('dropped_identity_trs')) is int and container['dropped_identity_trs'] >= 0
             and isinstance(container.get('dropped_near_identity_trs'), list), 'RESULT_TRS_RECORDS_INVALID')
        for entry in container['dropped_near_identity_trs']:
            need(isinstance(entry, dict) and set(entry) == {'node', 'key', 'value'} and type(entry['node']) is int and entry['node'] >= 0
                 and entry['key'] == 'scale' and isinstance(entry['value'], list) and len(entry['value']) == 3
                 and all(finite(v) for v in entry['value']), 'RESULT_TRS_RECORDS_INVALID')
        need(all(container[k] == expected[k] for k in expected), 'RESULT_TRS_RECORDS_INVALID')
    if not changed:need(expected == dict(dropped_identity_trs=0, dropped_near_identity_trs=[]), 'RESULT_TRS_RECORDS_INVALID')
    return expected


def verify_result(plan, paths, row, tool_hash):
    sid = row['source_id']
    directory = paths['output'] / sid
    rp = directory / 'receipt.json'
    need(not directory.is_symlink() and directory.resolve(strict=True).parent == paths['output'].resolve(strict=True), 'OUTPUT_DIRECTORY_INVALID')
    need(not rp.is_symlink() and rp.resolve(strict=True).is_relative_to(directory.resolve(strict=True)), 'RECEIPT_PATH_INVALID')
    receipt = strict_json(rp.read_bytes())
    need(receipt.get('schema_version') == 1 and receipt.get('recipe_version') == VERSION
         and receipt.get('terminal') is True and receipt.get('source_id') == sid
         and all(receipt.get(k) is False for k in ('import_ready', 'visual_pass', 'provenance_pass'))
         and receipt.get('source_hash_unchanged') is True and receipt.get('tool_sha256') == tool_hash
         and receipt.get('metadata') == paths['activated'][sid]
         and receipt.get('source', {}).get('sha256') == row['input_sha256']
         and Path(receipt.get('source', {}).get('path', '')).resolve() == plan['sources'][sid]
         and receipt.get('runtime') == plan['pin'], 'RESULT_RECEIPT_INVALID')
    status = receipt.get('status')
    need(status == row['pilot_expected_status'], 'UNEXPECTED_PILOT_STATUS')
    names = validate_dropped_names(receipt)
    staged = None
    if status == 'staged':
        validate_r5_fields(receipt)
        need(receipt.get('action') == row['pilot_expected_action'], 'UNEXPECTED_PILOT_ACTION')
        need(receipt.get('source_asset_generator') == row['source_asset_generator'], 'RESULT_SOURCE_GENERATOR_MISMATCH')
        generator = WRITER_GENERATOR if receipt['action'] == 'translate_parent' else row['source_asset_generator']
        need('output_asset_generator' in receipt and receipt['output_asset_generator'] == generator, 'RESULT_WRITER_GENERATOR_MISMATCH')
        translation = [-v if v != 0 else 0 for v in residual(row['expected_bounds'])] if receipt['action'] == 'translate_parent' else [0, 0, 0]
        need(receipt.get('translation') == translation, 'RESULT_TRANSLATION_MISMATCH')
        staged = directory / 'staged.glb'
        need(not staged.is_symlink() and staged.resolve(strict=True).is_relative_to(directory.resolve(strict=True)), 'OUTPUT_PATH_MISMATCH')
        output = receipt.get('output', {})
        need(Path(output.get('path', '')).resolve() == staged.resolve()
             and output.get('sha256') == hash_file(staged) and output.get('bytes') == staged.stat().st_size,
             'OUTPUT_HASH_MISMATCH')
        need(read_asset(staged).get('generator') == generator, 'OUTPUT_RAW_GENERATOR_MISMATCH')
        validate_trs_records(receipt, plan['sources'][sid], staged)
        if receipt['action'] == 'preserve_bytes':
            need(output['sha256'] == row['input_sha256'], 'PRESERVED_BYTES_MISMATCH')
    else:
        need(receipt.get('reason') == 'UNRESOLVED_OR_EXCLUDED_BINDING' and receipt.get('output') is None
             and not (directory / 'staged.glb').exists(), 'EXPECTED_CONTRACT_QUARANTINE_REQUIRED')
    mapping = validate_accessor_mapping(receipt, plan['sources'][sid], staged)
    if staged is not None:validate_r5_recomputed(receipt, plan['sources'][sid], staged)
    return dict(source_id=sid, status=status, action=receipt.get('action'), reason=receipt.get('reason'),
                dropped_texture_names=names, accessor_mapping=mapping,
                source_asset_generator=receipt.get('source_asset_generator', row['source_asset_generator']),
                output_asset_generator=receipt.get('output_asset_generator'), translation=receipt.get('translation'),
                receipt_path=str(rp), receipt_sha256=hash_file(rp), import_ready=False)


def run_one(plan, paths, row, args, *, runner=subprocess.run):
    sid = row['source_id']
    name = 'keyif-a04-pilot-' + uuid.uuid4().hex[:12]
    result = dict(source_id=sid, status='execution_failure', action=None, reason=None,
                  source_asset_generator=row['source_asset_generator'], output_asset_generator=None,
                  translation=None, import_ready=False)
    try:
        need(hash_file(plan['sources'][sid]) == row['input_sha256'], 'SOURCE_CHANGED_BEFORE_RUN')
        with (paths['output'] / (sid + '.log')).open('x') as log:
            try:
                completed = runner(container_command(plan, paths, row, name), stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=subprocess.STDOUT, timeout=180, check=False)
            except subprocess.TimeoutExpired:
                try:
                    stopped = runner(['docker', 'stop', '--time', '1', name], stdin=subprocess.DEVNULL,
                                     capture_output=True, timeout=15, check=False)
                except subprocess.TimeoutExpired:
                    stopped = None
                if stopped is None or stopped.returncode != 0:
                    runner(['docker', 'kill', name], stdin=subprocess.DEVNULL,
                           capture_output=True, timeout=10, check=False)
                raise PilotError('CONTAINER_TIMEOUT') from None
        need(completed.returncode == 0, 'CONTAINER_EXIT_FAILURE')
        result = verify_result(plan, paths, row, args.tool_sha256)
    except Exception as error:
        result['reason'] = str(error) if isinstance(error, PilotError) else type(error).__name__
    finally:
        result['source_hash_unchanged'] = same_hash(plan['sources'][sid], row['input_sha256'])
        if not result['source_hash_unchanged']:
            result.update(status='execution_failure', reason='SOURCE_CHANGED_AFTER_RUN')
    return result


def execute(plan, args):
    paths = prepare_directories(plan, args)
    results = []
    observations = paths['output'] / 'observations.jsonl'
    with observations.open('x') as stream, ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(run_one, plan, paths, row, args) for row in plan['rows']]
        for future in as_completed(futures):
            result = future.result()
            results.append(result)
            line = json.dumps(result, allow_nan=False, sort_keys=True)
            stream.write(line + '\n')
            stream.flush()
            os.fsync(stream.fileno())
            print(line, flush=True)
    originals_ok = all(same_hash(plan['sources'][r['source_id']], r['input_sha256']) for r in plan['rows'])
    copies_ok = (same_hash(paths['tools'] / 'normalize-origin.mjs', args.tool_sha256)
                 and same_hash(paths['tools'] / 'keyif-a01-runtime.json', args.runtime_sha256)
                 and same_hash(paths['tools'] / 'run-a04-pilot.py', args.wrapper_sha256)
                 and same_hash(paths['tools'] / 'approved-contracts.jsonl', args.contracts_sha256))
    statuses = dict(Counter(result['status'] for result in results))
    expected = dict(Counter(row['pilot_expected_status'] for row in plan['rows'])) if plan.get('cohort') else {'staged': 6, 'quarantined': 1}
    passed = statuses == expected and len(results) == len(plan['rows']) and originals_ok and copies_ok
    summary = dict(explicit_candidates=len(plan['rows']), cohort=plan.get('cohort', False), run_label=plan['run_label'], statuses=statuses, import_ready=0,
                   all_originals_unchanged=originals_ok, reviewed_tools_unchanged=copies_ok,
                   expected_results_match=passed, max_concurrency=2)
    temporary = paths['output'] / ('.SUMMARY-' + uuid.uuid4().hex + '.tmp')
    write_new(temporary, (json.dumps(summary, sort_keys=True, allow_nan=False) + '\n').encode())
    try:
        os.link(temporary, paths['output'] / 'SUMMARY.json')
    finally:
        temporary.unlink()
    return 0 if passed else 1


def parser():
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument('--run-label', required=True, type=validate_run_label)
    result.add_argument('--cohort', action='store_true', help='root-approved cohort contracts with per-row expectations')
    for name in ('contracts', 'tool', 'runtime-receipt'):
        result.add_argument('--' + name, required=True, type=Path)
    for name in ('contracts-sha256', 'tool-sha256', 'runtime-sha256', 'wrapper-sha256'):
        result.add_argument('--' + name, required=True)
    return result


def main():
    try:
        args = parser().parse_args()
        plan = preflight(args)
        return execute(plan, args)
    except Exception as error:
        code = str(error) if isinstance(error, PilotError) else type(error).__name__
        print(json.dumps(dict(status='preflight_or_wrapper_failure', reason=code, import_ready=0)), flush=True)
        return 1


if __name__ == '__main__':
    sys.exit(main())
