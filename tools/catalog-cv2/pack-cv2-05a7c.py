#!/usr/bin/env python3
"""Package the eight reviewed B payloads from one committed HEAD, never working-tree bytes."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

LIST_PATH = 'tools/catalog-cv2/cv2-05a7-tools.sha256'
B_PATHS = {
    'fit-explicit-scale.mjs': 'tools/catalog-cv2/fit-explicit-scale.mjs',
    'run-cv2-05a7.py': 'tools/catalog-cv2/run-cv2-05a7.py',
    'render-room-cv2.py': 'tools/catalog-cv2/render-room-cv2.py',
    'build-cv2-05a7-supplement.py': 'tools/catalog-cv2/build-cv2-05a7-supplement.py',
    'cv2-05a7-base-expectations.json': 'tools/catalog-cv2/cv2-05a7-base-expectations.json',
    'CV2-05a6-sam-equivalents.json': 'docs/tasks/catalog/CV2-05a6-sam-equivalents.json',
    'CV2-05a5-final-manifest-adapter.md': 'docs/tasks/catalog/CV2-05a5-final-manifest-adapter.md',
}
A_PINS = {
    'prepare.mjs': '88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90',
    'normalize-origin.mjs': 'bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3',
    'decode-evidence.mjs': 'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0',
    'render-evidence.py': '2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632',
    'keyif-a01-runtime.json': '5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84',
    'fit-nominal.mjs': '4fe5df0f7eb3d40c4bbf6bf6ae3da1efb0345428f126511457c5e722c83fd946',
    'build-a09-final-manifest.py': 'f51e38193e63c53ba6f5a1b08a15da7748701566981ee21cb44bc97fe940556f',
}
PAYLOAD_PATHS = tuple(sorted([*B_PATHS.values(), LIST_PATH]))
MAX_BLOB_BYTES = 2 * 1024 * 1024
MAX_ARCHIVE_BYTES = 8 * 1024 * 1024


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def safe_path(value, *, existing=False):
    raw = os.fspath(value)
    need(Path(raw).is_absolute() and '..' not in Path(raw).parts and '\\' not in raw
         and 'renoda-veri' not in Path(raw).parts
         and not any(ord(char) < 32 for char in raw), 'unsafe_path')
    path = Path(raw)
    need(all(not part.is_symlink() for part in (path, *path.parents)), 'symlink_forbidden')
    if existing:
        need(path.exists() and path.resolve(strict=True) == path, 'missing_or_unsafe_path')
    return path


def git(repo, *arguments):
    return subprocess.run(git_argv(repo, *arguments), env=git_env(), check=True,
                          capture_output=True, timeout=30).stdout


def git_argv(repo, *arguments):
    return ['git', '--no-replace-objects', '-C', str(repo), *arguments]


def git_env():
    return {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}


def parse_list(raw):
    pins = {}
    for line in raw.decode('utf8').splitlines():
        if not line or line.startswith('#'):
            continue
        match = re.fullmatch(r'([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*)', line)
        need(match is not None, 'tools_list_shape')
        digest, name = match.groups()
        need(name not in pins, 'tools_list_duplicate')
        pins[name] = digest
    need(set(pins) == set(B_PATHS) | set(A_PINS), 'tools_list_name_set')
    need(all(pins[name] == digest for name, digest in A_PINS.items()), 'a_tool_pin_mismatch')
    return pins


def committed_payload(repo, expected_list_sha):
    repo = safe_path(repo, existing=True)
    need(repo.is_dir(), 'repo_directory_required')
    commit = git(repo, 'rev-parse', '--verify', 'HEAD^{commit}').decode().strip()
    need(re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}', commit), 'head_commit_invalid')
    entries = {}
    for row in git(repo, 'ls-tree', '-r', '-z', '-l', commit, '--', *PAYLOAD_PATHS).split(b'\0'):
        if not row:
            continue
        metadata, path = row.decode('utf8').split('\t', 1)
        mode, kind, blob, size = metadata.split()
        need(path in PAYLOAD_PATHS and path not in entries, 'head_path_ambiguity')
        need(mode == '100644' and kind == 'blob' and int(size) <= MAX_BLOB_BYTES,
             'head_payload_type_or_size')
        raw = git(repo, 'cat-file', 'blob', blob)
        need(len(raw) == int(size), 'head_blob_size_mismatch')
        entries[path] = dict(bytes=raw, gitBlob=blob, sha256=sha(raw), mode=mode)
    need(set(entries) == set(PAYLOAD_PATHS), 'head_payload_missing')
    listing = entries[LIST_PATH]['bytes']
    need(re.fullmatch('[0-9a-f]{64}', expected_list_sha) is not None, 'tools_list_pin_required')
    need(sha(listing) == expected_list_sha, 'tools_list_pin_mismatch')
    pins = parse_list(listing)
    for name, path in B_PATHS.items():
        need(entries[path]['sha256'] == pins[name], 'head_payload_hash_mismatch:' + name)
    return repo, commit, entries


def verify_archive(raw, entries):
    seen = set()
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        for member in archive:
            name = member.name.rstrip('/')
            need(name and not name.startswith('/') and '..' not in Path(name).parts,
                 'archive_unsafe_path')
            if member.isdir():
                need(any(path.startswith(name + '/') for path in PAYLOAD_PATHS), 'archive_extra_directory')
                continue
            need(member.isfile() and name in entries and name not in seen,
                 'archive_payload_set_or_type')
            seen.add(name)
            file = archive.extractfile(member)
            need(file is not None and file.read() == entries[name]['bytes'], 'archive_payload_mismatch')
    need(seen == set(entries), 'archive_payload_missing')


def owned_unlink(path, identity):
    """Remove only the inode this invocation created; never an operator's replacement."""
    try:
        stat = path.lstat()
    except FileNotFoundError:
        return
    if (stat.st_dev, stat.st_ino) == identity:
        path.unlink()


def package(repo, output, expected_list_sha):
    output = safe_path(output)
    need(output.suffix == '.tar', 'tar_suffix_required')
    sidecar = safe_path(str(output) + '.sha256')
    safe_path(output.parent, existing=True)
    need(output.parent.is_dir() and not output.exists() and not sidecar.exists(), 'exclusive_output_required')
    repo, commit, entries = committed_payload(repo, expected_list_sha)
    temporary, published = [], []
    try:
        descriptor, archive_name = tempfile.mkstemp(prefix='.cv2-05a7c-', suffix='.tar.tmp', dir=output.parent)
        archive_temp = Path(archive_name)
        stat = os.fstat(descriptor)
        temporary.append((archive_temp, (stat.st_dev, stat.st_ino)))
        with os.fdopen(descriptor, 'wb') as stream:
            subprocess.run(git_argv(repo, 'archive', '--format=tar', commit, '--', *PAYLOAD_PATHS),
                           env=git_env(), stdout=stream, stderr=subprocess.PIPE, check=True, timeout=30)
            stream.flush()
            os.fsync(stream.fileno())
        need(archive_temp.stat().st_size <= MAX_ARCHIVE_BYTES, 'archive_size_limit')
        archive_raw = archive_temp.read_bytes()
        verify_archive(archive_raw, entries)
        archive_sha = sha(archive_raw)
        sidecar_raw = (archive_sha + '  ' + output.name + '\n').encode()
        descriptor, sidecar_name = tempfile.mkstemp(prefix='.cv2-05a7c-', suffix='.sha256.tmp', dir=output.parent)
        sidecar_temp = Path(sidecar_name)
        stat = os.fstat(descriptor)
        temporary.append((sidecar_temp, (stat.st_dev, stat.st_ino)))
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(sidecar_raw)
            stream.flush()
            os.fsync(stream.fileno())
        for source, destination in ((archive_temp, output), (sidecar_temp, sidecar)):
            safe_path(destination)
            os.link(source, destination)  # Atomic, exclusive; an existing destination is never overwritten.
            stat = destination.lstat()
            published.append((destination, (stat.st_dev, stat.st_ino)))
        return dict(schema='keyif.cv2-05a7c-pack/1', commit=commit,
                    toolsList=dict(path=LIST_PATH, sha256=entries[LIST_PATH]['sha256']),
                    archive=dict(path=str(output), sha256=archive_sha, bytes=len(archive_raw)),
                    checksum=dict(path=str(sidecar), sha256=sha(sidecar_raw)),
                    files=[dict(path=path, basename=Path(path).name, gitBlob=entry['gitBlob'],
                                mode=entry['mode'], sha256=entry['sha256'], bytes=len(entry['bytes']))
                           for path, entry in sorted(entries.items())],
                    excludedServerTools=dict(sorted(A_PINS.items())))
    except BaseException:
        for path, identity in reversed(published):
            owned_unlink(path, identity)
        raise
    finally:
        for path, identity in reversed(temporary):
            owned_unlink(path, identity)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path(__file__).absolute().parents[2])
    parser.add_argument('--out', required=True)
    parser.add_argument('--tools-list-sha256', required=True)
    args = parser.parse_args(argv)
    try:
        print(json.dumps(package(args.repo, args.out, args.tools_list_sha256), sort_keys=True))
        return 0
    except (OSError, ValueError, KeyError, TypeError, UnicodeError, tarfile.TarError, subprocess.SubprocessError) as error:
        print(json.dumps(dict(success=False, reason=str(error))), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
