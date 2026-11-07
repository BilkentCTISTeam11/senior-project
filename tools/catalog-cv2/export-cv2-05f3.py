#!/usr/bin/env python3
"""CV2-05f3-2: read-only export of the exact files of the wave-1 bulk anchors, as size-bounded tar shards.

Generalises export-cv2-05b.py (same refusals, streaming re-hash, deterministic ustar). Run by the owner in the ai-server pane with `python3 -I -B`.
Reads the run-2 directory's `dry-run/manifests.json` and `dry-run/report.json` and the anchor list `anchors.json` (all three sha256-pinned on the command
line), collects the unique {path, sha256, bytes} of every anchor's primary, mobile (must be concrete) and first up to 4 distinct images, re-hashes each file
while streaming and writes:

    bulk-export-NNN.tar         regular files only, sorted by sha256, mtime 0, uid/gid 0: files/<sha256>..., index.json (the shard's own index)
    bulk-export-NNN.tar.sha256  `<sha256>  bulk-export-NNN.tar`
    bulk-export-index.json      every file sha -> shard and data offset, the shards with their tar sha256, the input shas

Each shard holds at most 2 GiB of member data and 20,000 members (the reader's caps); files are packed in sha256 order, NOT by worker chunk. Never writes
into an asset root, never deletes, no network, no sudo, no subprocess. Refuses `renoda-veri`, `..`, backslashes, control characters and any symlink
component. Any hash or size mismatch aborts before the output directory exists.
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
# The run-2 dry-run manifests.json is about 106 MB (2026-11-01); the worker reads the same inputs up to BULK_INPUT_CAP (1 GiB).
JSON_CAP = 512 * 1024 * 1024
FILE_CAP = 64 * 1024 * 1024
TOTAL_CAP = 2 * 1024 * 1024 * 1024
CHUNK = 1024 * 1024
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
SHARD_SCHEMA = 'keyif.cv2-05f3-shard/1'
INDEX_SCHEMA = 'keyif.cv2-05f3-export-index/1'
ANCHORS_SCHEMA = 'keyif.cv2-05f3-anchors/1'
INDEX_NAME = 'bulk-export-index.json'
SHARD_MEMBER_CAP = 20000
SHARD_INDEX_RESERVE = 8 * 1024 * 1024  # the reader's index.json cap: member data of a shard may never exceed TOTAL_CAP together with it
MAX_IMAGES = 4
BLOCK = 512


def shard_name(number):
    return 'bulk-export-%03d.tar' % number




def collect_anchors(manifests, anchor_ids):
    """sha256 -> entry from the anchors' records; one sha has one size and one kind. Anchors are ABO records, each present exactly once."""
    need(isinstance(manifests, list), 'manifests_shape')
    wanted = set(anchor_ids)
    seen = set()
    entries = {}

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
            if record.get('source') != 'abo' or record.get('modelId') not in wanted:
                continue
            model_id = record['modelId']
            need(model_id not in seen, 'anchor_record_duplicate')
            seen.add(model_id)
            record_id = 'abo:%s' % model_id
            need(isinstance(record.get('primary'), dict), 'primary_missing')
            add(record['primary'], 'glb', record_id, 'primary')
            mobile = record.get('mobile')
            # A bulk record never defers its mobile to the worker (spec 4.2.5): a pending mobile is refused, not skipped.
            need(isinstance(mobile, dict) and 'derivation' not in mobile, 'mobile_missing')
            add(mobile, 'glb', record_id, 'mobile')
            images = record.get('images')
            need(isinstance(images, list), 'images_missing')
            kept, shas = [], set()
            for image in images:
                need(isinstance(image, dict), 'image_role')
                image_sha = pin(image.get('sha256'), 'record_sha256_shape')
                if image_sha in shas or len(kept) >= MAX_IMAGES:
                    continue
                shas.add(image_sha)
                kept.append(image)
            # Same rule as `selectBulkImages` of the importer: only the KEPT images are looked at (a dropped duplicate or fifth image is never exported).
            for image in kept:
                need(image.get('role') in IMAGE_ROLES, 'image_role')
            need(len(kept) >= 2, 'image_set_insufficient')
            for image in kept:
                add(image, 'image', record_id, image['role'])
    need(seen == wanted, 'anchor_record_missing')
    return entries


def read_anchor_ids(run_dir, expected_sha):
    """`anchors.json`: {"modelIds": [sorted unique ABO model ids], "schema": ANCHORS_SCHEMA}; sha256-pinned."""
    value = read_json_file(run_dir, ('anchors.json',), expected_sha)
    need(isinstance(value, dict) and set(value) == {'schema', 'modelIds'} and value['schema'] == ANCHORS_SCHEMA, 'anchors_shape')
    ids = value['modelIds']
    need(isinstance(ids, list) and ids and all(isinstance(i, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,255}', i) for i in ids),
         'anchors_shape')
    need(ids == sorted(set(ids)), 'anchors_unsorted')
    return ids


def pack_shards(entries, max_bytes, max_members):
    """Consecutive runs of the sha256-sorted files; a shard's member data stays within `max_bytes`, its members (index.json included) within `max_members`."""
    shards, current, size = [], [], 0
    for sha, entry in sorted(entries.items()):
        need(entry['bytes'] <= max_bytes and max_members >= 2, 'shard_limit_too_small')
        if current and (size + entry['bytes'] > max_bytes or len(current) + 2 > max_members):
            shards.append(current)
            current, size = [], 0
        current.append(sha)
        size += entry['bytes']
    if current:
        shards.append(current)
    return shards


def padded(size):
    return (size + BLOCK - 1) // BLOCK * BLOCK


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


def export(run_dir, manifests_sha256, report_sha256, anchors_sha256, out, roots,
           max_shard_bytes=TOTAL_CAP - SHARD_INDEX_RESERVE, max_shard_members=SHARD_MEMBER_CAP):
    """Returns a summary dict. `roots` maps alias -> verified directory (tests pass synthetic ones and small shard limits)."""
    manifests_sha256, report_sha256, anchors_sha256 = pin(manifests_sha256), pin(report_sha256), pin(anchors_sha256)
    run_dir = safe_dir(run_dir)
    out = Path(out)
    need(out.is_absolute(), 'unsafe_path')
    clean_parts(out.parts[1:])
    safe_dir(out.parent)
    need(not os.path.lexists(out), 'out_exists')
    need(set(roots) == set(ALIAS_ROOTS), 'roots_set')
    roots = {alias: safe_dir(path) for alias, path in roots.items()}
    need(not any(out == root or root in out.parents for root in roots.values()), 'out_inside_asset_root')

    manifests = read_json_file(run_dir, ('dry-run', 'manifests.json'), manifests_sha256)
    report = read_json_file(run_dir, ('dry-run', 'report.json'), report_sha256)
    anchor_ids = read_anchor_ids(run_dir, anchors_sha256)
    gate = report.get('gate') if isinstance(report, dict) else None
    adapter = report.get('adapter') if isinstance(report, dict) else None
    need(isinstance(adapter, dict) and isinstance(adapter.get('bulk'), dict), 'report_bulk_missing')
    need(isinstance(gate, dict) and gate.get('seedAdmissible') is True and isinstance(gate.get('records'), list), 'report_gate_shape')
    admitted = {row.get('id'): row.get('admitted') for row in gate['records'] if isinstance(row, dict)}
    need(all(admitted.get('abo:' + model_id) is True for model_id in anchor_ids), 'anchor_not_admitted')
    entries = collect_anchors(manifests, anchor_ids)
    total = sum(entry['bytes'] for entry in entries.values())
    shards = pack_shards(entries, max_shard_bytes, max_shard_members)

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

    def file_index(sha):
        entry = entries[sha]
        return dict(bytes=entry['bytes'], kind=entry['kind'], format=formats.get(sha, 'glb'),
                    refs=[dict(id=record_id, role=role) for record_id, role in sorted(entry['refs'])])

    def dump(value):
        return (json.dumps(value, sort_keys=True, ensure_ascii=True, allow_nan=False, separators=(',', ':')) + '\n').encode()

    shard_indexes = [dump(dict(schema=SHARD_SCHEMA, files={sha: file_index(sha) for sha in shard})) for shard in shards]
    # Offsets of the first data byte of every file: members are `files/<sha>` in sorted order, then `index.json`.
    placement = {}
    for number, shard in enumerate(shards):
        need(sum(entries[sha]['bytes'] for sha in shard) + len(shard_indexes[number]) <= TOTAL_CAP and len(shard_indexes[number]) <= SHARD_INDEX_RESERVE,
             'shard_total_size')
        position = 0
        for sha in shard:
            placement[sha] = (number, position + BLOCK)
            position += BLOCK + padded(entries[sha]['bytes'])

    os.mkdir(out, 0o700)
    written = []
    try:
        shard_rows = []
        for number, shard in enumerate(shards):
            final = out / shard_name(number)
            partial = out / ('.' + shard_name(number) + '.partial')
            written.append(partial)
            with partial.open('xb') as stream:
                os.chmod(partial, 0o600)
                with tarfile.open(fileobj=stream, mode='w', format=tarfile.USTAR_FORMAT) as archive:
                    for sha in shard:
                        entry = entries[sha]
                        root, parts = resolve_ref(roots, sorted(entry['paths'])[0])
                        with open_under(root, parts) as source:
                            wrapped = Verified(source, sha, entry['bytes'])
                            archive.addfile(tar_info('files/' + sha, entry['bytes']), wrapped)
                            wrapped.check()
                    archive.addfile(tar_info('index.json', len(shard_indexes[number])), io.BytesIO(shard_indexes[number]))
                stream.flush()
                os.fsync(stream.fileno())
            tar_hash = hashlib.sha256()
            with partial.open('rb') as stream:
                for chunk in iter(lambda: stream.read(CHUNK), b''):
                    tar_hash.update(chunk)
            os.rename(partial, final)
            written.append(final)
            sidecar = out / (shard_name(number) + '.sha256')
            written.append(sidecar)
            with sidecar.open('xb') as stream:
                stream.write(('%s  %s\n' % (tar_hash.hexdigest(), shard_name(number))).encode())
            os.chmod(sidecar, 0o600)
            shard_rows.append(dict(name=shard_name(number), tarSha256=tar_hash.hexdigest(), bytes=final.stat().st_size,
                                   members=len(shard) + 1))
        index_raw = dump(dict(
            schema=INDEX_SCHEMA,
            inputs=dict(manifestsSha256=manifests_sha256, reportSha256=report_sha256, anchorsSha256=anchors_sha256),
            anchors=len(anchor_ids), shards=shard_rows,
            files={sha: dict(file_index(sha), shard=placement[sha][0], offset=placement[sha][1]) for sha in sorted(entries)}))
        index_path = out / INDEX_NAME
        written.append(index_path)
        with index_path.open('xb') as stream:
            stream.write(index_raw)
        os.chmod(index_path, 0o600)
    except BaseException:
        for leftover in written:
            if os.path.lexists(leftover):
                os.unlink(leftover)
        os.rmdir(out)
        raise
    return dict(anchors=len(anchor_ids), files=len(entries), bytes=total, shards=len(shards), index_sha256=digest(index_raw),
                images=sum(1 for e in entries.values() if e['kind'] == 'image'))


def owner_roots():
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    return {alias: home / directory for alias, directory in ALIAS_ROOTS.items()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--run-dir', required=True)
    parser.add_argument('--manifests-sha256', required=True)
    parser.add_argument('--report-sha256', required=True)
    parser.add_argument('--anchors-sha256', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args(argv)
    try:
        need(os.getuid() != 0, 'root_forbidden')
        summary = export(args.run_dir, args.manifests_sha256, args.report_sha256, args.anchors_sha256, args.out, owner_roots())
    except (ValueError, OSError, KeyError, TypeError, json.JSONDecodeError) as error:
        # Stable code only: no paths, no file names.
        code = error.args[0] if isinstance(error, ValueError) and error.args else type(error).__name__
        print('export_failed:' + str(code), file=sys.stderr)
        return 2
    print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
