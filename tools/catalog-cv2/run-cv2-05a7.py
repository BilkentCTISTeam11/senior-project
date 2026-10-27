#!/usr/bin/env python3
"""CV2-05a7 offline stage controller. No network, database or implicit acceptance."""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import time
import struct
import subprocess
import sys
import uuid

EQUIVALENTS_SHA = 'bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2'
BASE_COMPLETED_SHA = 'acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b'
BASE_MANIFEST_SHA = '0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f'
CONTRACT_SCRIPT = "import fs from 'node:fs';const a=await import(process.argv[2]);console.log(JSON.stringify(fs.readFileSync(process.argv[3],'utf8').trim().split('\\n').filter(Boolean).map(s=>a.contractReason(JSON.parse(s)))));"
MAX_CONTAINER_OUTPUT = 1024 * 1024
BASE_EXPECTATIONS_SHA = '67fe5ed4ead0395e795963f38a638310b1b5eb66bd5a3aaa3d13afa70eb974fc'
WORKER = 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'
BLENDER = 'sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
WORKER_MODULE = '/app/worker/dist/glb.js'
WORKER_SHA = '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'
TOOLS = {
    'prepare.mjs': '88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90',
    'normalize-origin.mjs': 'bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3',
    'decode-evidence.mjs': 'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0',
    'render-evidence.py': '2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632',
    'keyif-a01-runtime.json': '5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84',
    'fit-nominal.mjs': '4fe5df0f7eb3d40c4bbf6bf6ae3da1efb0345428f126511457c5e722c83fd946',
    'build-a09-final-manifest.py': 'f51e38193e63c53ba6f5a1b08a15da7748701566981ee21cb44bc97fe940556f',
}
# source_id: (category, approved scale, A04 anchor, SURFACE hint, scene)
ITEMS = {
    'basin-countertop-rect': ('lavabo', .9512, 'FLOOR', True, 'bath_counter'),
    'basin-pedestal': ('lavabo-dolabi', .9259, 'FLOOR', False, 'bath_floor'),
    'bin-steel-50l': ('kutu-sepet', 1.0267, 'FLOOR', False, 'kitchen_floor'),
    'coffee-machine-espresso': ('kucuk-ev-aleti', .9250, 'FLOOR', True, 'kitchen_counter'),
    'coffee-maker-drip': ('kucuk-ev-aleti', .8158, 'FLOOR', True, 'kitchen_counter'),
    'fan-tower': ('vantilator', .8962, 'FLOOR', False, 'living_floor'),
    'faucet-basin': ('batarya', .7061, 'FLOOR', True, 'bath_counter'),
    'hob-ceramic-77': ('ocak', .9896, 'FLOOR', True, 'kitchen_counter'),
    'hob-induction-portable': ('ocak', .9919, 'FLOOR', True, 'kitchen_counter'),
    'split-ac-indoor': ('klima', 1.0658, 'WALL', False, 'living_wall'),
    'toaster-oven': ('kucuk-ev-aleti', 1.1599, 'FLOOR', True, 'kitchen_counter'),
    'tv-40-stand': ('televizyon', .9891, 'FLOOR', True, 'tv_unit'),
    'water-heater-instant-3l': ('termosifon', .8899, 'WALL', False, 'bath_wall'),
    'fixture-hob-ceramic-60': ('ocak', None, 'FLOOR', True, 'existing'),
    'fixture-hob-gas-60': ('ocak', None, 'FLOOR', True, 'existing'),
}
IDS = tuple(sorted(ITEMS))
HOBS = tuple(sid for sid in IDS if sid.startswith('fixture-'))
STAGES = ['scale', 'a01-pre', 'render-pre', 'contracts-pending', 'contracts-approved', 'a04', 'a01-final', 'render-final', 'room', 'ledger']
PASS = {'staged', 'numeric_pass', 'evidence_only', 'rendered_pending_review', 'pending', 'approved', 'pass', 'passthrough'}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(',', ':')) + '\n').encode()


def strict(raw):
    def pairs(items):
        out = {}
        for key, value in items:
            need(key not in out, 'duplicate_json_key')
            out[key] = value
        return out
    def bad(_):
        raise ValueError('nonfinite_json')
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=bad)


def rows(raw):
    return [strict(line) for line in raw.splitlines() if line.strip()]


def safe(path, exists=True):
    path = Path(path).absolute()
    need('..' not in path.parts and 'renoda-veri' not in path.parts and not any(c in str(path) for c in ',\n\r\0'), 'unsafe_path')
    need(all(not p.is_symlink() for p in (path, *path.parents)), 'symlink_forbidden')
    if exists:
        need(path.exists() and path.resolve(strict=True) == path, 'missing_or_unsafe_path')
    return path


def read(path, sha=None):
    path = safe(path)
    need(path.is_file() and path.stat().st_size <= 128 * 1024**2, 'input_size_or_type')
    raw = path.read_bytes()
    need(sha is None or digest(raw) == sha, 'hash_mismatch')
    return raw


def ref(path):
    path = safe(path)
    return dict(path=str(path), sha256=digest(read(path)))


def checked_json(spec):
    return strict(read(spec['path'], spec['sha256']))


def new_file(path, raw):
    path = safe(path, exists=False)
    with path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def dimensions_match(actual, target):
    return isinstance(actual, dict) and all(type(actual.get(k)) in (int, float) and abs(actual[k] - target[k]) <= .0006 + 1e-9 for k in ('width', 'depth', 'height'))


def source_basis(receipt, equivalent):
    if equivalent['id'] == 'toaster-oven' and receipt.get('status') == 'staged' and dimensions_match(receipt.get('final', {}).get('dimensions'), equivalent['modelDims']):
        return dict(source_basis='a02_staged', **receipt['output'])
    need(dimensions_match(receipt.get('source', {}).get('dimensions'), equivalent['modelDims']), 'source_model_dims_mismatch')
    return dict(source_basis='a02_source', path=receipt['source_path'], sha256=receipt['input_sha256'])


def pin_required(value):
    need(isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value), 'required_sha256_pin')
    return value


def declared_roots(base):
    catalog = safe(base).parent
    need(catalog not in (Path('/'), Path.home()), 'root_too_broad')
    return [catalog, *[catalog.parent / name for name in ('seed-abo', 'seed-fixtures', 'seed-sam3d')]]


def confined(path, roots, exists=True):
    path = safe(path, exists=exists)
    need(any(path.is_relative_to(safe(root, exists=False)) for root in roots), 'path_outside_roots')
    return path


def output_dir(base, stage):
    path = safe(base / (stage + '-v1'), exists=False)
    need(not path.exists(), 'stage_output_exists_archive_failed_attempt')
    return path


def bounded_execute(argv, *, check, capture_output, timeout):
    """Drain pipes with a total 1 MiB cap; never buffer an unbounded child stream."""
    with subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        streams = {proc.stdout: bytearray(), proc.stderr: bytearray()}
        deadline = time.monotonic() + timeout
        try:
            with selectors.DefaultSelector() as selector:
                for stream in streams: selector.register(stream, selectors.EVENT_READ)
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0: raise subprocess.TimeoutExpired(argv, timeout)
                    for key, _ in selector.select(min(remaining, .25)):
                        data = os.read(key.fileobj.fileno(), 65536)
                        if not data: selector.unregister(key.fileobj); continue
                        streams[key.fileobj].extend(data)
                        need(sum(map(len, streams.values())) <= MAX_CONTAINER_OUTPUT, 'container_output_limit')
            remaining = deadline - time.monotonic()
            if remaining <= 0: raise subprocess.TimeoutExpired(argv, timeout)
            proc.wait(timeout=remaining)
            stdout, stderr = bytes(streams[proc.stdout]), bytes(streams[proc.stderr])
            if check and proc.returncode:
                raise subprocess.CalledProcessError(proc.returncode, argv, stdout, stderr)
            return subprocess.CompletedProcess(argv, proc.returncode, stdout, stderr)
        except BaseException:
            proc.kill(); proc.wait()
            raise


def container_argv(tool_dir, writable, readonly, entrypoint, arguments, *, room=False, a01=False, roots=None):
    roots = roots or declared_roots(Path(tool_dir).parent)
    writable, tool_dir = confined(writable, roots), confined(tool_dir, roots)
    need(os.getuid() != 0, 'root_uid_forbidden')
    need(writable.is_dir() and not tool_dir.is_relative_to(writable) and not writable.is_relative_to(tool_dir), 'unsafe_container_output')
    need(entrypoint in ('node', 'blender'), 'unsupported_entrypoint')
    name = 'cv2-05a7-' + uuid.uuid4().hex
    memory = '3g' if a01 else '2g'
    argv = ['docker', 'run', '--rm', '--pull=never', '--name', name, '--user', f'{os.getuid()}:{os.getgid()}', '--network=none', '--ipc=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--cpus=2', '--memory=' + memory, '--memory-swap=' + memory, '--pids-limit=128', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=256m', '--env', 'HOME=/tmp']
    mounts = list(dict.fromkeys([tool_dir, *[confined(p, roots) for p in readonly]]))
    argv += ['--mount', f'type=bind,src={writable},dst={writable}']
    for path in mounts:
        need(path != writable and not writable.is_relative_to(path), 'readonly_input_is_output')
        argv += ['--mount', f'type=bind,src={path},dst={path},readonly']
    need([argv[i + 1] for i, arg in enumerate(argv[:-1]) if arg in ('--env', '-e')] == ['HOME=/tmp'], 'env_forwarding')
    argv += ['--entrypoint', entrypoint, BLENDER if entrypoint == 'blender' else WORKER, *map(str, arguments)]
    need('--privileged' not in argv and all('docker.sock' not in part for part in argv), 'unsafe_container_flags')
    return argv, name, 900 if room else 180


def run_container(tool_dir, writable, inputs, entrypoint, arguments, *, tools_list_sha256=None, roots=None, room=False, a01=False, execute=bounded_execute):
    pin_required(tools_list_sha256)
    roots = roots or declared_roots(Path(tool_dir).parent)
    pins = {str(confined(p, roots)): digest(read(p)) for p in inputs if Path(p).is_file()}
    argv, name, timeout = container_argv(tool_dir, writable, inputs, entrypoint, arguments, room=room, a01=a01, roots=roots)
    # Verify against the externally supplied list immediately before EACH container.
    check_tools_list(tool_dir, tools_list_sha256, require_room=room)
    try:
        result = execute(argv, check=True, capture_output=True, timeout=timeout)
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError, ValueError) as error:
        try:
            execute(['docker', 'stop', '--time', '5', name], check=False, capture_output=True, timeout=10)
        finally:
            execute(['docker', 'kill', name], check=False, capture_output=True, timeout=10)
        if isinstance(error, subprocess.TimeoutExpired): raise ValueError('container_timeout') from None
        if isinstance(error, subprocess.CalledProcessError):
            tail = (error.stderr or b'')[-4096:]
            if isinstance(tail, bytes): tail = tail.decode('utf8', errors='replace')
            raise ValueError('container_failed stderr_tail=' + tail) from None
        raise
    finally:
        for path, sha in pins.items(): read(path, sha)
        check_tools_list(tool_dir, tools_list_sha256, require_room=room)
    need(len(result.stdout or b'') <= MAX_CONTAINER_OUTPUT and len(result.stderr or b'') <= MAX_CONTAINER_OUTPUT, 'container_output_limit')
    return result.stdout


def previous_summary(base, stage, sha):
    index = STAGES.index(stage)
    need(index > 0 and re.fullmatch('[0-9a-f]{64}', sha or ''), 'previous_summary_pin_required')
    spec = ref(base / (STAGES[index - 1] + '-v1') / 'SUMMARY.json')
    need(spec['sha256'] == sha, 'previous_summary_hash_mismatch')
    value = checked_json(spec)
    need(value['stage'] == STAGES[index - 1] and set(value['items']) == set(IDS), 'previous_summary_identity')
    return value


def summary(stage, previous, outcomes):
    items = copy.deepcopy(previous['items']) if previous else {sid: dict(last_stage='scale', status='not_attempted', passed=False) for sid in IDS}
    need(set(outcomes) <= set(IDS), 'unknown_stage_identity')
    for sid, outcome in outcomes.items():
        need(outcome.get('terminal') is True, 'missing_terminal_outcome')
        items[sid] = dict(outcome, last_stage=stage, passed=outcome.get('status') in PASS)
    return dict(schema='keyif.cv2-05a7-stage/1', stage=stage, items=items, import_ready=False)


def replace_json_values(text, replacements):
    """Replace only existing JSON value token spans; preserve every other UTF-8 byte."""
    spans, decoder = {}, json.JSONDecoder()
    def walk(pos, keys=()):
        while text[pos].isspace():
            pos += 1
        start = pos
        if text[pos] == '{':
            pos += 1
            while True:
                while text[pos].isspace(): pos += 1
                if text[pos] == '}': pos += 1; break
                key, pos = decoder.raw_decode(text, pos)
                while text[pos].isspace(): pos += 1
                need(text[pos] == ':', 'invalid_json')
                pos = walk(pos + 1, (*keys, key))
                while text[pos].isspace(): pos += 1
                if text[pos] == ',': pos += 1; continue
                need(text[pos] == '}', 'invalid_json'); pos += 1; break
        else:
            _, pos = decoder.raw_decode(text, pos)
        spans[keys] = (start, pos)
        return pos
    strict(text)
    walk(0)
    changes = []
    for keys, value in replacements.items():
        need(keys in spans, 'approval_field_missing')
        start, end = spans[keys]
        changes.append((start, end, json.dumps(value, ensure_ascii=False, allow_nan=False)))
    for start, end, replacement in sorted(changes, reverse=True):
        text = text[:start] + replacement + text[end:]
    return text


def decisions_index(value, allowed):
    entries = value.get('rows') if isinstance(value, dict) else None
    need(isinstance(entries, list), 'decisions_shape')
    result = {}
    for row in entries:
        sid = row.get('source_id')
        need(sid in allowed and sid not in result and row.get('decision') in ('approve', 'pass', 'hold', 'fail') and isinstance(row.get('note'), str) and row['note'].strip() and re.fullmatch(r'\d{4}-\d{2}-\d{2}(?:T.*)?', row.get('decided_at', '')), 'decision_contract')
        result[sid] = row
    return result


def approve_contracts(pending_raw, decisions, validate):
    originals = [line for line in pending_raw.decode().splitlines(keepends=True) if line.strip()]
    by_id = {strict(line)['source_id']: line for line in originals}
    need(len(by_id) == len(originals) and set(by_id) <= set(IDS), 'pending_id_set')
    approved, output = [], []
    for sid, decision in decisions_index(decisions, by_id).items():
        if decision['decision'] != 'approve':
            continue
        line = by_id[sid]
        need(strict(line).get('root_approval') == 'pending', 'already_approved')
        replacements = {('root_approval',): 'approved'}
        for evidence in ('placement_evidence', 'front_evidence'):
            replacements.update({(evidence, 'approved'): True, (evidence, 'reviewer'): 'owner (Ulaş)', (evidence, 'rationale'): strict(line)[evidence]['rationale'] + '\n' + decision['decided_at'] + ': ' + decision['note']})
        need(ITEMS[sid][3] or 'SURFACE' not in decision['note'].upper(), 'owner_mount_override_forbidden')
        changed = replace_json_values(line, replacements)
        approved.append(strict(changed)); output.append(changed)
    need(validate(approved) == [None] * len(approved), 'a04_contract_reason')
    return ''.join(output).encode()


def ledger_rows(finals, renders, rooms, decisions):
    decision_map = decisions_index(decisions, set(IDS))
    result = []
    for sid, decision in sorted(decision_map.items()):
        need(decision['decision'] in ('pass', 'hold', 'fail') and sid in finals and sid in renders and sid in rooms, 'ledger_evidence_missing')
        final, render, room = checked_json(finals[sid]), checked_json(renders[sid]), checked_json(rooms[sid])
        primary = final['primary']
        read(primary['path'], primary['sha256'])
        need(final['source_id'] == render['source_id'] == room['source_id'] == sid and render.get('terminal') is True and render.get('status') == 'evidence_only' and render['source']['sha256'] == primary['sha256'] and room['source_sha256'] == primary['sha256'] and room.get('status') == 'rendered_pending_review' and room.get('source_hash_unchanged') is True and room.get('model_unchanged') is True, 'ledger_hash_binding')
        for view in render.get('views', []): read(view['path'], view['sha256'])
        read(room['image_path'], room['image_sha256'])
        result.append(dict(source_id=sid, primary_sha256=primary['sha256'], appearance_decision=decision['decision'], reviewer='owner (Ulaş)', decided_at=decision['decided_at'], render_receipt_sha256=renders[sid]['sha256'], room_receipt_sha256=rooms[sid]['sha256'], note=decision['note']))
    return dict(rows=result)


def load_base(catalog):
    final = catalog / 'a09-20261026/final-v1'
    marker_raw = read(final / 'COMPLETED.json')
    need(digest(marker_raw) == BASE_COMPLETED_SHA, 'base_completed_pin')
    marker = strict(marker_raw)
    inputs = strict(read(final / 'INPUTS.json', marker['files']['INPUTS.json']))
    manifest = read(final / 'final-manifest-v1.jsonl', marker['files']['final-manifest-v1.jsonl'])
    need(digest(manifest) == BASE_MANIFEST_SHA, 'base_manifest_pin')
    return {row['sourceId']: row for row in rows(manifest)}, inputs


def discover(catalog, controls=None):
    catalog = safe(catalog)
    controls = safe(controls or Path(__file__).parent)
    expectations = strict(read(controls / 'cv2-05a7-base-expectations.json', BASE_EXPECTATIONS_SHA))['items']
    equivalents = strict(read(controls / 'CV2-05a6-sam-equivalents.json', EQUIVALENTS_SHA))['items']
    base_records, inputs = load_base(catalog)
    pack_pin = next((p for p in inputs['artifacts'] if p.get('kind') == 'input_pack'), None)
    need(pack_pin is not None, 'input_pack_pin_missing')
    pack_path = catalog / 'a09-20261026/control-v1/build-inputs.json'
    pack = strict(read(pack_path, pack_pin['sha256']))
    check_pack_roots(pack, catalog)
    a02_spec = pack['inputs']['a02']
    a02_rows = rows(read(catalog / a02_spec['path'], a02_spec['sha256']))
    a02 = {row['source_id']: row for row in a02_rows}
    roles_spec = pack['inputs']['category_roles']
    roles = strict(read(catalog / roles_spec['path'], roles_spec['sha256']))
    for slug in ('lavabo', 'batarya', 'kucuk-ev-aleti', 'ocak'):
        need(roles.get(slug, {}).get('mounts') == ['surface'], 'category_mount_pin')
    need('surface' in roles.get('televizyon', {}).get('mounts', []), 'category_mount_pin')
    result = {}
    for sid in IDS:
        actual = base_records[sid]
        need({key: actual[key] if key != 'flags' else sorted(flag['code'] for flag in actual['flags']) for key in ('status', 'reasons', 'flags')} == expectations[sid], 'base_expectation_mismatch')
        if sid in HOBS:
            # Authenticated original A01/A03 refs are retained in A's reconciliation.
            folder, view_folder, prefix, suffix = ('fix3-results-v1', 'render-fix3-v1', '82ff7f42', '008a') if sid == HOBS[0] else ('curated-inspection-results-v1', 'render-cohort-v1', 'a8bc14d4', 'a19fa3')
            original = catalog / f'a01-20261023/{folder}/run-01/{sid}/receipt.json'
            original_raw = read(original)
            need(digest(original_raw).startswith(prefix) and digest(original_raw).endswith(suffix), 'hob_original_pin')
            a01 = strict(original_raw)
            primary_sha = a01['primary']['sha256']
            need(primary_sha.startswith('871aef06' if sid == HOBS[0] else '3fe63153') and primary_sha.endswith('2e3e' if sid == HOBS[0] else '4ed9'), 'hob_primary_pin')
            read(a01['primary']['path'], primary_sha)
            render_ref = ref(catalog / f'a03-20261023/{view_folder}/{sid}/receipt.json')
            need(render_ref['sha256'].startswith('601c8654' if sid == HOBS[0] else '29006c84') and render_ref['sha256'].endswith('2d89' if sid == HOBS[0] else '291e'), 'hob_render_pin')
            need(checked_json(render_ref)['source']['sha256'] == primary_sha, 'hob_render_binding')
            result[sid] = dict(base=expectations[sid], a01_ref=ref(original), render_ref=render_ref)
            continue
        equivalent = next(item for item in equivalents if item['id'] == sid)
        receipt_path = catalog / f'a02-20261023/batch33-results-e1/{sid}/receipt.json'
        receipt_raw = read(receipt_path)
        receipt = strict(receipt_raw)
        need(receipt == a02[sid] and receipt['tool_sha256'] == TOOLS['fit-nominal.mjs'], 'a02_index_or_tool_pin')
        basis = source_basis(receipt, equivalent)
        read(basis['path'], basis['sha256'])
        if basis['source_basis'] == 'a02_staged':
            need(receipt['status'] == 'staged' and Path(basis['path']).name == 'staged.glb', 'a02_staged_basis')
        image = catalog.parent / 'seed-sam3d/out' / (sid + '-studio.png')
        image_raw = read(image)
        need(image_raw[:8] == b'\x89PNG\r\n\x1a\n' and min(struct.unpack('>II', image_raw[16:24])) >= 800, 'studio_image_size')
        result[sid] = dict(base=expectations[sid], basis=basis, a02_receipt=dict(path=str(receipt_path), sha256=digest(receipt_raw)), metadata=receipt['metadata'], studio=ref(image))
    return dict(items=result, input_pack=ref(pack_path), base_completed=ref(catalog / 'a09-20261026/final-v1/COMPLETED.json'), base_manifest=ref(catalog / 'a09-20261026/final-v1/final-manifest-v1.jsonl'), category_roles_checked=True)


def check_pack_roots(pack, catalog):
    roots = {'catalog': catalog, 'abo': catalog.parent / 'seed-abo', 'fixtures': catalog.parent / 'seed-fixtures', 'sam': catalog.parent / 'seed-sam3d'}
    for spec in pack['inputs'].values():
        need(isinstance(spec, dict) and spec.get('root') in roots, 'pack_input_root')
        rel = Path(spec.get('path', ''))
        need(bool(spec.get('path')) and not rel.is_absolute() and '..' not in rel.parts, 'pack_input_path')
        confined(roots[spec['root']] / rel, list(roots.values()))


def check_tools_list(tools, expected_sha, require_room=False):
    tools = safe(tools)
    listing_raw = read(tools / 'cv2-05a7-tools.sha256', pin_required(expected_sha))
    names, pins = set(), {}
    for line in listing_raw.decode().splitlines():
        if not line or line.startswith('#'): continue
        sha, name = line.split('  ', 1)
        need(re.fullmatch('[0-9a-f]{64}', sha) and name not in ('.', '..') and '/' not in name and name not in names, 'tools_hash_list_shape')
        names.add(name); pins[name] = sha
        read(tools / name, sha)
    need(set(TOOLS) | {'fit-explicit-scale.mjs', 'run-cv2-05a7.py', 'build-cv2-05a7-supplement.py', 'cv2-05a7-base-expectations.json'} <= names, 'tools_hash_list_incomplete')
    actual = {file.name for file in tools.iterdir()}
    # Every listed artifact is staged as a regular file; no extra code is mounted.
    need(actual == names | {'cv2-05a7-tools.sha256'} and all(file.is_file() for file in tools.iterdir()), 'tools_file_set_mismatch')
    need(digest(read(__file__)) == pins['run-cv2-05a7.py'], 'runner_self_hash_mismatch')
    if require_room: need('render-room-cv2.py' in names, 'room_renderer_pin_missing')
    return digest(listing_raw)


def git_proof(path, proof):
    raw = read(path)
    blob = hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()
    matches = []
    for line in read(proof).decode().splitlines():
        meta, separator, file = line.partition('\t')
        if separator and Path(file).name == Path(path).name:
            fields = meta.split()
            need(len(fields) == 3 and fields[0] == '100644' and fields[2] == '0', 'git_proof_shape')
            matches.append(fields[1])
    need(matches == [blob], 'committed_upload_proof_mismatch')


def preflight(base, tools_list_sha256):
    tools, control = base / 'tools-reviewed-v1', base / 'control-v1'
    check_tools_list(tools, tools_list_sha256)
    for name in ('fit-explicit-scale.mjs', 'run-cv2-05a7.py', 'build-cv2-05a7-supplement.py', 'render-room-cv2.py', 'cv2-05a7-tools.sha256'):
        git_proof(tools / name, control / 'HASHES.git')
    for name in ('cv2-05a7-base-expectations.json', 'CV2-05a6-sam-equivalents.json', 'CV2-05a5-final-manifest-adapter.md'):
        git_proof(control / name, control / 'HASHES.git')
    for name, sha in TOOLS.items(): read(tools / name, sha)
    expected = read(control / 'cv2-05a7-base-expectations.json', BASE_EXPECTATIONS_SHA)
    need(set(strict(expected)['items']) == set(IDS), 'expectation_id_set')
    runtime = strict(read(tools / 'keyif-a01-runtime.json', TOOLS['keyif-a01-runtime.json']))
    need(runtime['imageId'] == WORKER and runtime['workerModule'] == WORKER_MODULE and runtime['workerSha256'] == WORKER_SHA, 'runtime_identity')
    for image in (WORKER, BLENDER):
        result = subprocess.run(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], check=True, capture_output=True, timeout=10)
        need(result.stdout.decode().strip() == image, 'container_image_pin')
    return discover(base.parent, control)


def pending_contract(sid, a01, a01_ref, render_ref):
    primary = a01['primary']
    category, _, anchor, surface, _ = ITEMS[sid]
    rationale = 'CV2-05a7 owner review pending; ' + ('SURFACE ' if surface else '') + category
    if sid in HOBS: rationale += '; CV2-05a5 §4 ordinary SURFACE ocak; recessed placement deferred to CV2-09'
    evidence = dict(approved=False, source_sha256=primary['sha256'], reviewer='pending', view_receipt_path=render_ref['path'], view_receipt_sha256=render_ref['sha256'], rationale=rationale)
    return dict(schema_version=1, source_id=sid, source_path=primary['path'], input_sha256=primary['sha256'], expected_bounds=primary['stats']['bounds'], expected_dimensions=primary['stats']['size'], a01_receipt=a01_ref, anchor=anchor, binding_class='ordinary_product', origin_policy='editor_bbox_bottom_center', root_approval='pending', placement_evidence=dict(evidence, anchor=anchor), front_evidence=dict(evidence, front_basis='+Z'), import_ready=False)


def pre_metadata(sid, scale):
    return dict(schema_version=1, source_id=sid, source_path=scale['output']['path'], input_sha256=scale['output']['sha256'], name=sid, source_kind='sam', category_slug=ITEMS[sid][0], mount='wall' if ITEMS[sid][2] == 'WALL' else 'floor', import_ready=False, cv2_05a7_lineage=dict(scale_receipt_path=scale['_receipt']['path'], scale_receipt_sha256=scale['_receipt']['sha256'], scale=ITEMS[sid][1], source_basis=scale['source_basis'], equivalents_sha256=EQUIVALENTS_SHA))


def stage_receipt(q, sid, stage, row):
    need(q.get('source_id') == sid, 'stage_receipt_identity')
    if stage == 'room':
        need(q.get('status') == 'rendered_pending_review' and q.get('source_hash_unchanged') is True and q.get('model_unchanged') is True and q.get('licence') == 'CC0-1.0' and q.get('author') == 'Renoda' and q.get('source_sha256') == row['input_sha256'] and q.get('decoder_receipt') == row.get('decoder_receipt'), 'room_receipt_contract')
        pin_required(q.get('image_sha256'))
        read(q['image_path'], q['image_sha256'])
        if row.get('decoder_receipt'):
            # Independent re-read of the decoded artefacts the room container was given.
            bridge = checked_json(row['decoder_receipt'])
            need(q.get('decoder_comparison_sha256') == bridge['comparison']['canonical_sha256']
                 and q.get('render_input') == dict(path=bridge['intermediate']['path'], sha256=bridge['intermediate']['sha256']), 'room_decoder_binding')
            read(bridge['intermediate']['path'], bridge['intermediate']['sha256'])
        else:
            need('render_input' not in q and 'decoder_comparison_sha256' not in q, 'room_decoder_binding')
    else:
        need(q.get('terminal') is True, 'stage_receipt_identity')


def stage_run(base, stage, previous_sha=None, tools_list_sha256=None):
    tools, control = base / 'tools-reviewed-v1', base / 'control-v1'
    preflight(base, tools_list_sha256)
    previous = previous_summary(base, stage, previous_sha) if stage != 'scale' else None
    output = output_dir(base, stage)
    output.mkdir(mode=0o700)
    (output / 'in').mkdir(); (output / 'out').mkdir()
    outcomes = {}
    runtime = tools / 'keyif-a01-runtime.json'
    discovery = discover(base.parent, control)
    active = list(IDS) if previous is None else [sid for sid in IDS if previous['items'][sid]['passed']]
    for sid in active:
        source = checked_json(previous['items'][sid]['receipt']) if previous and previous['items'][sid].get('receipt') else None
        target = output / 'out' / sid
        if stage == 'scale' and sid in HOBS:
            outcomes[sid] = dict(terminal=True, status='passthrough', discovery=discovery['items'][sid])
            continue
        if stage == 'scale':
            entry = discovery['items'][sid]
            row = dict(schema_version=1, source_id=sid, source_path=entry['basis']['path'], input_sha256=entry['basis']['sha256'], source_basis=entry['basis']['source_basis'], scale=ITEMS[sid][1], mount=entry['metadata']['mount'], a02_receipt_path=entry['a02_receipt']['path'], a02_receipt_sha256=entry['a02_receipt']['sha256'])
            args = [str(tools / 'fit-explicit-scale.mjs'), '--input', 'INPUT', '--output', str(target), '--fit-tool', str(tools / 'fit-nominal.mjs'), '--equivalents', str(control / 'CV2-05a6-sam-equivalents.json'), '--worker-module', WORKER_MODULE, '--runtime-receipt', str(runtime)]
            entrypoint, a01 = 'node', False
        elif stage in ('a01-pre', 'a01-final'):
            if sid in HOBS and stage == 'a01-pre':
                original = discovery['items'][sid]['a01_ref']
                need(checked_json(original)['status'] == 'numeric_pass', 'hob_pre_a01_numeric')
                outcomes[sid] = dict(terminal=True, status='numeric_pass', receipt=original)
                continue
            if stage == 'a01-pre':
                source['_receipt'] = previous['items'][sid]['receipt']; row = pre_metadata(sid, source)
            else:
                row = copy.deepcopy(source['metadata']['a01_metadata'])
                row.update(source_path=source['output']['path'], input_sha256=source['output']['sha256'], a04_lineage=dict(receipt_path=previous['items'][sid]['receipt']['path'], receipt_sha256=previous['items'][sid]['receipt']['sha256'], action=source['action'], translation=source.get('translation', [0, 0, 0]), anchor=source['metadata']['anchor'], pre_a04_input_sha256=source['metadata']['input_sha256']))
            args = [str(tools / 'prepare.mjs'), '--input', 'INPUT', '--output', str(target), '--worker-module', WORKER_MODULE, '--expected-worker-sha256', strict(read(runtime))['workerSha256'], '--runtime-receipt', str(runtime), '--mode', 'repair', '--concurrency', '1']
            entrypoint, a01 = 'node', True
        elif stage in ('render-pre', 'render-final'):
            if sid in HOBS and stage == 'render-pre':
                outcomes[sid] = dict(terminal=True, status='evidence_only', receipt=discovery['items'][sid]['render_ref'])
                continue
            row = dict(schema_version=1, source_id=sid, source_path=source['primary']['path'], input_sha256=source['primary']['sha256'], expected_bounds=source['primary']['stats']['bounds'], expected_triangle_count=source['primary']['stats']['triangleCount'], blender_image_digest=BLENDER)
            args = ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1', '--threads', '2', '--python', str(tools / 'render-evidence.py'), '--', '--input', 'INPUT', '--output', str(target)]
            entrypoint, a01 = 'blender', False
        elif stage == 'a04':
            row = copy.deepcopy(source)
            args = [str(tools / 'normalize-origin.mjs'), '--input', 'INPUT', '--output', str(target), '--worker-module', WORKER_MODULE, '--runtime-receipt', str(runtime)]
            entrypoint, a01 = 'node', False
        elif stage == 'room':
            # 05a7a2 owns this renderer. Refuse absent/unpinned code rather than substituting a scene.
            final = strict(read(base / 'a01-final-v1/SUMMARY.json'))['items'][sid]['receipt']
            final_a01 = checked_json(final)
            if sid in HOBS:
                pack = checked_json(discovery['input_pack'])
                image = next((image for image in pack['images'].get(sid, []) if image['role'] == 'room_render'), None)
                need(image is not None, 'hob_room_render_missing')
                read(image['path'], image['sha256'])
                target.mkdir(mode=0o700)
                reused = dict(source_id=sid, source_sha256=final_a01['primary']['sha256'], status='rendered_pending_review', source_hash_unchanged=True, model_unchanged=True, licence='CC0-1.0', author='Renoda', image_path=image['path'], image_sha256=image['sha256'], width=image['width'], height=image['height'], kind='cv2_05a7_existing_fixture_room', original_render_receipt=discovery['items'][sid]['render_ref'], import_ready=False)
                new_file(target / 'receipt.json', encode(reused))
                outcomes[sid] = dict(terminal=True, status=reused['status'], receipt=ref(target / 'receipt.json'))
                continue
            renderer = tools / 'render-room-cv2.py'
            need(renderer.is_file(), 'room_renderer_not_handed_over')
            check_tools_list(tools, tools_list_sha256, require_room=True)
            row = dict(schema_version=1, source_id=sid, source_path=final_a01['primary']['path'], input_sha256=final_a01['primary']['sha256'], expected_bounds=final_a01['primary']['stats']['bounds'], expected_triangle_count=final_a01['primary']['stats']['triangleCount'], blender_image_digest=BLENDER, scene_kind=ITEMS[sid][4], import_ready=False)
            args = ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1', '--threads', '2', '--python', str(renderer), '--', '--input', 'INPUT', '--output', str(target)]
            entrypoint, a01 = 'blender', False
        else:
            raise ValueError('use_contracts_or_ledger_subcommand')
        input_file = output / 'in' / (sid + ('.jsonl' if a01 else '.json'))
        new_file(input_file, encode(row))
        inputs = [input_file, runtime, control / 'CV2-05a6-sam-equivalents.json']
        for key in ('source_path', 'a02_receipt_path'):
            if key in row: inputs.append(row[key])
        if stage == 'a04':
            inputs += [row['a01_receipt']['path'], row['front_evidence']['view_receipt_path']]
        if stage in ('render-pre', 'render-final', 'room'):
            source_bytes = read(row['source_path'], row['input_sha256'])
            need(len(source_bytes) >= 20 and source_bytes[:4] == b'glTF' and struct.unpack_from('<I', source_bytes, 16)[0] == 0x4E4F534A, 'primary_not_glb')
            length = struct.unpack_from('<I', source_bytes, 12)[0]
            document = strict(source_bytes[20:20 + length])
            need(isinstance(document, dict), 'primary_json_not_object')
            if 'EXT_meshopt_compression' in document.get('extensionsUsed', []):
                decode_input = output / 'in' / (sid + '-decode.json'); new_file(decode_input, encode(dict(schema_version=1, source_id=sid, source_path=row['source_path'], input_sha256=row['input_sha256'])))
                decoded = output / 'out' / (sid + '-decoded')
                run_container(tools, output / 'out', [decode_input, runtime, row['source_path']], 'node', [str(tools / 'decode-evidence.mjs'), '--input', str(decode_input), '--output', str(decoded), '--worker-module', WORKER_MODULE, '--runtime-receipt', str(runtime)], tools_list_sha256=tools_list_sha256, roots=declared_roots(base))
                row['decoder_receipt'] = ref(decoded / 'receipt.json')
                # Input was already published exclusively: use a separate final render input.
                input_file = output / 'in' / (sid + '-render.json'); new_file(input_file, encode(row))
                inputs = [input_file, runtime, row['source_path'], decoded]
        args = [str(input_file) if arg == 'INPUT' else arg for arg in args]
        run_container(tools, output / 'out', inputs, entrypoint, args, a01=a01, room=stage == 'room', tools_list_sha256=tools_list_sha256, roots=declared_roots(base))
        receipt = target / sid / 'receipt.json' if a01 else target / 'receipt.json'
        q = strict(read(receipt))
        stage_receipt(q, sid, stage, row)
        if stage == 'a01-final' and q['status'] == 'numeric_pass': need(q['primary']['sha256'] == row['input_sha256'], 'final_primary_changed')
        outcomes[sid] = dict(terminal=True, status=q['status'], receipt=ref(receipt))
    value = summary(stage, previous, outcomes)
    new_file(output / 'SUMMARY.json', encode(value))
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['discover', 'preflight', 'start', *[s for s in STAGES if s not in ('scale', 'contracts-pending', 'contracts-approved')], 'contracts'])
    parser.add_argument('operation', nargs='?', choices=['pending', 'approve'])
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--tools-list-sha256', required=True)
    parser.add_argument('--catalog-root', type=Path)
    parser.add_argument('--previous-sha256')
    for key in ('pending', 'pending-sha256', 'decisions', 'decisions-sha256', 'output'):
        parser.add_argument('--' + key)
    args = parser.parse_args(argv)
    try:
        base = safe(args.base)
        declared_roots(base)
        check_tools_list(base / 'tools-reviewed-v1', args.tools_list_sha256)
        if args.command == 'discover':
            need(safe(args.catalog_root) == base.parent, 'catalog_root_identity')
            value = discover(base.parent, base / 'control-v1')
        elif args.command == 'preflight': preflight(base, args.tools_list_sha256); value = dict(success=True)
        elif args.command == 'contracts' and args.operation == 'approve':
            pin_required(args.pending_sha256); pin_required(args.decisions_sha256)
            base = safe(args.base); tools = base / 'tools-reviewed-v1'
            read(tools / 'normalize-origin.mjs', TOOLS['normalize-origin.mjs'])
            prev = previous_summary(base, 'contracts-approved', args.previous_sha256)
            pin_required(args.pending_sha256); pin_required(args.decisions_sha256)
            confined(args.pending, declared_roots(base)); confined(args.decisions, declared_roots(base))
            raw = read(args.pending, args.pending_sha256); decisions = strict(read(args.decisions, args.decisions_sha256))
            for pending_row in rows(raw):
                previous = prev['items'].get(pending_row['source_id'])
                need(previous and previous['passed'] and checked_json(previous['receipt']) == pending_row, 'pending_summary_lineage')
            output = output_dir(base, 'contracts-approved'); output.mkdir(mode=0o700)
            # contractReason is executed in the pinned worker, never implemented a second time.
            def validate(approved):
                staged = output / 'rows.jsonl'; new_file(staged, b''.join(encode(row) for row in approved))
                evidence_paths = [staged]
                for row in approved:
                    read(row['source_path'], row['input_sha256'])
                    checked_json(row['a01_receipt'])
                    render_ref = dict(path=row['front_evidence']['view_receipt_path'], sha256=row['front_evidence']['view_receipt_sha256'])
                    render = checked_json(render_ref)
                    need(render['source']['sha256'] == row['input_sha256'], 'approval_render_binding')
                    evidence_paths += [row['source_path'], row['a01_receipt']['path'], render_ref['path']]
                    for view in render['views']:
                        read(view['path'], view['sha256']); evidence_paths.append(view['path'])
                proof = output / 'proof'; proof.mkdir()
                return strict(run_container(tools, proof, evidence_paths, 'node', ['--input-type=module', '-e', CONTRACT_SCRIPT, 'cv2-contract-validation', str(tools / 'normalize-origin.mjs'), str(staged)], tools_list_sha256=args.tools_list_sha256, roots=declared_roots(base)))
            approved_raw = approve_contracts(raw, decisions, validate)
            read(args.pending, args.pending_sha256); read(args.decisions, args.decisions_sha256)
            new_file(output / 'approved.jsonl', approved_raw)
            outcomes = {sid: dict(terminal=True, status='quarantined', reason='owner_not_approved') for sid in IDS if prev['items'][sid]['passed']}
            for line in approved_raw.splitlines(keepends=True):
                row = strict(line)
                file = output / (row['source_id'] + '.json'); new_file(file, line)
                outcomes[row['source_id']] = dict(terminal=True, status='approved', receipt=ref(file))
            new_file(output / 'SUMMARY.json', encode(summary('contracts-approved', prev, outcomes)))
            value = dict(rows=len(outcomes))
        elif args.command == 'contracts' and args.operation == 'pending':
            base = safe(args.base); prev = previous_summary(base, 'contracts-pending', args.previous_sha256)
            output = output_dir(base, 'contracts-pending'); output.mkdir(mode=0o700)
            a01_summary = strict(read(base / 'a01-pre-v1/SUMMARY.json'))
            pending, outcomes = [], {}
            for sid in IDS:
                if not prev['items'][sid]['passed']: continue
                a01_spec, render_spec = a01_summary['items'][sid]['receipt'], prev['items'][sid]['receipt']
                row = pending_contract(sid, checked_json(a01_spec), a01_spec, render_spec)
                row['a01_metadata'] = dict(checked_json(a01_spec)['metadata'], category_slug=ITEMS[sid][0])
                pending.append(row)
                file = output / (sid + '.json'); new_file(file, encode(row))
                outcomes[sid] = dict(terminal=True, status='pending', receipt=ref(file))
            new_file(output / 'rows.jsonl', b''.join(encode(row) for row in pending))
            new_file(output / 'SUMMARY.json', encode(summary('contracts-pending', prev, outcomes)))
            value = dict(rows=len(pending))
        elif args.command == 'ledger':
            pin_required(args.decisions_sha256)
            confined(args.decisions, declared_roots(base))
            base = safe(args.base); prev = previous_summary(base, 'ledger', args.previous_sha256)
            summaries = {name: strict(read(base / (name + '-v1/SUMMARY.json'))) for name in ('a01-final', 'render-final', 'room')}
            specs = [{sid: item['receipt'] for sid, item in summaries[name]['items'].items() if item['passed']} for name in ('a01-final', 'render-final', 'room')]
            value = ledger_rows(*specs, strict(read(args.decisions, args.decisions_sha256)))
            output = output_dir(base, 'ledger'); output.mkdir(mode=0o700)
            new_file(output / 'ledger.json', encode(value))
            decisions = {row['source_id']: row for row in value['rows']}
            outcomes = {sid: dict(terminal=True, status=decisions[sid]['appearance_decision'] if sid in decisions else 'quarantined', receipt=ref(output / 'ledger.json')) for sid in IDS if prev['items'][sid]['passed']}
            new_file(output / 'SUMMARY.json', encode(summary('ledger', prev, outcomes)))
        else:
            value = stage_run(base, 'scale' if args.command == 'start' else args.command, args.previous_sha256, args.tools_list_sha256)
        print(json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True)); return 0
    except (OSError, ValueError, KeyError, TypeError, IndexError, StopIteration, subprocess.SubprocessError) as error:
        print(json.dumps(dict(success=False, reason=str(error), import_ready=False)), file=sys.stderr); return 1


if __name__ == '__main__':
    sys.exit(main())
