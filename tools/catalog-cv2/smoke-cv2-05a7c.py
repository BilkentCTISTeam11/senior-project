#!/usr/bin/env python3
"""Owner-run synthetic room-render smoke. Never reads or mounts real catalogue assets."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import struct
import subprocess
import sys
import tempfile
import time
import uuid
import zlib

BLENDER = 'sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
HELPER_SHA = '2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632'
SUBSET = ('render-room-cv2.py', 'render-evidence.py')
CASES = {
    'bath_counter': ('basin-countertop-rect', 'lavabo', 'surface'),
    'bath_floor': ('basin-pedestal', 'lavabo-dolabi', 'floor'),
    'bath_wall': ('water-heater-instant-3l', 'termosifon', 'wall'),
    'kitchen_counter': ('coffee-machine-espresso', 'kucuk-ev-aleti', 'surface'),
    'kitchen_floor': ('bin-steel-50l', 'kutu-sepet', 'floor'),
    'living_floor': ('fan-tower', 'vantilator', 'floor'),
    'living_wall': ('split-ac-indoor', 'klima', 'wall'),
    'tv_unit': ('tv-40-stand', 'televizyon', 'surface'),
}
BOUNDS = {'min': [-.3, 0, -.2], 'max': [.3, .5, .2]}
MAX_OUTPUT = 1024 * 1024


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def encode(value):
    return (json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':')) + '\n').encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def safe(path, exists=True):
    path = Path(path).absolute()
    need('..' not in path.parts and 'renoda-veri' not in path.parts
         and not any(c in str(path) for c in ',\n\r\0'), 'unsafe_path')
    need(not any(p.is_symlink() for p in (path, *path.parents)), 'symlink_forbidden')
    if exists:
        need(path.exists() and path.resolve(strict=True) == path, 'path_missing')
    return path


def read(path, cap=128 * 1024**2):
    path = safe(path)
    need(path.is_file() and path.stat().st_size <= cap, 'file_size_or_type')
    return path.read_bytes()


def reference(path):
    return {'path': str(safe(path)), 'sha256': digest(read(path))}


def check_tools(tools, pin):
    tools = safe(tools)
    need(re.fullmatch('[0-9a-f]{64}', pin or '') is not None, 'tools_list_pin_required')
    listing = read(tools / 'cv2-05a7-tools.sha256', 1024**2)
    need(digest(listing) == pin, 'tools_list_hash_mismatch')
    pins = {}
    for line in listing.decode().splitlines():
        if not line or line.startswith('#'):
            continue
        parts = line.split('  ')
        need(len(parts) == 2, 'tools_list_shape')
        sha, name = parts
        need(re.fullmatch('[0-9a-f]{64}', sha) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9_.-]*', name)
             and name != 'cv2-05a7-tools.sha256' and name not in pins, 'tools_list_shape')
        need(digest(read(tools / name)) == sha, 'tool_hash_mismatch')
        pins[name] = sha
    need(set(SUBSET) <= pins.keys() and pins['render-evidence.py'] == HELPER_SHA, 'renderer_helper_pin')
    need({file.name for file in tools.iterdir()} == set(pins) | {'cv2-05a7-tools.sha256'}
         and all(file.is_file() for file in tools.iterdir()), 'tools_file_set_mismatch')
    return pins


def cube_glb():
    """One metre-space PBR box: 24 face vertices/normals and exactly 12 triangles."""
    lo, hi = BOUNDS['min'], BOUNDS['max']
    x0, y0, z0 = lo
    x1, y1, z1 = hi
    faces = [
        ((1, 0, 0), [(x1,y0,z0),(x1,y1,z0),(x1,y1,z1),(x1,y0,z1)]),
        ((-1, 0, 0), [(x0,y0,z1),(x0,y1,z1),(x0,y1,z0),(x0,y0,z0)]),
        ((0, 1, 0), [(x0,y1,z0),(x0,y1,z1),(x1,y1,z1),(x1,y1,z0)]),
        ((0, -1, 0), [(x0,y0,z1),(x0,y0,z0),(x1,y0,z0),(x1,y0,z1)]),
        ((0, 0, 1), [(x1,y0,z1),(x1,y1,z1),(x0,y1,z1),(x0,y0,z1)]),
        ((0, 0, -1), [(x0,y0,z0),(x0,y1,z0),(x1,y1,z0),(x1,y0,z0)]),
    ]
    positions = [v for _, vertices in faces for vertex in vertices for v in vertex]
    normals = [v for normal, _ in faces for _ in range(4) for v in normal]
    indices = [base + i for base in range(0, 24, 4) for i in (0, 1, 2, 0, 2, 3)]
    binary = struct.pack('<72f72f36H', *positions, *normals, *indices)
    doc = {'asset': {'version': '2.0', 'generator': 'Renoda synthetic CV2-05a7c smoke'},
        'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0, 'name': 'SYNTHETIC_SMOKE_BOX'}],
        'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'NORMAL': 1}, 'indices': 2, 'material': 0}]}],
        'materials': [{'name': 'synthetic_owned', 'pbrMetallicRoughness': {'baseColorFactor': [.3,.5,.7,1], 'metallicFactor': 0, 'roughnessFactor': .6}}],
        'buffers': [{'byteLength': len(binary)}],
        'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': 288, 'target': 34962},
                        {'buffer': 0, 'byteOffset': 288, 'byteLength': 288, 'target': 34962},
                        {'buffer': 0, 'byteOffset': 576, 'byteLength': 72, 'target': 34963}],
        'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 24, 'type': 'VEC3', 'min': lo, 'max': hi},
                      {'bufferView': 1, 'componentType': 5126, 'count': 24, 'type': 'VEC3'},
                      {'bufferView': 2, 'componentType': 5123, 'count': 36, 'type': 'SCALAR'}]}
    js = encode(doc).rstrip(b'\n')
    js += b' ' * (-len(js) % 4)
    return struct.pack('<4sII', b'glTF', 2, 28 + len(js) + len(binary)) + struct.pack('<I4s', len(js), b'JSON') + js + struct.pack('<I4s', len(binary), b'BIN\0') + binary


def row_for(scene, source):
    sid, category, mount = CASES[scene]
    return {'schema_version': 1, 'source_id': sid, 'source_kind': 'synthetic_smoke', 'synthetic': True,
        'category': category, 'mount': mount, 'scene_kind': scene,
        'anchor': 'WALL' if mount == 'wall' else 'FLOOR', 'surface_hint': mount == 'surface',
        'source_path': str(source), 'input_sha256': digest(cube_glb()),
        'expected_bounds': BOUNDS, 'expected_triangle_count': 12, 'blender_image_digest': BLENDER,
        'import_ready': False, 'visual_pass': False}


def confined(path, root):
    path, root = safe(path), safe(root)
    need(path.is_relative_to(root) and path != root, 'mount_outside_owned_smoke')
    return path


def command(root, scene, name):
    root = safe(root)
    need(os.getuid() != 0, 'root_uid_forbidden')
    tools, inputs, output = [confined(root / sub, root) for sub in ('tools', 'inputs', 'out')]
    need({p.name for p in tools.iterdir()} == set(SUBSET), 'smoke_tools_subset')
    argv = ['docker', 'run', '--rm', '--pull=never', '--name', name, '--user', f'{os.getuid()}:{os.getgid()}',
        '--network=none', '--ipc=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
        '--cpus=2', '--memory=2g', '--memory-swap=2g', '--pids-limit=128',
        '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=256m', '--env', 'HOME=/tmp']
    for path in (tools, inputs, output):
        argv += ['--mount', f'type=bind,src={path},dst={path}' + (',readonly' if path != output else '')]
    argv += ['--entrypoint', 'blender', BLENDER, '--background', '--factory-startup', '--disable-autoexec',
        '--python-exit-code', '1', '--threads', '2', '--python', str(tools / SUBSET[0]), '--',
        '--input', str(inputs / (scene + '.json')), '--output', str(output / scene)]
    return argv


def bounded_execute(argv, *, timeout):
    with subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        streams = {proc.stdout: bytearray(), proc.stderr: bytearray()}
        deadline = time.monotonic() + timeout
        try:
            with selectors.DefaultSelector() as selector:
                for stream in streams:
                    selector.register(stream, selectors.EVENT_READ)
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise subprocess.TimeoutExpired(argv, timeout)
                    for key, _ in selector.select(min(.25, remaining)):
                        data = os.read(key.fileobj.fileno(), 65536)
                        if not data:
                            selector.unregister(key.fileobj)
                            continue
                        streams[key.fileobj].extend(data)
                        need(sum(map(len, streams.values())) <= MAX_OUTPUT, 'container_output_limit')
            proc.wait(timeout=max(.001, deadline - time.monotonic()))
            stdout, stderr = bytes(streams[proc.stdout]), bytes(streams[proc.stderr])
            if proc.returncode:
                raise subprocess.CalledProcessError(proc.returncode, argv, stdout, stderr)
            return subprocess.CompletedProcess(argv, proc.returncode, stdout, stderr)
        except BaseException:
            proc.kill()
            proc.wait()
            raise


def png_size(data):
    need(data[:8] == b'\x89PNG\r\n\x1a\n', 'png_header')
    pos, compressed, size, end = 8, bytearray(), None, False
    while pos + 12 <= len(data):
        length = struct.unpack_from('>I', data, pos)[0]
        kind, body = data[pos+4:pos+8], data[pos+8:pos+8+length]
        need(len(body) == length and pos+12+length <= len(data), 'png_truncated')
        need(zlib.crc32(kind+body) & 0xffffffff == struct.unpack_from('>I', data, pos+8+length)[0], 'png_crc')
        if kind == b'IHDR':
            need(size is None and length == 13, 'png_ihdr')
            w,h,depth,colour,compression,filters,interlace = struct.unpack('>IIBBBBB',body)
            need((w,h,depth,colour,compression,filters,interlace) == (1600,1200,8,2,0,0,0), 'png_size_or_format')
            size = (w,h)
        elif kind == b'IDAT':
            compressed.extend(body)
        elif kind == b'IEND':
            need(length == 0 and pos+12 == len(data), 'png_iend')
            end = True
            break
        pos += length+12
    need(size is not None and end, 'png_incomplete')
    expected = (1600*3+1)*1200
    decoder = zlib.decompressobj()
    raw = decoder.decompress(bytes(compressed), expected+1)
    need(len(raw) == expected and decoder.eof and not decoder.unused_data
         and not decoder.unconsumed_tail and all(raw[i*(1600*3+1)] <= 4 for i in range(1200)), 'png_decode')
    return size


def validate_case(root, scene, pins):
    source, output = root/'inputs/box.glb', root/'out'/scene
    need({p.name for p in safe(output).iterdir()} == {'room.png','scene.json','receipt.json'}, 'case_file_set')
    q = json.loads(read(output/'receipt.json'))
    row = row_for(scene, source)
    for key, expected in {'source_id': row['source_id'], 'source_path': str(source),
        'source_sha256': row['input_sha256'], 'scene_kind': scene, 'anchor': row['anchor'],
        'surface_hint': row['surface_hint'], 'renderer_sha256': pins[SUBSET[0]],
        'blender_image': 'renoda/blender:4.2.3@' + BLENDER, 'schema_version': 1,
        'licence': 'CC0-1.0', 'author': 'Renoda', 'status': 'rendered_pending_review',
        'width': 1600, 'height': 1200, 'source_hash_unchanged': True, 'model_unchanged': True,
        'visual_pass': False, 'import_ready': False}.items():
        need(type(q.get(key)) is type(expected) and q.get(key) == expected, 'renderer_receipt_' + key)
    image = safe(output/'room.png')
    need(q.get('image_path') == str(image) and q.get('image_sha256') == digest(read(image)), 'image_hash_binding')
    png_size(read(image))
    need(q.get('scene_sha256') == digest(read(output/'scene.json')), 'scene_hash_binding')
    scene_value = json.loads(read(output/'scene.json'))
    need(scene_value.get('source_sha256') == row['input_sha256'] and scene_value.get('scene_kind') == scene
         and scene_value.get('model_unchanged') is True, 'scene_binding')
    need(digest(read(source)) == row['input_sha256'], 'synthetic_source_changed')
    return {'synthetic': True, 'source_kind': 'synthetic_smoke', 'scene_kind': scene,
        'source_id': row['source_id'], 'renderer_receipt': reference(output/'receipt.json'),
        'image': reference(image), 'scene': reference(output/'scene.json'), 'visual_pass': False,
        'human_acceptance': False, 'import_ready': False}


def smoke(tools, tools_pin, *, dry_run=False, execute=bounded_execute):
    tools = safe(tools)
    pins = check_tools(tools, tools_pin)
    need(os.getuid() != 0, 'root_uid_forbidden')
    plan = {'schema': 'keyif.cv2-05a7c-smoke/1', 'synthetic': True, 'source_kind': 'synthetic_smoke',
        'blender_image': BLENDER, 'tools_list_sha256': tools_pin, 'renderer_sha256': pins[SUBSET[0]],
        'helper_sha256': pins[SUBSET[1]], 'cases': list(CASES),
        'case_contracts': [{'scene_kind': scene, 'source_id': sid, 'category': category, 'mount': mount}
                           for scene, (sid, category, mount) in CASES.items()],
        'mount_policy': 'owned temporary tools subset/inputs readonly; owned outputs writable',
        'visual_pass': False, 'human_acceptance': False, 'import_ready': False}
    if dry_run:
        return dict(plan, dry_run=True, docker_calls=0)
    # Only this fresh directory is ever mounted; no catalogue roots or real asset paths are accepted.
    root = Path(tempfile.mkdtemp(prefix='cv2-05a7c-smoke-', dir='/tmp')).resolve()
    need(root.parent == Path('/tmp').resolve() and root.name.startswith('cv2-05a7c-smoke-'), 'temporary_root_identity')
    root.chmod(0o700)
    for sub in ('tools','inputs','out'):
        (root/sub).mkdir(mode=0o700)
    for name in SUBSET:
        raw = read(tools/name)
        need(digest(raw) == pins[name], 'tool_changed')
        (root/'tools'/name).write_bytes(raw)
    source = root/'inputs/box.glb'
    source.write_bytes(cube_glb())
    for scene in CASES:
        (root/'inputs'/(scene+'.json')).write_bytes(encode(row_for(scene,source)))
    results = []
    try:
        inspected = execute(['docker','image','inspect','--format','{{.Id}}',BLENDER], timeout=10)
        need(inspected.stdout.decode().strip() == BLENDER, 'blender_image_pin')
        for scene in CASES:
            check_tools(tools,tools_pin)
            for name in SUBSET:
                need(digest(read(root/'tools'/name)) == pins[name], 'staged_tool_changed')
            need(digest(read(source)) == digest(cube_glb()), 'synthetic_source_changed')
            name = 'cv2-05a7c-smoke-' + uuid.uuid4().hex
            try:
                execute(command(root,scene,name), timeout=900)
            except BaseException:
                for action in (['stop','--time','5'],['kill']):
                    try:
                        execute(['docker',*action,name], timeout=10)
                    except (subprocess.SubprocessError, ValueError, OSError):
                        pass
                raise
            check_tools(tools,tools_pin)
            for tool in SUBSET:
                need(digest(read(root/'tools'/tool)) == pins[tool], 'staged_tool_changed')
            results.append(validate_case(root,scene,pins))
        result = dict(plan, status='rendered_pending_review', output_root=str(root), results=results,
            script_sha256=digest(read(__file__)), source=reference(source), runtime={'uid':os.getuid(),'gid':os.getgid(),'case_timeout_seconds':900,'output_cap_bytes':MAX_OUTPUT})
        (root/'SMOKE.json').write_bytes(encode(result))
        return result
    except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as error:
        tail = getattr(error,'stderr',b'') or b''
        if isinstance(tail,bytes): tail=tail[-4096:].decode('utf8',errors='replace')
        failure=dict(plan,status='failed',output_root=str(root),completed_cases=results,reason=str(error),stderr_tail=tail[-4096:])
        (root/'FAILED.json').write_bytes(encode(failure))
        raise ValueError('smoke_failed output_root='+str(root)+' reason='+str(error)+' stderr_tail='+tail[-4096:]) from None
    except BaseException as error:
        failure=dict(plan,status='failed',output_root=str(root),completed_cases=results,reason=type(error).__name__,stderr_tail='')
        (root/'FAILED.json').write_bytes(encode(failure))
        raise


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir',required=True,type=Path)
    parser.add_argument('--tools-list-sha256',required=True)
    parser.add_argument('--dry-run',action='store_true')
    args=parser.parse_args(argv)
    try:
        print(json.dumps(smoke(args.tools_dir,args.tools_list_sha256,dry_run=args.dry_run),sort_keys=True))
        return 0
    except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as error:
        print(json.dumps({'success':False,'reason':str(error),'synthetic':True,'visual_pass':False,'import_ready':False}),file=sys.stderr)
        return 1


if __name__=='__main__':
    sys.exit(main())
