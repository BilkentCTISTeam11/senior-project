"""A08d: two pinned MASK->BLEND byte patches; experiment only, no imports run jobs."""
import argparse
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import sys
import uuid

MAX_BYTES = 5 * 1024**2
SNAPSHOT_MAX = 1024**2
SNAPSHOT_SHA = '6366d6280ee7bc64a96ff26ea8bf9c5e535efdc33f83c2b1a8706d3b8ffe9b6b'
PINS = {
    'abo-B07B4SC2KW': dict(sha256='cd276df0389715e79a8590b65268076f757164bb2e780637eb1a5d6ffdf4d9c3',
                         bytes=2394784, image=2, json_padding=1),
    'abo-B07B4Z9BS4': dict(sha256='be9150d160f2b8505932685abe0e49c6c27f93b63a62a14f2d5e329097d99d30',
                         bytes=1195636, image=3, json_padding=3),
}
CLOCK = 'abo-B076VG6LF3'
OLD = b'"alphaMode":"MASK"'
NEW = b'"alphaMode":"BLEND"'
MARKER = 'COMPLETED.json'
FLAGS = dict(experimental=True, numeric_pass=False, visual_pass=False,
             provenance_pass=False, import_ready=False)


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'DUPLICATE_JSON_KEY')
            result[key] = value
        return result
    def reject(_):
        raise ValueError('NONFINITE_JSON')
    def floating(value):
        result = float(value)
        need(math.isfinite(result), 'NONFINITE_JSON')
        return result
    return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs,
                      parse_constant=reject, parse_float=floating)


def integer(value):
    return type(value) is int


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def safe(path, *, exists=True, directory=False):
    path = Path(path)
    need(path.is_absolute() and '..' not in path.parts
         and not any(ord(c) < 32 or c == ',' for c in str(path)), 'UNSAFE_PATH')
    need(all(not p.is_symlink() for p in (path, *path.parents)), 'SYMLINK_PATH')
    if exists:
        need(path.resolve(strict=True) == path and (path.is_dir() if directory else path.is_file()), 'PATH_TYPE')
    return path


def overlap(a, b):
    return a.is_relative_to(b) or b.is_relative_to(a)


def bounded_read(path, cap=MAX_BYTES):
    path = safe(path)
    need(path.stat().st_size <= cap, 'INPUT_TOO_LARGE')
    with path.open('rb') as stream:
        raw = stream.read(cap + 1)
    need(len(raw) <= cap, 'INPUT_TOO_LARGE')
    return raw


def authenticated(path, expected, size=None, cap=MAX_BYTES):
    raw = bounded_read(path, cap)
    need((size is None or len(raw) == size) and digest(raw) == expected, 'AUTHORITATIVE_HASH_MISMATCH')
    return raw


def parse_glb(raw):
    need(28 <= len(raw) <= MAX_BYTES, 'GLB_SIZE')
    need(struct.unpack_from('<III', raw) == (0x46546C67, 2, len(raw)), 'GLB_HEADER')
    offset, chunks = 12, []
    while offset < len(raw):
        need(offset % 4 == 0 and offset + 8 <= len(raw), 'CHUNK_HEADER')
        length, kind = struct.unpack_from('<II', raw, offset)
        need(length % 4 == 0 and offset + 8 + length <= len(raw), 'CHUNK_LENGTH')
        chunks.append((kind, offset, raw[offset:offset+8], raw[offset+8:offset+8+length]))
        offset += 8 + length
    need(offset == len(raw) and [c[0] for c in chunks] == [0x4E4F534A, 0x004E4942], 'EXACT_JSON_BIN_CHUNKS')
    json_chunk, binary = chunks[0][3], chunks[1][3]
    need(json_chunk.startswith(b'{') and json_chunk.rstrip(b' ').endswith(b'}'), 'JSON_LAYOUT')
    doc = strict_json(json_chunk)
    need(isinstance(doc, dict) and doc.get('asset', {}).get('version') == '2.0', 'GLTF_VERSION')
    buffers = doc.get('buffers')
    need(isinstance(buffers, list) and len(buffers) == 1 and isinstance(buffers[0], dict)
         and 'uri' not in buffers[0] and integer(buffers[0].get('byteLength'))
         and 0 < buffers[0]['byteLength'] <= len(binary)
         and len(binary) - buffers[0]['byteLength'] <= 3, 'EMBEDDED_BUFFER_REQUIRED')
    declared = buffers[0]['byteLength']
    need(binary[declared:] == b'\0' * (len(binary) - declared), 'BIN_PADDING')
    views = doc.get('bufferViews')
    need(isinstance(views, list), 'BUFFER_VIEWS_REQUIRED')
    for view in views:
        need(isinstance(view, dict) and view.get('buffer', 0) == 0
             and type(view.get('buffer', 0)) is int
             and integer(view.get('byteOffset', 0)) and view.get('byteOffset', 0) >= 0
             and integer(view.get('byteLength')) and view['byteLength'] > 0
             and view.get('byteOffset', 0) + view['byteLength'] <= declared, 'BUFFER_VIEW_RANGE')
    images = doc.get('images')
    need(isinstance(images, list) and images, 'EMBEDDED_IMAGES_REQUIRED')
    ranges = []
    for index, image in enumerate(images):
        need(isinstance(image, dict) and 'uri' not in image and integer(image.get('bufferView'))
             and 0 <= image['bufferView'] < len(views)
             and image.get('mimeType') in ('image/png', 'image/jpeg', 'image/webp'), 'EMBEDDED_IMAGE_REQUIRED')
        view = views[image['bufferView']]
        start, size = view.get('byteOffset', 0), view['byteLength']
        ranges.append(dict(image=index, bufferView=image['bufferView'], byteOffset=start,
                           byteLength=size, sha256=digest(binary[start:start+size])))
    return dict(doc=doc, json=json_chunk, binary=binary, chunks=chunks, images=ranges)


def validate_material(parsed, pin):
    doc = parsed['doc']
    materials = doc.get('materials')
    need(isinstance(materials, list) and len(materials) == 1 and isinstance(materials[0], dict), 'ONE_MATERIAL_REQUIRED')
    mat = materials[0]
    need(mat.get('alphaMode') == 'MASK' and finite(mat.get('alphaCutoff', .5))
         and mat.get('alphaCutoff', .5) == .5, 'MASK_CUTOFF_REQUIRED')
    pbr = mat.get('pbrMetallicRoughness', {})
    factor = pbr.get('baseColorFactor', [1, 1, 1, 1])
    need(isinstance(factor, list) and len(factor) == 4 and all(finite(v) for v in factor)
         and factor[3] == 1, 'BASE_COLOR_ALPHA_REQUIRED')
    texture = pbr.get('baseColorTexture', {})
    textures = doc.get('textures', [])
    need(type(texture.get('index')) is int and texture['index'] == 0
         and type(texture.get('texCoord', 0)) is int and texture.get('texCoord', 0) == 0
         and not texture.get('extensions') and isinstance(textures, list) and textures
         and isinstance(textures[0], dict) and type(textures[0].get('source')) is int
         and textures[0]['source'] == pin['image'] and not textures[0].get('extensions')
         and 0 <= pin['image'] < len(doc['images']), 'BASE_COLOR_ASSOCIATION')
    meshes = doc.get('meshes')
    need(isinstance(meshes, list) and meshes, 'MESH_REQUIRED')
    for mesh in meshes:
        need(isinstance(mesh.get('primitives'), list) and mesh['primitives'], 'PRIMITIVE_REQUIRED')
        for primitive in mesh['primitives']:
            need(type(primitive.get('material', 0)) is int and primitive.get('material', 0) == 0
                 and 'TEXCOORD_0' in primitive.get('attributes', {}), 'MATERIAL_UV_ASSOCIATION')


def patch_glb(raw, pin):
    """Pure exact lexical substitution. No geometry/image decoding or SDK writer."""
    source = parse_glb(raw)
    validate_material(source, pin)
    chunk = source['json']
    padding = len(chunk) - len(chunk.rstrip(b' '))
    need(padding == pin['json_padding'] and padding >= 1, 'EXACT_JSON_PADDING_REQUIRED')
    need(chunk.count(OLD) == 1 and chunk.count(b'"alphaMode"') == 1, 'SOLE_EXACT_ALPHA_TOKEN_REQUIRED')
    at = chunk.index(OLD)
    changed = chunk[:at] + NEW + chunk[at+len(OLD):-1]
    need(len(changed) == len(chunk), 'JSON_LENGTH_CHANGED')
    output = raw[:20] + changed + raw[20+len(chunk):]
    candidate = parse_glb(output)
    expected = copy.deepcopy(source['doc'])
    expected['materials'][0]['alphaMode'] = 'BLEND'
    need(candidate['doc'] == expected, 'JSON_PATH_DIFF')
    need(output[:20] == raw[:20] and len(output) == len(raw)
         and candidate['chunks'][1][1:3] == source['chunks'][1][1:3]
         and candidate['binary'] == source['binary'] and candidate['images'] == source['images'], 'RAW_IDENTITY_FAILURE')
    need(changed[:at] == chunk[:at] and changed[at:at+len(NEW)] == NEW
         and changed[at+len(NEW):] == chunk[at+len(OLD):-1]
         and chunk[-1:] == b' ', 'LEXICAL_DIFF_FAILURE')
    identity = {key: source['doc'].get(key) == candidate['doc'].get(key)
                for key in ('meshes', 'accessors', 'bufferViews', 'buffers', 'nodes', 'scenes', 'scene',
                            'images', 'textures', 'samplers', 'extensions', 'extensionsUsed', 'extensionsRequired')}
    need(all(identity.values()), 'STRUCTURE_CHANGED')
    proof = dict(patch_path='materials[0].alphaMode', old='MASK', new='BLEND',
                 json_token_byte_offset=20+at, source_json_padding=padding, output_json_padding=padding-1,
                 source_json_sha256=digest(chunk), output_json_sha256=digest(changed),
                 source_bin_sha256=digest(source['binary']), output_bin_sha256=digest(candidate['binary']),
                 file_length_unchanged=True, headers_unchanged=True, bin_offset=source['chunks'][1][1]+8,
                 bin_including_padding_unchanged=True, lexical_scope_verified=True, parsed_path_only_verified=True,
                 structures_unchanged=identity, image_ranges_unchanged=source['images'])
    return output, proof


def encode(value):
    return (json.dumps(value, sort_keys=True, allow_nan=False, ensure_ascii=False) + '\n').encode()


def preflight(args):
    need(args.snapshot_sha256 == SNAPSHOT_SHA, 'FIXED_SNAPSHOT_PIN_REQUIRED')
    snapshot = safe(args.snapshot)
    root = safe(args.input_root, directory=True)
    output = safe(args.output_root, exists=False)
    need(not output.exists() and output.parent.is_dir(), 'EXCLUSIVE_OUTPUT_REQUIRED')
    need(not overlap(root, output) and not overlap(snapshot, output), 'INPUT_OUTPUT_OVERLAP')
    snapshot_raw = authenticated(snapshot, SNAPSHOT_SHA, cap=SNAPSHOT_MAX)
    rows = strict_json(snapshot_raw)
    need(isinstance(rows, list) and all(isinstance(r, dict) and isinstance(r.get('source_id'), str) for r in rows), 'SNAPSHOT_ROWS')
    ids = [r['source_id'] for r in rows]
    need(len(ids) == len(set(ids)) and set(PINS) <= set(ids) <= set(PINS) | {CLOCK}, 'EXACT_ID_SET')
    selected = {r['source_id']: r for r in rows if r['source_id'] in PINS}
    tool = safe(Path(__file__).absolute())
    need(not overlap(tool, output), 'INPUT_OUTPUT_OVERLAP')
    tool_raw = bounded_read(tool)
    tool_sha = digest(tool_raw)
    watched = [dict(path=snapshot, sha256=SNAPSHOT_SHA, bytes=len(snapshot_raw), cap=SNAPSHOT_MAX),
               dict(path=tool, sha256=tool_sha, bytes=len(tool_raw), cap=MAX_BYTES)]
    items = []
    for sid, pin in PINS.items():
        primary = selected[sid].get('primary', {})
        need(primary.get('sha256') == pin['sha256'] and type(primary.get('bytes')) is int
             and primary['bytes'] == pin['bytes'], 'LITERAL_PRIMARY_PIN_REQUIRED')
        # local_path, source-photo metadata and the clock's primary are never consulted.
        source = safe(primary.get('path', ''))
        need(source.is_relative_to(root) and not overlap(source.parent, output), 'SOURCE_ROOT_OR_OVERLAP')
        raw = authenticated(source, pin['sha256'], pin['bytes'])
        candidate, proof = patch_glb(raw, pin)
        watched.append(dict(path=source, sha256=pin['sha256'], bytes=pin['bytes'], cap=MAX_BYTES))
        target = output / sid / 'staged.glb'
        receipt_path = output / sid / 'receipt.json'
        receipt = dict(schema_version=1, source_id=sid, status='experimental_staged', terminal=True, **FLAGS,
                       source=dict(path=str(source), sha256=pin['sha256'], bytes=pin['bytes']),
                       output=dict(path=str(target), sha256=digest(candidate), bytes=len(candidate)),
                       tool=dict(path=str(tool), sha256=tool_sha), snapshot=dict(path=str(snapshot), sha256=SNAPSHOT_SHA),
                       modification='Experimental material0 alphaMode MASK to BLEND; one trailing JSON space consumed; all BIN/image/geometry bytes preserved.',
                       proof=proof, source_hash_unchanged=True, requires_batch_marker=str(output / MARKER),
                       pending_gates=['A04 applicable lineage', 'A01 numeric/mobile', 'new exact-hash A03 renders',
                                      'source-photo comparison', 'placement', 'licence-change evidence', 'root visual decision'])
        receipt_raw = encode(receipt)
        items.append(dict(source_id=sid, source=source, raw=candidate, proof=proof,
                          glb=target, receipt=receipt_path, receipt_raw=receipt_raw,
                          glb_sha256=digest(candidate), receipt_sha256=digest(receipt_raw)))
    need(len({i['source'] for i in items}) == 2, 'SOURCE_PATH_DUPLICATE')
    records = [dict(source_id=i['source_id'], glb=dict(path=str(i['glb']), sha256=i['glb_sha256']),
                    receipt=dict(path=str(i['receipt']), sha256=i['receipt_sha256'])) for i in items]
    summary = dict(schema_version=1, status='experimental_batch', **FLAGS, requested_ids=list(PINS), results=records,
                   count=2, excluded=[dict(source_id=CLOCK, disposition='outside_scope', present_in_snapshot=CLOCK in ids, opened=False)],
                   requires_completion_marker=MARKER, holds='pending_root_decision', source_hashes_unchanged=True)
    summary_raw = encode(summary)
    marker_raw = encode(dict(schema_version=1, status='complete_experiment', terminal=True, **FLAGS,
                             count=2, results=records, summary=dict(path=str(output/'SUMMARY.json'), sha256=digest(summary_raw)),
                             sources_rechecked_against_authoritative_pins=True))
    plan = dict(output=output, items=items, watched=watched, summary_raw=summary_raw, marker_raw=marker_raw)
    recheck_sources(plan)
    return plan


def recheck_sources(plan):
    for item in plan['watched']:
        authenticated(item['path'], item['sha256'], item['bytes'], item['cap'])


def write_new(path, raw):
    safe(path, exists=False)
    with path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def verify_written_glbs(plan):
    for item in plan['items']:
        raw = authenticated(item['glb'], item['glb_sha256'], len(item['raw']))
        parsed = parse_glb(raw)
        need(raw == item['raw'] and parsed['doc']['materials'][0]['alphaMode'] == 'BLEND'
             and digest(parsed['binary']) == item['proof']['source_bin_sha256']
             and parsed['images'] == item['proof']['image_ranges_unchanged'], 'WRITTEN_GLB_PROOF')


def verify_written_batch(plan):
    verify_written_glbs(plan)
    for item in plan['items']:
        raw = authenticated(item['receipt'], item['receipt_sha256'], len(item['receipt_raw']))
        need(raw == item['receipt_raw'] and strict_json(raw)['output']['sha256'] == item['glb_sha256'], 'WRITTEN_RECEIPT_PROOF')
    raw = authenticated(plan['output']/'SUMMARY.json', digest(plan['summary_raw']), len(plan['summary_raw']))
    need(raw == plan['summary_raw'], 'WRITTEN_SUMMARY_PROOF')


def publish_marker(plan):
    temporary = plan['output'] / ('.completion-' + uuid.uuid4().hex + '.tmp')
    write_new(temporary, plan['marker_raw'])
    try:
        # Written-byte checks and final original-pin checks are the last gates
        # before the exclusive atomic hard-link publication of the batch marker.
        verify_written_batch(plan)
        authenticated(temporary, digest(plan['marker_raw']), len(plan['marker_raw']))
        recheck_sources(plan)
        os.link(temporary, plan['output']/MARKER)
    finally:
        temporary.unlink()


def execute(plan):
    output = safe(plan['output'], exists=False)
    need(not output.exists(), 'EXCLUSIVE_OUTPUT_REQUIRED')
    recheck_sources(plan)
    output.mkdir(mode=0o700)
    for item in plan['items']:
        item['glb'].parent.mkdir(mode=0o700)
        write_new(item['glb'], item['raw'])
    verify_written_glbs(plan)
    recheck_sources(plan)
    for item in plan['items']:
        write_new(item['receipt'], item['receipt_raw'])
    write_new(output/'SUMMARY.json', plan['summary_raw'])
    publish_marker(plan)
    return dict(status='complete_experiment', count=2, marker=str(output/MARKER), **FLAGS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('snapshot', 'input-root', 'output-root'):
        parser.add_argument('--'+name, required=True, type=Path)
    parser.add_argument('--snapshot-sha256', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(execute(preflight(args)), sort_keys=True))
        return 0
    except Exception as error:
        print(json.dumps(dict(status='failed_experiment', failure_reason=str(error), completion_marker_required=MARKER, **FLAGS), sort_keys=True))
        return 1


if __name__ == '__main__':
    sys.exit(main())
