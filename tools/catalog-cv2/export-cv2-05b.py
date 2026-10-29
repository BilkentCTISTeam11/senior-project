#!/usr/bin/env python3
"""CV2-05b-1: read-only export of the exact files of the 267 selected seed records.

Run by the owner in the ai-server pane with `python3 -I -B`. Reads the S run directory's
`dry-run/manifests.json` and `dry-run/report.json` (sha256-pinned on the command line), collects the
unique {path, sha256, bytes} of every selected record's primary, mobile (not `{derivation:'worker'}`)
and images, re-hashes each file while streaming and writes one deterministic tar:

    seed-export.tar         regular files only, sorted, mtime 0, uid/gid 0: index.json, files/<sha256>
    seed-export.tar.sha256  `<sha256>  seed-export.tar`

Never writes into an asset root, never deletes, no network, no sudo, no subprocess. Refuses
`renoda-veri`, `..`, backslashes, control characters and any symlink component (lstat of every
component, O_NOFOLLOW on open). Any hash or size mismatch aborts before the output directory exists.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import stat
import sys
import tarfile

ALIAS_ROOTS = {  # `a09/<alias>/...` -> directory under the owner's home (runbook CV2-05a section 6)
    'catalog': 'catalog-assets',
    'abo': 'seed-abo',
    'fixtures': 'seed-fixtures',
    'sam': 'seed-sam3d',
}
JSON_CAP = 64 * 1024 * 1024
FILE_CAP = 64 * 1024 * 1024
TOTAL_CAP = 2 * 1024 * 1024 * 1024
CHUNK = 1024 * 1024
TAR_NAME = 'seed-export.tar'
IMAGE_ROLES = {'source_photo', 'catalogue_photo', 'studio_render', 'room_render'}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def pin(value, reason='required_sha256_pin'):
    need(isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value) is not None, reason)
    return value


def strict(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            need(key not in result, 'duplicate_json_key')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


def clean_parts(parts):
    need(all(part not in ('', '.', '..') and 'renoda-veri' != part and '\\' not in part
             and not any(ord(c) < 32 for c in part) for part in parts), 'unsafe_path')


def safe_dir(path):
    """An absolute directory with no symlink component (the path itself included)."""
    path = Path(path)
    need(path.is_absolute(), 'unsafe_path')
    clean_parts(path.parts[1:])
    current = Path(path.anchor)
    for part in path.parts[1:]:
        current = current / part
        info = os.lstat(current)  # raises FileNotFoundError when missing
        need(not stat.S_ISLNK(info.st_mode), 'symlink_forbidden')
    need(stat.S_ISDIR(os.lstat(path).st_mode), 'not_a_directory')
    return path


def open_under(root, parts):
    """Open a regular file below `root`: lstat every component, O_NOFOLLOW the leaf, no fifo/device."""
    clean_parts(parts)
    current = root
    for part in parts[:-1]:
        current = current / part
        info = os.lstat(current)
        need(not stat.S_ISLNK(info.st_mode) and stat.S_ISDIR(info.st_mode), 'symlink_forbidden')
    leaf = current / parts[-1]
    need(not stat.S_ISLNK(os.lstat(leaf).st_mode), 'symlink_forbidden')
    fd = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_NONBLOCK', 0))
    try:
        need(stat.S_ISREG(os.fstat(fd).st_mode), 'not_a_regular_file')
    except BaseException:
        os.close(fd)
        raise
    return os.fdopen(fd, 'rb')


def read_json_file(root, parts, expected_sha):
    with open_under(root, parts) as stream:
        raw = stream.read(JSON_CAP + 1)
    need(len(raw) <= JSON_CAP, 'file_size')
    need(digest(raw) == expected_sha, 'input_pin_mismatch:' + parts[-1])
    return strict(raw)


def resolve_ref(roots, path):
    """`a09/<alias>/<relative>` -> (root, parts); the alias must be in the fixed allowlist."""
    need(isinstance(path, str) and path.isascii() and path.startswith('a09/'), 'unmapped_alias')
    parts = path.split('/')
    need(len(parts) >= 3 and parts[1] in ALIAS_ROOTS, 'unmapped_alias')
    clean_parts(parts)
    return roots[parts[1]], tuple(parts[2:])


def image_format(head):
    if head[:3] == b'\xff\xd8\xff':
        return 'jpeg'
    if head[:8] == b'\x89PNG\r\n\x1a\n':
        return 'png'
    if head[:4] == b'RIFF' and head[8:12] == b'WEBP':
        return 'webp'
    return None


def collect(manifests):
    """sha256 -> entry from the selected records; checks that one sha has one size and one kind."""
    need(isinstance(manifests, list), 'manifests_shape')
    entries = {}
    selected = 0

    def add(ref, kind, record_id, role):
        need(isinstance(ref, dict), 'record_shape')
        sha = pin(ref.get('sha256'), 'record_sha256_shape')
        size = ref.get('bytes')
        path = ref.get('path')
        need(isinstance(size, int) and not isinstance(size, bool) and 0 < size <= FILE_CAP, 'record_bytes_shape')
        entry = entries.setdefault(sha, dict(bytes=size, kind=kind, paths=set(), refs=set()))
        need(entry['bytes'] == size and entry['kind'] == kind, 'record_conflict')
        entry['paths'].add(path)
        entry['refs'].add((record_id, role))

    for manifest in manifests:
        need(isinstance(manifest, dict) and isinstance(manifest.get('records'), list), 'manifests_shape')
        for record in manifest['records']:
            if record.get('selectedSeed') is not True:
                continue
            selected += 1
            record_id = '%s:%s' % (record.get('source'), record.get('modelId'))
            need(isinstance(record.get('primary'), dict), 'primary_missing')
            add(record['primary'], 'glb', record_id, 'primary')
            mobile = record.get('mobile')
            if isinstance(mobile, dict) and mobile.get('derivation') == 'worker':
                pass
            else:
                need(isinstance(mobile, dict), 'mobile_missing')
                add(mobile, 'glb', record_id, 'mobile')
            images = record.get('images')
            need(isinstance(images, list) and images, 'images_missing')
            for image in images:
                need(isinstance(image, dict) and image.get('role') in IMAGE_ROLES, 'image_role')
                add(image, 'image', record_id, image['role'])
    need(selected > 0, 'no_selected_records')
    return entries, selected


def stream_hash(roots, path, sha, size):
    """Re-hash one file while streaming; return the first bytes (magic). Mismatch raises."""
    root, parts = resolve_ref(roots, path)
    hasher = hashlib.sha256()
    total = 0
    head = b''
    with open_under(root, parts) as stream:
        while True:
            chunk = stream.read(CHUNK)
            if not chunk:
                break
            if not head:
                head = chunk[:16]
            total += len(chunk)
            need(total <= size, 'file_size_mismatch')
            hasher.update(chunk)
    need(total == size, 'file_size_mismatch')
    need(hasher.hexdigest() == sha, 'file_hash_mismatch')
    return head


class Verified:
    """File object that re-hashes what tarfile copies out of it (second pass, TOCTOU guard)."""

    def __init__(self, stream, sha, size):
        self.stream, self.sha, self.size = stream, sha, size
        self.hasher, self.total = hashlib.sha256(), 0

    def read(self, count=-1):
        chunk = self.stream.read(count)
        self.hasher.update(chunk)
        self.total += len(chunk)
        return chunk

    def check(self):
        need(self.total == self.size and self.hasher.hexdigest() == self.sha, 'file_changed_during_export')


def tar_info(name, size):
    info = tarfile.TarInfo(name)
    info.size, info.mtime, info.mode = size, 0, 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = ''
    info.type = tarfile.REGTYPE
    return info


def export(run_dir, manifests_sha256, report_sha256, out, roots):
    """Returns a summary dict. `roots` maps alias -> verified directory (tests pass synthetic ones)."""
    manifests_sha256, report_sha256 = pin(manifests_sha256), pin(report_sha256)
    run_dir = safe_dir(run_dir)
    out = Path(out)
    need(out.is_absolute(), 'unsafe_path')
    clean_parts(out.parts[1:])  # every component, the final directory name included
    safe_dir(out.parent)
    need(not os.path.lexists(out), 'out_exists')
    need(set(roots) == set(ALIAS_ROOTS), 'roots_set')
    roots = {alias: safe_dir(path) for alias, path in roots.items()}
    # The tool never writes into an asset root: the destination may not equal or sit beneath one
    # (component-wise containment; roots and out.parent are symlink-free, so lexical paths are real).
    need(not any(out == root or root in out.parents for root in roots.values()), 'out_inside_asset_root')

    manifests = read_json_file(run_dir, ('dry-run', 'manifests.json'), manifests_sha256)
    report = read_json_file(run_dir, ('dry-run', 'report.json'), report_sha256)
    entries, selected = collect(manifests)
    gate = report.get('gate') if isinstance(report, dict) else None
    need(isinstance(gate, dict) and gate.get('seedAdmissible') is True and gate.get('selectedCount') == selected,
         'report_selection_mismatch')
    total = sum(entry['bytes'] for entry in entries.values())
    need(total <= TOTAL_CAP, 'total_size')

    # Pass 1: verify every file before anything is written.
    formats = {}
    for sha, entry in sorted(entries.items()):
        heads = set()
        for path in sorted(entry['paths']):
            heads.add(stream_hash(roots, path, sha, entry['bytes']))
        if entry['kind'] == 'glb':
            need(all(head[:4] == b'glTF' for head in heads), 'glb_magic')
        else:
            kinds = {image_format(head) for head in heads}
            need(len(kinds) == 1 and None not in kinds, 'image_format_unsupported')
            formats[sha] = kinds.pop()

    index = dict(
        schema='keyif.cv2-05b-export/1',
        files={sha: dict(
            bytes=entry['bytes'], kind=entry['kind'],
            format=formats.get(sha, 'glb'),
            refs=[dict(id=record_id, role=role) for record_id, role in sorted(entry['refs'])])
            for sha, entry in sorted(entries.items())})
    index_raw = (json.dumps(index, sort_keys=True, ensure_ascii=True, allow_nan=False, separators=(',', ':')) + '\n').encode()

    os.mkdir(out, 0o700)
    partial = out / ('.' + TAR_NAME + '.partial')
    try:
        names = sorted(['index.json'] + ['files/' + sha for sha in entries])
        with partial.open('xb') as stream:
            os.chmod(partial, 0o600)
            with tarfile.open(fileobj=stream, mode='w', format=tarfile.USTAR_FORMAT) as archive:
                for name in names:
                    if name == 'index.json':
                        archive.addfile(tar_info(name, len(index_raw)), io.BytesIO(index_raw))
                        continue
                    sha = name[len('files/'):]
                    entry = entries[sha]
                    root, parts = resolve_ref(roots, sorted(entry['paths'])[0])
                    with open_under(root, parts) as source:
                        wrapped = Verified(source, sha, entry['bytes'])
                        archive.addfile(tar_info(name, entry['bytes']), wrapped)
                        wrapped.check()
            stream.flush()
            os.fsync(stream.fileno())
        raw_tar_sha = hashlib.sha256()
        with partial.open('rb') as stream:
            for chunk in iter(lambda: stream.read(CHUNK), b''):
                raw_tar_sha.update(chunk)
        final = out / TAR_NAME
        os.rename(partial, final)
        sidecar = out / (TAR_NAME + '.sha256')
        with sidecar.open('xb') as stream:
            stream.write(('%s  %s\n' % (raw_tar_sha.hexdigest(), TAR_NAME)).encode())
        os.chmod(sidecar, 0o600)
    except BaseException:
        for leftover in (partial, out / TAR_NAME, out / (TAR_NAME + '.sha256')):
            if os.path.lexists(leftover):
                os.unlink(leftover)
        os.rmdir(out)
        raise
    return dict(selected=selected, files=len(entries), bytes=total, tar_sha256=raw_tar_sha.hexdigest(),
                images=sum(1 for e in entries.values() if e['kind'] == 'image'))


def owner_roots():
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    return {alias: home / directory for alias, directory in ALIAS_ROOTS.items()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--run-dir', required=True)
    parser.add_argument('--manifests-sha256', required=True)
    parser.add_argument('--report-sha256', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args(argv)
    try:
        need(os.getuid() != 0, 'root_forbidden')
        summary = export(args.run_dir, args.manifests_sha256, args.report_sha256, args.out, owner_roots())
    except (ValueError, OSError, KeyError, TypeError, json.JSONDecodeError) as error:
        # Stable code only: no paths, no file names.
        code = error.args[0] if isinstance(error, ValueError) and error.args else type(error).__name__
        print('export_failed:' + str(code), file=sys.stderr)
        return 2
    print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
