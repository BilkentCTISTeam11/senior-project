#!/usr/bin/env python3
"""Owner-run, offline 05a7c tool staging. Never calls any processing/discovery stage."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import shutil
import stat
import sys
import tarfile
import tempfile

A_TOOLS = {
    'prepare.mjs': ('88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90', 'a01-20261023/tools-reviewed-r5'),
    'normalize-origin.mjs': ('bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3', 'a08b-20261025/tools-reviewed-v1'),
    'decode-evidence.mjs': ('db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0', 'a03-20261023/tools-reviewed-e3'),
    'render-evidence.py': ('2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632', 'a03-20261023/tools-reviewed-e3'),
    'keyif-a01-runtime.json': ('5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84', 'a03-20261023/tools-reviewed-e3'),
    'fit-nominal.mjs': ('4fe5df0f7eb3d40c4bbf6bf6ae3da1efb0345428f126511457c5e722c83fd946', 'a02-20261023/tools-reviewed-e1'),
    'build-a09-final-manifest.py': ('f51e38193e63c53ba6f5a1b08a15da7748701566981ee21cb44bc97fe940556f', 'a09-20261026/tools-reviewed-v1'),
}
B_PATHS = {name: 'tools/catalog-cv2/' + name for name in (
    'fit-explicit-scale.mjs', 'run-cv2-05a7.py', 'render-room-cv2.py',
    'build-cv2-05a7-supplement.py', 'cv2-05a7-base-expectations.json')}
B_PATHS.update({name: 'docs/tasks/catalog/' + name for name in (
    'CV2-05a5-final-manifest-adapter.md', 'CV2-05a6-sam-equivalents.json')})
LIST_NAME = 'cv2-05a7-tools.sha256'
LIST_PATH = 'tools/catalog-cv2/' + LIST_NAME
BASE_NAME = 'cv2-05a7-20261026'
CAP = 8 * 1024 * 1024
FILE_CAP = 2 * 1024 * 1024
WORKER_IMAGE = 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'
WORKER_SHA = '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'


def need(ok, reason):
    if not ok: raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def pin(value):
    need(isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value), 'required_sha256_pin')
    return value


def safe(path, exists=True):
    path = Path(path).absolute()
    need('..' not in path.parts and 'renoda-veri' not in path.parts and not any(ord(c) < 32 for c in str(path)), 'unsafe_path')
    need(not any(p.is_symlink() for p in (path, *path.parents)), 'symlink_forbidden')
    if exists: need(path.exists() and path.resolve(strict=True) == path, 'path_missing')
    return path


def read(path, limit=FILE_CAP):
    path = safe(path)
    need(path.is_file() and path.stat().st_size <= limit, 'file_size_or_type')
    with path.open('rb') as stream: raw = stream.read(limit + 1)
    need(len(raw) <= limit, 'file_size_or_type')
    return raw


def strict(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            need(key not in result, 'duplicate_json_key'); result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(',', ':')) + '\n').encode()


def parse_list(raw):
    pins = {}
    for line in raw.decode().splitlines():
        if not line or line.startswith('#'): continue
        match = re.fullmatch(r'([0-9a-f]{64})  ([A-Za-z0-9_.-]+)', line)
        need(match is not None and match[2] not in pins, 'tools_list_shape')
        pins[match[2]] = match[1]
    need(set(pins) == set(A_TOOLS) | set(B_PATHS), 'tools_list_file_set')
    for name, (expected, _) in A_TOOLS.items(): need(pins[name] == expected, 'a_tool_literal_pin:' + name)
    return pins


def unpack(raw, archive_sha, list_sha, commit):
    need(len(raw) <= CAP and digest(raw) == pin(archive_sha), 'archive_hash_mismatch')
    need(re.fullmatch('[0-9a-f]{40}', commit or ''), 'commit_pin_required')
    expected = set(B_PATHS.values()) | {LIST_PATH}
    parents = {str(parent) for name in expected for parent in PurePosixPath(name).parents if str(parent) != '.'}
    files, seen, total = {}, set(), 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        need(archive.pax_headers == {'comment': commit}, 'archive_commit_provenance')
        for member in archive:
            name = member.name.rstrip('/') if member.isdir() else member.name
            need(name not in seen and PurePosixPath(name).as_posix() == name and not name.startswith('/') and '..' not in PurePosixPath(name).parts, 'archive_path_or_duplicate')
            seen.add(name)
            need(not (set(member.pax_headers) - {'comment'}), 'archive_extended_header')
            if member.isdir():
                need(name in parents and member.size == 0, 'archive_directory'); continue
            need(member.isfile() and name in expected and 0 <= member.size <= FILE_CAP and member.mode & 0o111 == 0, 'archive_member')
            total += member.size; need(total <= CAP, 'archive_total_size')
            stream = archive.extractfile(member)
            need(stream is not None, 'archive_member_missing')
            payload = stream.read(FILE_CAP + 1)
            need(len(payload) == member.size, 'archive_member_size'); files[name] = payload
    need(set(files) == expected, 'archive_file_set')
    list_raw = files[LIST_PATH]
    need(digest(list_raw) == pin(list_sha), 'tools_list_hash_mismatch')
    pins = parse_list(list_raw)
    for name, path in B_PATHS.items(): need(digest(files[path]) == pins[name], 'b_tool_hash_mismatch:' + name)
    return files, pins


def owner_identity():
    value = pwd.getpwuid(os.getuid())
    return dict(name=value.pw_name, uid=os.getuid(), home=Path(value.pw_dir))


def prepare(args, identity):
    # Dry-run can inspect a synthetic home; applying always uses the OS account home.
    need(args.dry_run or (identity['name'] == 'ulas' and identity['uid'] != 0), 'owner_ulas_nonroot_required')
    need(args.home is None or args.dry_run, 'home_override_dry_run_only')
    home = safe(args.home or identity['home'])
    need(home not in (Path('/'),), 'home_too_broad')
    catalog = safe(home / 'catalog-assets')
    base = safe(catalog / BASE_NAME, exists=False)
    helper = read(__file__)
    need(digest(helper) == pin(args.helper_sha256), 'stage_helper_hash_mismatch')
    # Read/hash the tar once; parse and publish only those authenticated bytes.
    files, pins = unpack(read(args.archive, CAP), args.archive_sha256, args.tools_list_sha256, args.commit)
    desired_tools = {LIST_NAME: files[LIST_PATH]}
    for name, path in B_PATHS.items(): desired_tools[name] = files[path]
    sources = {}
    for name, (expected, directory) in A_TOOLS.items():
        source = safe(catalog / directory / name)
        raw = read(source)
        need(digest(raw) == expected == pins[name], 'a_tool_hash_mismatch:' + name)
        sources[name] = dict(path=str(source), sha256=expected)
        desired_tools[name] = raw
    runtime = strict(desired_tools['keyif-a01-runtime.json'])
    need(runtime.get('imageId') == WORKER_IMAGE and runtime.get('workerModule') == '/app/worker/dist/glb.js' and runtime.get('workerSha256') == WORKER_SHA, 'runtime_identity')
    controls = {name: desired_tools[name] for name in (
        'cv2-05a7-base-expectations.json', 'CV2-05a6-sam-equivalents.json', 'CV2-05a5-final-manifest-adapter.md')}
    proof = []
    for path, raw in sorted(files.items()):
        blob = hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()
        proof.append(f'100644 {blob} 0\t{path}\n')
    controls['HASHES.git'] = ''.join(proof).encode()
    receipt = dict(schema='keyif.cv2-05a7c-staging/1', commit=args.commit,
                   archive_sha256=args.archive_sha256, tools_list_sha256=args.tools_list_sha256,
                   a_sources=sources, tools={name: digest(raw) for name, raw in sorted(desired_tools.items())},
                   controls={name: digest(raw) for name, raw in sorted(controls.items())},
                   real_stages_started=False, import_ready=False)
    controls['staging-receipt.json'] = encode(receipt)
    need(len(desired_tools) == 15, 'tools_file_set')
    return base, desired_tools, controls, receipt


def matching(base, tools, controls):
    need(base.is_dir(), 'stage_not_directory')
    tools_dir = safe(base / 'tools-reviewed-v1')
    control_dir = safe(base / 'control-v1')
    need(tools_dir.is_dir() and control_dir.is_dir(), 'stage_partial')
    need({p.name for p in tools_dir.iterdir()} == set(tools), 'stage_tools_file_set_mismatch')
    for directory, expected in ((tools_dir, tools), (control_dir, controls)):
        for name, raw in expected.items():
            need(digest(read(directory / name)) == digest(raw), 'stage_content_mismatch:' + name)
    # Extra later control regular files are preserved without reading their contents.
    for entry in control_dir.iterdir():
        need(stat.S_ISREG(entry.lstat().st_mode), 'stage_control_nonregular')
    # Later stage directories outside control-v1 are never read or changed.
    return True


def write_file(path, raw, mode):
    with path.open('xb') as stream:
        stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    path.chmod(mode)
    need(digest(read(path)) == digest(raw), 'published_file_hash_mismatch')


def stage(args, identity=None):
    base, tools, controls, receipt = prepare(args, identity or owner_identity())
    existing = base.exists() and (not base.is_dir() or any(base.iterdir()))
    if existing: matching(base, tools, controls)
    if args.dry_run:
        return dict(success=True, dry_run=True, existing_matches=bool(existing), base=str(base), receipt=receipt)
    if existing:
        return dict(success=True, idempotent=True, receipt_path=str(base / 'control-v1/staging-receipt.json'), receipt=receipt)
    temporary = Path(tempfile.mkdtemp(prefix='.cv2-05a7c-stage-', dir=base.parent))
    try:
        for directory, payloads, mode in (('tools-reviewed-v1', tools, 0o400), ('control-v1', controls, 0o600)):
            target = temporary / directory; target.mkdir(mode=0o700)
            for name, raw in payloads.items(): write_file(target / name, raw, mode)
        matching(temporary, tools, controls)
        # Refuse races; rename can replace only an empty destination directory, never a file.
        need(not base.exists() or (base.is_dir() and not any(base.iterdir())), 'stage_changed_before_publish')
        os.rename(temporary, base)
    finally:
        if temporary.exists(): shutil.rmtree(temporary)
    return dict(success=True, idempotent=False, receipt_path=str(base / 'control-v1/staging-receipt.json'), receipt=receipt)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper-sha256', required=True)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--archive-sha256', required=True)
    parser.add_argument('--tools-list-sha256', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--home', type=Path, help='Synthetic local dry-run root only; never overrides the server OS account home')
    args = parser.parse_args(argv)
    try:
        os.umask(0o077)
        result = stage(args)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True)); return 0
    except (ValueError, OSError, KeyError, TypeError, tarfile.TarError) as error:
        print(json.dumps(dict(success=False, reason=str(error), real_stages_started=False)), file=sys.stderr); return 1


if __name__ == '__main__': sys.exit(main())
