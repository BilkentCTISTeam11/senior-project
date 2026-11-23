"""era9a public-row tooling: new Open Images / LVIS manifest rows, fetch verification, dedupe and leakage filters.

Offline: reads only local public metadata and public images, never opens a private root and never uses the network
(the image fetch itself is the existing downloader, run by the operator on `rows_out`). Console output is counts
and hashes only. Nothing existing is mutated: outputs are exclusive new files, `source` is re-hashed afterwards.

Every input file (labels, class map, prepared.json, holdout list, sidecar, rows) must live under the public root.
The holdout list is a copy the operator makes from the private root; it holds only public file paths, Flickr ids,
Open Images ids and (optionally) titles. `--root` may never be the private root. Every downloaded image is opened
as JPEG only, from the same bytes that were hashed.

Notes: LVIS `flickr_url` is the staticflickr farm form without a user, so LVIS rows keep `author_url == ''` and the
same-user gate is Open Images only (reported as `rows_without_user_key`). The full manifest is byte-identical to the
source for empty labels when the source ends with a newline (a missing final newline is added).
"""

import hashlib
import io
import json
import os
import re
import secrets
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image

from . import public_meta as pm
from .public_meta import PublicMetadataError, _csv, _json, _metadata_path, _safe, _sha, _source

OI_LICENCE = 'https://creativecommons.org/licenses/by/2.0'
# COCO licence ids kept for LVIS (BY, BY-SA, no known restrictions, US gov): the four export.KNOWN_LICENCES URLs.
LVIS_LICENCES = {4: 'http://creativecommons.org/licenses/by/2.0/', 5: 'http://creativecommons.org/licenses/by-sa/2.0/',
                 7: 'http://flickr.com/commons/usage/', 8: 'http://www.usa.gov/copyright.shtml'}
LVIS_SPLITS = ('train', 'val')
MID = re.compile(r'/(?:m|g)/[A-Za-z0-9_]+')
LABEL_KEYS = {'class', 'source', 'label', 'splits'}
URL_HOSTS = {'open-images-dataset.s3.amazonaws.com', 'images.cocodataset.org'}
MAX_FILE_BYTES = 64 * 1024 * 1024
PATH_PART = re.compile(r'[A-Za-z0-9_-]+')
JPEG = ['JPEG']


def _exclusive_write(out, data: bytes):
    out.parent.mkdir(parents=True, exist_ok=True)
    temp = out.with_name(f'.{out.name}-{secrets.token_hex(8)}.tmp')
    try:
        with temp.open('xb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temp, out)  # atomic and exclusive: an earlier or concurrent output is never replaced
    except FileExistsError:
        raise PublicMetadataError('ManifestExists') from None
    finally:
        temp.unlink(missing_ok=True)


def _line(row):
    return json.dumps(row, separators=(',', ':'), sort_keys=True)


def _norm_split(source, split):
    return 'val' if source == 'lvis' and split in ('val', 'validation') else split


def _public_root(root):
    """The public pool root; refuses the private root (or anything holding/inside it)."""
    root = Path(root or '~/renoda/data/public').expanduser().absolute()
    private = Path(os.environ.get('RENODA_PRIVATE_ROOT', '~/renoda-veri')).expanduser().absolute()
    resolved, private = root.resolve(), private.resolve()
    if (resolved == private or resolved.is_relative_to(private) or private.is_relative_to(resolved)
            or any((resolved / marker).exists() for marker in ('homes', 'runs.jsonl', 'public-labelled'))):
        raise PublicMetadataError('PrivateRootRefused')
    return root


def _cell(row, key):
    value = row.get(key)
    return value if isinstance(value, str) else ''


def _split_lines(raw):
    """Manifest lines split on '\\n' only (never on U+2028 and friends inside JSON strings)."""
    lines = raw.decode().split('\n')
    if lines and lines[-1] == '':
        lines.pop()
    return lines


def _labels(path, known):
    """Validate the --labels file: a JSON list of {class, source, label, splits}."""
    value = _json(path)
    if not isinstance(value, list):
        raise PublicMetadataError('InvalidLabels')
    out = []
    for entry in value:
        if not isinstance(entry, dict) or set(entry) != LABEL_KEYS:
            raise PublicMetadataError('InvalidLabels')
        source = entry['source']
        if (entry['class'] not in known or source not in ('openimages', 'lvis') or
                not isinstance(entry['label'], str) or not entry['label']):
            raise PublicMetadataError('InvalidLabels')
        allowed = pm.OI_SPLITS if source == 'openimages' else LVIS_SPLITS
        splits = entry['splits']
        if not isinstance(splits, list) or not splits or any(s not in allowed for s in splits) or \
                len(set(splits)) != len(splits):
            raise PublicMetadataError('InvalidLabels')
        out.append(dict(entry))
    return out


def _display_names(root, mapping_raw):
    """MID -> display name (class-map OI_ids, then oi-classes.csv); the class map wins."""
    names = {}
    path = _safe(root / 'meta/downloads/oi-classes.csv', root)
    if path.is_file():
        import csv
        with path.open(encoding='utf-8-sig', newline='') as stream:
            for row in csv.reader(stream):
                if len(row) == 2 and MID.fullmatch(row[0]):
                    names[row[0]] = row[1]
    for name, mid in (mapping_raw.get('OI_ids') or {}).items():
        if isinstance(mid, str) and MID.fullmatch(mid):
            names[mid] = name
    return names


def build_manifest_rows(root=None, source=None, labels=None, class_map=None, out=None, *, rows_out=None,
                        dry_run=False, skip_missing=False, verified=None, prepared=None, holdout=None,
                        no_holdout_check=False, rows=None):
    """Write a NEW manifest = every byte of `source` + new Open Images / LVIS rows for the `labels` entries.

    `labels` is a JSON list of {"class", "source": "openimages"|"lvis", "label": MID/name, "splits": [...]};
    every label must be mapped to its class in `class_map` (else a fetched image would never become a positive).
    `rows_out` writes ONLY the new rows (the fetch manifest). `out` writes the full manifest; every new row's image
    must be on disk unless `skip_missing`. With `verified` (the verify-fetched sidecar) only verified rows are kept
    and the dedupe/leakage filter runs: `prepared` (era8b prepared.json, a frozen copy) is required, and so is
    `holdout` unless `no_holdout_check` is set explicitly; the result lists which filters ran. `rows` is the new-rows
    file the sidecar was made from (default <root>/manifest-era9-new-rows.jsonl); its sha256 must match the sidecar.
    Empty labels give a manifest byte-identical to `source`. A dry run writes nothing.
    """
    root = _public_root(root)
    source = _safe(Path(source) if source else root / 'manifest-era8.jsonl', root, exists=True)
    if rows_out and out:
        raise PublicMetadataError('ConflictingOutputs')
    if verified and (rows_out or not prepared or not (holdout or no_holdout_check)):
        raise PublicMetadataError('VerifiedNeedsPreparedAndHoldout')
    target = _safe(Path(rows_out or out or root / 'manifest-era9.jsonl'), root)
    if target == source or target.exists():
        raise PublicMetadataError('ManifestExists')
    raw = source.read_bytes()
    source_sha = hashlib.sha256(raw).hexdigest()  # of the bytes actually read and parsed
    keys, spellings, field_sets = set(), {}, defaultdict(Counter)
    existing = 0
    for line in _split_lines(raw):
        if not line.strip():
            raise PublicMetadataError('BlankManifestLine')
        row = json.loads(line)
        src = _source(row['source'])
        key = f'{src}:{_norm_split(src, row["split"])}:{row["id"]}'
        if key in keys:
            raise PublicMetadataError('DuplicatePublicImage')
        keys.add(key)
        existing += 1
        spellings.setdefault(src, row['source'])
        if spellings[src] != row['source']:
            raise PublicMetadataError('MixedSourceSpelling')
        field_sets[src][frozenset(row)] += 1
    labels = _labels(_safe(Path(labels), root, exists=True), set(_known_classes())) if labels else []
    counts, new = Counter(), {}
    if labels:
        class_map = _safe(Path(class_map) if class_map else root / 'meta/results/class-map.json', root, exists=True)
        mapped, _ = pm._mapping(class_map, sorted({e['class'] for e in labels}),
                                _optional(root / 'meta/downloads/oi-classes.csv', root))
        names = _display_names(root, _json(class_map))
        for entry in labels:
            for split in entry['splits']:
                counts[f'{entry["class"]}_images_{split}'] += 0  # zero-row labels are reported explicitly
        _oi_rows(root, [e for e in labels if e['source'] == 'openimages'], mapped, names, keys, spellings, new,
                 counts, rows_out, skip_missing)
        _lvis_rows(root, [e for e in labels if e['source'] == 'lvis'], mapped, keys, spellings, new, counts,
                   rows_out, skip_missing)
    for src in ('openimages', 'lvis'):
        # Per existing row key set (real era8 LVIS rows may carry `licence_name`): a new row must match one of them.
        sets = set(field_sets[src])
        if sets and any(frozenset(r) not in sets for r in new.values() if r['source'] == spellings.get(src, src)):
            raise PublicMetadataError(f'{src.capitalize()}RowFieldMismatch')
    result = dict(counts, existing_rows=existing, added_rows=len(new), written=False, source_sha256=source_sha,
                  existing_oi_fields=sorted(set().union(*field_sets['openimages'])),
                  existing_lvis_fields=sorted(set().union(*field_sets['lvis'])),
                  existing_lvis_field_sets=len(field_sets['lvis']))
    if verified:
        rows = _safe(Path(rows) if rows else root / 'manifest-era9-new-rows.jsonl', root, exists=True)
        new, filtered = _filter_verified(root, new, _safe(Path(verified), root, exists=True), rows, prepared,
                                         holdout)
        result.update(filtered, added_rows=len(new))
    if counts['missing_images'] and not rows_out and not skip_missing and not verified and not dry_run:
        raise PublicMetadataError('MissingPublicImage')
    if dry_run:
        return result
    lines = [_line(r) for r in sorted(new.values(), key=lambda r: (r['split'], r['id'], r['source']))]
    prefix = b'' if rows_out else raw + (b'' if not raw or raw.endswith(b'\n') else b'\n')
    _exclusive_write(target, prefix + ''.join(line + '\n' for line in lines).encode())
    if _sha(source) != source_sha or (not rows_out and not target.read_bytes().startswith(raw)):
        raise PublicMetadataError('SourceManifestChanged')
    return dict(result, written=True, **{'rows_sha256' if rows_out else 'manifest_sha256': _sha(target)})


def _known_classes():
    return _json(Path(pm.__file__).with_name('classes.json'))['classes']


def _optional(path, root):
    path = _safe(path, root)
    return path if path.is_file() else None


def _oi_rows(root, entries, mapped, names, keys, spellings, new, counts, rows_out, skip_missing):
    if not entries:
        return
    spelling = spellings.get('openimages', 'openimages')
    resolved = []
    for entry in entries:
        label = entry['label']
        if not MID.fullmatch(label):
            label = next((mid for mid, name in names.items() if name == label), label)
        if label not in mapped[entry['class']]['openimages']:
            raise PublicMetadataError('LabelNotInClassMap')
        resolved.append((entry, label))
    for split in pm.OI_SPLITS:  # one pass over each metadata CSV for all labels
        wanted = {label for entry, label in resolved if split in entry['splits']}
        if not wanted:
            continue
        ids = defaultdict(set)
        for row in _csv(_metadata_path(root, f'oi-{split}-boxes.csv'), ['ImageID', 'LabelName']):
            if _cell(row, 'LabelName') in wanted:
                ids[row['LabelName']].add(_cell(row, 'ImageID'))
        every = set().union(*ids.values()) if ids else set()
        image_rows = {}
        for row in _csv(_metadata_path(root, f'oi-{split}-images.csv'),
                        ['ImageID', 'OriginalLandingURL', 'License', 'Author', 'AuthorProfileURL', 'Title',
                         'Rotation']):
            if _cell(row, 'ImageID') in every:
                image_rows[row['ImageID']] = row
        if every - set(image_rows):
            raise PublicMetadataError('MissingOIImageMetadata')
        for entry, label in resolved:
            if split not in entry['splits']:
                continue
            for image_id in sorted(ids[label]):
                row = image_rows[image_id]
                key = f'openimages:{split}:{image_id}'
                counts[f'{entry["class"]}_images_{split}'] += 1
                if not PATH_PART.fullmatch(image_id):  # the id becomes a path component
                    counts['dropped_bad_id'] += 1
                    continue
                if key in keys:
                    counts['already_in_manifest'] += 1
                    continue
                if any(not isinstance(row.get(k), str) for k in ('License', 'Rotation')):
                    counts['dropped_malformed'] += 1
                    continue
                if row['License'].rstrip('/') != OI_LICENCE:  # CC BY 2.0 only, as the existing pool
                    counts['dropped_licence'] += 1
                    continue
                if row['Rotation'].strip() not in ('', '0', '0.0'):
                    counts['dropped_rotation'] += 1
                    continue
                if key in new:  # same image through a second class/label: one row, merged classes
                    new[key]['classes'] = sorted({*new[key]['classes'], names.get(label, label)})
                    continue
                if not rows_out and not (root / 'images' / spelling / split / f'{image_id}.jpg').is_file():
                    counts['missing_images'] += 1
                    if skip_missing:
                        continue
                new[key] = {'source': spelling, 'split': split, 'id': image_id,
                            'url': f'https://open-images-dataset.s3.amazonaws.com/{split}/{image_id}.jpg',
                            'classes': [names.get(label, label)], 'licence': row['License'],
                            'author': _cell(row, 'Author'), 'author_url': _cell(row, 'AuthorProfileURL'),
                            'original_url': _cell(row, 'OriginalLandingURL'), 'title': _cell(row, 'Title'),
                            'rotation': row['Rotation']}


def _url_ok(value):
    parts = urlsplit(str(value or ''))
    return parts.scheme in ('http', 'https') and parts.hostname in URL_HOSTS


def _lvis_rows(root, entries, mapped, keys, spellings, new, counts, rows_out, skip_missing):
    spelling = spellings.get('lvis', 'lvis')
    loaded = {}
    for entry in entries:
        for split in entry['splits']:
            if split not in loaded:  # one JSON load per split
                loaded[split] = pm._load_lvis(_metadata_path(root, f'lvis-{split}.json', f'lvis_v1_{split}.json',
                                                             f'lvis-{split}.json.zip'))
            data = loaded[split]
            categories = data['categories']
            label = next(iter(pm._resolve_lvis([entry['label']], categories)))
            if label not in pm._resolve_lvis(mapped[entry['class']]['lvis'], categories):
                raise PublicMetadataError('LabelNotInClassMap')
            name = next(c['name'] for c in categories if c['id'] == label)
            licences = {row['id']: row.get('url') for row in data.get('licenses', []) if 'id' in row}
            with_label = {a['image_id'] for a in data['annotations'] if a['category_id'] == label}
            found = set()
            for image in data['images']:
                if image['id'] not in with_label:
                    continue
                found.add(image['id'])
                image_id = str(image['id'])
                key = f'lvis:{split}:{image_id}'
                counts[f'{entry["class"]}_images_{split}'] += 1
                if not PATH_PART.fullmatch(image_id):
                    counts['dropped_bad_id'] += 1
                    continue
                if key in keys:
                    counts['already_in_manifest'] += 1
                    continue
                licence = licences.get(image.get('license')) or LVIS_LICENCES.get(image.get('license'))
                if image.get('license') not in LVIS_LICENCES or licence != LVIS_LICENCES[image['license']]:
                    counts['dropped_licence'] += 1
                    continue
                if not _url_ok(image.get('coco_url')):
                    counts['dropped_url'] += 1
                    continue
                if key in new:
                    new[key]['classes'] = sorted({*new[key]['classes'], name})
                    continue
                if not rows_out and not (root / 'images' / spelling / split / f'{image_id}.jpg').is_file():
                    counts['missing_images'] += 1
                    if skip_missing:
                        continue
                flickr = pm._flickr(image.get('flickr_url'))
                new[key] = {'source': spelling, 'split': split, 'id': image_id, 'url': image['coco_url'],
                            'classes': [name], 'licence': licence, 'flickr_url': image.get('flickr_url') or '',
                            'flickr_id': flickr.split(':', 1)[1] if flickr else ''}
            if found != with_label:
                raise PublicMetadataError('MissingLVISImageMetadata')


# ---- fetch verification -------------------------------------------------------------------------------------

def _image_file(root, row):
    parts = [str(row[k]) for k in ('source', 'split', 'id')]
    if any('/' in p or '\\' in p or p in ('', '.', '..') for p in parts):
        raise PublicMetadataError('InvalidPublicImageKey')
    return root / 'images' / parts[0] / parts[1] / (parts[2] + '.jpg')


def _read_image(root, row):
    """(bytes, sha256) of one image under the symlink-safe images root, size-capped; raises a reason string."""
    path = _safe(_image_file(root, row), root / 'images')
    try:
        stat = path.stat()
    except OSError:
        raise ValueError('missing') from None
    if not path.is_file():
        raise ValueError('missing')
    if stat.st_size == 0:
        raise ValueError('empty')
    if stat.st_size > MAX_FILE_BYTES:
        raise ValueError('too_large_file')
    if path.with_name(path.name + '.part').exists():
        raise ValueError('part_file')
    raw = path.read_bytes()
    return raw, hashlib.sha256(raw).hexdigest()


def _decode(raw):
    """Open the already-hashed bytes as JPEG only; returns (width, height) after a full decode, or a reason."""
    from .commons_holdout import MAX_PIXELS
    try:
        with Image.open(io.BytesIO(raw), formats=JPEG) as image:
            width, height = image.size
            if width * height > MAX_PIXELS:
                raise ValueError('too_large')
            if image.getexif().get(274, 1) != 1:
                raise ValueError('exif')
            image.load()  # full decode: a truncated file raises
        return width, height
    except ValueError:
        raise
    except Image.DecompressionBombError:
        raise ValueError('too_large') from None
    except Image.UnidentifiedImageError:
        raise ValueError('not_jpeg') from None
    except Exception:  # noqa: BLE001 - any decoder failure is a counted drop, never a crash
        raise ValueError('undecodable') from None


def verify_fetched(root=None, rows=None, sidecar=None):
    """Check every fetched new-row image; write `manifest-era9-shas.jsonl` (verified rows only). Counts only.

    A row fails (counted by reason, never retried or named) when the file is missing, empty, over 64 MiB, has a
    `.part` sibling, is not a JPEG, does not decode fully, exceeds MAX_PIXELS, has an EXIF orientation other than 1,
    sits on an unsafe (symlink) path, or its pixel size differs from the LVIS annotation's (Open Images metadata
    carries no size). The bytes are hashed once and decoded from that same buffer; each sidecar row carries the
    sha256 of the new-rows file it was made from.
    """
    root = _public_root(root)
    rows = _safe(Path(rows) if rows else root / 'manifest-era9-new-rows.jsonl', root, exists=True)
    sidecar = _safe(Path(sidecar) if sidecar else root / 'manifest-era9-shas.jsonl', root)
    if sidecar.exists():
        raise PublicMetadataError('ManifestExists')
    rows_sha = _sha(rows)
    sizes = {}
    counts, ok = Counter(), []
    for line in _split_lines(rows.read_bytes()):
        if not line.strip():
            continue
        row = json.loads(line)
        counts['rows'] += 1
        try:
            raw, digest = _read_image(root, row)
            width, height = _decode(raw)
            if _source(row['source']) == 'lvis':
                expected = _lvis_size(root, row, sizes)
                if expected and tuple(expected) != (width, height):
                    raise ValueError('size_mismatch')
        except PublicMetadataError:
            counts['failed_unsafe_path'] += 1
            continue
        except ValueError as reason:
            counts[f'failed_{reason}'] += 1
            continue
        except Exception:  # noqa: BLE001
            counts['failed_undecodable'] += 1
            continue
        ok.append({'source': row['source'], 'split': row['split'], 'id': str(row['id']), 'sha256': digest,
                   'width': width, 'height': height, 'rows_sha256': rows_sha})
    counts['verified'] = len(ok)
    text = ''.join(_line(r) + '\n' for r in sorted(ok, key=lambda r: (r['source'], r['split'], r['id'])))
    _exclusive_write(sidecar, text.encode())
    return dict(counts, sidecar_sha256=_sha(sidecar), rows_sha256=rows_sha)


def _lvis_size(root, row, cache):
    split = _norm_split('lvis', row['split'])
    if split not in cache:
        data = pm._load_lvis(_metadata_path(root, f'lvis-{split}.json', f'lvis_v1_{split}.json',
                                            f'lvis-{split}.json.zip'))
        cache[split] = {str(i['id']): (i['width'], i['height']) for i in data['images']}
    return cache[split].get(str(row['id']))


# ---- dedupe and leakage ------------------------------------------------------------------------------------

def _bands(value, distance):
    """distance + 1 contiguous bands of a 64-bit hash: two hashes within `distance` share an identical band."""
    count = distance + 1
    edges = [round(i * 64 / count) for i in range(count + 1)]
    return [(i, (value >> edges[i]) & ((1 << (edges[i + 1] - edges[i])) - 1)) for i in range(count)]


class _Near:
    def __init__(self, distance):
        self.distance, self.index = distance, {}

    def add(self, value):
        for band in _bands(value, self.distance):
            self.index.setdefault(band, set()).add(value)

    def has(self, value):
        found = set().union(*(self.index.get(b, set()) for b in _bands(value, self.distance)))
        return any((value ^ other).bit_count() <= self.distance for other in found)


def _holdout(root, path):
    """Public holdout list ({file?, flickr_id?, original_url?, oi_id?, title?} entries; the commons-holdout-list
    format plus optional title): stored + EXIF-transposed dHashes (<= HOLDOUT_TRAIN_DISTANCE), file sha256,
    Flickr/OI ids, and title stems (commons_holdout.title_stem) for entries that carry a title. The plain list has
    no titles; then the title check is skipped and reported."""
    from .commons_holdout import HOLDOUT_TRAIN_DISTANCE, title_stem
    ref = {'near': _Near(HOLDOUT_TRAIN_DISTANCE), 'sha': set(), 'flickr': set(), 'oi': set(), 'title': set(),
           'entries': 0}
    value = _json(path)
    if not isinstance(value, list):
        raise PublicMetadataError('InvalidHoldoutList')
    for entry in value:
        if not isinstance(entry, dict) or not entry or set(entry) - {'file', 'flickr_id', 'original_url', 'oi_id', 'title'}:
            raise PublicMetadataError('InvalidHoldoutList')
        ref['entries'] += 1
        if 'file' in entry:
            image = _safe(root / entry['file'], root, exists=True)
            ref['near'].add(pm.dhash(image))
            ref['near'].add(pm.dhash(image, transpose=True))
            ref['sha'].add(_sha(image))
        if 'flickr_id' in entry:
            ref['flickr'].add('flickr:' + str(entry['flickr_id']))
        if (found := pm._flickr(entry.get('original_url'))):
            ref['flickr'].add(found)
        if 'oi_id' in entry:
            ref['oi'].add(str(entry['oi_id']))
        if (stem := title_stem(entry.get('title'))):
            ref['title'].add(stem)
    return ref


def _oi_md5(root, rows):
    wanted = defaultdict(set)
    for row in rows:
        if _source(row['source']) == 'openimages':
            wanted[row['split']].add(row['id'])
    out = {}
    for split, ids in wanted.items():
        for row in _csv(_metadata_path(root, f'oi-{split}-images.csv'), ['ImageID', 'OriginalMD5']):
            if _cell(row, 'ImageID') in ids and _cell(row, 'OriginalMD5'):
                out[(split, row['ImageID'])] = 'md5:' + row['OriginalMD5']
    return out


def _filter_verified(root, new, sidecar, rows_file, prepared, holdout):
    """Keep verified new rows that are not duplicates of the era8b reference set / each other / the holdout.

    Every kept file is re-read: symlink rule re-checked, sha256 compared with the sidecar, JPEG-only decode,
    MAX_PIXELS guard, then hashed from the same bytes."""
    from .commons_holdout import title_stem
    verified = {}
    rows_sha = _sha(rows_file)
    for line in _split_lines(sidecar.read_bytes()):
        if line.strip():
            row = json.loads(line)
            if row.get('rows_sha256') != rows_sha:
                raise PublicMetadataError('SidecarRowsMismatch')
            src = _source(row['source'])
            verified[f'{src}:{_norm_split(src, row["split"])}:{row["id"]}'] = row
    counts = Counter(dropped_unverified=sum(k not in verified for k in new))
    rows = {k: r for k, r in new.items() if k in verified}
    md5 = _oi_md5(root, rows.values())
    ref_sha, ref_group, ref_near = set(), set(), _Near(6)
    for record in _json(_safe(Path(prepared), root, exists=True))['records']:
        ref_near.add(record['dhash'])
        ref_group.update(record.get('group_keys', []))
        ref_sha.add(_sha(_safe(Path(record['image']['file_name']), root / 'images', exists=True)))
    hold = _holdout(root, _safe(Path(holdout), root, exists=True)) if holdout else None
    kept, seen_sha, seen_group, seen_near = {}, set(), set(), _Near(6)
    for key in sorted(rows):
        row = rows[key]
        src = _source(row['source'])
        try:
            raw, digest = _read_image(root, row)
            _decode(raw)  # JPEG only, size caps, MAX_PIXELS, EXIF == 1, full decode
        except (PublicMetadataError, ValueError, OSError):
            counts['dropped_unreadable'] += 1
            continue
        if digest != verified[key]['sha256']:
            counts['dropped_sha_changed'] += 1
            continue
        stored = pm.dhash(io.BytesIO(raw), formats=JPEG)
        flipped = pm.dhash(io.BytesIO(raw), transpose=True, formats=JPEG)
        groups = {g for g in (pm._flickr(row.get('original_url') if src == 'openimages' else row.get('flickr_url')),
                              'flickr:' + str(row['flickr_id']) if row.get('flickr_id') else None,
                              md5.get((row['split'], row['id']))) if g}
        reason = None
        if hold and (digest in hold['sha'] or hold['near'].has(stored) or hold['near'].has(flipped)):
            reason = 'holdout_image'
        elif hold and (groups & hold['flickr'] or src == 'openimages' and row['id'] in hold['oi']
                       or title_stem(row.get('title')) in hold['title']):
            reason = 'holdout_id'
        elif digest in ref_sha | seen_sha:
            reason = 'exact_sha256'
        elif groups & (ref_group | seen_group):
            reason = 'group'
        elif ref_near.has(stored) or seen_near.has(stored):
            reason = 'near_dhash'
        if reason:
            counts[f'dropped_{reason}'] += 1
            continue
        kept[key] = row
        seen_sha.add(digest)
        seen_group |= groups
        seen_near.add(stored)
    counts['leakage_filter'] = 'ON' if hold else 'OFF (explicit --no-holdout-check)'
    counts['holdout_title_check'] = (f'{len(hold["title"])} stems' if hold and hold['title']
                                     else 'skipped (no titles in the holdout list)' if hold else 'OFF')
    counts['reference_dedupe'] = 'ON'
    return kept, dict(counts)
